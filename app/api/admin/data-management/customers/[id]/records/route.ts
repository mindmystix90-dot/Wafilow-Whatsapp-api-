import { NextRequest, NextResponse } from "next/server";
import { requireSuperAdmin, handleAuthError } from "@/lib/admin-auth";
import { listCustomerTenantRecords } from "@/lib/admin-data-management";

export const dynamic = "force-dynamic";

const ALLOWED_TABS = new Set(["contacts", "conversations", "messages"]);

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    await requireSuperAdmin();
    const { id } = await params;
    const { searchParams } = new URL(req.url);

    const rawTab = (searchParams.get("tab") || "contacts").toLowerCase();
    if (!ALLOWED_TABS.has(rawTab)) {
      return NextResponse.json(
        { success: false, error: "Invalid tab. Expected 'contacts', 'conversations', or 'messages'." },
        { status: 400 }
      );
    }

    const parsedPage = Number.parseInt(searchParams.get("page") || "1", 10);
    const parsedPageSize = Number.parseInt(searchParams.get("pageSize") || "10", 10);
    const search = searchParams.get("search") || undefined;

    const data = await listCustomerTenantRecords(id, {
      tab: rawTab as "contacts" | "conversations" | "messages",
      page: Number.isFinite(parsedPage) ? parsedPage : 1,
      pageSize: Number.isFinite(parsedPageSize) ? parsedPageSize : 10,
      search,
    });

    return NextResponse.json({ success: true, ...data });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "";
    if (message.toLowerCase().includes("not found")) {
      return NextResponse.json({ success: false, error: message }, { status: 404 });
    }
    return handleAuthError(error);
  }
}
