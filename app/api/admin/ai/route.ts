import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { handleAuthError, requireSuperAdmin } from "@/lib/admin-auth";
import { recordAuditLog } from "@/lib/audit-log";
import { isMissingTableOrColumnError } from "@/lib/db-errors";
import { getMonthStart } from "@/lib/quota";
import {
  getAIProviderStatus,
  isGlobalAIEnabled,
  setGlobalAIEnabled,
} from "@/lib/ai-engine";

const adminAiPatchSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("toggle_global"),
    enabled: z.boolean(),
  }),
  z.object({
    action: z.literal("update_org_limits"),
    organizationId: z.string().trim().min(1),
    enabled: z.boolean().optional(),
    monthlyTokenLimit: z.number().int().min(0).max(50_000_000).optional(),
    monthlyRequestLimit: z.number().int().min(0).max(1_000_000).optional(),
  }),
]);

export async function GET() {
  try {
    await requireSuperAdmin();
    const monthStart = getMonthStart();
    const providerStatus = getAIProviderStatus();
    const globalEnabled = await isGlobalAIEnabled();

    const orgs = await prisma.organization.findMany({
      select: { id: true, name: true, planTier: true, status: true },
      orderBy: { createdAt: "desc" },
    }).catch(async (err) => {
      if (isMissingTableOrColumnError(err)) {
        const base = await prisma.organization.findMany({
          select: { id: true, name: true },
          orderBy: { createdAt: "desc" },
        });
        return base.map((o) => ({ ...o, planTier: "starter", status: "active" }));
      }
      throw err;
    });

    let configs: Array<{
      organizationId: string;
      enabled: boolean;
      chatbotEnabled: boolean;
      provider: string;
      model: string;
      monthlyTokenLimit: number;
      monthlyRequestLimit: number;
    }> = [];
    let monthUsages: Array<{
      organizationId: string;
      provider: string;
      model: string;
      feature: string;
      totalTokens: number;
      estimatedCostUsd: number;
      status: string;
    }> = [];
    let schemaReady = true;

    try {
      [configs, monthUsages] = await Promise.all([
        prisma.aIConfiguration.findMany({
          select: {
            organizationId: true,
            enabled: true,
            chatbotEnabled: true,
            provider: true,
            model: true,
            monthlyTokenLimit: true,
            monthlyRequestLimit: true,
          },
        }),
        prisma.aIUsage.findMany({
          where: { createdAt: { gte: monthStart } },
          select: {
            organizationId: true,
            provider: true,
            model: true,
            feature: true,
            totalTokens: true,
            estimatedCostUsd: true,
            status: true,
          },
        }),
      ]);
    } catch (err) {
      if (isMissingTableOrColumnError(err)) {
        schemaReady = false;
      } else {
        throw err;
      }
    }

    const configMap = new Map(configs.map((c) => [c.organizationId, c]));
    const orgUsageMap = new Map<
      string,
      { requests: number; failedRequests: number; totalTokens: number; estimatedCostUsd: number }
    >();
    const providerTotals: Record<string, { requests: number; tokens: number; costUsd: number }> = {
      gemini: { requests: 0, tokens: 0, costUsd: 0 },
      openai: { requests: 0, tokens: 0, costUsd: 0 },
    };

    let totalRequests = 0;
    let totalFailedRequests = 0;
    let totalTokens = 0;
    let totalEstimatedCostUsd = 0;

    for (const u of monthUsages) {
      totalRequests += 1;
      if (u.status !== "success") totalFailedRequests += 1;
      const tokens = Number(u.totalTokens ?? 0);
      const cost = Number(u.estimatedCostUsd ?? 0);
      totalTokens += tokens;
      totalEstimatedCostUsd += cost;

      const prov = u.provider === "openai" ? "openai" : "gemini";
      providerTotals[prov].requests += 1;
      providerTotals[prov].tokens += tokens;
      providerTotals[prov].costUsd = Number((providerTotals[prov].costUsd + cost).toFixed(6));

      const curr = orgUsageMap.get(u.organizationId) || {
        requests: 0,
        failedRequests: 0,
        totalTokens: 0,
        estimatedCostUsd: 0,
      };
      curr.requests += 1;
      if (u.status !== "success") curr.failedRequests += 1;
      curr.totalTokens += tokens;
      curr.estimatedCostUsd = Number((curr.estimatedCostUsd + cost).toFixed(6));
      orgUsageMap.set(u.organizationId, curr);
    }

    const organizations = orgs.map((org) => {
      const cfg = configMap.get(org.id);
      const usage = orgUsageMap.get(org.id) || {
        requests: 0,
        failedRequests: 0,
        totalTokens: 0,
        estimatedCostUsd: 0,
      };
      return {
        organizationId: org.id,
        name: org.name,
        planTier: org.planTier,
        orgStatus: org.status,
        aiEnabled: cfg?.enabled ?? false,
        chatbotEnabled: cfg?.chatbotEnabled ?? false,
        provider: cfg?.provider ?? providerStatus.defaultProvider,
        model: cfg?.model ?? providerStatus.defaultModel,
        monthlyTokenLimit: cfg?.monthlyTokenLimit ?? 500_000,
        monthlyRequestLimit: cfg?.monthlyRequestLimit ?? 2_000,
        monthUsage: usage,
      };
    });

    // Note: API keys are NEVER exposed to any client, including Super Admins.
    return NextResponse.json({
      success: true,
      schemaReady,
      globalEnabled,
      providerStatus,
      monthStart: monthStart.toISOString(),
      aggregate: {
        totalRequests,
        totalFailedRequests,
        totalTokens,
        totalEstimatedCostUsd: Number(totalEstimatedCostUsd.toFixed(6)),
        providerTotals,
      },
      organizations,
    });
  } catch (error) {
    return handleAuthError(error);
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const admin = await requireSuperAdmin();
    const body = await req.json().catch(() => null);
    const parsed = adminAiPatchSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: parsed.error.issues[0]?.message || "Invalid Super Admin AI payload." },
        { status: 400 }
      );
    }

    if (parsed.data.action === "toggle_global") {
      await setGlobalAIEnabled(parsed.data.enabled, admin.adminEmail || admin.adminId);
      await recordAuditLog({
        actorId: admin.adminId,
        actorEmail: admin.adminEmail,
        action: "AI_GLOBAL_TOGGLE",
        targetType: "SYSTEM",
        targetId: "ai_platform",
        details: { enabled: parsed.data.enabled },
      }).catch(() => {});

      return NextResponse.json({
        success: true,
        globalEnabled: parsed.data.enabled,
      });
    }

    const { organizationId, enabled, monthlyTokenLimit, monthlyRequestLimit } = parsed.data;
    const orgExists = await prisma.organization.findUnique({
      where: { id: organizationId },
      select: { id: true },
    });
    if (!orgExists) {
      return NextResponse.json({ success: false, error: "Organization not found." }, { status: 404 });
    }

    const updateFields: Record<string, unknown> = {
      updatedBy: admin.adminEmail || admin.adminId,
    };
    if (enabled !== undefined) updateFields.enabled = enabled;
    if (monthlyTokenLimit !== undefined) updateFields.monthlyTokenLimit = monthlyTokenLimit;
    if (monthlyRequestLimit !== undefined) updateFields.monthlyRequestLimit = monthlyRequestLimit;

    try {
      const updated = await prisma.aIConfiguration.upsert({
        where: { organizationId },
        create: {
          organizationId,
          enabled: enabled ?? false,
          monthlyTokenLimit: monthlyTokenLimit ?? 500_000,
          monthlyRequestLimit: monthlyRequestLimit ?? 2_000,
          updatedBy: admin.adminEmail || admin.adminId,
        },
        update: updateFields,
        select: {
          organizationId: true,
          enabled: true,
          monthlyTokenLimit: true,
          monthlyRequestLimit: true,
        },
      });

      await recordAuditLog({
        actorId: admin.adminId,
        actorEmail: admin.adminEmail,
        action: "AI_ORG_LIMITS_UPDATE",
        targetType: "ORGANIZATION",
        targetId: organizationId,
        details: {
          enabled: updated.enabled,
          monthlyTokenLimit: updated.monthlyTokenLimit,
          monthlyRequestLimit: updated.monthlyRequestLimit,
        },
      }).catch(() => {});

      return NextResponse.json({ success: true, organizationConfig: updated });
    } catch (dbErr) {
      if (isMissingTableOrColumnError(dbErr)) {
        return NextResponse.json(
          { success: false, error: "AI configuration tables are not migrated yet." },
          { status: 503 }
        );
      }
      throw dbErr;
    }
  } catch (error) {
    return handleAuthError(error);
  }
}
