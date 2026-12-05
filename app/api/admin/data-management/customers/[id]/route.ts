import { NextRequest, NextResponse } from "next/server";
import { requireSuperAdmin, handleAuthError } from "@/lib/admin-auth";
import {
  deleteCustomerAccountSafely,
  getManagedCustomerRecord,
  updateCustomerAndOrganizationRecord,
} from "@/lib/admin-data-management";

export const dynamic = "force-dynamic";

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    await requireSuperAdmin();
    const { id } = await params;

    const customer = await getManagedCustomerRecord(id);
    if (!customer) {
      return NextResponse.json({ success: false, error: "Customer not found." }, { status: 404 });
    }

    return NextResponse.json({ success: true, customer });
  } catch (error: unknown) {
    return handleAuthError(error);
  }
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const admin = await requireSuperAdmin();
    const { id } = await params;
    const body = await req.json().catch(() => null);

    if (!body || typeof body !== "object") {
      return NextResponse.json({ success: false, error: "Invalid JSON payload." }, { status: 400 });
    }

    const result = await updateCustomerAndOrganizationRecord(id, body as Record<string, unknown>, admin);

    return NextResponse.json({
      success: true,
      ...result,
      message: result.changed
        ? result.sessionsRevoked
          ? "Customer & workspace record updated. Active user sessions have been revoked."
          : "Customer & workspace record updated successfully."
        : "No changes were detected.",
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "";
    if (
      message.includes("not found") ||
      message.includes("not permitted") ||
      message.includes("Invalid") ||
      message.includes("valid email") ||
      message.includes("already uses") ||
      message.includes("Cannot") ||
      message.includes("cannot") ||
      message.includes("must be")
    ) {
      const status = message.toLowerCase().includes("not found") ? 404 : 400;
      return NextResponse.json({ success: false, error: message }, { status });
    }
    return handleAuthError(error);
  }
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const admin = await requireSuperAdmin();
    const { id } = await params;
    const body = await req.json().catch(() => ({}));

    const result = await deleteCustomerAccountSafely(
      id,
      {
        confirmEmail: typeof body.confirmEmail === "string" ? body.confirmEmail : "",
        confirmPhrase: typeof body.confirmPhrase === "string" ? body.confirmPhrase : "",
        deleteOrganizationIfEmpty: body.deleteOrganizationIfEmpty === true,
      },
      admin
    );

    return NextResponse.json({
      success: true,
      ...result,
      message: result.organizationDeleted
        ? "Customer account and empty workspace deleted safely and recorded in audit log."
        : "Customer account deleted safely. Workspace records were preserved and deletion was audited.",
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "";
    if (
      message.includes("not found") ||
      message.includes("Cannot") ||
      message.includes("cannot") ||
      message.includes("does not match") ||
      message.includes("must be")
    ) {
      const status = message.toLowerCase().includes("not found") ? 404 : 400;
      return NextResponse.json({ success: false, error: message }, { status });
    }
    return handleAuthError(error);
  }
}
