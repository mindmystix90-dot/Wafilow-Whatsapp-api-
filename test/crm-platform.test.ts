import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  COUNTRY_CALLING_CODES,
  inferCountryFromE164,
  normalizePhoneToE164,
} from "../lib/phone";
import {
  computeSnoozeUntil,
  formatUtcInTimezone,
  isValidTimeZone,
  localDateTimeToUtc,
  normalizeDeliveryMethods,
  parseContactTags,
  parseCsvContacts,
  parseCustomFieldsJson,
  serializeCustomFieldsJson,
} from "../lib/crm";
import {
  createReminder,
  processDueReminders,
  updateReminderAction,
} from "../lib/reminder-engine";
import {
  processDueScheduledMessages,
  scheduleWhatsAppFollowUp,
} from "../lib/scheduled-messages";
import { verifyCronAuthorization } from "../app/api/cron/reminders/route";
import { processWebhookStatusUpdate } from "../lib/inbox-service";
import {
  clearAutomationRateLimits,
  dispatchAutomationEvent,
  enrollContactInAutomation,
  evaluateCrmTimeAutomations,
  validateAutomationInput,
} from "../lib/automation-engine";
import { validateWorkflowGraph } from "../lib/automation-graph";

const ROOT = process.cwd();

test("Wafilow Signup Phone, Advanced CRM, Reminders, Follow-ups & Automations Suite", async (t) => {
  await t.test("1. International E.164 phone normalization and validation", () => {
    assert.ok(COUNTRY_CALLING_CODES.length >= 30, "Includes broad international country dial code list");

    const india = normalizePhoneToE164("098765 43210", "+91");
    assert.equal(india.valid, true);
    assert.equal(india.e164, "+919876543210");
    assert.equal(india.digits, "919876543210");
    assert.equal(india.countryCode, "+91");
    assert.equal(india.iso2, "IN");

    const us = normalizePhoneToE164("(415) 555-0192", "+1");
    assert.equal(us.valid, true);
    assert.equal(us.e164, "+14155550192");

    const explicitPlus = normalizePhoneToE164("+971 50 123 4567", "+91");
    assert.equal(explicitPlus.valid, true);
    assert.equal(explicitPlus.e164, "+971501234567");
    assert.equal(explicitPlus.countryCode, "+971");

    const invalidShort = normalizePhoneToE164("12345", "+91");
    assert.equal(invalidShort.valid, false);

    const invalidChars = normalizePhoneToE164("not-a-phone", "+1");
    assert.equal(invalidChars.valid, false);

    assert.equal(inferCountryFromE164("+447700900077")?.iso2, "GB");

    // Ensure registration route stores phone on User and NEVER creates WhatsAppConnection
    const registerRouteSrc = fs.readFileSync(path.join(ROOT, "app/api/auth/register/route.ts"), "utf8");
    assert.match(registerRouteSrc, /normalizePhoneToE164/);
    assert.equal(
      registerRouteSrc.includes("whatsAppConnection.create"),
      false,
      "Signup must never automatically create a WhatsAppConnection from the customer signup phone"
    );
  });

  await t.test("2. Timezone conversion accuracy (IST, EST/EDT DST, UTC) & snooze math", () => {
    assert.equal(isValidTimeZone("Asia/Kolkata"), true);
    assert.equal(isValidTimeZone("America/New_York"), true);
    assert.equal(isValidTimeZone("Mars/Olympus_Mons"), false);

    // 2026-12-16 14:30 Asia/Kolkata (UTC+05:30) == 2026-12-16T09:00:00.000Z
    const istUtc = localDateTimeToUtc("2026-12-16", "14:30", "Asia/Kolkata");
    assert.equal(istUtc.toISOString(), "2026-12-16T09:00:00.000Z");
    const istFormatted = formatUtcInTimezone(istUtc, "Asia/Kolkata");
    assert.deepEqual(istFormatted, { scheduledDate: "2026-12-16", scheduledTime: "14:30" });

    // DST boundary: 2026-07-01 10:00 America/New_York (EDT UTC-4) == 14:00Z
    const nySummer = localDateTimeToUtc("2026-07-01", "10:00", "America/New_York");
    assert.equal(nySummer.toISOString(), "2026-07-01T14:00:00.000Z");

    // Winter: 2026-01-15 10:00 America/New_York (EST UTC-5) == 15:00Z
    const nyWinter = localDateTimeToUtc("2026-01-15", "10:00", "America/New_York");
    assert.equal(nyWinter.toISOString(), "2026-01-15T15:00:00.000Z");

    assert.throws(() => localDateTimeToUtc("2026-02-30", "10:00", "UTC"));

    const base = new Date("2026-12-16T10:00:00.000Z");
    assert.equal(computeSnoozeUntil("15m", base).toISOString(), "2026-12-16T10:15:00.000Z");
    assert.equal(computeSnoozeUntil("1h", base).toISOString(), "2026-12-16T11:00:00.000Z");
    assert.equal(computeSnoozeUntil("tomorrow", base).toISOString(), "2026-12-17T10:00:00.000Z");
  });

  await t.test("3. CSV Contact import validation, E.164 normalization, deduplication, and custom fields", () => {
    const csv = [
      "name,phone,email,company,lead_status,tags,city",
      '"Aarav Mehta","9876543210","aarav@acme.in","Acme Exports","interested","vip, hot-lead","Mumbai"',
      '"Duplicate Aarav","+91 98765 43210","dup@acme.in","Acme","new","","Delhi"',
      '"Bad Row","123","bad@acme.in","Nope","new","",""',
      '"Sara Khan","+971501234567","sara@gulf.ae","Gulf Trade","follow_up","wholesale","Dubai"',
    ].join("\n");

    const parsed = parseCsvContacts(csv, "+91");
    assert.equal(parsed.totalDataRows, 4);
    assert.equal(parsed.validRows.length, 2);
    assert.equal(parsed.errors.length, 2);
    assert.equal(parsed.validRows[0].phoneE164, "+919876543210");
    assert.equal(parsed.validRows[0].leadStatus, "interested");
    assert.deepEqual(parsed.validRows[0].tags, ["vip", "hot-lead"]);
    assert.deepEqual(parsed.validRows[0].customFields, { city: "Mumbai" });
    assert.equal(parsed.validRows[1].phoneE164, "+971501234567");

    assert.deepEqual(parseContactTags("vip, VIP, pricing "), ["vip", "pricing"]);
    assert.deepEqual(parseCustomFieldsJson(serializeCustomFieldsJson({ plan: "Pro", empty: "" })), {
      plan: "Pro",
    });
    assert.deepEqual(normalizeDeliveryMethods("in_app, whatsapp, invalid"), ["in_app", "whatsapp"]);
  });

  await t.test("4. Reminder engine CRUD actions, atomic cron claim, notifications, and retry backoff", async () => {
    const reminders = new Map<string, Record<string, unknown>>();
    const notifications: Array<Record<string, unknown>> = [];
    const attempts: Array<Record<string, unknown>> = [];
    let counter = 1;

    const mockDb = {
      contact: {
        findFirst: async ({ where }: { where: Record<string, unknown> }) => {
          if (where.id === "c1" && where.organizationId === "org-1") {
            return {
              id: "c1",
              name: "Riya",
              phoneNumber: "919876543210",
              status: "active",
              leadStatus: "interested",
              email: "riya@example.com",
            };
          }
          if (where.id === "c-optout" && where.organizationId === "org-1") {
            return {
              id: "c-optout",
              name: "Opted Out",
              phoneNumber: "919999999999",
              status: "opted_out",
              leadStatus: "lost",
              email: null,
            };
          }
          return null;
        },
        update: async () => ({ id: "c1" }),
      },
      user: {
        findFirst: async ({ where }: { where: Record<string, unknown> }) =>
          where.id === "u1" && where.organizationId === "org-1"
            ? { id: "u1", name: "Agent One", email: "agent@wafilow.in" }
            : null,
      },
      conversation: {
        findFirst: async () => null,
      },
      message: {
        findFirst: async () => null,
        create: async () => ({ id: "m1" }),
      },
      reminder: {
        create: async ({ data }: { data: Record<string, unknown> }) => {
          const row = {
            id: `rem-${counter++}`,
            attemptCount: 0,
            maxAttempts: 3,
            deliveredAt: null,
            nextRetryAt: null,
            processingLockAt: null,
            lastError: null,
            ...data,
          };
          reminders.set(String(row.id), row);
          return row;
        },
        findFirst: async ({ where }: { where: Record<string, unknown> }) => {
          const row = reminders.get(String(where.id));
          return row && row.organizationId === where.organizationId ? row : null;
        },
        findMany: async ({ where }: { where: Record<string, unknown> }) => {
          const dueBefore = (where.dueAt as { lte?: Date })?.lte || new Date();
          return Array.from(reminders.values()).filter(
            (r) =>
              ["pending", "snoozed", "due"].includes(String(r.status)) &&
              r.deliveredAt === null &&
              new Date(r.dueAt as Date) <= dueBefore
          );
        },
        updateMany: async ({
          where,
          data,
        }: {
          where: Record<string, unknown>;
          data: Record<string, unknown>;
        }) => {
          const row = reminders.get(String(where.id));
          if (!row || row.deliveredAt !== null || row.processingLockAt !== null) {
            return { count: 0 };
          }
          Object.assign(row, data);
          return { count: 1 };
        },
        update: async ({
          where,
          data,
        }: {
          where: Record<string, unknown>;
          data: Record<string, unknown>;
        }) => {
          const row = reminders.get(String(where.id));
          if (!row) throw new Error("Missing reminder");
          Object.assign(row, data);
          return row;
        },
      },
      notification: {
        create: async ({ data }: { data: Record<string, unknown> }) => {
          const row = { id: `notif-${notifications.length + 1}`, ...data };
          notifications.push(row);
          return row;
        },
      },
      reminderDeliveryAttempt: {
        create: async ({ data }: { data: Record<string, unknown> }) => {
          attempts.push(data);
          return data;
        },
      },
    };

    // Cross-tenant isolation check
    await assert.rejects(
      () =>
        createReminder(
          {
            organizationId: "org-2",
            createdByUserId: "u2",
            contactId: "c1", // belongs to org-1!
            title: "Cross tenant attempt",
            scheduledDate: "2026-12-16",
            scheduledTime: "10:00",
            timezone: "UTC",
          },
          { db: mockDb }
        ),
      /not found in your workspace/
    );

    const created = await createReminder(
      {
        organizationId: "org-1",
        createdByUserId: "u1",
        assignedUserId: "u1",
        contactId: "c1",
        title: "Call Riya about enterprise quote",
        scheduledDate: "2026-12-16",
        scheduledTime: "09:00",
        timezone: "UTC",
        reminderType: "call_customer",
        deliveryMethod: ["in_app", "email"],
      },
      { db: mockDb }
    );
    assert.equal(created.status, "pending");

    // Process due reminders at 09:05 UTC with unconfigured email -> in_app succeeds, email skipped cleanly
    const sweep1 = await processDueReminders({
      db: mockDb,
      now: () => new Date("2026-12-16T09:05:00.000Z"),
      dispatchAutomation: async () => [],
    });
    assert.equal(sweep1.scanned, 1);
    assert.equal(sweep1.delivered, 1);
    assert.equal(notifications.length, 1);
    assert.equal(attempts.some((a) => a.channel === "in_app" && a.status === "succeeded"), true);
    assert.equal(attempts.some((a) => a.channel === "email" && a.status === "skipped"), true);

    // Second sweep must NOT duplicate notification since deliveredAt is already stamped
    const sweep2 = await processDueReminders({
      db: mockDb,
      now: () => new Date("2026-12-16T09:06:00.000Z"),
      dispatchAutomation: async () => [],
    });
    assert.equal(sweep2.scanned, 0);
    assert.equal(notifications.length, 1);

    // Snooze moves reminder forward and allows future completion
    const snoozed = await updateReminderAction(
      { organizationId: "org-1", reminderId: String(created.id), action: "snooze", snoozePreset: "1h" },
      { db: mockDb, now: () => new Date("2026-12-16T09:10:00.000Z") }
    );
    assert.equal(snoozed.ok, true);
    assert.equal(snoozed.ok && snoozed.reminder.status, "snoozed");

    const completed = await updateReminderAction(
      { organizationId: "org-1", reminderId: String(created.id), action: "complete" },
      { db: mockDb, now: () => new Date("2026-12-16T09:12:00.000Z") }
    );
    assert.equal(completed.ok && completed.reminder.status, "completed");

    // Opted-out contact blocks WhatsApp reminder delivery and backs off retries
    const optOutRem = await createReminder(
      {
        organizationId: "org-1",
        createdByUserId: "u1",
        assignedUserId: "u1",
        contactId: "c-optout",
        title: "WA ping opted out",
        scheduledDate: "2026-12-16",
        scheduledTime: "09:00",
        timezone: "UTC",
        deliveryMethod: ["whatsapp"],
      },
      { db: mockDb }
    );
    const sweep3 = await processDueReminders({
      db: mockDb,
      now: () => new Date("2026-12-16T09:15:00.000Z"),
      dispatchAutomation: async () => [],
    });
    assert.equal(sweep3.failed, 1);
    const failedRow = reminders.get(String(optOutRem.id))!;
    assert.ok(failedRow.nextRetryAt instanceof Date);
    assert.match(String(failedRow.lastError), /opted_out/);
  });

  await t.test("5. Cron authorization fails closed and accepts exact Bearer CRON_SECRET", () => {
    const missingConfig = verifyCronAuthorization("Bearer any", "");
    assert.equal(missingConfig.authorized, false);
    assert.equal(missingConfig.status, 503);

    const missingHeader = verifyCronAuthorization(null, "super-secret-cron-token-123");
    assert.equal(missingHeader.authorized, false);
    assert.equal(missingHeader.status, 401);

    const wrongToken = verifyCronAuthorization("Bearer wrong-token", "super-secret-cron-token-123");
    assert.equal(wrongToken.authorized, false);
    assert.equal(wrongToken.status, 401);

    const valid = verifyCronAuthorization("Bearer super-secret-cron-token-123", "super-secret-cron-token-123");
    assert.equal(valid.authorized, true);
    assert.equal(valid.status, 200);
  });

  await t.test("6. Scheduled WhatsApp follow-ups enforce 24h window, template approval, opt-out & status sync", async () => {
    const scheduledRows = new Map<string, Record<string, unknown>>();
    const savedMessages: Array<Record<string, unknown>> = [];
    const now = new Date("2026-12-16T10:00:00.000Z");

    const mockDb = {
      contact: {
        findFirst: async ({ where }: { where: Record<string, unknown> }) => {
          if (where.id === "c-open") {
            return { id: "c-open", name: "Open Window", phoneNumber: "919876543210", status: "active", environment: "production" };
          }
          if (where.id === "c-closed") {
            return { id: "c-closed", name: "Closed Window", phoneNumber: "919876543211", status: "active", environment: "production" };
          }
          if (where.id === "c-blocked") {
            return { id: "c-blocked", name: "Blocked", phoneNumber: "919876543212", status: "opted_out", environment: "production" };
          }
          return null;
        },
        update: async () => ({ id: "ok" }),
      },
      user: {
        findFirst: async () => ({ id: "u1" }),
      },
      template: {
        count: async () => 1,
        findFirst: async ({ where }: { where: Record<string, unknown> }) => {
          if (where.name === "follow_up_approved") {
            return { id: "t1", status: "APPROVED", body: "Hi, checking in!" };
          }
          if (where.name === "pending_promo") {
            return { id: "t2", status: "PENDING", body: "Pending template" };
          }
          return null;
        },
      },
      message: {
        findFirst: async ({ where }: { where: Record<string, unknown> }) => {
          if (where.contactId === "c-open") {
            return { timestamp: new Date("2026-12-16T08:00:00.000Z") }; // 2h ago
          }
          return null; // c-closed has no inbound message within 24h
        },
        findUnique: async ({ where }: { where: Record<string, unknown> }) =>
          savedMessages.find((m) => m.wamId === where.wamId) || null,
        create: async ({ data }: { data: Record<string, unknown> }) => {
          const m = { id: `msg-${savedMessages.length + 1}`, ...data };
          savedMessages.push(m);
          return m;
        },
        update: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
          const m = savedMessages.find((item) => item.id === where.id);
          if (m) Object.assign(m, data);
          return m;
        },
      },
      conversation: {
        findFirst: async () => ({ id: "conv-1", lastMessageAt: now }),
        update: async () => ({ id: "conv-1" }),
        create: async () => ({ id: "conv-1" }),
      },
      scheduledMessage: {
        create: async ({ data }: { data: Record<string, unknown> }) => {
          const row = {
            id: `sm-${scheduledRows.size + 1}`,
            attemptCount: 0,
            processingLockAt: null,
            wamId: null,
            ...data,
          };
          scheduledRows.set(String(row.id), row);
          return row;
        },
        findMany: async () =>
          Array.from(scheduledRows.values()).filter((r) => r.status === "scheduled"),
        updateMany: async ({
          where,
          data,
        }: {
          where: Record<string, unknown>;
          data: Record<string, unknown>;
        }) => {
          let count = 0;
          for (const row of scheduledRows.values()) {
            const matchId = where.id ? row.id === where.id : true;
            const matchWam = where.wamId ? row.wamId === where.wamId : true;
            const matchStatus = where.status ? row.status === where.status : true;
            const matchOrg = where.organizationId ? row.organizationId === where.organizationId : true;
            if (matchId && matchWam && matchStatus && matchOrg) {
              Object.assign(row, data);
              count += 1;
            }
          }
          return { count };
        },
        update: async ({
          where,
          data,
        }: {
          where: Record<string, unknown>;
          data: Record<string, unknown>;
        }) => {
          const row = scheduledRows.get(String(where.id));
          if (row) Object.assign(row, data);
          return row;
        },
      },
    };

    // Opted-out contact cannot schedule
    await assert.rejects(
      () =>
        scheduleWhatsAppFollowUp(
          {
            organizationId: "org-1",
            createdByUserId: "u1",
            contactId: "c-blocked",
            messageType: "template",
            templateName: "follow_up_approved",
            scheduledDate: "2026-12-16",
            scheduledTime: "12:00",
            timezone: "UTC",
          },
          { db: mockDb, now: () => now }
        ),
      /opted_out/
    );

    // Free-form text rejected when 24h window is closed at scheduled time
    await assert.rejects(
      () =>
        scheduleWhatsAppFollowUp(
          {
            organizationId: "org-1",
            createdByUserId: "u1",
            contactId: "c-closed",
            messageType: "text",
            content: "Hello outside window",
            scheduledDate: "2026-12-16",
            scheduledTime: "12:00",
            timezone: "UTC",
          },
          { db: mockDb, now: () => now }
        ),
      /24-hour customer service window will be closed/
    );

    // Pending (unapproved) template is rejected
    await assert.rejects(
      () =>
        scheduleWhatsAppFollowUp(
          {
            organizationId: "org-1",
            createdByUserId: "u1",
            contactId: "c-closed",
            messageType: "template",
            templateName: "pending_promo",
            scheduledDate: "2026-12-16",
            scheduledTime: "12:00",
            timezone: "UTC",
          },
          { db: mockDb, now: () => now }
        ),
      /PENDING/
    );

    // Approved template succeeds outside 24h window
    const validScheduled = await scheduleWhatsAppFollowUp(
      {
        organizationId: "org-1",
        createdByUserId: "u1",
        contactId: "c-closed",
        messageType: "template",
        templateName: "follow_up_approved",
        scheduledDate: "2026-12-16",
        scheduledTime: "12:00",
        timezone: "UTC",
      },
      { db: mockDb, now: () => now }
    );
    assert.equal(validScheduled.status, "scheduled");

    let sendCalls = 0;
    const workerRes = await processDueScheduledMessages({
      db: mockDb,
      now: () => new Date("2026-12-16T12:01:00.000Z"),
      sendWhatsApp: async () => {
        sendCalls += 1;
        return { success: true, messageId: "wamid.scheduled.1" };
      },
    });
    assert.equal(workerRes.sent, 1);
    assert.equal(sendCalls, 1);
    assert.equal(scheduledRows.get(String(validScheduled.id))?.status, "sent");

    // Webhook status update propagates `delivered` / `read` to both Message and ScheduledMessage
    await processWebhookStatusUpdate(
      {
        wamId: "wamid.scheduled.1",
        orgId: "org-1",
        environment: "production",
        newStatus: "read",
      },
      mockDb
    );
    assert.equal(savedMessages[0].status, "read");
    assert.equal(scheduledRows.get(String(validScheduled.id))?.status, "read");
  });

  await t.test("7. CRM Automations, Visual Graph, Enrollment Deduplication, and Loop Safety", async () => {
    clearAutomationRateLimits();

    const graphValidation = validateWorkflowGraph(
      {
        nodes: [
          {
            id: "trig-1",
            type: "trigger",
            position: { x: 0, y: 0 },
            data: { triggerType: "lead_status_changed", triggerConfig: { targetLeadStatus: "interested" } },
          },
          {
            id: "act-1",
            type: "action",
            position: { x: 0, y: 120 },
            data: { action: { type: "create_reminder", title: "Call warm lead", delayHours: 2 } },
          },
          {
            id: "act-2",
            type: "action",
            position: { x: 0, y: 240 },
            data: { action: { type: "add_internal_note", content: "Lead became interested." } },
          },
        ],
        edges: [
          { id: "e1", source: "trig-1", target: "act-1" },
          { id: "e2", source: "act-1", target: "act-2" },
        ],
      },
      { requireConnectedAction: true }
    );
    assert.equal(graphValidation.valid, true);

    const validatedInput = validateAutomationInput({
      name: "CRM Lead Follow-up",
      status: "active",
      triggerType: "lead_status_changed",
      triggerConfig: { targetLeadStatus: "interested" },
      actions: [
        { type: "update_lead_status", leadStatus: "follow_up" },
        { type: "create_reminder", title: "Follow up tomorrow", delayDays: 1 },
        { type: "add_internal_note", content: "Moved to follow-up automatically" },
        { type: "notify_assigned_agent", title: "Lead ready", message: "Please call soon" },
      ],
    });
    assert.equal(validatedInput.actions.length, 4);

    // Loop depth guard prevents recursive chains at depth >= 2
    const blockedLoop = await dispatchAutomationEvent({
      organizationId: "org-1",
      triggerType: "lead_status_changed",
      eventId: "loop-1",
      contactId: "c1",
      leadStatus: "interested",
      loopDepth: 2,
    });
    assert.deepEqual(blockedLoop, []);

    // Enrollment duplicate protection & execution
    const enrollments = new Map<string, Record<string, unknown>>();
    const notesCreated: Array<Record<string, unknown>> = [];
    const remindersCreated: Array<Record<string, unknown>> = [];
    const contactState: Record<string, unknown> = {
      id: "c1",
      organizationId: "org-1",
      name: "Neha",
      phoneNumber: "919876543210",
      status: "active",
      leadStatus: "new",
      company: "Apex",
      source: "manual",
      assignedUserId: "u1",
      tags: "vip",
      lastInteractionAt: new Date("2026-12-01T00:00:00.000Z"),
    };

    const crmDb = {
      automation: {
        findFirst: async ({ where }: { where: Record<string, unknown> }) =>
          where.id === "auto-1" && where.organizationId === "org-1"
            ? {
                id: "auto-1",
                organizationId: "org-1",
                name: "Lead Nurturing",
                status: "active",
                triggerType: "contact_created",
                triggerConfig: "{}",
                conditions: '{"combinator":"all","rules":[]}',
                actions: JSON.stringify({
                  thenActions: [
                    { type: "update_lead_status", leadStatus: "interested" },
                    { type: "add_internal_note", content: "Enrolled in nurturing flow" },
                    { type: "create_reminder", title: "Check in", delayHours: 4 },
                  ],
                  elseActions: [],
                }),
                maxRetries: 1,
                runCount: 0,
              }
            : null,
        findMany: async () => [
          {
            id: "auto-overdue",
            organizationId: "org-1",
            name: "Overdue Escalation",
            status: "active",
            triggerType: "follow_up_overdue",
            triggerConfig: "{}",
            conditions: '{"combinator":"all","rules":[]}',
            actions: JSON.stringify({
              thenActions: [{ type: "add_internal_note", content: "Overdue follow-up flagged" }],
              elseActions: [],
            }),
            maxRetries: 1,
            runCount: 0,
          },
        ],
        update: async () => ({ id: "auto-1" }),
      },
      automationExecution: {
        findUnique: async () => null,
        create: async () => ({ id: `exec-${Math.random()}` }),
        update: async () => ({ id: "exec" }),
      },
      automationEnrollment: {
        findUnique: async ({ where }: { where: { organizationId_automationId_contactId: { organizationId: string; automationId: string; contactId: string } } }) => {
          const k = where.organizationId_automationId_contactId;
          return enrollments.get(`${k.organizationId}:${k.automationId}:${k.contactId}`) || null;
        },
        create: async ({ data }: { data: Record<string, unknown> }) => {
          const row = { id: "enr-1", ...data };
          enrollments.set(`${data.organizationId}:${data.automationId}:${data.contactId}`, row);
          return row;
        },
        update: async ({ data }: { data: Record<string, unknown> }) => ({ id: "enr-1", ...data }),
      },
      contact: {
        findUnique: async () => contactState,
        findFirst: async () => contactState,
        findMany: async () => [contactState],
        update: async ({ data }: { data: Record<string, unknown> }) => {
          Object.assign(contactState, data);
          return contactState;
        },
      },
      conversation: {
        findFirst: async () => null,
      },
      contactNote: {
        create: async ({ data }: { data: Record<string, unknown> }) => {
          notesCreated.push(data);
          return { id: `note-${notesCreated.length}`, ...data };
        },
      },
      reminder: {
        findMany: async () => [
          {
            id: "rem-due-1",
            contactId: "c1",
            environment: "production",
            reminderType: "follow_up_lead",
            conversationId: null,
          },
        ],
        create: async ({ data }: { data: Record<string, unknown> }) => {
          remindersCreated.push(data);
          return { id: `rem-${remindersCreated.length}`, ...data };
        },
      },
      notification: {
        create: async () => ({ id: "n1" }),
      },
      user: {
        findFirst: async () => ({ id: "u1" }),
      },
    };

    const enroll1 = await enrollContactInAutomation(
      { organizationId: "org-1", automationId: "auto-1", contactId: "c1", enrolledByUserId: "u1" },
      { db: crmDb }
    );
    assert.equal(enroll1.ok, true);
    assert.equal(contactState.leadStatus, "interested");
    assert.equal(notesCreated.length, 1);
    assert.equal(remindersCreated.length, 1);

    // Duplicate enrollment must be blocked cleanly (409)
    const enrollDup = await enrollContactInAutomation(
      { organizationId: "org-1", automationId: "auto-1", contactId: "c1" },
      { db: crmDb }
    );
    assert.equal(enrollDup.ok, false);
    assert.equal(enrollDup.status, 409);

    const timeRes = await evaluateCrmTimeAutomations({ db: crmDb });
    assert.equal(timeRes.overdueTriggered, 1);
  });

  await t.test("8. Additive SQL migration & Schema Parity Verification include all CRM/Reminder tables", () => {
    const schema = fs.readFileSync(path.join(ROOT, "prisma/schema.prisma"), "utf8");
    const migration = fs.readFileSync(
      path.join(ROOT, "prisma/migrations/20261216000000_add_crm_reminders_scheduled_messages/migration.sql"),
      "utf8"
    );
    const repairSql = fs.readFileSync(
      path.join(ROOT, "scripts/production-crm-schema-repair-20261216.sql"),
      "utf8"
    );
    const vercelJson = fs.readFileSync(path.join(ROOT, "vercel.json"), "utf8");
    const envExample = fs.readFileSync(path.join(ROOT, ".env.example"), "utf8");

    for (const model of [
      "model CrmCustomFieldDefinition",
      "model ContactNote",
      "model Reminder",
      "model ReminderDeliveryAttempt",
      "model Notification",
      "model ScheduledMessage",
      "model AutomationEnrollment",
    ]) {
      assert.ok(schema.includes(model), `Missing ${model} in prisma/schema.prisma`);
    }

    for (const ddl of [migration, repairSql]) {
      const statementsOnly = ddl
        .split("\n")
        .filter((line) => !line.trim().startsWith("--"))
        .join("\n");
      assert.equal(
        /DROP\s+TABLE|TRUNCATE/i.test(statementsOnly),
        false,
        "SQL statements must never drop or truncate tables"
      );
      assert.match(ddl, /CREATE TABLE IF NOT EXISTS ("public"\.)?"Reminder"/);
      assert.match(ddl, /CREATE TABLE IF NOT EXISTS ("public"\.)?"ScheduledMessage"/);
      assert.match(ddl, /CREATE TABLE IF NOT EXISTS ("public"\.)?"Notification"/);
    }

    const parsedVercel = JSON.parse(vercelJson) as { crons?: Array<{ schedule?: string }> };
    assert.equal(Array.isArray(parsedVercel.crons) && parsedVercel.crons.length > 0, false);
    assert.match(envExample, /CRON_SECRET/);
  });
});
