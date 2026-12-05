import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireActiveUserSession, handleAuthError } from "@/lib/admin-auth";
import {
  deleteOrganizationAutomation,
  listAutomationExecutions,
  normalizeAutomationRow,
  updateOrganizationAutomation,
} from "@/lib/automation-engine";

export const dynamic = "force-dynamic";

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const user = await requireActiveUserSession();
    const { id } = await params;

    const row = await prisma.automation.findFirst({
      where: { id, organizationId: user.organizationId },
    });

    if (!row) {
      return NextResponse.json(
        { success: false, error: "Automation workflow not found." },
        { status: 404 }
      );
    }

    const executions = await listAutomationExecutions(user.organizationId, {
      automationId: id,
      limit: 25,
    });

    return NextResponse.json({
      success: true,
      automation: normalizeAutomationRow(row as unknown as Record<string, unknown>),
      executions,
    });
  } catch (error: unknown) {
    return handleAuthError(error);
  }
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const user = await requireActiveUserSession();
    const { id } = await params;
    const body = await req.json().catch(() => null);

    if (!body || typeof body !== "object") {
      return NextResponse.json({ success: false, error: "Invalid JSON payload." }, { status: 400 });
    }

    const automation = await updateOrganizationAutomation(
      user.organizationId,
      id,
      body as Record<string, unknown>
    );

    return NextResponse.json({
      success: true,
      automation,
      message: "Automation workflow updated.",
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "";
    if (message.toLowerCase().includes("not found")) {
      return NextResponse.json({ success: false, error: message }, { status: 404 });
    }
    if (
      message.includes("required") ||
      message.includes("Invalid") ||
      message.includes("Unsupported") ||
      message.includes("not permitted") ||
      message.includes("cannot be empty") ||
      message.includes("must be")
    ) {
      return NextResponse.json({ success: false, error: message }, { status: 400 });
    }
    return handleAuthError(error);
  }
}

export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const user = await requireActiveUserSession();
    const { id } = await params;

    const result = await deleteOrganizationAutomation(user.organizationId, id);
    return NextResponse.json({
      success: true,
      ...result,
      message: "Automation workflow deleted.",
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "";
    if (message.toLowerCase().includes("not found")) {
      return NextResponse.json({ success: false, error: message }, { status: 404 });
    }
    return handleAuthError(error);
  }
}
