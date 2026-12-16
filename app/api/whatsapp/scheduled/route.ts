import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireActiveUserSession, handleAuthError } from "@/lib/admin-auth";
import { validateEnvironment, WhatsAppEnvironment } from "@/lib/whatsapp";
import { scheduleWhatsAppFollowUp } from "@/lib/scheduled-messages";
import { isMissingTableOrColumnError } from "@/lib/db-errors";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const sessionUser = await requireActiveUserSession();
    const orgId = sessionUser.organizationId;
    const { searchParams } = new URL(req.url);
    const contactId = searchParams.get("contactId")?.trim() || undefined;
    const status = searchParams.get("status")?.trim() || undefined;
    const rawEnv = searchParams.get("environment") || "production";

    let environment: WhatsAppEnvironment = "production";
    try {
      environment = validateEnvironment(rawEnv);
    } catch {
      environment = "production";
    }

    try {
      const scheduledMessages = await prisma.scheduledMessage.findMany({
        where: {
          organizationId: orgId,
          environment,
          ...(contactId ? { contactId } : {}),
          ...(status && status !== "all" ? { status } : {}),
        },
        include: {
          contact: { select: { id: true, name: true, phoneNumber: true, status: true } },
          assignedUser: { select: { id: true, name: true, email: true } },
        },
        orderBy: { scheduledAt: "asc" },
        take: 100,
      });

      return NextResponse.json({ success: true, scheduledMessages });
    } catch (err) {
      if (isMissingTableOrColumnError(err)) {
        return NextResponse.json({ success: true, scheduledMessages: [], schemaReady: false });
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
    const body = await req.json().catch(() => ({}));

    try {
      const scheduled = await scheduleWhatsAppFollowUp({
        organizationId: sessionUser.organizationId,
        createdByUserId: sessionUser.userId,
        environment: body.environment || "production",
        contactId: String(body.contactId || ""),
        conversationId: body.conversationId || null,
        assignedUserId:
          body.assignedUserId === undefined ? sessionUser.userId : body.assignedUserId,
        messageType: body.messageType === "template" ? "template" : "text",
        content: typeof body.content === "string" ? body.content : "",
        templateName: typeof body.templateName === "string" ? body.templateName : undefined,
        templateLanguage: typeof body.templateLanguage === "string" ? body.templateLanguage : undefined,
        templateComponents: Array.isArray(body.templateComponents) ? body.templateComponents : undefined,
        scheduledDate: String(body.scheduledDate || ""),
        scheduledTime: String(body.scheduledTime || ""),
        timezone: String(body.timezone || "UTC"),
      });

      return NextResponse.json({ success: true, scheduledMessage: scheduled });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to schedule WhatsApp follow-up.";
      return NextResponse.json({ success: false, error: msg }, { status: 400 });
    }
  } catch (error: unknown) {
    return handleAuthError(error);
  }
}
