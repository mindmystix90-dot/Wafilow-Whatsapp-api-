import { NextRequest, NextResponse } from "next/server";
import { handleAuthError, requireActiveUserSession } from "@/lib/admin-auth";
import { getOrganizationAIConfig, getOrganizationAIUsageReport } from "@/lib/ai-engine";

export async function GET(req: NextRequest) {
  try {
    const session = await requireActiveUserSession();
    const limitParam = Number(req.nextUrl.searchParams.get("limit") || 50);
    const [config, report] = await Promise.all([
      getOrganizationAIConfig(session.organizationId),
      getOrganizationAIUsageReport(
        session.organizationId,
        undefined,
        Number.isFinite(limitParam) ? limitParam : 50
      ),
    ]);

    return NextResponse.json({
      success: true,
      limits: {
        monthlyTokenLimit: config.monthlyTokenLimit,
        monthlyRequestLimit: config.monthlyRequestLimit,
      },
      ...report,
    });
  } catch (error) {
    return handleAuthError(error);
  }
}
