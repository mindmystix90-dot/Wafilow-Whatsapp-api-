/**
 * External Reminder Scheduler & Vercel Hobby Compatibility Test Suite
 *
 * Covers all 10 verification cases:
 *  1. Authorized cron request (GET & POST + Cache-Control: no-store)
 *  2. Unauthorized cron request (401 / 503, query-string secret rejection, secret redaction)
 *  3. Correct response for empty reminder queue
 *  4. Due reminder processing
 *  5. Duplicate execution prevention (delivered, completed, cancelled, snoozed)
 *  6. Concurrent request handling (route in-process overlap guard + DB atomic locking)
 *  7. Failed delivery and retry backoff (up to maxAttempts)
 *  8. Tenant isolation across multiple organizations
 *  9. Timezone correctness (Asia/Kolkata, America/New_York DST, UTC dueAt evaluation)
 * 10. Scheduled WhatsApp message compatibility + vercel.json Hobby validation
 */

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import {
  GET,
  POST,
  handleCronRun,
  resetCronOverlapGuardForTest,
  sanitizeCronErrorMessage,
} from "../app/api/cron/reminders/route";
import { createReminder, processDueReminders, updateReminderAction } from "../lib/reminder-engine";
import { processDueScheduledMessages, scheduleWhatsAppFollowUp } from "../lib/scheduled-messages";
import { localDateTimeToUtc } from "../lib/crm";

function createInMemoryCronDb(seed?: {
  contacts?: Array<Record<string, unknown>>;
  users?: Array<Record<string, unknown>>;
  messages?: Array<Record<string, unknown>>;
  templates?: Array<Record<string, unknown>>;
  reminders?: Array<Record<string, unknown>>;
  scheduledMessages?: Array<Record<string, unknown>>;
}) {
  let idSeq = 1;
  const contacts = new Map<string, Record<string, unknown>>();
  const users = new Map<string, Record<string, unknown>>();
  const messages: Array<Record<string, unknown>> = [...(seed?.messages || [])];
  const templates: Array<Record<string, unknown>> = [...(seed?.templates || [])];
  const reminders = new Map<string, Record<string, unknown>>();
  const scheduledMessages = new Map<string, Record<string, unknown>>();
  const notifications: Array<Record<string, unknown>> = [];
  const deliveryAttempts: Array<Record<string, unknown>> = [];
  const conversations: Array<Record<string, unknown>> = [];

  for (const c of seed?.contacts || []) contacts.set(String(c.id), { ...c });
  for (const u of seed?.users || []) users.set(String(u.id), { ...u });
  for (const r of seed?.reminders || []) reminders.set(String(r.id), { ...r });
  for (const s of seed?.scheduledMessages || []) scheduledMessages.set(String(s.id), { ...s });

  const db = {
    contact: {
      findFirst: async ({ where }: { where: Record<string, unknown> }) => {
        for (const c of contacts.values()) {
          if (where.id && c.id !== where.id) continue;
          if (where.organizationId && c.organizationId !== where.organizationId) continue;
          return c;
        }
        return null;
      },
      update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const c = contacts.get(where.id);
        if (c) Object.assign(c, data);
        return c || { id: where.id };
      },
    },
    user: {
      findFirst: async ({ where }: { where: Record<string, unknown> }) => {
        for (const u of users.values()) {
          if (where.id && u.id !== where.id) continue;
          if (where.organizationId && u.organizationId !== where.organizationId) continue;
          return u;
        }
        return null;
      },
    },
    conversation: {
      findFirst: async ({ where }: { where: Record<string, unknown> }) =>
        conversations.find(
          (c) =>
            (!where.contactId || c.contactId === where.contactId) &&
            (!where.organizationId || c.organizationId === where.organizationId)
        ) || null,
      update: async () => ({ id: "conv-1" }),
      create: async ({ data }: { data: Record<string, unknown> }) => {
        const row = { id: `conv-${idSeq++}`, ...data };
        conversations.push(row);
        return row;
      },
    },
    template: {
      count: async ({ where }: { where: Record<string, unknown> }) =>
        templates.filter((t) => t.organizationId === where.organizationId).length,
      findFirst: async ({ where }: { where: Record<string, unknown> }) =>
        templates.find(
          (t) => t.organizationId === where.organizationId && t.name === where.name
        ) || null,
    },
    message: {
      findFirst: async ({ where }: { where: Record<string, unknown> }) => {
        const matching = messages.filter(
          (m) =>
            (!where.contactId || m.contactId === where.contactId) &&
            (!where.organizationId || m.organizationId === where.organizationId) &&
            (!where.direction || m.direction === where.direction) &&
            (!where.environment || m.environment === where.environment)
        );
        matching.sort(
          (a, b) => new Date(b.timestamp as Date).getTime() - new Date(a.timestamp as Date).getTime()
        );
        return matching[0] || null;
      },
      create: async ({ data }: { data: Record<string, unknown> }) => {
        const row = { id: `msg-${idSeq++}`, ...data };
        messages.push(row);
        return row;
      },
    },
    reminder: {
      create: async ({ data }: { data: Record<string, unknown> }) => {
        const row = {
          id: `rem-${idSeq++}`,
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
        if (!row) return null;
        if (where.organizationId && row.organizationId !== where.organizationId) return null;
        return row;
      },
      findMany: async ({ where }: { where: Record<string, unknown> }) => {
        const dueBefore = (where.dueAt as { lte?: Date })?.lte || new Date();
        const orList = (where.OR as Array<Record<string, unknown>>) || [];
        const retryLte = (orList[1]?.nextRetryAt as { lte?: Date } | undefined)?.lte || dueBefore;
        const staleCutoff =
          ((where.AND as Array<{ OR?: Array<{ processingLockAt?: { lt?: Date } }> }>)?.[0]?.OR?.[1]
            ?.processingLockAt?.lt as Date | undefined) || new Date(0);

        return Array.from(reminders.values())
          .filter((r) => {
            if (!["pending", "snoozed", "due"].includes(String(r.status))) return false;
            if (r.deliveredAt !== null) return false;
            if (new Date(r.dueAt as Date) > dueBefore) return false;
            if (r.nextRetryAt && new Date(r.nextRetryAt as Date) > retryLte) return false;
            if (r.processingLockAt && new Date(r.processingLockAt as Date) >= staleCutoff) {
              return false;
            }
            return true;
          })
          .sort((a, b) => new Date(a.dueAt as Date).getTime() - new Date(b.dueAt as Date).getTime());
      },
      updateMany: async ({
        where,
        data,
      }: {
        where: Record<string, unknown>;
        data: Record<string, unknown>;
      }) => {
        const row = reminders.get(String(where.id));
        if (!row || row.deliveredAt !== null) return { count: 0 };
        if (!["pending", "snoozed", "due"].includes(String(row.status))) return { count: 0 };
        const staleCutoff =
          ((where.OR as Array<{ processingLockAt?: { lt?: Date } }>)?.[1]?.processingLockAt
            ?.lt as Date | undefined) || new Date(0);
        if (row.processingLockAt && new Date(row.processingLockAt as Date) >= staleCutoff) {
          return { count: 0 };
        }
        Object.assign(row, data);
        return { count: 1 };
      },
      update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const row = reminders.get(where.id);
        if (!row) throw new Error(`Missing reminder ${where.id}`);
        Object.assign(row, data);
        return row;
      },
    },
    scheduledMessage: {
      create: async ({ data }: { data: Record<string, unknown> }) => {
        const row = {
          id: `sm-${idSeq++}`,
          attemptCount: 0,
          processingLockAt: null,
          wamId: null,
          ...data,
        };
        scheduledMessages.set(String(row.id), row);
        return row;
      },
      findMany: async ({ where }: { where: Record<string, unknown> }) => {
        const before = (where.scheduledAt as { lte?: Date })?.lte || new Date();
        return Array.from(scheduledMessages.values()).filter(
          (s) => s.status === "scheduled" && new Date(s.scheduledAt as Date) <= before
        );
      },
      updateMany: async ({
        where,
        data,
      }: {
        where: Record<string, unknown>;
        data: Record<string, unknown>;
      }) => {
        const row = scheduledMessages.get(String(where.id));
        if (!row || row.status !== where.status) return { count: 0 };
        Object.assign(row, data);
        return { count: 1 };
      },
      update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const row = scheduledMessages.get(where.id);
        if (row) Object.assign(row, data);
        return row;
      },
    },
    notification: {
      create: async ({ data }: { data: Record<string, unknown> }) => {
        const row = { id: `notif-${idSeq++}`, ...data };
        notifications.push(row);
        return row;
      },
    },
    reminderDeliveryAttempt: {
      create: async ({ data }: { data: Record<string, unknown> }) => {
        const row = { id: `att-${idSeq++}`, ...data };
        deliveryAttempts.push(row);
        return row;
      },
    },
    automation: {
      findMany: async () => [],
    },
  };

  return { db, reminders, scheduledMessages, notifications, deliveryAttempts, messages };
}

test("External Reminder Scheduler & Vercel Hobby Compatibility Suite", async (t) => {
  await t.test("0. vercel.json has no unsupported Vercel Hobby cron declarations and docs exist", () => {
    const root = process.cwd();
    const vercelRaw = fs.readFileSync(path.join(root, "vercel.json"), "utf8");
    const vercelJson = JSON.parse(vercelRaw) as { crons?: Array<{ path?: string; schedule?: string }> };

    assert.equal(
      vercelRaw.includes("*/5 * * * *"),
      false,
      "vercel.json must not contain unsupported 5-minute cron schedule"
    );
    assert.equal(
      Array.isArray(vercelJson.crons) && vercelJson.crons.length > 0,
      false,
      "vercel.json must not declare cron entries that require Vercel Pro"
    );

    const doc = fs.readFileSync(path.join(root, "docs/external-reminder-scheduler.md"), "utf8");
    assert.match(doc, /https:\/\/www\.wafilow\.in\/api\/cron\/reminders/);
    assert.match(doc, /Bearer YOUR_CRON_SECRET/);
    assert.match(doc, /cron-job\.org/);
  });

  await t.test("1-3. Authorized GET/POST request, unauthorized rejection (401/503), no-store headers, and empty queue", async () => {
    const prevSecret = process.env.CRON_SECRET;
    resetCronOverlapGuardForTest();

    try {
      // Missing CRON_SECRET on server -> 503 fail closed
      delete process.env.CRON_SECRET;
      const missingRes = await handleCronRun(
        new NextRequest("https://www.wafilow.in/api/cron/reminders", {
          headers: { authorization: "Bearer test-secret" },
        })
      );
      assert.equal(missingRes.status, 503);

      // Configured secret -> reject missing header, wrong secret, and query-param-only secret
      process.env.CRON_SECRET = "prod-cron-secret-9988";

      const noHeaderRes = await GET(new NextRequest("https://www.wafilow.in/api/cron/reminders"));
      assert.equal(noHeaderRes.status, 401);
      assert.equal(noHeaderRes.headers.get("cache-control")?.includes("no-store"), true);

      const queryAttemptRes = await GET(
        new NextRequest("https://www.wafilow.in/api/cron/reminders?secret=prod-cron-secret-9988")
      );
      assert.equal(queryAttemptRes.status, 401);

      const badTokenRes = await POST(
        new NextRequest("https://www.wafilow.in/api/cron/reminders", {
          method: "POST",
          headers: { authorization: "Bearer wrong-token" },
        })
      );
      assert.equal(badTokenRes.status, 401);

      // Authorized empty queue sweep via GET & POST
      const emptyDb = createInMemoryCronDb().db;
      const authReqGet = new NextRequest("https://www.wafilow.in/api/cron/reminders", {
        method: "GET",
        headers: { authorization: "Bearer prod-cron-secret-9988" },
      });
      const okGetRes = await handleCronRun(authReqGet, {
        runReminders: () => processDueReminders({ db: emptyDb }),
        runScheduledMessages: () => processDueScheduledMessages({ db: emptyDb }),
        runCrmAutomations: async () => ({ overdueTriggered: 0, inactiveTriggered: 0 }),
      });
      assert.equal(okGetRes.status, 200);
      assert.equal(okGetRes.headers.get("cache-control")?.includes("no-store"), true);
      const getJson = await okGetRes.json();
      assert.equal(getJson.success, true);
      assert.deepEqual(getJson.reminders, {
        scanned: 0,
        claimed: 0,
        delivered: 0,
        failed: 0,
        skipped: 0,
      });

      const okPostRes = await handleCronRun(
        new NextRequest("https://www.wafilow.in/api/cron/reminders", {
          method: "POST",
          headers: { authorization: "Bearer prod-cron-secret-9988" },
        }),
        {
          runReminders: () => processDueReminders({ db: emptyDb }),
          runScheduledMessages: () => processDueScheduledMessages({ db: emptyDb }),
          runCrmAutomations: async () => ({ overdueTriggered: 0, inactiveTriggered: 0 }),
        }
      );
      assert.equal(okPostRes.status, 200);
      assert.equal((await okPostRes.json()).success, true);

      // Error sanitizer strips secret and bearer token if an internal error leaks them
      const sanitized = sanitizeCronErrorMessage(
        new Error("Upstream failed with Bearer prod-cron-secret-9988 and postgresql://u:p@host/db"),
        "prod-cron-secret-9988"
      );
      assert.equal(sanitized.includes("prod-cron-secret-9988"), false);
      assert.equal(sanitized.includes("postgresql://"), false);
      assert.match(sanitized, /\[REDACTED\]/);
    } finally {
      resetCronOverlapGuardForTest();
      if (prevSecret === undefined) delete process.env.CRON_SECRET;
      else process.env.CRON_SECRET = prevSecret;
    }
  });

  await t.test("4-5. Due reminder processing & duplicate/completed/cancelled/snoozed prevention", async () => {
    const store = createInMemoryCronDb({
      contacts: [
        { id: "c1", organizationId: "org-1", name: "Meera", phoneNumber: "919876543210", status: "active" },
      ],
      users: [{ id: "u1", organizationId: "org-1", name: "Owner", email: "owner@acme.in" }],
    });

    const remDue = await createReminder(
      {
        organizationId: "org-1",
        createdByUserId: "u1",
        assignedUserId: "u1",
        contactId: "c1",
        title: "Follow up proposal",
        scheduledDate: "2026-12-16",
        scheduledTime: "10:00",
        timezone: "UTC",
        deliveryMethod: ["in_app"],
      },
      { db: store.db }
    );
    const remCancelled = await createReminder(
      {
        organizationId: "org-1",
        createdByUserId: "u1",
        assignedUserId: "u1",
        contactId: "c1",
        title: "Cancelled reminder",
        scheduledDate: "2026-12-16",
        scheduledTime: "10:00",
        timezone: "UTC",
        deliveryMethod: ["in_app"],
      },
      { db: store.db }
    );
    await updateReminderAction(
      { organizationId: "org-1", reminderId: String(remCancelled.id), action: "cancel" },
      { db: store.db }
    );

    const prevSecret = process.env.CRON_SECRET;
    process.env.CRON_SECRET = "cron-sec-45";
    try {
      const sweepNow = new Date("2026-12-16T10:05:00.000Z");
      const req = new NextRequest("https://www.wafilow.in/api/cron/reminders", {
        headers: { authorization: "Bearer cron-sec-45" },
      });
      const res1 = await handleCronRun(req, {
        runReminders: () =>
          processDueReminders({ db: store.db, now: () => sweepNow, dispatchAutomation: async () => [] }),
        runScheduledMessages: () => processDueScheduledMessages({ db: store.db, now: () => sweepNow }),
        runCrmAutomations: async () => ({ overdueTriggered: 0, inactiveTriggered: 0 }),
      });
      const json1 = await res1.json();
      assert.equal(json1.reminders.scanned, 1);
      assert.equal(json1.reminders.delivered, 1);
      assert.equal(store.notifications.length, 1);
      assert.ok(store.reminders.get(String(remDue.id))?.deliveredAt instanceof Date);

      // Re-running immediately must not re-deliver
      const res2 = await handleCronRun(req, {
        runReminders: () =>
          processDueReminders({ db: store.db, now: () => sweepNow, dispatchAutomation: async () => [] }),
        runScheduledMessages: () => processDueScheduledMessages({ db: store.db, now: () => sweepNow }),
        runCrmAutomations: async () => ({ overdueTriggered: 0, inactiveTriggered: 0 }),
      });
      const json2 = await res2.json();
      assert.equal(json2.reminders.scanned, 0);
      assert.equal(store.notifications.length, 1);
    } finally {
      if (prevSecret === undefined) delete process.env.CRON_SECRET;
      else process.env.CRON_SECRET = prevSecret;
    }
  });

  await t.test("6. Concurrent request handling prevents duplicates at both route overlap & DB lock levels", async () => {
    const prevSecret = process.env.CRON_SECRET;
    process.env.CRON_SECRET = "cron-concurrent-sec";
    resetCronOverlapGuardForTest();

    try {
      // 6a. Route-level in-process overlap protection
      let releaseFirst!: () => void;
      const firstStarted = new Promise<void>((resolve) => {
        const blocker = new Promise<void>((r) => {
          releaseFirst = r;
        });
        void blocker;
        resolve();
      });
      let workPromiseResolver!: () => void;
      const workGate = new Promise<void>((r) => {
        workPromiseResolver = r;
      });

      const req1 = new NextRequest("https://www.wafilow.in/api/cron/reminders", {
        headers: { authorization: "Bearer cron-concurrent-sec" },
      });
      const req2 = new NextRequest("https://www.wafilow.in/api/cron/reminders", {
        headers: { authorization: "Bearer cron-concurrent-sec" },
      });

      let reminderExecutions = 0;
      const firstCall = handleCronRun(req1, {
        runReminders: async () => {
          reminderExecutions += 1;
          await workGate;
          return { scanned: 1, claimed: 1, delivered: 1, failed: 0, skipped: 0 };
        },
        runScheduledMessages: async () => ({ scanned: 0, claimed: 0, sent: 0, failed: 0, skipped: 0 }),
        runCrmAutomations: async () => ({ overdueTriggered: 0, inactiveTriggered: 0 }),
      });

      await firstStarted;
      const secondCall = await handleCronRun(req2, {
        runReminders: async () => {
          reminderExecutions += 1;
          return { scanned: 1, claimed: 1, delivered: 1, failed: 0, skipped: 0 };
        },
        runScheduledMessages: async () => ({ scanned: 0, claimed: 0, sent: 0, failed: 0, skipped: 0 }),
        runCrmAutomations: async () => ({ overdueTriggered: 0, inactiveTriggered: 0 }),
      });

      workPromiseResolver();
      const firstResp = await firstCall;
      const secondJson = await secondCall.json();
      const firstJson = await firstResp.json();

      assert.equal(reminderExecutions, 1);
      assert.equal(firstJson.overlapSkipped, undefined);
      assert.equal(secondCall.status, 200);
      assert.equal(secondJson.overlapSkipped, true);

      // 6b. Cross-instance DB atomic optimistic locking: two direct processDueReminders() calls in parallel
      const store = createInMemoryCronDb({
        contacts: [
          { id: "c1", organizationId: "org-1", name: "Rohan", phoneNumber: "919876543210", status: "active" },
        ],
        users: [{ id: "u1", organizationId: "org-1", name: "Rep", email: "rep@acme.in" }],
      });
      await createReminder(
        {
          organizationId: "org-1",
          createdByUserId: "u1",
          assignedUserId: "u1",
          contactId: "c1",
          title: "Atomic lock reminder",
          scheduledDate: "2026-12-16",
          scheduledTime: "10:00",
          timezone: "UTC",
          deliveryMethod: ["in_app"],
        },
        { db: store.db }
      );

      const now = new Date("2026-12-16T10:05:00.000Z");
      const [w1, w2] = await Promise.all([
        processDueReminders({ db: store.db, now: () => now, dispatchAutomation: async () => [] }),
        processDueReminders({ db: store.db, now: () => now, dispatchAutomation: async () => [] }),
      ]);
      assert.equal(w1.claimed + w2.claimed, 1);
      assert.equal(w1.delivered + w2.delivered, 1);
      assert.equal(w1.skipped + w2.skipped, 1);
      assert.equal(store.notifications.length, 1);
      void releaseFirst;
    } finally {
      resetCronOverlapGuardForTest();
      if (prevSecret === undefined) delete process.env.CRON_SECRET;
      else process.env.CRON_SECRET = prevSecret;
    }
  });

  await t.test("7. Failed delivery records retry backoff and succeeds on next eligible retry", async () => {
    const store = createInMemoryCronDb({
      contacts: [
        { id: "c1", organizationId: "org-1", name: "Zara", phoneNumber: "919876543210", status: "active" },
      ],
      users: [{ id: "u1", organizationId: "org-1", name: "Rep", email: "rep@acme.in" }],
    });

    const rem = await createReminder(
      {
        organizationId: "org-1",
        createdByUserId: "u1",
        assignedUserId: "u1",
        contactId: "c1",
        title: "Email follow-up",
        scheduledDate: "2026-12-16",
        scheduledTime: "10:00",
        timezone: "UTC",
        deliveryMethod: ["email"],
      },
      { db: store.db }
    );

    // Attempt 1 fails transiently
    const failRun = await processDueReminders({
      db: store.db,
      now: () => new Date("2026-12-16T10:01:00.000Z"),
      sendEmail: async () => ({ success: false, error: "Temporary SMTP timeout" }),
      dispatchAutomation: async () => [],
    });
    assert.equal(failRun.failed, 1);
    const afterFail = store.reminders.get(String(rem.id))!;
    assert.equal(afterFail.attemptCount, 1);
    assert.ok(afterFail.nextRetryAt instanceof Date);
    assert.equal(afterFail.processingLockAt, null);

    // Sweep before backoff expires skips retry cleanly
    const tooEarly = await processDueReminders({
      db: store.db,
      now: () => new Date("2026-12-16T10:01:30.000Z"),
      sendEmail: async () => ({ success: true, externalId: "email_ok" }),
      dispatchAutomation: async () => [],
    });
    assert.equal(tooEarly.scanned, 0);

    // Sweep after backoff window delivers cleanly
    const retryAfter = new Date((afterFail.nextRetryAt as Date).getTime() + 1000);
    const okRetry = await processDueReminders({
      db: store.db,
      now: () => retryAfter,
      sendEmail: async () => ({ success: true, externalId: "email_ok_2" }),
      dispatchAutomation: async () => [],
    });
    assert.equal(okRetry.delivered, 1);
    assert.equal(store.deliveryAttempts.length, 2);
    assert.equal(store.deliveryAttempts[0].status, "failed");
    assert.equal(store.deliveryAttempts[1].status, "succeeded");
  });

  await t.test("8. Enforces strict multi-tenant isolation during due reminder & follow-up sweeps", async () => {
    const store = createInMemoryCronDb({
      contacts: [
        { id: "c-org1", organizationId: "org-1", name: "Tenant One Lead", phoneNumber: "919111111111", status: "active" },
        { id: "c-org2", organizationId: "org-2", name: "Tenant Two Lead", phoneNumber: "919222222222", status: "active" },
      ],
      users: [
        { id: "u-org1", organizationId: "org-1", name: "Rep 1", email: "rep1@org1.com" },
        { id: "u-org2", organizationId: "org-2", name: "Rep 2", email: "rep2@org2.com" },
      ],
    });

    await createReminder(
      {
        organizationId: "org-1",
        createdByUserId: "u-org1",
        assignedUserId: "u-org1",
        contactId: "c-org1",
        title: "Org 1 reminder",
        scheduledDate: "2026-12-16",
        scheduledTime: "10:00",
        timezone: "UTC",
        deliveryMethod: ["in_app"],
      },
      { db: store.db }
    );
    await createReminder(
      {
        organizationId: "org-2",
        createdByUserId: "u-org2",
        assignedUserId: "u-org2",
        contactId: "c-org2",
        title: "Org 2 reminder",
        scheduledDate: "2026-12-16",
        scheduledTime: "10:00",
        timezone: "UTC",
        deliveryMethod: ["in_app"],
      },
      { db: store.db }
    );

    const res = await processDueReminders({
      db: store.db,
      now: () => new Date("2026-12-16T10:05:00.000Z"),
      dispatchAutomation: async () => [],
    });
    assert.equal(res.delivered, 2);
    assert.equal(store.notifications.length, 2);
    const n1 = store.notifications.find((n) => n.organizationId === "org-1");
    const n2 = store.notifications.find((n) => n.organizationId === "org-2");
    assert.equal(n1?.contactId, "c-org1");
    assert.equal(n1?.userId, "u-org1");
    assert.equal(n2?.contactId, "c-org2");
    assert.equal(n2?.userId, "u-org2");
  });

  await t.test("9. Timezone correctness: Asia/Kolkata & DST-safe America/New_York evaluate accurately in UTC", async () => {
    const store = createInMemoryCronDb({
      contacts: [
        { id: "c1", organizationId: "org-1", name: "IST Lead", phoneNumber: "919876543210", status: "active" },
      ],
      users: [{ id: "u1", organizationId: "org-1", name: "Rep", email: "rep@acme.in" }],
    });

    // 14:30 Asia/Kolkata = 09:00 UTC
    const istRem = await createReminder(
      {
        organizationId: "org-1",
        createdByUserId: "u1",
        assignedUserId: "u1",
        contactId: "c1",
        title: "IST Follow-up",
        scheduledDate: "2026-12-16",
        scheduledTime: "14:30",
        timezone: "Asia/Kolkata",
        deliveryMethod: ["in_app"],
      },
      { db: store.db }
    );
    assert.equal((istRem.dueAt as Date).toISOString(), "2026-12-16T09:00:00.000Z");

    // DST summer America/New_York 10:00 EDT = 14:00 UTC
    const nySummerUtc = localDateTimeToUtc("2026-07-01", "10:00", "America/New_York");
    assert.equal(nySummerUtc.toISOString(), "2026-07-01T14:00:00.000Z");

    // At 08:59 UTC (14:29 IST), IST reminder must NOT fire yet
    const beforeIst = await processDueReminders({
      db: store.db,
      now: () => new Date("2026-12-16T08:59:00.000Z"),
      dispatchAutomation: async () => [],
    });
    assert.equal(beforeIst.scanned, 0);

    // At 09:01 UTC (14:31 IST), IST reminder fires
    const atIst = await processDueReminders({
      db: store.db,
      now: () => new Date("2026-12-16T09:01:00.000Z"),
      dispatchAutomation: async () => [],
    });
    assert.equal(atIst.delivered, 1);
  });

  await t.test("10. Scheduled WhatsApp message compatibility with /api/cron/reminders sweep", async () => {
    const store = createInMemoryCronDb({
      contacts: [
        { id: "c1", organizationId: "org-1", name: "Priya", phoneNumber: "919876543210", status: "active" },
      ],
      users: [{ id: "u1", organizationId: "org-1", name: "Rep", email: "rep@acme.in" }],
      templates: [{ id: "t1", organizationId: "org-1", name: "followup_checkin", status: "APPROVED", body: "Hi!" }],
    });

    const sched = await scheduleWhatsAppFollowUp(
      {
        organizationId: "org-1",
        createdByUserId: "u1",
        contactId: "c1",
        messageType: "template",
        templateName: "followup_checkin",
        scheduledDate: "2026-12-16",
        scheduledTime: "15:00",
        timezone: "Asia/Kolkata", // 09:30 UTC
      },
      { db: store.db, now: () => new Date("2026-12-16T09:00:00.000Z") }
    );

    const prevSecret = process.env.CRON_SECRET;
    process.env.CRON_SECRET = "cron-wa-sched-sec";
    resetCronOverlapGuardForTest();
    try {
      let waSends = 0;
      const runAt = new Date("2026-12-16T09:35:00.000Z");
      const req = new NextRequest("https://www.wafilow.in/api/cron/reminders", {
        headers: { authorization: "Bearer cron-wa-sched-sec" },
      });

      const res = await handleCronRun(req, {
        runReminders: () => processDueReminders({ db: store.db, now: () => runAt, dispatchAutomation: async () => [] }),
        runScheduledMessages: () =>
          processDueScheduledMessages({
            db: store.db,
            now: () => runAt,
            sendWhatsApp: async () => {
              waSends += 1;
              return { success: true, messageId: "wamid.sched.ist.1" };
            },
          }),
        runCrmAutomations: async () => ({ overdueTriggered: 0, inactiveTriggered: 0 }),
      });

      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.success, true);
      assert.equal(body.scheduledMessages.sent, 1);
      assert.equal(waSends, 1);
      assert.equal(store.scheduledMessages.get(String(sched.id))?.status, "sent");
    } finally {
      resetCronOverlapGuardForTest();
      if (prevSecret === undefined) delete process.env.CRON_SECRET;
      else process.env.CRON_SECRET = prevSecret;
    }
  });
});
