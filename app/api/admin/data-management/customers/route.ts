import { NextRequest, NextResponse } from "next/server";
import { requireSuperAdmin, handleAuthError } from "@/lib/admin-auth";
import { listManagedCustomers } from "@/lib/admin-data-management";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    await requireSuperAdmin();

    const { searchParams } = new URL(req.url);
    const search = searchParams.get("search") || undefined;
    const status = searchParams.get("status") || undefined;
    const role = searchParams.get("role") || undefined;
    const planTier = searchParams.get("planTier") || undefined;

    const parsedPage = Number.parseInt(searchParams.get("page") || "1", 10);
    const parsedPageSize = Number.parseInt(searchParams.get("pageSize") || "10", 10);

    const result = await listManagedCustomers({
      search,
      status,
      role,
      planTier,
      page: Number.isFinite(parsedPage) ? parsedPage : 1,
      pageSize: Number.isFinite(parsedPageSize) ? parsedPageSize : 10,
    });

    return NextResponse.json({
      success: true,
      ...result,
    });
  } catch (error: unknown) {
    return handleAuthError(error);
  }
}
