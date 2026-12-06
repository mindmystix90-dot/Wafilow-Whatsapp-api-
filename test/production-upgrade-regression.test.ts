/* eslint-disable @typescript-eslint/no-explicit-any */
import test from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL =
  process.env.DATABASE_URL || "postgresql://mock:mock@localhost:5432/mock";

import {
  sanitizeErrorForClient,
  isDatabaseError,
  isMissingTableOrColumnError,
} from "../lib/db-errors";
import { handleAuthError } from "../lib/admin-auth";
import {
  TRIAL_MESSAGE_LIMIT,
  PLAN_LIMITS,
  ACCEPTED_OUTBOUND_STATUSES,
  checkOrganizationQuota,
  checkAndReserveQuota,
  clearInFlightReservations,
  countAcceptedOutboundMessages,
} from "../lib/quota";
import {
  TRIAL_DURATION_DAYS,
  TRIAL_DEFAULT_PLAN_SLUG,
  startOrganizationTrialTx,
} from "../lib/trial";
import {
  validateMediaUpload,
  buildTenantStorageKey,
  assertTenantStorageKeyOwnership,
  STORAGE_QUOTA_BYTES_BY_PLAN,
  getMediaStorageHealth,
} from "../lib/media-storage";
import {
  validateWorkflowGraph,
  isWithinBusinessHours,
  type WorkflowGraph,
} from "../lib/automation-graph";
import {
  executeAutomationWorkflow,
  type NormalizedAutomation,
} from "../lib/automation-engine";
import {
  canManageWorkspaceTeam,
  normalizeWorkspaceRole,
  hashInviteToken,
  generateInviteToken,
  getSeatLimitForPlan,
} from "../lib/team";
import { sendWhatsAppMessage, uploadMediaToWhatsApp } from "../lib/whatsapp";
import { prisma } from "../lib/prisma";
import { encryptToken } from "../lib/crypto";
import { getCustomerDetails } from "../lib/admin-store";

// =========================================================================
// 1. Raw Prisma / Database Error Sanitization (Never leak SQL/columns to UI)
// =========================================================================
test("Database error sanitization blocks raw Prisma errors from reaching clients", async () => {
  const rawPrismaError = new Error(
    "Invalid `prisma.user.findUnique()` invocation:\nThe column `User.status` does not exist in the current database."
  );
  (rawPrismaError as any).code = "P2022";

  assert.equal(isDatabaseError(rawPrismaError), true);
  assert.equal(isMissingTableOrColumnError(rawPrismaError), true);

  const sanitized = sanitizeErrorForClient(rawPrismaError);
  assert.equal(sanitized.statusCode, 503);
  assert.ok(!sanitized.message.includes("prisma.user.findUnique"), "Must strip Prisma invocation");
  assert.ok(!sanitized.message.includes("User.status"), "Must strip internal column names");
  assert.ok(!sanitized.message.includes("P2022"), "Must strip internal error codes");

  const res = handleAuthError(rawPrismaError);
  assert.equal(res.status, 503);
  const body = await res.json();
  assert.equal(body.success, false);
  assert.ok(!String(body.error).includes("prisma."));
  assert.ok(!String(body.error).includes("User.status"));
});

// =========================================================================
// 2. 7-Day Free Trial & 1,000-Message Quota Accounting
// =========================================================================
test("7-day / 1,000-message Free Trial enforcement & failed/inbound exclusion", async (t) => {
  t.beforeEach(() => clearInFlightReservations());
  t.afterEach(() => clearInFlightReservations());

  await t.test("new trial defaults to 7 days, planTier='trial', and 1,000 outbound messages", async () => {
    assert.equal(TRIAL_DURATION_DAYS, 7);
    assert.equal(TRIAL_DEFAULT_PLAN_SLUG, "trial");
    assert.equal(TRIAL_MESSAGE_LIMIT, 1000);
    assert.equal(PLAN_LIMITS.trial, 1000);

    let createdBilling: any = null;
    let createdHistory: any = null;

    const mockTx = {
      tenantBilling: {
        findUnique: async () => null,
        upsert: async ({ create }: any) => {
          createdBilling = create;
          return create;
        },
      },
      organization: {
        update: async ({ data }: any) => data,
      },
      subscriptionPlan: {
        findUnique: async () => null,
      },
      subscriptionHistory: {
        create: async ({ data }: any) => {
          createdHistory = data;
          return data;
        },
      },
    };

    const started = await startOrganizationTrialTx(mockTx as any, "org_new_trial");
    assert.equal(started.started, true);
    assert.equal(started.daysRemaining, 7);
    assert.equal(
      Math.round(
        (started.trialEndsAt.getTime() - started.trialStartedAt.getTime()) /
          (24 * 60 * 60 * 1000)
      ),
      7
    );
    assert.equal(createdBilling.planTier, "trial");
    assert.equal(createdBilling.amountCents, 0);
    assert.equal(createdBilling.trialStatus, "active");
    assert.equal(createdBilling.subscriptionStatus, "trialing");
    assert.equal(createdHistory.newPlanSlug, "trial");
  });

  await t.test("quota counter strictly counts ONLY accepted outbound statuses (sent/delivered/read)", async () => {
    assert.deepEqual([...ACCEPTED_OUTBOUND_STATUSES], ["sent", "delivered", "read"]);

    let capturedWhere: any = null;
    const mockDb = {
      message: {
        count: async ({ where }: any) => {
          capturedWhere = where;
          return 42;
        },
      },
    };

    const windowStart = new Date("2026-12-01T00:00:00Z");
    const count = await countAcceptedOutboundMessages("org_count_check", mockDb, windowStart);
    assert.equal(count, 42);
    assert.equal(capturedWhere.organizationId, "org_count_check");
    assert.equal(capturedWhere.direction, "outbound");
    assert.deepEqual(capturedWhere.status, { in: ["sent", "delivered", "read"] });
    assert.equal(capturedWhere.timestamp.gte, windowStart);
  });

  await t.test("active trial counts from trialStartedAt (cannot bypass 1,000 limit across month boundary)", async () => {
    const trialStart = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000);
    const trialEnd = new Date(Date.now() + 4 * 24 * 60 * 60 * 1000);
    let queriedWindowStart: Date | undefined;

    const mockDb = {
      organization: {
        findUnique: async () => ({
          id: "org_trial_boundary",
          name: "Trial Org",
          status: "active",
          planTier: "trial",
          monthlyLimit: 1000,
        }),
      },
      tenantBilling: {
        findUnique: async () => ({
          trialStatus: "active",
          trialStartedAt: trialStart,
          trialEndsAt: trialEnd,
          trialUsed: true,
          subscriptionStatus: "trialing",
          paymentStatus: "trial",
        }),
      },
      message: {
        count: async ({ where }: any) => {
          queriedWindowStart = where.timestamp.gte as Date;
          return 1000;
        },
      },
    };

    const check = await checkOrganizationQuota("org_trial_boundary", mockDb);
    assert.equal(check.allowed, false);
    assert.equal(check.reason, "QUOTA_EXCEEDED");
    assert.equal(check.limit, 1000);
    assert.ok(queriedWindowStart);
    assert.equal(queriedWindowStart.getTime(), trialStart.getTime());
  });

  await t.test("expired trial blocks outbound messages with TRIAL_EXPIRED without deleting data", async () => {
    const expiredAt = new Date(Date.now() - 60 * 60 * 1000);
    const mockDb = {
      organization: {
        findUnique: async () => ({
          id: "org_trial_expired",
          name: "Expired Trial Org",
          status: "active",
          planTier: "trial",
          monthlyLimit: 1000,
        }),
      },
      tenantBilling: {
        findUnique: async () => ({
          trialStatus: "active",
          trialStartedAt: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000),
          trialEndsAt: expiredAt,
          trialUsed: true,
          subscriptionStatus: "trialing",
          paymentStatus: "trial",
        }),
        update: async () => ({}),
      },
      message: {
        count: async () => 50,
      },
    };

    const check = await checkAndReserveQuota("org_trial_expired", mockDb, 1);
    assert.equal(check.allowed, false);
    assert.equal(check.reason, "TRIAL_EXPIRED");
    assert.equal(check.reservation, undefined);
  });
});

// =========================================================================
// 3. Private Customer Media Storage Security, Magic Bytes & Tenant Isolation
// =========================================================================
test("Private Media Storage enforces tenant key ownership, magic bytes, and size limits", () => {
  // Tenant storage key prefix enforcement
  const keyA = buildTenantStorageKey("org_alpha", "png");
  assert.ok(keyA.startsWith("org/org_alpha/media/"));
  assert.doesNotThrow(() => assertTenantStorageKeyOwnership("org_alpha", keyA));
  assert.throws(
    () => assertTenantStorageKeyOwnership("org_beta", keyA),
    /Forbidden/i,
    "Cross-tenant storage key access must be blocked"
  );
  assert.throws(
    () => assertTenantStorageKeyOwnership("org_alpha", "org/org_alpha/media/../org_beta/secret.png"),
    /Forbidden/i,
    "Path traversal must be rejected"
  );

  // Valid PNG magic bytes
  const validPng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
  const pngCheck = validateMediaUpload({
    fileName: "banner.png",
    mimeType: "image/png",
    fileSize: validPng.length,
    buffer: validPng,
  });
  assert.equal(pngCheck.valid, true);
  assert.equal(pngCheck.mediaType, "image");
  assert.equal(pngCheck.normalizedMime, "image/png");

  // Spoofed executable disguised as PNG must fail magic-byte validation
  const spoofedExe = Buffer.from("MZ\x90\x00<html><script>alert(1)</script></html>");
  const spoofCheck = validateMediaUpload({
    fileName: "evil.png",
    mimeType: "image/png",
    fileSize: spoofedExe.length,
    buffer: spoofedExe,
  });
  assert.equal(spoofCheck.valid, false);
  assert.match(spoofCheck.error || "", /do not match/i);

  // Extension mismatch rejected
  const mismatchCheck = validateMediaUpload({
    fileName: "invoice.exe",
    mimeType: "application/pdf",
    fileSize: 100,
    buffer: Buffer.from("%PDF-1.7\n"),
  });
  assert.equal(mismatchCheck.valid, false);
  assert.match(mismatchCheck.error || "", /extension/i);

  // Oversized image (> 5 MB) rejected
  const oversizeCheck = validateMediaUpload({
    fileName: "huge.jpg",
    mimeType: "image/jpeg",
    fileSize: 6 * 1024 * 1024,
  });
  assert.equal(oversizeCheck.valid, false);
  assert.match(oversizeCheck.error || "", /exceeds|maximum|limit/i);

  // Storage quotas defined per plan tier
  assert.ok(STORAGE_QUOTA_BYTES_BY_PLAN.trial > 0);
  assert.ok(STORAGE_QUOTA_BYTES_BY_PLAN.pro > STORAGE_QUOTA_BYTES_BY_PLAN.trial);

  // Honest storage health reporting
  const health = getMediaStorageHealth();
  assert.ok(["r2", "s3", "gcs", "local"].includes(health.provider));
});

// =========================================================================
// 4. Visual Automation Graph Validation & Execution (Branching, Cycles, Hours)
// =========================================================================
test("Visual Automation Builder graph validation and branching execution", async (t) => {
  await t.test("rejects graphs with cycles, missing trigger, or incomplete media/text actions", () => {
    const cyclicGraph: WorkflowGraph = {
      nodes: [
        {
          id: "t1",
          type: "trigger",
          position: { x: 0, y: 0 },
          data: { label: "Incoming", triggerType: "incoming_message" },
        },
        {
          id: "a1",
          type: "action",
          position: { x: 0, y: 120 },
          data: {
            label: "Reply",
            action: { type: "send_whatsapp_text", message: "Hi!" },
          },
        },
        {
          id: "a2",
          type: "action",
          position: { x: 0, y: 240 },
          data: {
            label: "Reply 2",
            action: { type: "send_whatsapp_text", message: "Loop!" },
          },
        },
      ],
      edges: [
        { id: "e1", source: "t1", target: "a1" },
        { id: "e2", source: "a1", target: "a2" },
        { id: "e3", source: "a2", target: "a1" }, // Cycle!
      ],
    };

    const res = validateWorkflowGraph(cyclicGraph);
    assert.equal(res.valid, false);
    assert.ok(res.errors.some((e) => /loop|cycle/i.test(e)));

    const missingMediaGraph: WorkflowGraph = {
      nodes: [
        {
          id: "t1",
          type: "trigger",
          position: { x: 0, y: 0 },
          data: { label: "Incoming", triggerType: "incoming_message" },
        },
        {
          id: "img1",
          type: "action",
          position: { x: 0, y: 120 },
          data: {
            label: "Send Brochure",
            action: { type: "send_image", mediaAssetId: "" }, // Missing mediaAssetId
          },
        },
      ],
      edges: [{ id: "e1", source: "t1", target: "img1" }],
    };
    const res2 = validateWorkflowGraph(missingMediaGraph);
    assert.equal(res2.valid, false);
    assert.ok(res2.errors.some((e) => /media|asset/i.test(e)));
  });

  await t.test("evaluates business hours timezone helper accurately", () => {
    // 2026-12-07 is Monday; 09:30 UTC is 15:00 Asia/Kolkata (inside 09:00–18:00 Mon-Fri)
    const monAfternoonIst = new Date("2026-12-07T09:30:00.000Z");
    assert.equal(
      isWithinBusinessHours("Mon-Fri 09:00-18:00", monAfternoonIst, "Asia/Kolkata"),
      true
    );

    // 2026-12-06 is Sunday — outside Mon-Fri
    const sundayIst = new Date("2026-12-06T09:30:00.000Z");
    assert.equal(
      isWithinBusinessHours("Mon-Fri 09:00-18:00", sundayIst, "Asia/Kolkata"),
      false
    );
  });

  await t.test("executes IF/ELSE branching workflow graph accurately in dryRun mode", async () => {
    const branchingGraph: WorkflowGraph = {
      nodes: [
        {
          id: "trigger_1",
          type: "trigger",
          position: { x: 0, y: 0 },
          data: { label: "Incoming", triggerType: "incoming_message" },
        },
        {
          id: "cond_1",
          type: "condition",
          position: { x: 0, y: 120 },
          data: {
            label: "Price keyword?",
            conditionGroup: {
              combinator: "all",
              rules: [{ field: "message.content", operator: "contains", value: "price" }],
            },
          },
        },
        {
          id: "act_true",
          type: "action",
          position: { x: -160, y: 260 },
          data: {
            label: "Send Pricing",
            action: { type: "send_whatsapp_text", message: "Plans start at ₹499/mo." },
          },
        },
        {
          id: "act_false",
          type: "action",
          position: { x: 160, y: 260 },
          data: {
            label: "Tag General Inquiry",
            action: { type: "add_contact_tag", tag: "general_inquiry" },
          },
        },
      ],
      edges: [
        { id: "e1", source: "trigger_1", target: "cond_1" },
        { id: "e2", source: "cond_1", sourceHandle: "true", target: "act_true" },
        { id: "e3", source: "cond_1", sourceHandle: "false", target: "act_false" },
      ],
    };

    const valid = validateWorkflowGraph(branchingGraph);
    assert.equal(valid.valid, true);

    const mockAuto: NormalizedAutomation = {
      id: "auto_branch_1",
      organizationId: "org_branch",
      name: "Pricing Router",
      description: null,
      status: "active",
      triggerType: "incoming_message",
      triggerConfig: {},
      conditions: { combinator: "all", rules: [] },
      actions: [],
      elseActions: [],
      workflowGraph: branchingGraph,
      version: 2,
      timezone: "UTC",
      maxRetries: 1,
      runCount: 0,
      lastRunAt: null,
      createdBy: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    const mockDeps = {
      db: {
        contact: {
          findFirst: async () => ({
            id: "c1",
            name: "Asha",
            phoneNumber: "919876543210",
            status: "active",
            tags: "",
            organizationId: "org_branch",
          }),
        },
        conversation: {
          findFirst: async () => null,
        },
        automationExecution: {
          create: async () => ({ id: "exec_1" }),
          update: async () => ({}),
        },
        automation: {
          update: async () => ({}),
        },
      },
    };

    // TRUE branch executes send_whatsapp_text
    const trueResult = await executeAutomationWorkflow(
      mockAuto,
      {
        organizationId: "org_branch",
        environment: "production",
        triggerType: "incoming_message",
        eventId: "evt_price_1",
        contactId: "c1",
        messageContent: "Can you share your price list?",
        dryRun: true,
      },
      mockDeps
    );
    assert.equal(trueResult.status, "succeeded");
    assert.equal(trueResult.actionsExecuted, 1);
    assert.equal(trueResult.actionResults[0]?.actionType, "send_whatsapp_text");
    assert.equal(trueResult.actionResults[0]?.branch, "then");
    assert.equal(trueResult.actionResults[0]?.simulated, true);

    // FALSE branch executes add_contact_tag
    const falseResult = await executeAutomationWorkflow(
      mockAuto,
      {
        organizationId: "org_branch",
        environment: "production",
        triggerType: "incoming_message",
        eventId: "evt_hi_1",
        contactId: "c1",
        messageContent: "Good morning!",
        dryRun: true,
      },
      mockDeps
    );
    assert.equal(falseResult.status, "succeeded");
    assert.equal(falseResult.actionsExecuted, 1);
    assert.equal(falseResult.actionResults[0]?.actionType, "add_contact_tag");
    assert.equal(falseResult.actionResults[0]?.branch, "else");
    assert.equal(falseResult.actionResults[0]?.simulated, true);
  });
});

// =========================================================================
// 5. Real WhatsApp Media Upload & Delivery Confirmation Guard
// =========================================================================
test("WhatsApp media upload and send require Meta confirmation (`messages[0].id`)", async () => {
  const originalFetch = global.fetch;
  const origConnFindUnique = prisma.whatsAppConnection.findUnique;
  const origOrgFindUnique = prisma.organization.findUnique;
  const origMsgCount = prisma.message.count;

  const orgId = "org_wa_media_test";
  // @ts-expect-error mock
  prisma.whatsAppConnection.findUnique = async () => ({
    id: "conn_media",
    organizationId: orgId,
    environment: "production",
    phoneNumberId: "1122334455",
    wabaId: "9988776655",
    accessToken: encryptToken("EAAGmediaTestToken123"),
    status: "connected",
    organization: { id: orgId, webhookVerifyToken: "tok" },
  });
  // @ts-expect-error mock
  prisma.organization.findUnique = async () => ({
    id: orgId,
    name: "Media Test Org",
    status: "active",
    planTier: "trial",
    monthlyLimit: 1000,
  });
  // @ts-expect-error mock
  prisma.message.count = async () => 5;

  try {
    // 1. Upload media to Meta /media
    let uploadEndpoint = "";
    global.fetch = async (url: any) => {
      uploadEndpoint = String(url);
      return new Response(JSON.stringify({ id: "meta_media_98765" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    };

    const up = await uploadMediaToWhatsApp({
      organizationId: orgId,
      environment: "production",
      buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47]),
      mimeType: "image/png",
      fileName: "promo.png",
    });
    assert.equal(up.success, true);
    assert.equal(up.mediaId, "meta_media_98765");
    assert.match(uploadEndpoint, /\/1122334455\/media$/);

    // 2. Send image message with media_id -> verify exact WhatsApp payload & confirmed messageId
    let sentPayload: any = null;
    global.fetch = async (_url: any, init: any) => {
      sentPayload = JSON.parse(String(init?.body || "{}"));
      return new Response(JSON.stringify({ messages: [{ id: "wamid.confirmed.123" }] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    };

    const sendRes = await sendWhatsAppMessage({
      to: "+919876543210",
      type: "image",
      media: { id: "meta_media_98765", caption: "New catalog" },
      organizationId: orgId,
      environment: "production",
    });
    assert.equal(sendRes.success, true);
    assert.equal(sendRes.messageId, "wamid.confirmed.123");
    assert.equal(sentPayload.type, "image");
    assert.deepEqual(sentPayload.image, { id: "meta_media_98765", caption: "New catalog" });

    // 3. If Meta returns 200 OK without `messages[0].id`, MUST NOT report success!
    global.fetch = async () =>
      new Response(JSON.stringify({ messages: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });

    const unconfirmed = await sendWhatsAppMessage({
      to: "+919876543210",
      type: "text",
      text: "Hello",
      organizationId: orgId,
      environment: "production",
    });
    assert.equal(unconfirmed.success, false);
    assert.match(unconfirmed.error || "", /confirmed message id/i);
  } finally {
    global.fetch = originalFetch;
    prisma.whatsAppConnection.findUnique = origConnFindUnique;
    prisma.organization.findUnique = origOrgFindUnique;
    prisma.message.count = origMsgCount;
    clearInFlightReservations();
  }
});

// =========================================================================
// 6. Workspace Team RBAC & Hashed Invite Token Security
// =========================================================================
test("Workspace Team roles, seat limits, and SHA-256 invite token hashing", () => {
  assert.equal(canManageWorkspaceTeam("super_admin"), true);
  assert.equal(canManageWorkspaceTeam("owner"), true);
  assert.equal(canManageWorkspaceTeam("customer"), true);
  assert.equal(canManageWorkspaceTeam("admin"), true);
  assert.equal(canManageWorkspaceTeam("agent"), false);
  assert.equal(canManageWorkspaceTeam("user"), false);

  assert.equal(normalizeWorkspaceRole("customer"), "owner");
  assert.equal(normalizeWorkspaceRole("agent"), "agent");

  assert.equal(getSeatLimitForPlan("trial"), 3);
  assert.ok(getSeatLimitForPlan("growth") > getSeatLimitForPlan("trial"));

  const { rawToken, tokenHash } = generateInviteToken();
  assert.equal(rawToken.length, 64);
  assert.equal(tokenHash.length, 64);
  assert.notEqual(rawToken, tokenHash, "Raw invite token must never match stored SHA-256 hash");
  assert.equal(hashInviteToken(rawToken), tokenHash);
});

// =========================================================================
// 7. Concurrent Outbound Message Quota Burst Protection
// =========================================================================
test("Concurrent quota reservations prevent bursting past the 1,000-message trial limit", async () => {
  clearInFlightReservations("org_concurrent_trial");

  const trialStart = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
  const trialEnd = new Date(Date.now() + 5 * 24 * 60 * 60 * 1000);

  const mockDb = {
    organization: {
      findUnique: async () => ({
        id: "org_concurrent_trial",
        name: "Concurrent Trial Org",
        status: "active",
        planTier: "trial",
        monthlyLimit: 1000,
      }),
    },
    tenantBilling: {
      findUnique: async () => ({
        trialStatus: "active",
        trialStartedAt: trialStart,
        trialEndsAt: trialEnd,
        trialUsed: true,
        subscriptionStatus: "trialing",
        paymentStatus: "trial",
      }),
    },
    message: {
      // Simulate 998 already accepted in PostgreSQL, leaving room for ONLY 2 more
      count: async () => {
        await new Promise((r) => setTimeout(r, 10));
        return 998;
      },
    },
  };

  try {
    const results = await Promise.all([
      checkAndReserveQuota("org_concurrent_trial", mockDb, 1),
      checkAndReserveQuota("org_concurrent_trial", mockDb, 1),
      checkAndReserveQuota("org_concurrent_trial", mockDb, 1),
      checkAndReserveQuota("org_concurrent_trial", mockDb, 1),
      checkAndReserveQuota("org_concurrent_trial", mockDb, 1),
    ]);

    const allowed = results.filter((r) => r.allowed);
    const blocked = results.filter((r) => !r.allowed && r.reason === "QUOTA_EXCEEDED");

    assert.equal(allowed.length, 2, "Exactly 2 concurrent requests should be permitted at 998/1000");
    assert.equal(blocked.length, 3, "Remaining 3 concurrent requests must be blocked with QUOTA_EXCEEDED");

    for (const r of allowed) {
      r.reservation?.release();
    }
  } finally {
    clearInFlightReservations("org_concurrent_trial");
  }
});

// =========================================================================
// 8. Visual Automation Delay / Wait Action Validation & Execution
// =========================================================================
test("Automation Delay/Wait action validates bounds (1-30s) and executes sleep cleanly", async () => {
  const invalidDelayGraph: WorkflowGraph = {
    nodes: [
      {
        id: "t1",
        type: "trigger",
        position: { x: 0, y: 0 },
        data: { label: "Incoming", triggerType: "incoming_message" },
      },
      {
        id: "d1",
        type: "action",
        position: { x: 0, y: 120 },
        data: { label: "Too Long Wait", action: { type: "delay", seconds: 90 } },
      },
    ],
    edges: [{ id: "e1", source: "t1", target: "d1" }],
  };

  const invalidRes = validateWorkflowGraph(invalidDelayGraph);
  assert.equal(invalidRes.valid, false);
  assert.ok(invalidRes.errors.some((e) => /between 1 and 30 seconds/i.test(e)));

  const validDelayGraph: WorkflowGraph = {
    nodes: [
      {
        id: "t1",
        type: "trigger",
        position: { x: 0, y: 0 },
        data: { label: "Incoming", triggerType: "incoming_message" },
      },
      {
        id: "d1",
        type: "action",
        position: { x: 0, y: 120 },
        data: { label: "Wait 4s", action: { type: "delay", seconds: 4 } },
      },
      {
        id: "a1",
        type: "action",
        position: { x: 0, y: 240 },
        data: { label: "Tag Contact", action: { type: "add_contact_tag", tag: "delayed_ok" } },
      },
    ],
    edges: [
      { id: "e1", source: "t1", target: "d1" },
      { id: "e2", source: "d1", target: "a1" },
    ],
  };

  assert.equal(validateWorkflowGraph(validDelayGraph).valid, true);

  let sleptMs = 0;
  let updatedTags: string | null = null;
  const mockAuto: NormalizedAutomation = {
    id: "auto_delay_1",
    organizationId: "org_delay",
    name: "Delayed Tagger",
    description: null,
    status: "active",
    triggerType: "incoming_message",
    triggerConfig: {},
    conditions: { combinator: "all", rules: [] },
    actions: [],
    elseActions: [],
    workflowGraph: validDelayGraph,
    version: 1,
    timezone: "UTC",
    maxRetries: 1,
    runCount: 0,
    lastRunAt: null,
    createdBy: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  const run = await executeAutomationWorkflow(
    mockAuto,
    {
      organizationId: "org_delay",
      environment: "production",
      triggerType: "incoming_message",
      eventId: "evt_delay_1",
      contactId: "c_delay",
      messageContent: "hello",
      dryRun: false,
    },
    {
      sleep: async (ms: number) => {
        sleptMs += ms;
      },
      db: {
        contact: {
          findFirst: async () => ({
            id: "c_delay",
            name: "Ravi",
            phoneNumber: "919900112233",
            status: "active",
            tags: "",
            organizationId: "org_delay",
          }),
          update: async ({ data }: any) => {
            updatedTags = data.tags;
            return { id: "c_delay", tags: data.tags };
          },
        },
        conversation: { findFirst: async () => null },
        automationExecution: {
          create: async () => ({ id: "exec_delay_1" }),
          update: async () => ({}),
        },
        automation: { update: async () => ({}) },
      },
    }
  );

  assert.equal(run.status, "succeeded");
  assert.equal(sleptMs, 4000, "Delay action must wait exact configured milliseconds");
  assert.equal(updatedTags, "delayed_ok", "Subsequent action after delay must execute");
  assert.equal(run.actionResults.length, 2);
  assert.equal(run.actionResults[0]?.actionType, "delay");
  assert.equal(run.actionResults[1]?.actionType, "add_contact_tag");
});

// =========================================================================
// 9. Database Compatibility: Missing User.status / Organization.status P2022 Fallback
// =========================================================================
test("Super Admin getCustomerDetails degrades safely when User.status / Organization.status columns are not yet migrated", async () => {
  const missingColErr = Object.assign(
    new Error("The column `User.status` does not exist in the current database."),
    { code: "P2022" }
  );

  let userQueryAttempts = 0;
  const mockDb = {
    user: {
      findUnique: async ({ select }: any) => {
        userQueryAttempts += 1;
        if (select?.status) {
          throw missingColErr;
        }
        return {
          id: "u_legacy_1",
          name: "Legacy Owner",
          email: "owner@legacy.test",
          role: "customer",
          organizationId: "org_legacy_1",
          createdAt: new Date(),
          updatedAt: new Date(),
          organization: {
            id: "org_legacy_1",
            name: "Legacy Org",
            createdAt: new Date(),
          },
        };
      },
    },
    contact: { count: async () => 12 },
    message: { count: async () => 40 },
    whatsAppConnection: {
      findFirst: async () => {
        throw missingColErr;
      },
    },
    organization: {
      findUnique: async () => ({
        phoneNumberId: "1234567890",
        displayPhoneNumber: "+91 98765 43210",
        name: "Legacy Org",
      }),
    },
    tenantBilling: {
      findUnique: async () => {
        throw missingColErr;
      },
    },
    auditLog: {
      findMany: async () => {
        throw missingColErr;
      },
    },
    automation: {
      count: async () => {
        throw missingColErr;
      },
    },
    automationExecution: {
      count: async () => {
        throw missingColErr;
      },
    },
    mediaAsset: {
      aggregate: async () => {
        throw missingColErr;
      },
    },
  };

  const details = await getCustomerDetails("u_legacy_1", mockDb);
  assert.ok(details, "Customer details must succeed via baseline fallback");
  assert.equal(userQueryAttempts, 2, "Must retry with baseline select after P2022");
  assert.equal(details.user.status, "active");
  assert.equal(details.organization?.status, "active");
  assert.equal(details.whatsapp.status, "connected");
  assert.equal(details.automations.totalWorkflows, 0);
  assert.equal(details.mediaStorage.usedBytes, 0);
});

// ---------------------------------------------------------------------------
// 10. Customer Billing API Tampering Protection
// ---------------------------------------------------------------------------
test("Customer Billing API rejects all client mutations (plan, usage, trial dates)", async () => {
  const billingRoute = await import("../app/api/billing/route");

  for (const method of ["POST", "PUT", "PATCH", "DELETE"] as const) {
    const res = await billingRoute[method]();
    assert.equal(res.status, 403, `${method} /api/billing must reject client tampering with 403`);
    const body = await res.json();
    assert.equal(body.success, false);
    assert.match(String(body.error), /server-side/i);
  }
});


