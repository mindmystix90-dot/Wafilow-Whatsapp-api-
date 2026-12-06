import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { validateEnvironment, WhatsAppEnvironment, calculateCustomerWindow } from "@/lib/whatsapp";
import { requireActiveUserSession, handleAuthError } from "@/lib/admin-auth";
import { dispatchAutomationEvent } from "@/lib/automation-engine";
import { isMissingTableOrColumnError } from "@/lib/db-errors";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const sessionUser = await requireActiveUserSession();
    const orgId = sessionUser.organizationId;

    const { searchParams } = new URL(req.url);
    const rawEnv = searchParams.get("environment") || "production";
    const assignedToFilter = (searchParams.get("assignedTo") || "all").trim();

    let environment: WhatsAppEnvironment = "production";
    try {
      environment = validateEnvironment(rawEnv);
    } catch {
      environment = "production";
    }

    // Fetch contacts strictly for this customer's organization and environment
    const contacts = await prisma.contact.findMany({
      where: {
        organizationId: orgId,
        environment,
      },
      include: {
        messages: {
          // Select only inbox preview fields. The production DB may be one
          // additive migration behind and not yet have the optional media columns.
          // Selecting the whole Message model makes Prisma request every column
          // (including mediaAssetId) and breaks the entire inbox with P2022.
          where: { environment },
          orderBy: { timestamp: "desc" },
          take: 1,
          select: {
            id: true,
            content: true,
            timestamp: true,
            status: true,
            direction: true,
          },
        },
        _count: {
          select: {
            messages: {
              where: {
                direction: "inbound",
                environment,
                status: { not: "read" },
              },
            },
          },
        },
      },
      orderBy: { updatedAt: "desc" },
    });

    const contactIds = contacts.map((c) => c.id);

    // Load Conversation records for assigned agent lookup (safe fallback if column not migrated yet)
    const assignmentMap = new Map<
      string,
      {
        conversationId: string;
        assignedUserId: string | null;
        assignedUserName: string | null;
        assignedUserEmail: string | null;
      }
    >();

    if (contactIds.length > 0) {
      try {
        const convRows = await prisma.conversation.findMany({
          where: {
            contactId: { in: contactIds },
            organizationId: orgId,
            environment,
          },
          select: {
            id: true,
            contactId: true,
            assignedUserId: true,
          },
        });

        const assigneeIds = Array.from(
          new Set(convRows.map((r) => r.assignedUserId).filter((id): id is string => Boolean(id)))
        );

        const assigneeLookup = new Map<string, { name: string | null; email: string | null }>();
        if (assigneeIds.length > 0) {
          const users = await prisma.user.findMany({
            where: { id: { in: assigneeIds }, organizationId: orgId },
            select: { id: true, name: true, email: true },
          });
          for (const u of users) {
            assigneeLookup.set(u.id, { name: u.name, email: u.email });
          }
        }

        for (const row of convRows) {
          const assignee = row.assignedUserId ? assigneeLookup.get(row.assignedUserId) : null;
          assignmentMap.set(row.contactId, {
            conversationId: row.id,
            assignedUserId: row.assignedUserId ?? null,
            assignedUserName: assignee?.name ?? null,
            assignedUserEmail: assignee?.email ?? null,
          });
        }
      } catch (convErr) {
        if (!isMissingTableOrColumnError(convErr)) {
          console.warn("[Conversations] Assignment lookup warning:", convErr);
        }
      }
    }

    // Compute 24-hour customer service window strictly from latest INBOUND messages
    let inboundMap = new Map<string, Date>();
    if (contactIds.length > 0) {
      try {
        const latestInbounds = await prisma.message.findMany({
          where: {
            contactId: { in: contactIds },
            direction: "inbound",
            environment,
          },
          orderBy: { timestamp: "desc" },
          distinct: ["contactId"],
          select: {
            contactId: true,
            timestamp: true,
          },
        });
        inboundMap = new Map(latestInbounds.map((m) => [m.contactId, m.timestamp]));
      } catch (inboundErr) {
        console.warn("[Conversations] Notice querying latest inbounds (falling back):", inboundErr);
      }
    }

    let conversations = contacts.map((c) => {
      const latestMsg = c.messages[0];
      const tagsArray = c.tags
        ? c.tags.split(",").map((t) => t.trim()).filter(Boolean)
        : [environment === "sandbox" ? "Sandbox Test" : "WhatsApp"];

      let formattedTime = "";
      if (latestMsg?.timestamp) {
        const d = new Date(latestMsg.timestamp);
        const now = new Date();
        if (d.toDateString() === now.toDateString()) {
          formattedTime = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
        } else {
          formattedTime = d.toLocaleDateString([], { month: "short", day: "numeric" });
        }
      }

      const lastInboundTimestamp = inboundMap.get(c.id) || null;
      const windowStatus = calculateCustomerWindow(lastInboundTimestamp);
      const assignment = assignmentMap.get(c.id);

      return {
        id: c.id,
        conversationId: assignment?.conversationId ?? null,
        name: c.name || `+${c.phoneNumber}`,
        phone: c.phoneNumber.startsWith("+") ? c.phoneNumber : `+${c.phoneNumber}`,
        rawPhone: c.phoneNumber,
        lastMessage: latestMsg?.content || (environment === "sandbox" ? "Sandbox contact created" : "No messages yet"),
        lastMessageStatus: latestMsg?.status || "delivered",
        lastMessageDirection: latestMsg?.direction || "inbound",
        time: formattedTime,
        unread: c._count?.messages || 0,
        tags: tagsArray,
        environment: c.environment,
        updatedAt: c.updatedAt,
        lastInboundAt: lastInboundTimestamp ? lastInboundTimestamp.toISOString() : null,
        isWindowOpen: windowStatus.isOpen,
        windowExpiresAt: windowStatus.expiresAt ? windowStatus.expiresAt.toISOString() : null,
        remainingHours: windowStatus.remainingHours,
        remainingMinutes: windowStatus.remainingMinutes,
        assignedUserId: assignment?.assignedUserId ?? null,
        assignedUserName: assignment?.assignedUserName ?? null,
        assignedUserEmail: assignment?.assignedUserEmail ?? null,
      };
    });

    if (assignedToFilter === "unassigned") {
      conversations = conversations.filter((c) => !c.assignedUserId);
    } else if (assignedToFilter === "me") {
      conversations = conversations.filter((c) => c.assignedUserId === sessionUser.userId);
    } else if (assignedToFilter && assignedToFilter !== "all") {
      conversations = conversations.filter((c) => c.assignedUserId === assignedToFilter);
    }

    return NextResponse.json({
      success: true,
      environment,
      conversations,
    });
  } catch (error: unknown) {
    return handleAuthError(error);
  }
}

/**
 * PATCH /api/whatsapp/conversations
 * Assigns a conversation to a workspace team member (or unassigns when assignedUserId is null)
 * and dispatches the tenant-scoped `conversation_assigned` automation trigger.
 */
export async function PATCH(req: NextRequest) {
  try {
    const sessionUser = await requireActiveUserSession();
    const orgId = sessionUser.organizationId;

    const body = await req.json().catch(() => ({}));
    const contactId = typeof body.contactId === "string" ? body.contactId.trim() : "";
    const assignedUserId =
      body.assignedUserId === null || body.assignedUserId === ""
        ? null
        : typeof body.assignedUserId === "string"
        ? body.assignedUserId.trim()
        : undefined;

    let environment: WhatsAppEnvironment = "production";
    try {
      environment = validateEnvironment(body.environment || "production");
    } catch {
      environment = "production";
    }

    if (!contactId || assignedUserId === undefined) {
      return NextResponse.json(
        { success: false, error: "contactId and assignedUserId (string or null) are required." },
        { status: 400 }
      );
    }

    const contact = await prisma.contact.findFirst({
      where: { id: contactId, organizationId: orgId },
      select: { id: true },
    });
    if (!contact) {
      return NextResponse.json(
        { success: false, error: "Contact not found in your workspace." },
        { status: 404 }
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

    let conversation = await prisma.conversation
      .findFirst({
        where: { contactId: contact.id, organizationId: orgId, environment },
        select: { id: true, assignedUserId: true },
      })
      .catch((err) => {
        if (isMissingTableOrColumnError(err)) return null;
        throw err;
      });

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
        console.error("[Conversations PATCH] conversation_assigned automation error:", autoErr);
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
