import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { handleAuthError, requireSuperAdmin } from "@/lib/admin-auth";
import { recordAuditLog } from "@/lib/audit-log";
import { isMissingTableOrColumnError } from "@/lib/db-errors";
import { getMonthStart } from "@/lib/quota";
import {
  clearCentralAICredential,
  getCentralAIAdminStatus,
  saveCustomAIProviderConfig,
  setCentralAICredential,
  setGlobalAIEnabled,
  testCentralAIConnection,
  toggleCustomAIProvider,
  updateCentralAIConfig,
  validateCentralModelSelection,
  type ConnectionTestOverride,
} from "@/lib/ai-engine";

const adminAiPatchSchema = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("toggle_global"),
      enabled: z.boolean(),
    })
    .strict(),
  z
    .object({
      action: z.literal("update_central_config"),
      provider: z.enum(["gemini", "openai", "custom"]),
      model: z.string().trim().min(1).max(160),
      globalMonthlySpendLimitUsd: z.number().min(0).max(1_000_000).optional(),
      globalMonthlyRequestLimit: z.number().int().min(0).max(100_000_000).optional(),
      globalRateLimitPerMin: z.number().int().min(1).max(100_000).optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("save_custom_provider"),
      displayName: z.string().trim().min(1, "Provider display name is required.").max(80),
      baseUrl: z.string().trim().min(1, "API Base URL is required.").max(512),
      modelId: z.string().trim().min(1, "Model ID is required.").max(160),
      organizationId: z.string().trim().max(120).optional(),
      apiKey: z.string().trim().max(512).optional(),
      enabled: z.boolean(),
      setAsActive: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("toggle_custom_provider"),
      enabled: z.boolean(),
    })
    .strict(),
  z
    .object({
      action: z.literal("set_credential"),
      provider: z.enum(["gemini", "openai", "custom"]),
      apiKey: z.string().trim().min(10, "Credential must be at least 10 characters.").max(512),
    })
    .strict(),
  z
    .object({
      action: z.literal("clear_credential"),
      provider: z.enum(["gemini", "openai", "custom"]),
    })
    .strict(),
  z
    .object({
      action: z.literal("update_org_limits"),
      organizationId: z.string().trim().min(1),
      enabled: z.boolean().optional(),
      monthlyTokenLimit: z.number().int().min(0).max(50_000_000).optional(),
      monthlyRequestLimit: z.number().int().min(0).max(1_000_000).optional(),
    })
    .strict(),
]);

const adminAiTestSchema = z
  .object({
    provider: z.enum(["gemini", "openai", "custom"]).optional(),
    baseUrl: z.string().trim().max(512).optional(),
    modelId: z.string().trim().max(160).optional(),
    apiKey: z.string().trim().max(512).optional(),
    organizationId: z.string().trim().max(120).optional(),
  })
  .strict();

export async function GET() {
  try {
    await requireSuperAdmin();
    const monthStart = getMonthStart();
    const centralConfig = await getCentralAIAdminStatus();

    const orgs = await prisma.organization
      .findMany({
        select: { id: true, name: true, planTier: true, status: true },
        orderBy: { createdAt: "desc" },
      })
      .catch(async (err) => {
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
      monthlyTokenLimit: number;
      monthlyRequestLimit: number;
    }> = [];
    let monthUsages: Array<{
      organizationId: string;
      provider: string;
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
            monthlyTokenLimit: true,
            monthlyRequestLimit: true,
          },
        }),
        prisma.aIUsage.findMany({
          where: { createdAt: { gte: monthStart } },
          select: {
            organizationId: true,
            provider: true,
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
    const providerTotals: Record<
      string,
      { requests: number; tokens: number; costUsd: number; costAvailable: boolean }
    > = {
      gemini: { requests: 0, tokens: 0, costUsd: 0, costAvailable: true },
      openai: { requests: 0, tokens: 0, costUsd: 0, costAvailable: true },
      custom: { requests: 0, tokens: 0, costUsd: 0, costAvailable: false },
    };

    let totalRequests = 0;
    let totalFailedRequests = 0;
    let totalTokens = 0;
    let totalEstimatedCostUsd = 0;
    let hasUnpricedUsage = false;

    for (const u of monthUsages) {
      totalRequests += 1;
      if (u.status !== "success") totalFailedRequests += 1;
      const tokens = Number(u.totalTokens ?? 0);
      const cost = Number(u.estimatedCostUsd ?? 0);
      totalTokens += tokens;
      totalEstimatedCostUsd += cost;

      const prov =
        u.provider === "openai" ? "openai" : u.provider === "custom" ? "custom" : "gemini";
      if (prov === "custom") {
        hasUnpricedUsage = true;
      }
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
        monthlyTokenLimit: cfg?.monthlyTokenLimit ?? 500_000,
        monthlyRequestLimit: cfg?.monthlyRequestLimit ?? 2_000,
        monthUsage: usage,
      };
    });

    // Security invariant: raw API credentials and ciphertexts are NEVER included in responses.
    return NextResponse.json({
      success: true,
      schemaReady,
      globalEnabled: centralConfig.globalEnabled,
      centralConfig,
      monthStart: monthStart.toISOString(),
      aggregate: {
        totalRequests,
        totalFailedRequests,
        totalTokens,
        totalEstimatedCostUsd: Number(totalEstimatedCostUsd.toFixed(6)),
        hasUnpricedUsage,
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
    const actor = admin.adminEmail || admin.adminId;
    const body = await req.json().catch(() => null);
    const parsed = adminAiPatchSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        {
          success: false,
          error: parsed.error.issues[0]?.message || "Invalid Super Admin AI payload.",
        },
        { status: 400 }
      );
    }

    if (parsed.data.action === "toggle_global") {
      await setGlobalAIEnabled(parsed.data.enabled, actor);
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

    if (parsed.data.action === "save_custom_provider") {
      const saveRes = await saveCustomAIProviderConfig(
        {
          displayName: parsed.data.displayName,
          baseUrl: parsed.data.baseUrl,
          modelId: parsed.data.modelId,
          organizationId: parsed.data.organizationId,
          apiKey: parsed.data.apiKey,
          enabled: parsed.data.enabled,
          setAsActive: parsed.data.setAsActive,
        },
        actor
      );

      await recordAuditLog({
        actorId: admin.adminId,
        actorEmail: admin.adminEmail,
        action: saveRes.success
          ? "AI_CUSTOM_PROVIDER_SAVED"
          : "AI_CUSTOM_PROVIDER_SAVE_REJECTED",
        targetType: "SYSTEM",
        targetId: "ai_custom_provider",
        details: {
          success: saveRes.success,
          displayName: parsed.data.displayName,
          modelId: parsed.data.modelId,
          enabled: saveRes.success ? parsed.data.enabled : false,
          setAsActive: saveRes.success ? Boolean(parsed.data.setAsActive) : false,
          errorCategory: saveRes.errorCategory || null,
        },
      }).catch(() => {});

      if (!saveRes.success) {
        return NextResponse.json(
          {
            success: false,
            latencyMs: saveRes.latencyMs ?? 0,
            errorCategory: saveRes.errorCategory || "invalid_configuration",
            error: saveRes.message,
          },
          { status: saveRes.errorCategory === "invalid_configuration" ? 400 : 502 }
        );
      }

      return NextResponse.json({
        success: true,
        latencyMs: saveRes.latencyMs,
        message: saveRes.message,
        centralConfig: await getCentralAIAdminStatus(),
      });
    }

    if (parsed.data.action === "toggle_custom_provider") {
      const toggleRes = await toggleCustomAIProvider(parsed.data.enabled, actor);
      await recordAuditLog({
        actorId: admin.adminId,
        actorEmail: admin.adminEmail,
        action: "AI_CUSTOM_PROVIDER_TOGGLE",
        targetType: "SYSTEM",
        targetId: "ai_custom_provider",
        details: {
          requestedEnabled: parsed.data.enabled,
          success: toggleRes.success,
          errorCategory: toggleRes.errorCategory || null,
        },
      }).catch(() => {});

      if (!toggleRes.success) {
        return NextResponse.json(
          {
            success: false,
            latencyMs: toggleRes.latencyMs ?? 0,
            errorCategory: toggleRes.errorCategory || "provider_error",
            error: toggleRes.message,
          },
          { status: 502 }
        );
      }

      return NextResponse.json({
        success: true,
        latencyMs: toggleRes.latencyMs,
        message: toggleRes.message,
        centralConfig: await getCentralAIAdminStatus(),
      });
    }

    if (parsed.data.action === "update_central_config") {
      const modelCheck = validateCentralModelSelection(
        parsed.data.provider,
        parsed.data.model
      );
      if (!modelCheck.valid) {
        return NextResponse.json(
          { success: false, error: modelCheck.error || "Unsupported model selected." },
          { status: 400 }
        );
      }

      if (parsed.data.provider === "custom") {
        const probe = await testCentralAIConnection(
          {},
          { provider: "custom", modelId: modelCheck.model }
        );
        if (!probe.success) {
          return NextResponse.json(
            {
              success: false,
              latencyMs: probe.latencyMs,
              errorCategory: probe.errorCategory || "provider_error",
              error: `Custom provider connection test failed; active provider was NOT changed. ${probe.message}`,
            },
            { status: 502 }
          );
        }
      }

      let updated;
      try {
        updated = await updateCentralAIConfig(
          {
            provider: parsed.data.provider,
            model: modelCheck.model,
            globalMonthlySpendLimitUsd: parsed.data.globalMonthlySpendLimitUsd,
            globalMonthlyRequestLimit: parsed.data.globalMonthlyRequestLimit,
            globalRateLimitPerMin: parsed.data.globalRateLimitPerMin,
          },
          actor
        );
      } catch (cfgErr) {
        return NextResponse.json(
          {
            success: false,
            error:
              cfgErr instanceof Error ? cfgErr.message : "Failed to update central configuration.",
          },
          { status: 400 }
        );
      }

      await recordAuditLog({
        actorId: admin.adminId,
        actorEmail: admin.adminEmail,
        action: "AI_CENTRAL_CONFIG_UPDATE",
        targetType: "SYSTEM",
        targetId: "ai_platform",
        details: {
          provider: updated.provider,
          model: updated.model,
          globalMonthlySpendLimitUsd: updated.globalMonthlySpendLimitUsd,
          globalMonthlyRequestLimit: updated.globalMonthlyRequestLimit,
          globalRateLimitPerMin: updated.globalRateLimitPerMin,
        },
      }).catch(() => {});

      return NextResponse.json({
        success: true,
        centralConfig: await getCentralAIAdminStatus(),
      });
    }

    if (parsed.data.action === "set_credential") {
      try {
        const status = await setCentralAICredential(
          parsed.data.provider,
          parsed.data.apiKey,
          actor
        );
        // Never include raw credential or ciphertext in audit logs or responses
        await recordAuditLog({
          actorId: admin.adminId,
          actorEmail: admin.adminEmail,
          action: "AI_CENTRAL_CREDENTIAL_UPDATED",
          targetType: "SYSTEM",
          targetId: `ai_credential_${parsed.data.provider}`,
          details: {
            provider: parsed.data.provider,
            source: status.source,
            maskedIndicator: status.maskedIndicator,
          },
        }).catch(() => {});

        return NextResponse.json({
          success: true,
          provider: parsed.data.provider,
          credentialStatus: status,
        });
      } catch (credErr) {
        return NextResponse.json(
          {
            success: false,
            error:
              credErr instanceof Error
                ? credErr.message
                : "Failed to store central AI credential.",
          },
          { status: 400 }
        );
      }
    }

    if (parsed.data.action === "clear_credential") {
      const status = await clearCentralAICredential(parsed.data.provider);
      await recordAuditLog({
        actorId: admin.adminId,
        actorEmail: admin.adminEmail,
        action: "AI_CENTRAL_CREDENTIAL_CLEARED",
        targetType: "SYSTEM",
        targetId: `ai_credential_${parsed.data.provider}`,
        details: {
          provider: parsed.data.provider,
          fallbackSource: status.source,
        },
      }).catch(() => {});

      return NextResponse.json({
        success: true,
        provider: parsed.data.provider,
        credentialStatus: status,
      });
    }

    // update_org_limits
    const { organizationId, enabled, monthlyTokenLimit, monthlyRequestLimit } = parsed.data;
    const orgExists = await prisma.organization.findUnique({
      where: { id: organizationId },
      select: { id: true },
    });
    if (!orgExists) {
      return NextResponse.json({ success: false, error: "Organization not found." }, { status: 404 });
    }

    const updateFields: Record<string, unknown> = {
      updatedBy: actor,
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
          updatedBy: actor,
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

/**
 * Super Admin-only safe connection test.
 * Accepts optional draft overrides (never persisted or returned) or tests the saved active config.
 * Returns ONLY success/failure, latencyMs, errorCategory, and safe message.
 */
export async function POST(req?: NextRequest) {
  try {
    const admin = await requireSuperAdmin();

    let override: ConnectionTestOverride | undefined;
    if (req) {
      const rawText = await req.text().catch(() => "");
      if (rawText.trim()) {
        let jsonBody: unknown = null;
        try {
          jsonBody = JSON.parse(rawText);
        } catch {
          return NextResponse.json(
            { success: false, error: "Invalid JSON payload." },
            { status: 400 }
          );
        }
        const parsed = adminAiTestSchema.safeParse(jsonBody);
        if (!parsed.success) {
          return NextResponse.json(
            {
              success: false,
              error: parsed.error.issues[0]?.message || "Invalid connection test payload.",
            },
            { status: 400 }
          );
        }
        override = parsed.data;
      }
    }

    const result = await testCentralAIConnection({}, override);

    // Security invariant: never include apiKey, authorization headers, or raw URLs with secrets in audit logs
    await recordAuditLog({
      actorId: admin.adminId,
      actorEmail: admin.adminEmail,
      action: "AI_CENTRAL_CONNECTION_TEST",
      targetType: "SYSTEM",
      targetId: override?.provider ? `ai_platform_${override.provider}` : "ai_platform",
      details: {
        providerTested: override?.provider || "active",
        success: result.success,
        latencyMs: result.latencyMs,
        errorCategory: result.errorCategory || null,
      },
    }).catch(() => {});

    return NextResponse.json(
      {
        success: result.success,
        latencyMs: result.latencyMs,
        errorCategory: result.errorCategory || null,
        message: result.message,
      },
      { status: result.success ? 200 : 502 }
    );
  } catch (error) {
    return handleAuthError(error);
  }
}
