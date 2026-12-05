import { NextRequest, NextResponse } from "next/server";
import { requireActiveUserSession, handleAuthError } from "@/lib/admin-auth";
import { listAutomationExecutions } from "@/lib/automation-engine";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const user = await requireActiveUserSession();
    const { searchParams } = new URL(req.url);
    const automationId = searchParams.get("automationId") || undefined;
    const status = searchParams.get("status") || undefined;
    const parsedLimit = Number.parseInt(searchParams.get("limit") || "30", 10);

    const executions = await listAutomationExecutions(user.organizationId, {
      automationId,
      status,
      limit: Number.isFinite(parsedLimit) ? parsedLimit : 30,
    });

    return NextResponse.json({
      success: true,
      executions,
    });
  } catch (error: unknown) {
    return handleAuthError(error);
  }
}
