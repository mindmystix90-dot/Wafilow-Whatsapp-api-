import { NextRequest, NextResponse } from "next/server";
import { requireActiveUserSession, handleAuthError } from "@/lib/admin-auth";
import { duplicateOrganizationAutomation } from "@/lib/automation-engine";

export const dynamic = "force-dynamic";

export async function POST(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const user = await requireActiveUserSession();
    const { id } = await params;

    const duplicate = await duplicateOrganizationAutomation(
      user.organizationId,
      id,
      user.userEmail
    );

    return NextResponse.json(
      {
        success: true,
        automation: duplicate,
        message: "Automation workflow duplicated (started in paused state).",
      },
      { status: 201 }
    );
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "";
    if (message.toLowerCase().includes("not found")) {
      return NextResponse.json({ success: false, error: message }, { status: 404 });
    }
    return handleAuthError(error);
  }
}
