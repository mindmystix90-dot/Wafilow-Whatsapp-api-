import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { validateEnvironment, WhatsAppEnvironment } from "@/lib/whatsapp";
import { requireActiveUserSession, handleAuthError } from "@/lib/admin-auth";
import { dispatchAutomationEvent } from "@/lib/automation-engine";
import { isMissingTableOrColumnError } from "@/lib/db-errors";
import {
  InboxTabFilter,
  listInboxConversations,
  logInboxDiagnostic,
  extractPrismaErrorCode,
} from "@/lib/inbox-service";

export const dynamic = "force-dynamic";

const VALID_TABS = new Set<InboxTabFilter>(["all", "unread", "starred", "archived"]);

export async function GET(req: NextRequest) {
  try {
    const sessionUser = await requireActiveUserSession();
    const orgId = sessionUser.organizationId;

    const { searchParams } = new URL(req.url);
    const rawEnv = searchParams.get("environment") || "production";
    const assignedTo = (searchParams.get("assignedTo") || "all").trim();
    const rawTab = (searchParams.get("tab") || "all").trim().toLowerCase() as InboxTabFilter;
    const tab: InboxTabFilter = VALID_TABS.has(rawTab) ? rawTab : "all";
    const search = (searchParams.get("search") || "").trim();
    const page = Number(searchParams.get("page") || "1");
    const limit = Number(searchParams.get("limit") || "50");

    let environment: WhatsAppEnvironment = "production";
    try {
      environment = validateEnvironment(rawEnv);
    } catch {
      logInboxDiagnostic("warn", "conversations_invalid_environment", {
        organizationId: orgId,
        environment: rawEnv,
        reason: "Invalid environment parameter; defaulting to production",
      });
      environment = "production";
    }

    const result = await listInboxConversations({
      organizationId: orgId,
      userId: sessionUser.userId,
      environment,
      assignedTo,
      tab,
      search,
      page,
      limit,
    });

    return NextResponse.json({
      success: true,
      environment: result.environment,
      conversations: result.conversations,
      counts: result.counts,
      pagination: result.pagination,
      assignmentSupported: result.assignmentSupported,
    });
  } catch (error: unknown) {
    return handleAuthError(error);
  }
}

/**
 * PATCH /api/whatsapp/conversations
 * Supports:
 * - Assigning/unassigning a conversation to a workspace team member (`assignedUserId`)
 * - Starring/unstarring a conversation (`starred: boolean`)
 * - Marking inbound messages as read (`markRead: true`)
 */
export async function PATCH(req: NextRequest) {
  try {
    const sessionUser = await requireActiveUserSession();
    const orgId = sessionUser.organizationId;

    const body = await req.json().catch(() => ({}));
    const contactId = typeof body.contactId === "string" ? body.contactId.trim() : "";

    let environment: WhatsAppEnvironment = "production";
    try {
      environment = validateEnvironment(body.environment || "production");
    } catch {
      environment = "production";
    }

    if (!contactId) {
      return NextResponse.json(
        { success: false, error: "contactId is required." },
        { status: 400 }
      );
    }

    const contact = await prisma.contact.findFirst({
      where: { id: contactId, organizationId: orgId },
      select: { id: true, tags: true },
    });
    if (!contact) {
      logInboxDiagnostic("warn", "conversation_patch_contact_not_found", {
        organizationId: orgId,
        contactId,
        environment,
        reason: "Contact not found or belongs to another organization",
      });
      return NextResponse.json(
        { success: false, error: "Contact not found in your workspace." },
        { status: 404 }
      );
    }

    // 1. Mark unread inbound messages as read
    if (body.markRead === true) {
      try {
        const updated = await prisma.message.updateMany({
          where: {
            contactId: contact.id,
            organizationId: orgId,
            environment,
            direction: "inbound",
            status: { not: "read" },
          },
          data: { status: "read" },
        });
        return NextResponse.json({
          success: true,
          markedRead: updated.count,
        });
      } catch (err) {
        logInboxDiagnostic("error", "conversation_mark_read_failed", {
          organizationId: orgId,
          contactId: contact.id,
          environment,
          errorCode: extractPrismaErrorCode(err),
          reason: "Failed to mark inbound messages as read",
        });
        throw err;
      }
    }

    // 2. Toggle Starred state via Contact.tags (works on all schema versions)
    if (typeof body.starred === "boolean") {
      const existingTags = (contact.tags || "")
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean);
      const withoutStar = existingTags.filter((t) => t.toLowerCase() !== "starred");
      const nextTags = body.starred ? [...withoutStar, "Starred"] : withoutStar;

      await prisma.contact.update({
        where: { id: contact.id },
        data: { tags: nextTags.join(", ") || null },
        select: { id: true },
      });

      return NextResponse.json({
        success: true,
        starred: body.starred,
        tags: nextTags,
        message: body.starred ? "Conversation starred." : "Conversation unstarred.",
      });
    }

    // 3. Assign or unassign a workspace agent
    const assignedUserId =
      body.assignedUserId === null || body.assignedUserId === ""
        ? null
        : typeof body.assignedUserId === "string"
        ? body.assignedUserId.trim()
        : undefined;

    if (assignedUserId === undefined) {
      return NextResponse.json(
        {
          success: false,
          error: "Provide assignedUserId (string or null), starred (boolean), or markRead (true).",
        },
        { status: 400 }
      );
    }

    let assigneeInfo: { id: string; name: string | null; email: string | null } | null = null;
    if (assignedUserId) {
      try {
        assigneeInfo = await prisma.user.findFirst({
          where: { id: assignedUserId, organizationId: orgId, status: "active" },
          select: { id: true, name: true, email: true },
        });
      } catch (err) {
        if (!isMissingTableOrColumnError(err)) throw err;
        assigneeInfo = await prisma.user.findFirst({
          where: { id: assignedUserId, organizationId: orgId },
          select: { id: true, name: true, email: true },
        });
      }

      if (!assigneeInfo) {
        return NextResponse.json(
          { success: false, error: "Selected assignee does not belong to your workspace." },
          { status: 400 }
        );
      }
    }

    let conversation: { id: string; assignedUserId: string | null } | null = null;
    try {
      conversation = await prisma.conversation.findFirst({
        where: { contactId: contact.id, organizationId: orgId, environment },
        select: { id: true, assignedUserId: true },
      });
    } catch (err) {
      if (isMissingTableOrColumnError(err)) {
        logInboxDiagnostic("warn", "conversation_assignment_column_missing", {
          organizationId: orgId,
          contactId: contact.id,
          environment,
          errorCode: extractPrismaErrorCode(err),
          reason: "Conversation assignment requested before assignedUserId migration",
        });
        return NextResponse.json(
          {
            success: false,
            error: "Conversation assignment requires a pending database update.",
          },
          { status: 503 }
        );
      }
      throw err;
    }

    const previousAssignee = conversation?.assignedUserId ?? null;

    if (conversation) {
      conversation = await prisma.conversation.update({
        where: { id: conversation.id },
        data: { assignedUserId },
        select: { id: true, assignedUserId: true },
      });
    } else {
      conversation = await prisma.conversation.create({
        data: {
          contactId: contact.id,
          organizationId: orgId,
          environment,
          status: "open",
          assignedUserId,
        },
        select: { id: true, assignedUserId: true },
      });
    }

    if (assignedUserId && assignedUserId !== previousAssignee) {
      await dispatchAutomationEvent({
        organizationId: orgId,
        environment,
        triggerType: "conversation_assigned",
        eventId: `assign:${conversation.id}:${assignedUserId}:${Date.now()}`,
        contactId: contact.id,
        conversationId: conversation.id,
        assignedUserId,
      }).catch((autoErr) => {
        logInboxDiagnostic("error", "conversation_assigned_automation_failed", {
          organizationId: orgId,
          contactId: contact.id,
          conversationId: conversation?.id,
          environment,
          errorCode: extractPrismaErrorCode(autoErr),
          reason: "Automation dispatch failed after conversation assignment",
        });
      });
    }

    return NextResponse.json({
      success: true,
      conversation: {
        ...conversation,
        assignedUserName: assigneeInfo?.name ?? null,
        assignedUserEmail: assigneeInfo?.email ?? null,
      },
      message: assignedUserId ? "Conversation assigned." : "Conversation unassigned.",
    });
  } catch (error: unknown) {
    return handleAuthError(error);
  }
}
