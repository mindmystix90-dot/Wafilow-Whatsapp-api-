import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireActiveUserSession, handleAuthError } from "@/lib/admin-auth";
import { validateEnvironment, WhatsAppEnvironment } from "@/lib/whatsapp";
import { createReminder } from "@/lib/reminder-engine";
import { isMissingTableOrColumnError } from "@/lib/db-errors";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const sessionUser = await requireActiveUserSession();
    const orgId = sessionUser.organizationId;

    const { searchParams } = new URL(req.url);
    const tab = (searchParams.get("tab") || "all").trim().toLowerCase();
    const contactId = searchParams.get("contactId")?.trim() || undefined;
    const assignedUserId = searchParams.get("assignedUserId")?.trim() || undefined;
    const reminderType = searchParams.get("reminderType")?.trim() || undefined;
    const search = (searchParams.get("search") || "").trim().toLowerCase();
    const rawEnv = searchParams.get("environment") || "production";

    let environment: WhatsAppEnvironment = "production";
    try {
      environment = validateEnvironment(rawEnv);
    } catch {
      environment = "production";
    }

    try {
      const [rows, teamMembers] = await Promise.all([
        prisma.reminder.findMany({
          where: {
            organizationId: orgId,
            environment,
            ...(contactId ? { contactId } : {}),
            ...(assignedUserId && assignedUserId !== "all" ? { assignedUserId } : {}),
            ...(reminderType && reminderType !== "all" ? { reminderType } : {}),
          },
          include: {
            contact: {
              select: { id: true, name: true, phoneNumber: true, leadStatus: true, status: true },
            },
            assignedUser: { select: { id: true, name: true, email: true } },
            attempts: { orderBy: { createdAt: "desc" }, take: 5 },
          },
          orderBy: { dueAt: "asc" },
          take: 250,
        }),
        prisma.user.findMany({
          where: { organizationId: orgId, status: "active" },
          select: { id: true, name: true, email: true, role: true },
          orderBy: { name: "asc" },
        }),
      ]);

      const now = new Date();
      const todayStart = new Date(now);
      todayStart.setHours(0, 0, 0, 0);
      const todayEnd = new Date(now);
      todayEnd.setHours(23, 59, 59, 999);

      const enriched = rows.map((r) => {
        const isActiveStatus = r.status === "pending" || r.status === "due" || r.status === "snoozed";
        const isOverdue = isActiveStatus && r.dueAt.getTime() < now.getTime();
        const isDueToday =
          isActiveStatus &&
          r.dueAt.getTime() >= todayStart.getTime() &&
          r.dueAt.getTime() <= todayEnd.getTime();
        const isUpcoming = isActiveStatus && r.dueAt.getTime() > todayEnd.getTime();
        return {
          ...r,
          deliveryMethods: r.deliveryMethod.split(",").map((s) => s.trim()).filter(Boolean),
          isOverdue,
          isDueToday,
          isUpcoming,
        };
      });

      const counts = {
        all: enriched.filter((r) => r.status !== "cancelled").length,
        overdue: enriched.filter((r) => r.isOverdue).length,
        today: enriched.filter((r) => r.isDueToday).length,
        upcoming: enriched.filter((r) => r.isUpcoming).length,
        completed: enriched.filter((r) => r.status === "completed").length,
      };

      const filtered = enriched.filter((r) => {
        if (tab === "overdue" && !r.isOverdue) return false;
        if (tab === "today" && !r.isDueToday) return false;
        if (tab === "upcoming" && !r.isUpcoming) return false;
        if (tab === "completed" && r.status !== "completed") return false;
        if (tab === "all" && r.status === "cancelled") return false;

        if (search) {
          const hay = `${r.title} ${r.description || ""} ${r.contact?.name || ""} ${
            r.contact?.phoneNumber || ""
          } ${r.phoneNumber || ""}`.toLowerCase();
          if (!hay.includes(search)) return false;
        }
        return true;
      });

      return NextResponse.json({
        success: true,
        schemaReady: true,
        environment,
        counts,
        reminders: filtered,
        teamMembers,
      });
    } catch (err) {
      if (isMissingTableOrColumnError(err)) {
        return NextResponse.json({
          success: true,
          schemaReady: false,
          environment,
          counts: { all: 0, overdue: 0, today: 0, upcoming: 0, completed: 0 },
          reminders: [],
          teamMembers: [],
        });
      }
      throw err;
    }
  } catch (error: unknown) {
    return handleAuthError(error);
  }
}

export async function POST(req: NextRequest) {
  try {
    const sessionUser = await requireActiveUserSession();
    const orgId = sessionUser.organizationId;

    const body = await req.json().catch(() => ({}));
    try {
      const reminder = await createReminder({
        organizationId: orgId,
        createdByUserId: sessionUser.userId,
        environment: body.environment || "production",
        contactId: body.contactId || null,
        conversationId: body.conversationId || null,
        assignedUserId:
          body.assignedUserId === undefined ? sessionUser.userId : body.assignedUserId,
        title: String(body.title || ""),
        phoneNumber: body.phoneNumber || null,
        description: body.description || null,
        scheduledDate: String(body.scheduledDate || ""),
        scheduledTime: String(body.scheduledTime || ""),
        timezone: String(body.timezone || "UTC"),
        reminderType: body.reminderType || "follow_up_lead",
        deliveryMethod: body.deliveryMethod || body.deliveryMethods || ["in_app"],
        payload:
          body.templateName || body.messageText
            ? {
                ...(body.templateName ? { templateName: String(body.templateName) } : {}),
                ...(body.templateLanguage ? { templateLanguage: String(body.templateLanguage) } : {}),
                ...(body.messageText ? { messageText: String(body.messageText) } : {}),
              }
            : {},
      });

      return NextResponse.json({ success: true, reminder });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to create reminder.";
      return NextResponse.json({ success: false, error: msg }, { status: 400 });
    }
  } catch (error: unknown) {
    return handleAuthError(error);
  }
}
