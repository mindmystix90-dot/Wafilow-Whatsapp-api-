import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireActiveUserSession, handleAuthError } from "@/lib/admin-auth";
import { localDateTimeToUtc } from "@/lib/crm";

export const dynamic = "force-dynamic";

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const sessionUser = await requireActiveUserSession();
    const { id } = await context.params;
    const orgId = sessionUser.organizationId;

    const existing = await prisma.scheduledMessage.findFirst({
      where: { id, organizationId: orgId },
    });
    if (!existing) {
      return NextResponse.json({ success: false, error: "Scheduled follow-up not found." }, { status: 404 });
    }

    const body = await req.json().catch(() => ({}));
    if (body.action === "cancel") {
      if (existing.status !== "scheduled") {
        return NextResponse.json(
          { success: false, error: `Cannot cancel follow-up in status "${existing.status}".` },
          { status: 400 }
        );
      }
      const updated = await prisma.scheduledMessage.update({
        where: { id: existing.id },
        data: { status: "cancelled", cancelledAt: new Date() },
      });
      return NextResponse.json({ success: true, scheduledMessage: updated });
    }

    if (body.action === "reschedule") {
      if (existing.status !== "scheduled" && existing.status !== "failed") {
        return NextResponse.json(
          { success: false, error: `Cannot reschedule follow-up in status "${existing.status}".` },
          { status: 400 }
        );
      }
      const tz = String(body.timezone || existing.timezone || "UTC");
      const scheduledAt = localDateTimeToUtc(
        String(body.scheduledDate || ""),
        String(body.scheduledTime || ""),
        tz
      );
      const updated = await prisma.scheduledMessage.update({
        where: { id: existing.id },
        data: {
          scheduledAt,
          timezone: tz,
          status: "scheduled",
          errorMessage: null,
          processingLockAt: null,
        },
      });
      return NextResponse.json({ success: true, scheduledMessage: updated });
    }

    return NextResponse.json({ success: false, error: "Unsupported action." }, { status: 400 });
  } catch (error: unknown) {
    return handleAuthError(error);
  }
}

export async function DELETE(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const sessionUser = await requireActiveUserSession();
    const { id } = await context.params;

    const deleted = await prisma.scheduledMessage.deleteMany({
      where: { id, organizationId: sessionUser.organizationId },
    });
    if (deleted.count === 0) {
      return NextResponse.json({ success: false, error: "Scheduled follow-up not found." }, { status: 404 });
    }
    return NextResponse.json({ success: true, deletedId: id });
  } catch (error: unknown) {
    return handleAuthError(error);
  }
}
