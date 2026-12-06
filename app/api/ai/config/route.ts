import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { handleAuthError, requireActiveUserSession } from "@/lib/admin-auth";
import { isMissingTableOrColumnError } from "@/lib/db-errors";
import { parseCustomerAIConfigUpdatePayload } from "@/lib/ai-config-schema";
import {
  getMonthlyOrganizationAIUsage,
  getOrganizationAIConfig,
  isCentralAIServiceAvailable,
  isGlobalAIEnabled,
  toCustomerSafeAIConfig,
} from "@/lib/ai-engine";

export async function GET() {
  try {
    const session = await requireActiveUserSession();
    const [config, globalEnabled, aiAvailable, monthlyUsage] = await Promise.all([
      getOrganizationAIConfig(session.organizationId),
      isGlobalAIEnabled(),
      isCentralAIServiceAvailable(),
      getMonthlyOrganizationAIUsage(session.organizationId),
    ]);

    return NextResponse.json({
      success: true,
      globalEnabled,
      aiAvailable,
      config: toCustomerSafeAIConfig(config),
      monthlyUsage: {
        totalTokens: monthlyUsage.totalTokens,
        requestCount: monthlyUsage.requestCount,
      },
    });
  } catch (error) {
    return handleAuthError(error);
  }
}

export async function PUT(req: NextRequest) {
  try {
    const session = await requireActiveUserSession();
    const body = await req.json().catch(() => null);
    const parsed = parseCustomerAIConfigUpdatePayload(body);
    if (!parsed.success) {
      return NextResponse.json(
        {
          success: false,
          error:
            parsed.error.issues[0]?.message ||
            "Invalid AI configuration payload. Provider, model, credential, and quota fields cannot be modified by customers.",
        },
        { status: 400 }
      );
    }

    const current = await getOrganizationAIConfig(session.organizationId);
    const data = parsed.data;

    const payload = {
      enabled: data.enabled ?? current.enabled,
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
            error: "AI configuration tables are not migrated yet.",
          },
          { status: 503 }
        );
      }
      throw dbErr;
    }

    const updated = await getOrganizationAIConfig(session.organizationId);
    return NextResponse.json({
      success: true,
      config: toCustomerSafeAIConfig(updated),
    });
  } catch (error) {
    return handleAuthError(error);
  }
}
