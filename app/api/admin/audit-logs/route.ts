import { NextRequest, NextResponse } from "next/server";
import { requireSuperAdmin, handleAuthError } from "@/lib/admin-auth";
import { queryAuditLogs } from "@/lib/audit-log";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    await requireSuperAdmin();

    const { searchParams } = new URL(req.url);
    const action = searchParams.get("action") || undefined;
    const actorEmail = searchParams.get("actorEmail") || undefined;
    const targetType = searchParams.get("targetType") || undefined;
    const limitParam = searchParams.get("limit");
    const offsetParam = searchParams.get("offset");

    const parsedLimit = limitParam ? Number.parseInt(limitParam, 10) : 50;
    const parsedOffset = offsetParam ? Number.parseInt(offsetParam, 10) : 0;
    const limit = Number.isFinite(parsedLimit) ? Math.min(100, Math.max(1, parsedLimit)) : 50;
    const offset = Number.isFinite(parsedOffset) ? Math.max(0, parsedOffset) : 0;

    const result = await queryAuditLogs({
      action,
      actorEmail,
      targetType,
      limit,
      offset,
    });

    return NextResponse.json({
      success: true,
      logs: result.logs,
      total: result.total,
      limit,
      offset,
    });
  } catch (error: unknown) {
    return handleAuthError(error);
  }
}
