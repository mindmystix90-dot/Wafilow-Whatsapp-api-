import crypto from "crypto";
import { prisma } from "@/lib/prisma";
import {
  calculateCustomerWindow,
  normalizePhoneNumber,
  sendWhatsAppMessage,
  validateEnvironment,
  WhatsAppEnvironment,
} from "@/lib/whatsapp";
import {
  computeSnoozeUntil,
  isValidTimeZone,
  localDateTimeToUtc,
  normalizeDeliveryMethods,
  ReminderDeliveryMethod,
  ReminderType,
  VALID_REMINDER_TYPES,
  formatUtcInTimezone,
} from "@/lib/crm";
import { dispatchAutomationEvent } from "@/lib/automation-engine";
import { isMissingTableOrColumnError } from "@/lib/db-errors";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type DbClient = any;

export interface ReminderEmailSenderResult {
  success: boolean;
  externalId?: string;
  error?: string;
  notConfigured?: boolean;
}

export interface ReminderEngineDeps {
  db?: DbClient;
  now?: () => Date;
  sendWhatsApp?: typeof sendWhatsAppMessage;
  sendEmail?: (params: {
    to: string;
    subject: string;
    text: string;
  }) => Promise<ReminderEmailSenderResult>;
  dispatchAutomation?: typeof dispatchAutomationEvent;
}

/**
 * Dispatches a real email notification ONLY if a real email provider (Resend) is configured.
 * Never fabricates success when email delivery is unconfigured.
 */
export async function sendConfiguredEmailNotification(params: {
  to: string;
  subject: string;
  text: string;
}): Promise<ReminderEmailSenderResult> {
  const apiKey = (process.env.RESEND_API_KEY || "").trim();
  const from = (process.env.EMAIL_FROM || process.env.RESEND_FROM_EMAIL || "").trim();
  if (!apiKey || !from) {
    return {
      success: false,
      notConfigured: true,
      error: "Email delivery is not configured on this server (RESEND_API_KEY and EMAIL_FROM required).",
    };
  }

  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from,
        to: [params.to],
        subject: params.subject,
        text: params.text,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return {
        success: false,
        error: data?.message || `Email provider returned HTTP ${res.status}.`,
      };
    }
    return {
      success: true,
      externalId: data?.id ? String(data.id) : undefined,
    };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : "Network error sending email notification.",
    };
  }
}

export async function createReminder(
  params: {
    organizationId: string;
    createdByUserId: string;
    environment?: string;
    contactId?: string | null;
    conversationId?: string | null;
    assignedUserId?: string | null;
    title: string;
    phoneNumber?: string | null;
    description?: string | null;
    scheduledDate: string;
    scheduledTime: string;
    timezone?: string;
    reminderType?: string;
    deliveryMethod?: unknown;
    payload?: Record<string, unknown>;
  },
  deps: ReminderEngineDeps = {}
) {
  const db = deps.db || prisma;
  const environment: WhatsAppEnvironment = validateEnvironment(params.environment || "production");

  const title = (params.title || "").trim().slice(0, 160);
  if (!title) {
    throw new Error("Reminder title is required.");
  }

  const timezone = (params.timezone || "UTC").trim();
  if (!isValidTimeZone(timezone)) {
    throw new Error(`Invalid timezone "${timezone}". Provide a valid IANA timezone like Asia/Kolkata or UTC.`);
  }

  const dueAt = localDateTimeToUtc(params.scheduledDate, params.scheduledTime, timezone);
  const reminderType: ReminderType = VALID_REMINDER_TYPES.has(params.reminderType || "")
    ? (params.reminderType as ReminderType)
    : "follow_up_lead";

  const methods = normalizeDeliveryMethods(params.deliveryMethod);

  // Verify contact belongs to the SAME organization if supplied
  let contactPhone: string | null = null;
  let verifiedContactId: string | null = null;
  if (params.contactId) {
    const contact = await db.contact.findFirst({
      where: { id: params.contactId, organizationId: params.organizationId },
      select: { id: true, phoneNumber: true },
    });
    if (!contact) {
      throw new Error("Selected contact was not found in your workspace.");
    }
    verifiedContactId = contact.id;
    contactPhone = contact.phoneNumber;
  } else if (params.phoneNumber?.trim()) {
    const norm = normalizePhoneNumber(params.phoneNumber);
    if (!norm.valid) {
      throw new Error(norm.error || "Invalid contact phone number.");
    }
    contactPhone = norm.digits;
  }

  // Verify assigned user belongs to the SAME organization if supplied
  let verifiedAssignedUserId: string | null = params.createdByUserId;
  if (params.assignedUserId === null || params.assignedUserId === "") {
    verifiedAssignedUserId = null;
  } else if (params.assignedUserId) {
    const assignee = await db.user.findFirst({
      where: { id: params.assignedUserId, organizationId: params.organizationId },
      select: { id: true },
    });
    if (!assignee) {
      throw new Error("Selected assignee does not belong to your workspace.");
    }
    verifiedAssignedUserId = assignee.id;
  }

  // Verify conversation belongs to SAME organization if supplied
  let verifiedConversationId: string | null = null;
  if (params.conversationId) {
    const conv = await db.conversation.findFirst({
      where: { id: params.conversationId, organizationId: params.organizationId },
      select: { id: true },
    });
    if (!conv) {
      throw new Error("Conversation not found in your workspace.");
    }
    verifiedConversationId = conv.id;
  }

  const deliveryMethodStr = methods.join(",");
  const idempotencyKey = `rem:${params.organizationId}:${crypto.randomUUID()}`;

  const created = await db.reminder.create({
    data: {
      organizationId: params.organizationId,
      environment,
      contactId: verifiedContactId,
      conversationId: verifiedConversationId,
      assignedUserId: verifiedAssignedUserId,
      createdByUserId: params.createdByUserId,
      title,
      phoneNumber: contactPhone,
      description: params.description?.trim().slice(0, 1000) || null,
      scheduledDate: params.scheduledDate.trim(),
      scheduledTime: params.scheduledTime.trim(),
      timezone,
      dueAt,
      reminderType,
      deliveryMethod: deliveryMethodStr,
      payloadJson: JSON.stringify(params.payload || {}),
      status: "pending",
      idempotencyKey,
    },
    include: {
      contact: { select: { id: true, name: true, phoneNumber: true, leadStatus: true, status: true } },
      assignedUser: { select: { id: true, name: true, email: true } },
    },
  });

  if (verifiedContactId) {
    await db.contact
      .update({
        where: { id: verifiedContactId },
        data: { nextFollowUpAt: dueAt, updatedAt: new Date() },
        select: { id: true },
      })
      .catch(() => {});
  }

  return created;
}

export async function updateReminderAction(
  params: {
    organizationId: string;
    reminderId: string;
    action: "complete" | "snooze" | "reschedule" | "assign" | "cancel" | "reopen";
    snoozePreset?: "15m" | "1h" | "3h" | "tomorrow" | "next_week" | number;
    scheduledDate?: string;
    scheduledTime?: string;
    timezone?: string;
    assignedUserId?: string | null;
  },
  deps: ReminderEngineDeps = {}
) {
  const db = deps.db || prisma;
  const nowFn = deps.now || (() => new Date());
  const now = nowFn();

  const existing = await db.reminder.findFirst({
    where: { id: params.reminderId, organizationId: params.organizationId },
  });
  if (!existing) {
    return { ok: false as const, status: 404, error: "Reminder not found in your workspace." };
  }

  if (params.action === "complete") {
    const updated = await db.reminder.update({
      where: { id: existing.id },
      data: {
        status: "completed",
        completedAt: now,
        processingLockAt: null,
      },
    });
    return { ok: true as const, reminder: updated };
  }

  if (params.action === "cancel") {
    const updated = await db.reminder.update({
      where: { id: existing.id },
      data: {
        status: "cancelled",
        cancelledAt: now,
        processingLockAt: null,
      },
    });
    return { ok: true as const, reminder: updated };
  }

  if (params.action === "reopen") {
    const updated = await db.reminder.update({
      where: { id: existing.id },
      data: {
        status: "pending",
        completedAt: null,
        cancelledAt: null,
        deliveredAt: null,
        attemptCount: 0,
        nextRetryAt: null,
        lastError: null,
        processingLockAt: null,
      },
    });
    return { ok: true as const, reminder: updated };
  }

  if (params.action === "snooze") {
    const snoozedUntil = computeSnoozeUntil(params.snoozePreset || "1h", now);
    const formatted = formatUtcInTimezone(snoozedUntil, existing.timezone || "UTC");
    const updated = await db.reminder.update({
      where: { id: existing.id },
      data: {
        status: "snoozed",
        snoozedUntil,
        dueAt: snoozedUntil,
        scheduledDate: formatted.scheduledDate,
        scheduledTime: formatted.scheduledTime,
        deliveredAt: null,
        nextRetryAt: null,
        processingLockAt: null,
      },
    });
    if (existing.contactId) {
      await db.contact
        .update({
          where: { id: existing.contactId },
          data: { nextFollowUpAt: snoozedUntil },
          select: { id: true },
        })
        .catch(() => {});
    }
    return { ok: true as const, reminder: updated };
  }

  if (params.action === "reschedule") {
    const tz = (params.timezone || existing.timezone || "UTC").trim();
    if (!params.scheduledDate || !params.scheduledTime) {
      return { ok: false as const, status: 400, error: "scheduledDate and scheduledTime are required." };
    }
    const dueAt = localDateTimeToUtc(params.scheduledDate, params.scheduledTime, tz);
    const updated = await db.reminder.update({
      where: { id: existing.id },
      data: {
        status: "pending",
        scheduledDate: params.scheduledDate.trim(),
        scheduledTime: params.scheduledTime.trim(),
        timezone: tz,
        dueAt,
        snoozedUntil: null,
        deliveredAt: null,
        nextRetryAt: null,
        attemptCount: 0,
        lastError: null,
        processingLockAt: null,
      },
    });
    if (existing.contactId) {
      await db.contact
        .update({
          where: { id: existing.contactId },
          data: { nextFollowUpAt: dueAt },
          select: { id: true },
        })
        .catch(() => {});
    }
    return { ok: true as const, reminder: updated };
  }

  if (params.action === "assign") {
    let nextAssignee: string | null = null;
    if (params.assignedUserId) {
      const member = await db.user.findFirst({
        where: { id: params.assignedUserId, organizationId: params.organizationId },
        select: { id: true },
      });
      if (!member) {
        return { ok: false as const, status: 400, error: "Assignee does not belong to your workspace." };
      }
      nextAssignee = member.id;
    }
    const updated = await db.reminder.update({
      where: { id: existing.id },
      data: { assignedUserId: nextAssignee },
    });
    return { ok: true as const, reminder: updated };
  }

  return { ok: false as const, status: 400, error: "Unsupported reminder action." };
}

/**
 * Cron-safe worker: processes due reminders with atomic lock claiming, multi-channel dispatch
 * (in_app, email, whatsapp), retry backoff on transient errors, and truthful delivery logging.
 */
export async function processDueReminders(
  deps: ReminderEngineDeps = {}
): Promise<{
  scanned: number;
  claimed: number;
  delivered: number;
  failed: number;
  skipped: number;
}> {
  const db = deps.db || prisma;
  const nowFn = deps.now || (() => new Date());
  const sendWA = deps.sendWhatsApp || sendWhatsAppMessage;
  const sendEmail = deps.sendEmail || sendConfiguredEmailNotification;
  const dispatchAuto = deps.dispatchAutomation || dispatchAutomationEvent;

  const now = nowFn();
  const staleLockCutoff = new Date(now.getTime() - 5 * 60 * 1000);

  let candidates: Array<Record<string, unknown>> = [];
  try {
    candidates = await db.reminder.findMany({
      where: {
        status: { in: ["pending", "snoozed", "due"] },
        deliveredAt: null,
        dueAt: { lte: now },
        OR: [{ nextRetryAt: null }, { nextRetryAt: { lte: now } }],
        AND: [{ OR: [{ processingLockAt: null }, { processingLockAt: { lt: staleLockCutoff } }] }],
      },
      orderBy: { dueAt: "asc" },
      take: 50,
    });
  } catch (err) {
    if (isMissingTableOrColumnError(err)) {
      return { scanned: 0, claimed: 0, delivered: 0, failed: 0, skipped: 0 };
    }
    throw err;
  }

  let claimed = 0;
  let delivered = 0;
  let failed = 0;
  let skipped = 0;

  for (const rem of candidates) {
    const attemptCount = Number(rem.attemptCount ?? 0);
    const maxAttempts = Number(rem.maxAttempts ?? 3);
    if (attemptCount >= maxAttempts) {
      skipped += 1;
      continue;
    }

    // Atomic optimistic claim so concurrent cron runs cannot double-deliver the same reminder
    const lockResult = await db.reminder.updateMany({
      where: {
        id: rem.id,
        deliveredAt: null,
        status: { in: ["pending", "snoozed", "due"] },
        OR: [{ processingLockAt: null }, { processingLockAt: { lt: staleLockCutoff } }],
      },
      data: {
        processingLockAt: now,
        status: "due",
        attemptCount: attemptCount + 1,
        lastAttemptAt: now,
      },
    });

    if (!lockResult || lockResult.count === 0) {
      skipped += 1;
      continue;
    }

    claimed += 1;
    const nextAttemptNumber = attemptCount + 1;
    const methods: ReminderDeliveryMethod[] = normalizeDeliveryMethods(rem.deliveryMethod);

    const contact = rem.contactId
      ? await db.contact
          .findFirst({
            where: { id: rem.contactId, organizationId: rem.organizationId },
            select: { id: true, name: true, phoneNumber: true, status: true, email: true },
          })
          .catch(() => null)
      : null;

    const assignedUser = rem.assignedUserId
      ? await db.user
          .findFirst({
            where: { id: rem.assignedUserId, organizationId: rem.organizationId },
            select: { id: true, name: true, email: true },
          })
          .catch(() => null)
      : null;

    const channelErrors: string[] = [];
    let anyChannelSucceeded = false;

    for (const channel of methods) {
      if (channel === "in_app") {
        try {
          await db.notification.create({
            data: {
              organizationId: rem.organizationId,
              userId: rem.assignedUserId ?? null,
              contactId: rem.contactId ?? null,
              reminderId: rem.id,
              type: "reminder_due",
              title: String(rem.title || "Follow-up reminder due"),
              message:
                (rem.description as string | null) ||
                `Reminder due for ${contact?.name || rem.phoneNumber || "CRM contact"}.`,
              linkUrl: rem.contactId
                ? `/inbox?contactId=${encodeURIComponent(String(rem.contactId))}`
                : `/reminders?highlight=${encodeURIComponent(String(rem.id))}`,
            },
            select: { id: true },
          });
          await db.reminderDeliveryAttempt.create({
            data: {
              reminderId: rem.id,
              organizationId: rem.organizationId,
              channel: "in_app",
              attemptNumber: nextAttemptNumber,
              status: "succeeded",
            },
          });
          anyChannelSucceeded = true;
        } catch (err) {
          const msg = err instanceof Error ? err.message : "Failed creating in-app notification";
          channelErrors.push(`in_app: ${msg}`);
          await db.reminderDeliveryAttempt
            .create({
              data: {
                reminderId: rem.id,
                organizationId: rem.organizationId,
                channel: "in_app",
                attemptNumber: nextAttemptNumber,
                status: "failed",
                errorMessage: msg,
              },
            })
            .catch(() => {});
        }
      } else if (channel === "email") {
        const targetEmail = assignedUser?.email || null;
        if (!targetEmail) {
          const msg = "No assigned user email found for reminder email notification.";
          channelErrors.push(`email: ${msg}`);
          await db.reminderDeliveryAttempt
            .create({
              data: {
                reminderId: rem.id,
                organizationId: rem.organizationId,
                channel: "email",
                attemptNumber: nextAttemptNumber,
                status: "failed",
                errorMessage: msg,
              },
            })
            .catch(() => {});
        } else {
          const emailRes = await sendEmail({
            to: targetEmail,
            subject: `[Wafilow Reminder] ${String(rem.title)}`,
            text: `Reminder due (${rem.scheduledDate} ${rem.scheduledTime} ${rem.timezone}):\n\n${String(
              rem.title
            )}\n${rem.description ? `\nNotes: ${rem.description}\n` : ""}${
              contact ? `\nContact: ${contact.name} (+${contact.phoneNumber})` : ""
            }`,
          });
          await db.reminderDeliveryAttempt
            .create({
              data: {
                reminderId: rem.id,
                organizationId: rem.organizationId,
                channel: "email",
                attemptNumber: nextAttemptNumber,
                status: emailRes.success ? "succeeded" : emailRes.notConfigured ? "skipped" : "failed",
                errorMessage: emailRes.error || null,
                externalMessageId: emailRes.externalId || null,
              },
            })
            .catch(() => {});
          if (emailRes.success) {
            anyChannelSucceeded = true;
          } else {
            channelErrors.push(`email: ${emailRes.error || "failed"}`);
          }
        }
      } else if (channel === "whatsapp") {
        const targetPhone = contact?.phoneNumber || (rem.phoneNumber as string | null);
        const contactStatus = (contact?.status || "active").toLowerCase();
        if (!targetPhone) {
          const msg = "Reminder has no target phone number for WhatsApp delivery.";
          channelErrors.push(`whatsapp: ${msg}`);
          await db.reminderDeliveryAttempt.create({
            data: {
              reminderId: rem.id,
              organizationId: rem.organizationId,
              channel: "whatsapp",
              attemptNumber: nextAttemptNumber,
              status: "failed",
              errorMessage: msg,
            },
          });
        } else if (contactStatus === "opted_out" || contactStatus === "blocked") {
          const msg = `Contact is ${contactStatus}; WhatsApp reminder blocked.`;
          channelErrors.push(`whatsapp: ${msg}`);
          await db.reminderDeliveryAttempt.create({
            data: {
              reminderId: rem.id,
              organizationId: rem.organizationId,
              channel: "whatsapp",
              attemptNumber: nextAttemptNumber,
              status: "skipped",
              errorMessage: msg,
            },
          });
        } else {
          let payloadObj: Record<string, unknown> = {};
          try {
            payloadObj = JSON.parse(String(rem.payloadJson || "{}"));
          } catch {
            payloadObj = {};
          }
          const env: WhatsAppEnvironment =
            rem.environment === "sandbox" ? "sandbox" : "production";
          const templateName =
            typeof payloadObj.templateName === "string" ? payloadObj.templateName.trim() : "";
          const templateLanguage =
            typeof payloadObj.templateLanguage === "string"
              ? payloadObj.templateLanguage.trim()
              : "en_US";

          let allowText = false;
          if (!templateName && contact?.id) {
            const lastInbound = await db.message
              .findFirst({
                where: {
                  contactId: contact.id,
                  organizationId: rem.organizationId,
                  direction: "inbound",
                  environment: env,
                },
                orderBy: { timestamp: "desc" },
                select: { timestamp: true },
              })
              .catch(() => null);
            allowText = calculateCustomerWindow(lastInbound?.timestamp, now).isOpen;
          }

          if (!templateName && !allowText) {
            const msg =
              "24-hour WhatsApp window is closed and no approved WhatsApp template was configured for this reminder.";
            channelErrors.push(`whatsapp: ${msg}`);
            await db.reminderDeliveryAttempt.create({
              data: {
                reminderId: rem.id,
                organizationId: rem.organizationId,
                channel: "whatsapp",
                attemptNumber: nextAttemptNumber,
                status: "failed",
                errorMessage: msg,
              },
            });
          } else {
            const customBody =
              typeof payloadObj.messageText === "string" && payloadObj.messageText.trim()
                ? payloadObj.messageText.trim()
                : String(rem.description || rem.title);
            const sendRes = await sendWA({
              to: targetPhone,
              type: templateName ? "template" : "text",
              text: templateName ? undefined : customBody,
              template: templateName
                ? { name: templateName, language: { code: templateLanguage } }
                : undefined,
              organizationId: String(rem.organizationId),
              environment: env,
            });
            await db.reminderDeliveryAttempt.create({
              data: {
                reminderId: rem.id,
                organizationId: rem.organizationId,
                channel: "whatsapp",
                attemptNumber: nextAttemptNumber,
                status: sendRes.success ? "succeeded" : "failed",
                errorMessage: sendRes.error || null,
                externalMessageId: sendRes.messageId || null,
              },
            });
            if (sendRes.success) {
              anyChannelSucceeded = true;
              if (contact?.id) {
                await db.message
                  .create({
                    data: {
                      contactId: contact.id,
                      organizationId: rem.organizationId,
                      environment: env,
                      wamId: sendRes.messageId || undefined,
                      direction: "outbound",
                      content: templateName ? `[Template: ${templateName}]` : customBody,
                      type: templateName ? "template" : "text",
                      status: "sent",
                      timestamp: now,
                    },
                    select: { id: true },
                  })
                  .catch(() => {});
              }
            } else {
              channelErrors.push(`whatsapp: ${sendRes.error || "failed"}`);
            }
          }
        }
      }
    }

    // Fire `reminder_due` CRM automation event if linked to a contact
    if (rem.contactId) {
      await dispatchAuto(
        {
          organizationId: String(rem.organizationId),
          environment: rem.environment === "sandbox" ? "sandbox" : "production",
          triggerType: "reminder_due",
          eventId: `remdue:${rem.id}`,
          contactId: String(rem.contactId),
          conversationId: (rem.conversationId as string | null) ?? null,
          reminderType: String(rem.reminderType),
          loopDepth: 1,
        },
        { db }
      ).catch(() => {});
    }

    if (anyChannelSucceeded) {
      delivered += 1;
      await db.reminder.update({
        where: { id: rem.id },
        data: {
          deliveredAt: now,
          status: "due",
          lastError: channelErrors.length > 0 ? channelErrors.join(" | ") : null,
          processingLockAt: null,
          nextRetryAt: null,
        },
      });
    } else {
      failed += 1;
      const backoffMs = Math.min(60 * 60 * 1000, Math.pow(2, nextAttemptNumber) * 60 * 1000);
      await db.reminder.update({
        where: { id: rem.id },
        data: {
          lastError: channelErrors.join(" | ") || "Reminder delivery failed.",
          nextRetryAt: nextAttemptNumber < maxAttempts ? new Date(now.getTime() + backoffMs) : null,
          processingLockAt: null,
        },
      });
    }
  }

  return {
    scanned: candidates.length,
    claimed,
    delivered,
    failed,
    skipped,
  };
}
