import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireActiveUserSession, handleAuthError } from "@/lib/admin-auth";
import { calculateCustomerWindow, validateEnvironment, WhatsAppEnvironment } from "@/lib/whatsapp";
import {
  parseContactTags,
  parseCustomFieldsJson,
  serializeContactTags,
  serializeCustomFieldsJson,
  VALID_CONTACT_STATUSES,
  VALID_LEAD_STATUSES,
} from "@/lib/crm";
import { dispatchAutomationEvent } from "@/lib/automation-engine";
import { isMissingTableOrColumnError } from "@/lib/db-errors";

export const dynamic = "force-dynamic";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const sessionUser = await requireActiveUserSession();
    const orgId = sessionUser.organizationId;
    const { id: contactId } = await context.params;

    const { searchParams } = new URL(req.url);
    const rawEnv = searchParams.get("environment") || "production";
    let environment: WhatsAppEnvironment = "production";
    try {
      environment = validateEnvironment(rawEnv);
    } catch {
      environment = "production";
    }

    // Load contact strictly verified by organizationId
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let contact: any = null;
    try {
      contact = await prisma.contact.findFirst({
        where: { id: contactId, organizationId: orgId },
        select: {
          id: true,
          name: true,
          phoneNumber: true,
          waId: true,
          email: true,
          company: true,
          photoUrl: true,
          source: true,
          assignedUserId: true,
          assignedUser: { select: { id: true, name: true, email: true } },
          tags: true,
          status: true,
          leadStatus: true,
          nextFollowUpAt: true,
          lastInteractionAt: true,
          customFields: true,
          environment: true,
          createdAt: true,
          updatedAt: true,
        },
      });
    } catch (err) {
      if (!isMissingTableOrColumnError(err)) throw err;
      contact = await prisma.contact.findFirst({
        where: { id: contactId, organizationId: orgId },
        select: {
          id: true,
          name: true,
          phoneNumber: true,
          waId: true,
          tags: true,
          status: true,
          environment: true,
          createdAt: true,
          updatedAt: true,
        },
      });
    }

    if (!contact) {
      return NextResponse.json(
        { success: false, error: "Contact not found in your workspace." },
        { status: 404 }
      );
    }

    const [
      notes,
      reminders,
      scheduledMessages,
      conversations,
      recentMessages,
      latestInbound,
      enrollments,
      availableAutomations,
      customFieldDefinitions,
      teamMembers,
    ] = await Promise.all([
      prisma.contactNote
        .findMany({
          where: { contactId, organizationId: orgId },
          orderBy: { createdAt: "desc" },
          take: 50,
        })
        .catch(() => []),
      prisma.reminder
        .findMany({
          where: { contactId, organizationId: orgId },
          include: {
            assignedUser: { select: { id: true, name: true, email: true } },
          },
          orderBy: { dueAt: "asc" },
          take: 50,
        })
        .catch(() => []),
      prisma.scheduledMessage
        .findMany({
          where: { contactId, organizationId: orgId },
          include: {
            assignedUser: { select: { id: true, name: true, email: true } },
          },
          orderBy: { scheduledAt: "asc" },
          take: 50,
        })
        .catch(() => []),
      prisma.conversation
        .findMany({
          where: { contactId, organizationId: orgId },
          select: {
            id: true,
            environment: true,
            status: true,
            assignedUserId: true,
            lastMessageAt: true,
          },
          orderBy: { lastMessageAt: "desc" },
        })
        .catch(() => []),
      prisma.message
        .findMany({
          where: { contactId, organizationId: orgId, environment },
          orderBy: { timestamp: "desc" },
          take: 25,
          select: {
            id: true,
            direction: true,
            content: true,
            type: true,
            status: true,
            errorMessage: true,
            timestamp: true,
          },
        })
        .catch(() => []),
      prisma.message
        .findFirst({
          where: { contactId, organizationId: orgId, direction: "inbound", environment },
          orderBy: { timestamp: "desc" },
          select: { timestamp: true },
        })
        .catch(() => null),
      prisma.automationEnrollment
        .findMany({
          where: { contactId, organizationId: orgId },
          include: {
            automation: { select: { id: true, name: true, triggerType: true, status: true } },
          },
          orderBy: { createdAt: "desc" },
        })
        .catch(() => []),
      prisma.automation
        .findMany({
          where: { organizationId: orgId },
          select: { id: true, name: true, triggerType: true, status: true },
          orderBy: { name: "asc" },
        })
        .catch(() => []),
      prisma.crmCustomFieldDefinition
        .findMany({
          where: { organizationId: orgId },
          orderBy: { label: "asc" },
        })
        .catch(() => []),
      prisma.user
        .findMany({
          where: { organizationId: orgId, status: "active" },
          select: { id: true, name: true, email: true, role: true },
          orderBy: { name: "asc" },
        })
        .catch(() => []),
    ]);

    const customerWindow = calculateCustomerWindow(latestInbound?.timestamp);
    const activeConv = conversations.find((cv: { environment: string }) => cv.environment === environment) || conversations[0] || null;

    return NextResponse.json({
      success: true,
      contact: {
        id: contact.id,
        name: contact.name,
        phone: contact.phoneNumber.startsWith("+") ? contact.phoneNumber : `+${contact.phoneNumber}`,
        rawPhone: contact.phoneNumber,
        email: contact.email ?? null,
        company: contact.company ?? null,
        photoUrl: contact.photoUrl ?? null,
        source: contact.source ?? "manual",
        assignedUserId: contact.assignedUserId ?? activeConv?.assignedUserId ?? null,
        assignedUser: contact.assignedUser ?? null,
        tags: parseContactTags(contact.tags),
        status: contact.status || "active",
        leadStatus: contact.leadStatus || "new",
        nextFollowUpAt: contact.nextFollowUpAt ?? null,
        lastInteractionAt: contact.lastInteractionAt ?? null,
        customFields: parseCustomFieldsJson(contact.customFields),
        environment: contact.environment,
        createdAt: contact.createdAt,
        updatedAt: contact.updatedAt,
      },
      customerWindow,
      conversation: activeConv,
      notes,
      reminders,
      scheduledMessages,
      recentMessages: recentMessages.reverse(),
      enrollments,
      availableAutomations,
      customFieldDefinitions,
      teamMembers,
    });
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
    const orgId = sessionUser.organizationId;
    const { id: contactId } = await context.params;

    // Verify ownership first
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let existing: any = null;
    try {
      existing = await prisma.contact.findFirst({
        where: { id: contactId, organizationId: orgId },
        select: {
          id: true,
          name: true,
          tags: true,
          status: true,
          leadStatus: true,
          environment: true,
          customFields: true,
        },
      });
    } catch (err) {
      if (!isMissingTableOrColumnError(err)) throw err;
      existing = await prisma.contact.findFirst({
        where: { id: contactId, organizationId: orgId },
        select: {
          id: true,
          name: true,
          tags: true,
          status: true,
          environment: true,
        },
      });
    }

    if (!existing) {
      return NextResponse.json(
        { success: false, error: "Contact not found in your workspace." },
        { status: 404 }
      );
    }

    const body = await req.json().catch(() => ({}));
    const updateData: Record<string, unknown> = { updatedAt: new Date() };

    if (typeof body.name === "string" && body.name.trim()) {
      updateData.name = body.name.trim().slice(0, 120);
    }
    if (body.email !== undefined) {
      const cleanEmail = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
      if (cleanEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
        return NextResponse.json({ success: false, error: "Invalid email format." }, { status: 400 });
      }
      updateData.email = cleanEmail || null;
    }
    if (body.company !== undefined) {
      updateData.company =
        typeof body.company === "string" && body.company.trim()
          ? body.company.trim().slice(0, 120)
          : null;
    }
    if (body.photoUrl !== undefined) {
      updateData.photoUrl =
        typeof body.photoUrl === "string" && body.photoUrl.trim()
          ? body.photoUrl.trim().slice(0, 500)
          : null;
    }
    if (body.source !== undefined) {
      updateData.source =
        typeof body.source === "string" && body.source.trim()
          ? body.source.trim().slice(0, 64)
          : "manual";
    }

    if (body.assignedUserId !== undefined) {
      if (body.assignedUserId === null || body.assignedUserId === "") {
        updateData.assignedUserId = null;
      } else if (typeof body.assignedUserId === "string") {
        const member = await prisma.user.findFirst({
          where: { id: body.assignedUserId.trim(), organizationId: orgId },
          select: { id: true },
        });
        if (!member) {
          return NextResponse.json(
            { success: false, error: "Assigned team member does not belong to your workspace." },
            { status: 400 }
          );
        }
        updateData.assignedUserId = member.id;
      }
    }

    if (typeof body.status === "string") {
      const s = body.status.trim().toLowerCase();
      if (!VALID_CONTACT_STATUSES.has(s)) {
        return NextResponse.json({ success: false, error: "Invalid customer status." }, { status: 400 });
      }
      updateData.status = s;
    }

    let leadStatusChangedTo: string | null = null;
    if (typeof body.leadStatus === "string") {
      const ls = body.leadStatus.trim().toLowerCase();
      if (!VALID_LEAD_STATUSES.has(ls)) {
        return NextResponse.json({ success: false, error: "Invalid lead status." }, { status: 400 });
      }
      if (ls !== (existing.leadStatus || "new")) {
        leadStatusChangedTo = ls;
      }
      updateData.leadStatus = ls;
    }

    const previousTags = parseContactTags(existing.tags);
    const newlyAddedTags: string[] = [];
    if (body.tags !== undefined) {
      const nextTagsArr = Array.isArray(body.tags)
        ? parseContactTags(body.tags.map(String).join(", "))
        : typeof body.tags === "string"
        ? parseContactTags(body.tags)
        : [];
      const prevSet = new Set(previousTags.map((t) => t.toLowerCase()));
      for (const t of nextTagsArr) {
        if (!prevSet.has(t.toLowerCase())) newlyAddedTags.push(t);
      }
      updateData.tags = serializeContactTags(nextTagsArr);
    }

    if (body.customFields && typeof body.customFields === "object" && !Array.isArray(body.customFields)) {
      const merged = {
        ...parseCustomFieldsJson(existing.customFields),
        ...Object.fromEntries(
          Object.entries(body.customFields as Record<string, unknown>).map(([k, v]) => [k, v ?? ""])
        ),
      };
      updateData.customFields = serializeCustomFieldsJson(merged);
    }

    if (body.nextFollowUpAt !== undefined) {
      updateData.nextFollowUpAt =
        body.nextFollowUpAt && !Number.isNaN(new Date(body.nextFollowUpAt).getTime())
          ? new Date(body.nextFollowUpAt)
          : null;
    }

    const updated = await prisma.contact.update({
      where: { id: contactId },
      data: updateData,
      select: {
        id: true,
        name: true,
        phoneNumber: true,
        email: true,
        company: true,
        photoUrl: true,
        source: true,
        assignedUserId: true,
        tags: true,
        status: true,
        leadStatus: true,
        nextFollowUpAt: true,
        lastInteractionAt: true,
        customFields: true,
        environment: true,
        updatedAt: true,
      },
    });

    // Keep open conversation assignee in sync if assignedUserId changed
    if (body.assignedUserId !== undefined) {
      await prisma.conversation
        .updateMany({
          where: { contactId, organizationId: orgId },
          data: { assignedUserId: (updateData.assignedUserId as string | null) ?? null },
        })
        .catch(() => {});
    }

    const env: WhatsAppEnvironment =
      updated.environment === "sandbox" ? "sandbox" : "production";

    for (const tag of newlyAddedTags) {
      await dispatchAutomationEvent({
        organizationId: orgId,
        environment: env,
        triggerType: "tag_added",
        eventId: `tag:${contactId}:${tag.toLowerCase()}:${Date.now()}`,
        contactId,
        addedTag: tag,
        loopDepth: 1,
      }).catch(() => {});
    }

    if (leadStatusChangedTo) {
      await dispatchAutomationEvent({
        organizationId: orgId,
        environment: env,
        triggerType: "lead_status_changed",
        eventId: `lead:${contactId}:${leadStatusChangedTo}:${Date.now()}`,
        contactId,
        leadStatus: leadStatusChangedTo,
        loopDepth: 1,
      }).catch(() => {});
    }

    return NextResponse.json({
      success: true,
      contact: {
        ...updated,
        phone: updated.phoneNumber.startsWith("+") ? updated.phoneNumber : `+${updated.phoneNumber}`,
        tags: parseContactTags(updated.tags),
        customFields: parseCustomFieldsJson(updated.customFields),
      },
    });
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
    const orgId = sessionUser.organizationId;
    const { id: contactId } = await context.params;

    const existing = await prisma.contact.findFirst({
      where: { id: contactId, organizationId: orgId },
      select: { id: true },
    });
    if (!existing) {
      return NextResponse.json(
        { success: false, error: "Contact not found in your workspace." },
        { status: 404 }
      );
    }

    await prisma.contact.delete({ where: { id: contactId } });
    return NextResponse.json({ success: true, deletedId: contactId });
  } catch (error: unknown) {
    return handleAuthError(error);
  }
}
