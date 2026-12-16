import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireActiveUserSession, handleAuthError } from "@/lib/admin-auth";
import { updateReminderAction } from "@/lib/reminder-engine";

export const dynamic = "force-dynamic";

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const sessionUser = await requireActiveUserSession();
    const { id } = await context.params;

    const reminder = await prisma.reminder.findFirst({
      where: { id, organizationId: sessionUser.organizationId },
      include: {
        contact: { select: { id: true, name: true, phoneNumber: true, leadStatus: true, status: true } },
        assignedUser: { select: { id: true, name: true, email: true } },
        attempts: { orderBy: { createdAt: "desc" } },
      },
    });
    if (!reminder) {
      return NextResponse.json({ success: false, error: "Reminder not found." }, { status: 404 });
    }
    return NextResponse.json({ success: true, reminder });
  } catch (error: unknown) {
    return handleAuthError(error);
  }
}

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const sessionUser = await requireActiveUserSession();
    const { id } = await context.params;

    const body = await req.json().catch(() => ({}));
    const action = typeof body.action === "string" ? body.action.trim() : "";

    if (!["complete", "snooze", "reschedule", "assign", "cancel", "reopen"].includes(action)) {
      return NextResponse.json(
        {
          success: false,
          error: "Valid action required: complete, snooze, reschedule, assign, cancel, or reopen.",
        },
        { status: 400 }
      );
    }

    try {
      const result = await updateReminderAction({
        organizationId: sessionUser.organizationId,
        reminderId: id,
        action: action as "complete" | "snooze" | "reschedule" | "assign" | "cancel" | "reopen",
        snoozePreset: body.snoozePreset ?? body.snoozeMinutes,
        scheduledDate: body.scheduledDate,
        scheduledTime: body.scheduledTime,
        timezone: body.timezone,
        assignedUserId: body.assignedUserId,
      });

      if (!result.ok) {
        return NextResponse.json({ success: false, error: result.error }, { status: result.status });
      }
      return NextResponse.json({ success: true, reminder: result.reminder });
    } catch (err) {
      return NextResponse.json(
        { success: false, error: err instanceof Error ? err.message : "Failed to update reminder." },
        { status: 400 }
      );
    }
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

    const deleted = await prisma.reminder.deleteMany({
      where: { id, organizationId: sessionUser.organizationId },
    });
    if (deleted.count === 0) {
      return NextResponse.json({ success: false, error: "Reminder not found." }, { status: 404 });
    }
    return NextResponse.json({ success: true, deletedId: id });
  } catch (error: unknown) {
    return handleAuthError(error);
  }
}
