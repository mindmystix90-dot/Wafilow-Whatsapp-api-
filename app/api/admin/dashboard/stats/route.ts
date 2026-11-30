import { NextRequest, NextResponse } from "next/server";
import { requireSuperAdmin, handleAuthError } from "@/lib/admin-auth";
import { getSuperAdminDashboardMetrics } from "@/lib/admin-store";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    await requireSuperAdmin();
    const { searchParams } = new URL(req.url);
    const bypassCache = searchParams.get("refresh") === "1" || searchParams.get("refresh") === "true";
    const metrics = await getSuperAdminDashboardMetrics(undefined, { bypassCache });
    return NextResponse.json(metrics);
  } catch (error) {
    return handleAuthError(error);
  }
}
