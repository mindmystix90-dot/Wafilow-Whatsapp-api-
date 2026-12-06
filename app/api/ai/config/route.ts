import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { handleAuthError, requireActiveUserSession } from "@/lib/admin-auth";
import { isMissingTableOrColumnError } from "@/lib/db-errors";
import {
  getAIProviderStatus,
  getMonthlyOrganizationAIUsage,
  getOrganizationAIConfig,
  isGlobalAIEnabled,
  normalizeAIModel,
  normalizeAIProvider,
} from "@/lib/ai-engine";

const updateConfigSchema = z.object({
  enabled: z.boolean().optional(),
  provider: z.enum(["gemini", "openai"]).optional(),
  model: z.string().trim().min(1).max(80).optional(),
  chatbotEnabled: z.boolean().optional(),
  assistantName: z.string().trim().min(1).max(80).optional(),
  personality: z.string().trim().min(1).max(600).optional(),
  language: z.string().trim().min(1).max(60).optional(),
  tone: z.enum(["professional", "friendly", "concise", "formal"]).optional(),
  businessDescription: z.string().max(4000).optional(),
  policies: z.string().max(4000).optional(),
  productsServices: z.string().max(4000).optional(),
  fallbackResponse: z.string().trim().min(1).max(1000).optional(),
  handoffEnabled: z.boolean().optional(),
  handoffKeywords: z.string().max(500).optional(),
  handoffMessage: z.string().trim().min(1).max(1000).optional(),
  answerMode: z.enum(["all_messages", "unassigned_only", "outside_hours_only"]).optional(),
  operatingHours: z.string().trim().min(1).max(120).optional(),
  timezone: z.string().trim().min(1).max(64).optional(),
  allowedBehavior: z.string().max(1500).optional(),
  templateOutsideWindow: z.string().max(128).optional(),
});

export async function GET() {
  try {
    const session = await requireActiveUserSession();
    const [config, globalEnabled, monthlyUsage] = await Promise.all([
      getOrganizationAIConfig(session.organizationId),
      isGlobalAIEnabled(),
      getMonthlyOrganizationAIUsage(session.organizationId),
    ]);
    const providerStatus = getAIProviderStatus();

    return NextResponse.json({
      success: true,
      globalEnabled,
      providerStatus,
      config,
      monthlyUsage,
    });
  } catch (error) {
    return handleAuthError(error);
  }
}

export async function PUT(req: NextRequest) {
  try {
    const session = await requireActiveUserSession();
    const body = await req.json().catch(() => null);
    const parsed = updateConfigSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: parsed.error.issues[0]?.message || "Invalid AI configuration payload." },
        { status: 400 }
      );
    }

    const current = await getOrganizationAIConfig(session.organizationId);
    const data = parsed.data;
    const nextProvider = normalizeAIProvider(data.provider ?? current.provider);
    const nextModel = normalizeAIModel(
      nextProvider,
      data.model ?? (data.provider && data.provider !== current.provider ? undefined : current.model)
    );

    const payload = {
      enabled: data.enabled ?? current.enabled,
      provider: nextProvider,
      model: nextModel,
      chatbotEnabled: data.chatbotEnabled ?? current.chatbotEnabled,
      assistantName: data.assistantName ?? current.assistantName,
      personality: data.personality ?? current.personality,
      language: data.language ?? current.language,
      tone: data.tone ?? current.tone,
      businessDescription: data.businessDescription ?? current.businessDescription,
      policies: data.policies ?? current.policies,
      productsServices: data.productsServices ?? current.productsServices,
      fallbackResponse: data.fallbackResponse ?? current.fallbackResponse,
      handoffEnabled: data.handoffEnabled ?? current.handoffEnabled,
      handoffKeywords: data.handoffKeywords ?? current.handoffKeywords,
      handoffMessage: data.handoffMessage ?? current.handoffMessage,
      answerMode: data.answerMode ?? current.answerMode,
      operatingHours: data.operatingHours ?? current.operatingHours,
      timezone: data.timezone ?? current.timezone,
      allowedBehavior: data.allowedBehavior ?? current.allowedBehavior,
      templateOutsideWindow: (data.templateOutsideWindow ?? current.templateOutsideWindow).trim() || null,
      updatedBy: session.userEmail || session.userId,
    };

    try {
      await prisma.aIConfiguration.upsert({
        where: { organizationId: session.organizationId },
        create: {
          organizationId: session.organizationId,
          ...payload,
        },
        update: payload,
        select: { id: true },
      });
    } catch (dbErr) {
      if (isMissingTableOrColumnError(dbErr)) {
        return NextResponse.json(
          {
            success: false,
            error: "AI configuration tables are not migrated yet. Apply the additive AI migration first.",
          },
          { status: 503 }
        );
      }
      throw dbErr;
    }

    const updated = await getOrganizationAIConfig(session.organizationId);
    return NextResponse.json({
      success: true,
      config: updated,
    });
  } catch (error) {
    return handleAuthError(error);
  }
}
