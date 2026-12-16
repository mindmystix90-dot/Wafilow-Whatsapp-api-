import crypto from "crypto";
import { prisma } from "@/lib/prisma";
import {
  calculateCustomerWindow,
  sendWhatsAppMessage,
  validateEnvironment,
  WhatsAppEnvironment,
} from "@/lib/whatsapp";
import { isValidTimeZone, localDateTimeToUtc } from "@/lib/crm";
import { createMessageSchemaSafe, upsertConversationTimestampSchemaSafe } from "@/lib/inbox-service";
import { isMissingTableOrColumnError } from "@/lib/db-errors";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type DbClient = any;

export interface ScheduledMessagesDeps {
  db?: DbClient;
  now?: () => Date;
  sendWhatsApp?: typeof sendWhatsAppMessage;
}

export async function scheduleWhatsAppFollowUp(
  params: {
    organizationId: string;
    createdByUserId: string;
    environment?: string;
    contactId: string;
    conversationId?: string | null;
    assignedUserId?: string | null;
    messageType: "text" | "template";
    content?: string;
    templateName?: string;
    templateLanguage?: string;
    templateComponents?: unknown[];
    scheduledDate: string;
    scheduledTime: string;
    timezone?: string;
  },
  deps: ScheduledMessagesDeps = {}
) {
  const db = deps.db || prisma;
  const nowFn = deps.now || (() => new Date());
  const now = nowFn();
  const environment: WhatsAppEnvironment = validateEnvironment(params.environment || "production");

  const timezone = (params.timezone || "UTC").trim();
  if (!isValidTimeZone(timezone)) {
    throw new Error(`Invalid timezone "${timezone}".`);
  }

  const scheduledAt = localDateTimeToUtc(params.scheduledDate, params.scheduledTime, timezone);
  if (scheduledAt.getTime() < now.getTime() - 60_000) {
    throw new Error("Scheduled follow-up time must be in the future.");
  }

  // Verify contact belongs to the SAME organization
  const contact = await db.contact.findFirst({
    where: { id: params.contactId, organizationId: params.organizationId },
    select: { id: true, name: true, phoneNumber: true, status: true },
  });
  if (!contact) {
    throw new Error("Contact not found in your workspace.");
  }

  const contactStatus = (contact.status || "active").toLowerCase();
  if (contactStatus === "opted_out" || contactStatus === "blocked") {
    throw new Error(`Contact is marked as ${contactStatus}. Cannot schedule WhatsApp follow-up.`);
  }

  let messageType: "text" | "template" = params.messageType === "template" ? "template" : "text";
  let content = (params.content || "").trim();
  let templateName: string | null = null;
  const templateLanguage = (params.templateLanguage || "en_US").trim().slice(0, 24) || "en_US";

  if (messageType === "template") {
    templateName = (params.templateName || "").trim();
    if (!templateName) {
      throw new Error("Approved template name is required for scheduled template messages.");
    }
    // Check DB template registry if table has records for this org
    const orgTemplate = await db.template
      ?.findFirst({
        where: {
          organizationId: params.organizationId,
          name: templateName,
        },
        select: { id: true, status: true, body: true },
      })
      .catch(() => null);

    if (orgTemplate && orgTemplate.status !== "APPROVED") {
      throw new Error(`Template "${templateName}" is ${orgTemplate.status} and cannot be scheduled until APPROVED.`);
    }
    if (!orgTemplate && templateName !== "hello_world") {
      // Check if org has custom templates configured; if so require an APPROVED match
      const anyOrgTemplates = await db.template
        ?.count({ where: { organizationId: params.organizationId } })
        .catch(() => 0);
      if (anyOrgTemplates > 0) {
        throw new Error(`Template "${templateName}" was not found among your approved workspace templates.`);
      }
    }
    if (!content) {
      content = orgTemplate?.body || `Template: ${templateName}`;
    }
  } else {
    messageType = "text";
    if (!content) {
      throw new Error("Follow-up message text cannot be empty.");
    }
    // Check whether the 24-hour window will still be open at scheduledAt
    const lastInbound = await db.message
      .findFirst({
        where: {
          contactId: contact.id,
          organizationId: params.organizationId,
          direction: "inbound",
          environment,
        },
        orderBy: { timestamp: "desc" },
        select: { timestamp: true },
      })
      .catch(() => null);

    const windowAtScheduledTime = calculateCustomerWindow(lastInbound?.timestamp, scheduledAt);
    if (!windowAtScheduledTime.isOpen) {
      throw new Error(
        "The 24-hour customer service window will be closed at the scheduled time. Select an approved WhatsApp Template instead of free-form text."
      );
    }
  }

  let verifiedAssignedUserId: string | null = params.createdByUserId;
  if (params.assignedUserId === null || params.assignedUserId === "") {
    verifiedAssignedUserId = null;
  } else if (params.assignedUserId) {
    const member = await db.user.findFirst({
      where: { id: params.assignedUserId, organizationId: params.organizationId },
      select: { id: true },
    });
    if (!member) {
      throw new Error("Assigned team member does not belong to your workspace.");
    }
    verifiedAssignedUserId = member.id;
  }

  const created = await db.scheduledMessage.create({
    data: {
      organizationId: params.organizationId,
      environment,
      contactId: contact.id,
      conversationId: params.conversationId || null,
      createdByUserId: params.createdByUserId,
      assignedUserId: verifiedAssignedUserId,
      messageType,
      content: content.slice(0, 4096),
      templateName,
      templateLanguage,
      templateComponents: params.templateComponents ? JSON.stringify(params.templateComponents) : null,
      timezone,
      scheduledAt,
      status: "scheduled",
      idempotencyKey: `sched:${params.organizationId}:${crypto.randomUUID()}`,
    },
    include: {
      contact: { select: { id: true, name: true, phoneNumber: true } },
    },
  });

  await db.contact
    .update({
      where: { id: contact.id },
      data: { nextFollowUpAt: scheduledAt, updatedAt: now },
      select: { id: true },
    })
    .catch(() => {});

  return created;
}

/**
 * Cron-safe worker: sends due ScheduledMessage rows via WhatsApp Cloud API with atomic single-execution locks,
 * opt-out & 24h window verification at execution time, and Inbox history persistence.
 */
export async function processDueScheduledMessages(
  deps: ScheduledMessagesDeps = {}
): Promise<{
  scanned: number;
  claimed: number;
  sent: number;
  failed: number;
  skipped: number;
}> {
  const db = deps.db || prisma;
  const nowFn = deps.now || (() => new Date());
  const sendWA = deps.sendWhatsApp || sendWhatsAppMessage;
  const now = nowFn();
  const staleLockCutoff = new Date(now.getTime() - 5 * 60 * 1000);

  let dueRows: Array<Record<string, unknown>> = [];
  try {
    dueRows = await db.scheduledMessage.findMany({
      where: {
        status: "scheduled",
        scheduledAt: { lte: now },
        OR: [{ processingLockAt: null }, { processingLockAt: { lt: staleLockCutoff } }],
      },
      orderBy: { scheduledAt: "asc" },
      take: 50,
    });
  } catch (err) {
    if (isMissingTableOrColumnError(err)) {
      return { scanned: 0, claimed: 0, sent: 0, failed: 0, skipped: 0 };
    }
    throw err;
  }

  let claimed = 0;
  let sent = 0;
  let failed = 0;
  let skipped = 0;

  for (const row of dueRows) {
    // Atomic claim: moves from "scheduled" -> "queued" exactly once across concurrent workers
    const lock = await db.scheduledMessage.updateMany({
      where: {
        id: row.id,
        status: "scheduled",
      },
      data: {
        status: "queued",
        processingLockAt: now,
        attemptCount: Number(row.attemptCount ?? 0) + 1,
        lastAttemptAt: now,
      },
    });

    if (!lock || lock.count === 0) {
      skipped += 1;
      continue;
    }

    claimed += 1;
    const orgId = String(row.organizationId);
    const environment: WhatsAppEnvironment = row.environment === "sandbox" ? "sandbox" : "production";

    const contact = await db.contact.findFirst({
      where: { id: String(row.contactId), organizationId: orgId },
      select: { id: true, name: true, phoneNumber: true, status: true, environment: true },
    });

    if (!contact) {
      failed += 1;
      await db.scheduledMessage.update({
        where: { id: row.id },
        data: {
          status: "failed",
          errorMessage: "Contact no longer exists in this workspace.",
          processingLockAt: null,
        },
      });
      continue;
    }

    const contactStatus = (contact.status || "active").toLowerCase();
    if (contactStatus === "opted_out" || contactStatus === "blocked") {
      failed += 1;
      await db.scheduledMessage.update({
        where: { id: row.id },
        data: {
          status: "failed",
          errorMessage: `Follow-up cancelled/blocked because contact status is ${contactStatus}.`,
          processingLockAt: null,
        },
      });
      continue;
    }

    const messageType = row.messageType === "template" ? "template" : "text";
    if (messageType === "text") {
      const lastInbound = await db.message
        .findFirst({
          where: {
            contactId: contact.id,
            organizationId: orgId,
            direction: "inbound",
            environment,
          },
          orderBy: { timestamp: "desc" },
          select: { timestamp: true },
        })
        .catch(() => null);

      if (!calculateCustomerWindow(lastInbound?.timestamp, now).isOpen) {
        failed += 1;
        await db.scheduledMessage.update({
          where: { id: row.id },
          data: {
            status: "failed",
            errorMessage:
              "24-hour customer service window closed before scheduled delivery time. Re-schedule with an approved WhatsApp Template.",
            processingLockAt: null,
          },
        });
        continue;
      }
    } else if (row.templateName && row.templateName !== "hello_world") {
      const tmpl = await db.template
        ?.findFirst({
          where: { organizationId: orgId, name: String(row.templateName) },
          select: { status: true },
        })
        .catch(() => null);
      if (tmpl && tmpl.status !== "APPROVED") {
        failed += 1;
        await db.scheduledMessage.update({
          where: { id: row.id },
          data: {
            status: "failed",
            errorMessage: `Template "${row.templateName}" is no longer APPROVED (${tmpl.status}).`,
            processingLockAt: null,
          },
        });
        continue;
      }
    }

    let components: unknown[] | undefined;
    if (typeof row.templateComponents === "string" && row.templateComponents.trim()) {
      try {
        const parsed = JSON.parse(row.templateComponents);
        if (Array.isArray(parsed)) components = parsed;
      } catch {
        components = undefined;
      }
    }

    const sendRes = await sendWA({
      to: contact.phoneNumber,
      type: messageType,
      text: messageType === "text" ? String(row.content) : undefined,
      template:
        messageType === "template"
          ? {
              name: String(row.templateName || "hello_world"),
              language: { code: String(row.templateLanguage || "en_US") },
              ...(components ? { components } : {}),
            }
          : undefined,
      organizationId: orgId,
      environment,
    });

    if (!sendRes.success || !sendRes.messageId) {
      failed += 1;
      await db.scheduledMessage.update({
        where: { id: row.id },
        data: {
          status: "failed",
          errorMessage: sendRes.error || "WhatsApp Cloud API did not confirm delivery.",
          processingLockAt: null,
        },
      });
      continue;
    }

    const savedMsg = await createMessageSchemaSafe(
      {
        contactId: contact.id,
        organizationId: orgId,
        environment,
        wamId: sendRes.messageId,
        direction: "outbound",
        content: String(row.content),
        type: messageType,
        status: "sent",
        timestamp: now,
      },
      db
    );

    await upsertConversationTimestampSchemaSafe(
      {
        contactId: contact.id,
        organizationId: orgId,
        environment,
        messageTimestamp: now,
      },
      db
    ).catch(() => {});

    await db.contact
      .update({
        where: { id: contact.id },
        data: { lastInteractionAt: now, updatedAt: now },
        select: { id: true },
      })
      .catch(() => {});

    await db.scheduledMessage.update({
      where: { id: row.id },
      data: {
        status: "sent",
        messageId: savedMsg.id,
        wamId: sendRes.messageId,
        sentAt: now,
        errorMessage: null,
        processingLockAt: null,
      },
    });

    sent += 1;
  }

  return {
    scanned: dueRows.length,
    claimed,
    sent,
    failed,
    skipped,
  };
}
