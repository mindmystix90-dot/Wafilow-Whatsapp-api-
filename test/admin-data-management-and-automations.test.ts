/**
 * Wafilow Super Admin Data Management & Automation Engine Regression Suite
 *
 * Covers:
 * 1. Super Admin authorization (401/403 enforcement)
 * 2. Customer & organization data editing (permitted fields, disallowed field rejection, transactions, audit logs)
 * 3. Tenant isolation (tenant-scoped record listing, cross-tenant automation & assignee blocking)
 * 4. Sensitive field redaction (passwords, Meta tokens, webhook verify tokens, secrets)
 * 5. Account suspension and reactivation (including Super Admin & self-suspension protection)
 * 6. Safe deletion and last Super Admin protection (confirmation gates, active billing guard, audit log)
 * 7. Automation trigger execution (incoming_message, keyword, new_contact, conversation_assigned)
 * 8. Automation conditions, branching (then/else), all 5 actions, and truthful failure status
 * 9. Duplicate webhook / idempotency protection (findUnique & concurrent P2002 race)
 * 10. Bounded retry behavior (transient retry success, maxRetries cap, non-retryable fail-fast)
 * 11. Automation pause and activation lifecycle
 * 12. 24-hour WhatsApp customer window and per-contact rate-limit compliance
 */

import test from "node:test";
import assert from "node:assert/strict";
import { createAuthGuards } from "../lib/admin-auth";
import {
  deleteCustomerAccountSafely,
  getCustomerDeletionDependencies,
  listCustomerTenantRecords,
  listManagedCustomers,
  redactTokenArtifacts,
  stripSensitiveFields,
  updateCustomerAndOrganizationRecord,
} from "../lib/admin-data-management";
import {
  clearAutomationRateLimits,
  dispatchAutomationEvent,
  evaluateConditions,
  executeAutomationWorkflow,
  matchesTrigger,
  NormalizedAutomation,
  updateOrganizationAutomation,
  validateAutomationInput,
} from "../lib/automation-engine";

function makeAutomation(overrides: Partial<NormalizedAutomation> = {}): NormalizedAutomation {
  const nowIso = new Date().toISOString();
  return {
    id: "auto_1",
    organizationId: "org_a",
    name: "Test Workflow",
    description: "Regression workflow",
    status: "active",
    triggerType: "incoming_message",
    triggerConfig: {},
    conditions: { combinator: "all", rules: [] },
    actions: [{ type: "send_whatsapp_text", message: "Hello {{contact.name}}!" }],
    elseActions: [],
    maxRetries: 3,
    runCount: 0,
    lastRunAt: null,
    createdBy: "owner@acme.test",
    createdAt: nowIso,
    updatedAt: nowIso,
    ...overrides,
  };
}

function makeAutomationDbMock(options: {
  contact?: Record<string, unknown> | null;
  conversation?: Record<string, unknown> | null;
  lastInboundTimestamp?: Date | null;
  duplicateExisting?: { id: string } | null;
  createExecutionError?: unknown;
  validAssigneeIds?: string[];
  activeAutomations?: Array<Record<string, unknown>>;
} = {}) {
  const createdMessages: Array<Record<string, unknown>> = [];
  const updatedContacts: Array<Record<string, unknown>> = [];
  const updatedConversations: Array<Record<string, unknown>> = [];
  const executionRecords: Array<Record<string, unknown>> = [];
  const executionUpdates: Array<Record<string, unknown>> = [];
  const automationUpdates: Array<Record<string, unknown>> = [];

  const contactRecord =
    options.contact !== undefined
      ? options.contact
      : {
          id: "contact_1",
          name: "Priya Sharma",
          phoneNumber: "919876543210",
          status: "active",
          tags: "Lead",
          organizationId: "org_a",
        };

  const conversationRecord =
    options.conversation !== undefined
      ? options.conversation
      : {
          id: "conv_1",
          status: "open",
          assignedUserId: null,
        };

  const db = {
    contact: {
      findFirst: async ({ where }: { where: Record<string, unknown> }) => {
        if (!contactRecord) return null;
        if (where.id && contactRecord.id !== where.id) return null;
        if (where.organizationId && contactRecord.organizationId !== where.organizationId) return null;
        return { ...contactRecord };
      },
      update: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
        updatedContacts.push({ where, data });
        if (contactRecord && contactRecord.id === where.id) {
          Object.assign(contactRecord, data);
        }
        return contactRecord;
      },
    },
    conversation: {
      findFirst: async () => (conversationRecord ? { ...conversationRecord } : null),
      create: async ({ data }: { data: Record<string, unknown> }) => {
        updatedConversations.push({ created: data });
        return { id: "conv_new", ...data };
      },
      update: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
        updatedConversations.push({ where, data });
        if (conversationRecord && conversationRecord.id === where.id) {
          Object.assign(conversationRecord, data);
        }
        return conversationRecord;
      },
    },
    message: {
      findFirst: async () =>
        options.lastInboundTimestamp !== undefined
          ? options.lastInboundTimestamp
            ? { timestamp: options.lastInboundTimestamp }
            : null
          : { timestamp: new Date(Date.now() - 5 * 60 * 1000) },
      create: async ({ data }: { data: Record<string, unknown> }) => {
        createdMessages.push(data);
        return { id: `msg_${createdMessages.length}`, ...data };
      },
    },
    user: {
      findFirst: async ({ where }: { where: Record<string, unknown> }) => {
        const validIds = options.validAssigneeIds || ["agent_org_a"];
        if (
          typeof where.id === "string" &&
          where.organizationId === "org_a" &&
          validIds.includes(where.id)
        ) {
          return { id: where.id };
        }
        return null;
      },
    },
    automationExecution: {
      findUnique: async () => options.duplicateExisting || null,
      create: async ({ data }: { data: Record<string, unknown> }) => {
        if (options.createExecutionError) throw options.createExecutionError;
        const rec = { id: `exec_${executionRecords.length + 1}`, ...data };
        executionRecords.push(rec);
        return { id: rec.id };
      },
      update: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
        executionUpdates.push({ where, data });
        return { id: where.id, ...data };
      },
    },
    automation: {
      findMany: async () => options.activeAutomations || [],
      update: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
        automationUpdates.push({ where, data });
        return { id: where.id, ...data };
      },
    },
  };

  return {
    db,
    createdMessages,
    updatedContacts,
    updatedConversations,
    executionRecords,
    executionUpdates,
    automationUpdates,
  };
}

// ==========================================
// 1. SUPER ADMIN AUTHORIZATION
// ==========================================

test("Super Admin Authorization Enforcement", async (t) => {
  await t.test("rejects unauthenticated requests with 401", async () => {
    const guards = createAuthGuards({
      getSession: async () => null,
      db: {},
    });

    await assert.rejects(
      async () => {
        await guards.requireSuperAdmin();
      },
      (err: unknown) => {
        const e = err as { statusCode?: number; message?: string };
        return e.statusCode === 401;
      }
    );
  });

  await t.test("rejects customer and tenant admin roles with 403", async () => {
    for (const role of ["customer", "admin", "user"]) {
      const guards = createAuthGuards({
        getSession: async () => ({
          expires: "2099-01-01T00:00:00.000Z",
          user: { id: "u_1", email: "user@acme.test", role, sessionVersion: 1 },
        }),
        db: {
          user: {
            findUnique: async () => ({
              id: "u_1",
              email: "user@acme.test",
              role,
              status: "active",
              sessionVersion: 1,
              organizationId: "org_a",
            }),
          },
        },
      });

      await assert.rejects(
        async () => {
          await guards.requireSuperAdmin();
        },
        (err: unknown) => {
          const e = err as { statusCode?: number };
          return e.statusCode === 403;
        }
      );
    }
  });

  await t.test("allows active super_admin session", async () => {
    const guards = createAuthGuards({
      getSession: async () => ({
        expires: "2099-01-01T00:00:00.000Z",
        user: { id: "sa_1", email: "owner@wafilow.com", role: "super_admin", sessionVersion: 2 },
      }),
      db: {
        user: {
          findUnique: async () => ({
            id: "sa_1",
            email: "owner@wafilow.com",
            role: "super_admin",
            status: "active",
            sessionVersion: 2,
            organizationId: "org_platform",
          }),
        },
      },
    });

    const ctx = await guards.requireSuperAdmin();
    assert.equal(ctx.adminId, "sa_1");
    assert.equal(ctx.adminEmail, "owner@wafilow.com");
  });
});

// ==========================================
// 2. CUSTOMER DATA EDITING & VALIDATION
// ==========================================

test("Super Admin Customer Data Management — Editing, Validation & Audit Trail", async (t) => {
  await t.test("rejects disallowed/sensitive fields such as password or accessToken", async () => {
    const db = {
      user: {
        findUnique: async () => ({
          id: "cust_1",
          name: "Asha",
          email: "asha@acme.test",
          role: "customer",
          status: "active",
          sessionVersion: 1,
          organizationId: "org_a",
          organization: { id: "org_a", name: "Acme", status: "active", planTier: "starter", monthlyLimit: 5000 },
        }),
      },
    };

    await assert.rejects(
      async () => {
        await updateCustomerAndOrganizationRecord(
          "cust_1",
          { user: { password: "hacked" } as Record<string, unknown> },
          { adminId: "sa_1", adminEmail: "owner@wafilow.com" },
          db
        );
      },
      /Editing customer field "password" is not permitted/
    );

    await assert.rejects(
      async () => {
        await updateCustomerAndOrganizationRecord(
          "cust_1",
          { organization: { accessToken: "EAA_LEAK" } as Record<string, unknown> },
          { adminId: "sa_1", adminEmail: "owner@wafilow.com" },
          db
        );
      },
      /Editing organization field "accessToken" is not permitted/
    );
  });

  await t.test("updates permitted customer and organization fields transactionally and writes AuditLog", async () => {
    const auditLogs: Array<Record<string, unknown>> = [];
    let txUsed = false;
    const updatedUserWrites: Array<Record<string, unknown>> = [];
    const updatedOrgWrites: Array<Record<string, unknown>> = [];

    const existing = {
      id: "cust_1",
      name: "Asha",
      email: "asha@acme.test",
      role: "customer",
      status: "active",
      sessionVersion: 1,
      organizationId: "org_a",
      organization: {
        id: "org_a",
        name: "Acme Old",
        status: "active",
        planTier: "starter",
        monthlyLimit: 5000,
      },
    };

    const db = {
      user: {
        findUnique: async ({ where }: { where: Record<string, unknown> }) => {
          if (where.id === "cust_1") return existing;
          return null;
        },
        update: async ({ data }: { data: Record<string, unknown> }) => {
          updatedUserWrites.push(data);
          return {
            ...existing,
            name: data.name ?? existing.name,
            email: data.email ?? existing.email,
            sessionVersion: 2,
          };
        },
      },
      organization: {
        update: async ({ data }: { data: Record<string, unknown> }) => {
          updatedOrgWrites.push(data);
          return {
            ...existing.organization,
            ...data,
          };
        },
      },
      auditLog: {
        create: async ({ data }: { data: Record<string, unknown> }) => {
          auditLogs.push(data);
          return { id: "audit_1", ...data };
        },
      },
      $transaction: async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => {
        txUsed = true;
        return fn(db);
      },
    };

    const res = await updateCustomerAndOrganizationRecord(
      "cust_1",
      {
        user: { name: "Asha Patel", email: "asha.patel@acme.test" },
        organization: { name: "Acme Corp", planTier: "growth", monthlyLimit: 25000 },
      },
      { adminId: "sa_1", adminEmail: "owner@wafilow.com" },
      db
    );

    assert.equal(txUsed, true);
    assert.equal(res.changed, true);
    assert.equal(res.sessionsRevoked, true);
    assert.equal(updatedUserWrites[0]?.name, "Asha Patel");
    assert.deepEqual(updatedUserWrites[0]?.sessionVersion, { increment: 1 });
    assert.equal(updatedOrgWrites[0]?.planTier, "growth");
    assert.equal(updatedOrgWrites[0]?.monthlyLimit, 25000);
    assert.equal(auditLogs.length, 1);
    assert.equal(auditLogs[0].action, "CUSTOMER_DATA_MANAGEMENT_UPDATE");
  });
});

// ==========================================
// 3. SENSITIVE FIELD REDACTION & TENANT ISOLATION
// ==========================================

test("Sensitive Field Redaction & Tenant Isolation", async (t) => {
  await t.test("strips password hashes, tokens, webhook verify tokens, and secrets recursively", () => {
    const raw = {
      id: "cust_1",
      email: "user@acme.test",
      password: "$2a$10$abcdefghijklmnopqrstuv1234567890123456789012345678901",
      accessToken: "EAAG1234567890SECRETTOKEN",
      webhookVerifyToken: "verify_secret_123",
      nested: {
        appSecret: "meta_app_secret",
        lastError: "Graph failed with Bearer EAAG_SUPER_SECRET_TOKEN_XYZ",
        safeField: "visible",
      },
    };

    const sanitized = stripSensitiveFields(raw) as Record<string, unknown>;
    assert.equal("password" in sanitized, false);
    assert.equal("accessToken" in sanitized, false);
    assert.equal("webhookVerifyToken" in sanitized, false);

    const nested = sanitized.nested as Record<string, unknown>;
    assert.equal("appSecret" in nested, false);
    assert.equal(nested.safeField, "visible");
    assert.equal(String(nested.lastError).includes("EAAG_SUPER_SECRET"), false);
    assert.equal(String(nested.lastError).includes("[REDACTED_TOKEN]"), true);
    assert.equal(redactTokenArtifacts("Error EAA12345abc"), "Error [REDACTED_TOKEN]");
  });

  await t.test("listManagedCustomers omits password and token fields", async () => {
    const db = {
      user: {
        findMany: async () => [
          {
            id: "cust_1",
            name: "Ravi",
            email: "ravi@acme.test",
            role: "customer",
            status: "active",
            password: "$2a$10$SHOULDNEVERLEAK",
            organizationId: "org_a",
            createdAt: new Date("2026-01-01T00:00:00Z"),
            updatedAt: new Date("2026-01-02T00:00:00Z"),
            organization: {
              id: "org_a",
              name: "Acme",
              status: "active",
              planTier: "starter",
              monthlyLimit: 5000,
              phoneNumberId: "123456",
              accessToken: "EAAG_SHOULD_NOT_LEAK",
            },
          },
        ],
        count: async () => 1,
      },
      tenantBilling: { findMany: async () => [] },
      whatsAppConnection: { findMany: async () => [{ organizationId: "org_a", status: "connected" }] },
    };

    const list = await listManagedCustomers({ page: 1, pageSize: 10 }, db);
    assert.equal(list.customers.length, 1);
    const serialized = JSON.stringify(list.customers[0]);
    assert.equal(serialized.includes("SHOULDNEVERLEAK"), false);
    assert.equal(serialized.includes("EAAG_SHOULD_NOT_LEAK"), false);
    assert.equal(list.customers[0].whatsappStatus, "connected");
  });

  await t.test("listCustomerTenantRecords enforces strict organizationId scope", async () => {
    const capturedWheres: Array<Record<string, unknown>> = [];
    const db = {
      user: {
        findUnique: async () => ({ id: "cust_1", organizationId: "org_tenant_1" }),
      },
      contact: {
        findMany: async ({ where }: { where: Record<string, unknown> }) => {
          capturedWheres.push(where);
          return [
            {
              id: "c_1",
              name: "Lead One",
              phoneNumber: "919999000011",
              status: "active",
              tags: "VIP",
              environment: "production",
              createdAt: new Date(),
              updatedAt: new Date(),
            },
          ];
        },
        count: async () => 1,
      },
    };

    const result = await listCustomerTenantRecords(
      "cust_1",
      { tab: "contacts", page: 1, pageSize: 10 },
      db
    );
    assert.equal(result.organizationId, "org_tenant_1");
    assert.equal(capturedWheres[0]?.organizationId, "org_tenant_1");
    assert.equal(result.records.length, 1);
  });
});

// ==========================================
// 4. SUSPENSION, REACTIVATION & SAFE DELETION
// ==========================================

test("Account Suspension, Reactivation & Safe Deletion Protection", async (t) => {
  await t.test("suspends and reactivates customer account while blocking Super Admin & self suspension", async () => {
    const db = {
      user: {
        findUnique: async ({ where }: { where: { id: string } }) => {
          if (where.id === "sa_1") {
            return {
              id: "sa_1",
              name: "Owner",
              email: "owner@wafilow.com",
              role: "super_admin",
              status: "active",
              organizationId: "org_platform",
              organization: { id: "org_platform", name: "Platform", status: "active", planTier: "enterprise", monthlyLimit: 100000 },
            };
          }
          return {
            id: "cust_2",
            name: "Neha",
            email: "neha@client.test",
            role: "customer",
            status: "active",
            organizationId: "org_b",
            organization: { id: "org_b", name: "Client B", status: "active", planTier: "starter", monthlyLimit: 5000 },
          };
        },
        update: async ({ data }: { data: Record<string, unknown> }) => ({
          id: "cust_2",
          name: "Neha",
          email: "neha@client.test",
          role: "customer",
          status: data.status,
          sessionVersion: 2,
          organizationId: "org_b",
        }),
      },
      auditLog: { create: async () => ({ id: "a_1" }) },
    };

    // Block suspending Super Admin
    await assert.rejects(
      async () => {
        await updateCustomerAndOrganizationRecord(
          "sa_1",
          { user: { status: "suspended" } },
          { adminId: "sa_2", adminEmail: "owner2@wafilow.com" },
          db
        );
      },
      /Cannot suspend a Super Admin account/
    );

    // Block self-suspension
    await assert.rejects(
      async () => {
        await updateCustomerAndOrganizationRecord(
          "cust_2",
          { user: { status: "suspended" } },
          { adminId: "cust_2", adminEmail: "neha@client.test" },
          db
        );
      },
      /Administrators cannot suspend their own account/
    );

    // Valid suspension succeeds and revokes sessions
    const suspended = await updateCustomerAndOrganizationRecord(
      "cust_2",
      { user: { status: "suspended" } },
      { adminId: "sa_1", adminEmail: "owner@wafilow.com" },
      db
    );
    assert.equal(suspended.user.status, "suspended");
    assert.equal(suspended.sessionsRevoked, true);
  });

  await t.test("protects last/any Super Admin from deletion and requires exact confirmation", async () => {
    const superAdminDb = {
      user: {
        findUnique: async () => ({
          id: "sa_1",
          email: "owner@wafilow.com",
          role: "super_admin",
          status: "active",
          organizationId: "org_platform",
          organization: { id: "org_platform", name: "Platform" },
        }),
        count: async () => 1,
      },
      contact: { count: async () => 0 },
      conversation: { count: async () => 0 },
      message: { count: async () => 0 },
      whatsAppConnection: { count: async () => 0 },
      tenantBilling: { findUnique: async () => null },
    };

    const deps = await getCustomerDeletionDependencies("sa_1", superAdminDb);
    assert.equal(deps?.canDelete, false);
    assert.equal(deps?.isLastSuperAdmin, true);

    await assert.rejects(
      async () => {
        await deleteCustomerAccountSafely(
          "sa_1",
          { confirmEmail: "owner@wafilow.com", confirmPhrase: "DELETE" },
          { adminId: "sa_other", adminEmail: "other@wafilow.com" },
          superAdminDb
        );
      },
      /Super Admin/
    );
  });

  await t.test("blocks wrong email/phrase, blocks deleting org with active paid billing, and safely deletes confirmed customer", async () => {
    let deletedUserId: string | null = null;
    const auditLogs: Array<Record<string, unknown>> = [];

    const makeClientDb = (hasPaidBilling: boolean) => ({
      user: {
        findUnique: async () => ({
          id: "cust_del",
          email: "delete-me@acme.test",
          role: "customer",
          status: "suspended",
          organizationId: "org_del",
          organization: { id: "org_del", name: "Delete Org" },
        }),
        count: async () => 1,
        delete: async ({ where }: { where: { id: string } }) => {
          deletedUserId = where.id;
          return { id: where.id };
        },
      },
      contact: { count: async () => 5 },
      conversation: { count: async () => 2 },
      message: { count: async () => 14 },
      whatsAppConnection: { count: async () => 1 },
      tenantBilling: {
        findUnique: async () =>
          hasPaidBilling
            ? { paymentStatus: "paid", subscriptionStatus: "active", amountCents: 299900 }
            : { paymentStatus: "unpaid", subscriptionStatus: "expired", amountCents: 0 },
      },
      passwordResetToken: { deleteMany: async () => ({ count: 0 }) },
      session: { deleteMany: async () => ({ count: 1 }) },
      account: { deleteMany: async () => ({ count: 0 }) },
      organization: { delete: async () => ({ id: "org_del" }) },
      auditLog: {
        create: async ({ data }: { data: Record<string, unknown> }) => {
          auditLogs.push(data);
          return { id: "audit_del" };
        },
      },
    });

    // Wrong confirmation phrase rejected
    await assert.rejects(
      async () => {
        await deleteCustomerAccountSafely(
          "cust_del",
          { confirmEmail: "delete-me@acme.test", confirmPhrase: "WRONG" },
          { adminId: "sa_1", adminEmail: "owner@wafilow.com" },
          makeClientDb(false)
        );
      },
      /DELETE/
    );

    // Wrong email rejected
    await assert.rejects(
      async () => {
        await deleteCustomerAccountSafely(
          "cust_del",
          { confirmEmail: "someone-else@acme.test", confirmPhrase: "DELETE" },
          { adminId: "sa_1", adminEmail: "owner@wafilow.com" },
          makeClientDb(false)
        );
      },
      /does not match/
    );

    // Active paid subscription blocks workspace deletion
    await assert.rejects(
      async () => {
        await deleteCustomerAccountSafely(
          "cust_del",
          {
            confirmEmail: "delete-me@acme.test",
            confirmPhrase: "DELETE",
            deleteOrganizationIfEmpty: true,
          },
          { adminId: "sa_1", adminEmail: "owner@wafilow.com" },
          makeClientDb(true)
        );
      },
      /active paid subscription/
    );

    // Valid safe deletion executes cleanly and writes AuditLog
    const res = await deleteCustomerAccountSafely(
      "cust_del",
      {
        confirmEmail: "delete-me@acme.test",
        confirmPhrase: "DELETE",
        deleteOrganizationIfEmpty: false,
      },
      { adminId: "sa_1", adminEmail: "owner@wafilow.com" },
      makeClientDb(false)
    );

    assert.equal(deletedUserId, "cust_del");
    assert.equal(res.deletedUserId, "cust_del");
    assert.equal(res.organizationDeleted, false);
    assert.equal(auditLogs.length, 1);
    assert.equal(auditLogs[0].action, "CUSTOMER_ACCOUNT_DELETED");
  });
});

// ==========================================
// 5. AUTOMATION TRIGGERS, CONDITIONS, BRANCHING & ACTIONS
// ==========================================

test("Automation Engine — Triggers, Conditions, Branching & Actions", async (t) => {
  await t.test("matches all 4 trigger types accurately", () => {
    const kwAuto = makeAutomation({
      triggerType: "keyword",
      triggerConfig: { keywords: ["pricing", "quote"], matchMode: "contains", caseSensitive: false },
    });
    assert.equal(
      matchesTrigger(kwAuto, {
        organizationId: "org_a",
        triggerType: "incoming_message",
        eventId: "ev_1",
        contactId: "contact_1",
        messageContent: "Hi, please send PRICING details",
      }),
      true
    );
    assert.equal(
      matchesTrigger(kwAuto, {
        organizationId: "org_a",
        triggerType: "incoming_message",
        eventId: "ev_2",
        contactId: "contact_1",
        messageContent: "Good morning",
      }),
      false
    );

    const newContactAuto = makeAutomation({ triggerType: "new_contact" });
    assert.equal(
      matchesTrigger(newContactAuto, {
        organizationId: "org_a",
        triggerType: "new_contact",
        eventId: "ev_3",
        contactId: "contact_1",
      }),
      true
    );

    const assignAuto = makeAutomation({
      triggerType: "conversation_assigned",
      triggerConfig: { assignedUserId: "agent_org_a" },
    });
    assert.equal(
      matchesTrigger(assignAuto, {
        organizationId: "org_a",
        triggerType: "conversation_assigned",
        eventId: "ev_4",
        contactId: "contact_1",
        assignedUserId: "agent_org_a",
      }),
      true
    );
    assert.equal(
      matchesTrigger(assignAuto, {
        organizationId: "org_a",
        triggerType: "conversation_assigned",
        eventId: "ev_5",
        contactId: "contact_1",
        assignedUserId: "other_agent",
      }),
      false
    );
  });

  await t.test("executes THEN and ELSE branches and all 5 workflow actions", async () => {
    clearAutomationRateLimits();
    const sentPayloads: Array<Record<string, unknown>> = [];
    const mock = makeAutomationDbMock({ validAssigneeIds: ["agent_org_a"] });

    const workflow = makeAutomation({
      conditions: {
        combinator: "all",
        rules: [
          { field: "message.content", operator: "contains", value: "vip" },
          { field: "contact.tags", operator: "has_tag", value: "Lead" },
        ],
      },
      actions: [
        { type: "add_contact_tag", tag: "VIP" },
        { type: "remove_contact_tag", tag: "Lead" },
        { type: "update_contact_field", field: "name", value: "Priya VIP" },
        { type: "assign_conversation", assignedUserId: "agent_org_a" },
        { type: "send_whatsapp_text", message: "Welcome {{contact.name}}! You said: {{message.content}}" },
      ],
      elseActions: [{ type: "add_contact_tag", tag: "Standard" }],
    });

    // THEN branch
    const thenRes = await executeAutomationWorkflow(
      workflow,
      {
        organizationId: "org_a",
        triggerType: "incoming_message",
        eventId: "wamid_then_1",
        contactId: "contact_1",
        messageContent: "I need VIP onboarding",
      },
      {
        db: mock.db,
        sendMessage: async (p) => {
          sentPayloads.push(p as unknown as Record<string, unknown>);
          return { success: true, messageId: "wamid_out_1" };
        },
        sleep: async () => {},
      }
    );

    assert.equal(thenRes.status, "succeeded");
    assert.equal(thenRes.branchExecuted, "then");
    assert.equal(thenRes.actionsExecuted, 5);
    assert.equal(thenRes.actionsSucceeded, 5);
    assert.equal(sentPayloads.length, 1);
    assert.equal(sentPayloads[0].text, "Welcome Priya VIP! You said: I need VIP onboarding");
    assert.equal(mock.createdMessages.length, 1);
    assert.equal(mock.updatedConversations.some((u) => (u.data as Record<string, unknown>)?.assignedUserId === "agent_org_a"), true);

    // ELSE branch when condition fails
    const elseRes = await executeAutomationWorkflow(
      workflow,
      {
        organizationId: "org_a",
        triggerType: "incoming_message",
        eventId: "wamid_else_1",
        contactId: "contact_1",
        messageContent: "General question",
      },
      {
        db: mock.db,
        sendMessage: async () => ({ success: true, messageId: "wamid_out_2" }),
        sleep: async () => {},
      }
    );

    assert.equal(elseRes.status, "succeeded");
    assert.equal(elseRes.matchedConditions, false);
    assert.equal(elseRes.branchExecuted, "else");
    assert.equal(elseRes.actionsExecuted, 1);
    assert.equal(elseRes.actionResults[0].actionType, "add_contact_tag");
  });

  await t.test("enforces tenant isolation across organizations and cross-tenant assignees", async () => {
    clearAutomationRateLimits();
    const mock = makeAutomationDbMock({ validAssigneeIds: ["agent_org_a"] });
    const otherTenantWorkflow = makeAutomation({ organizationId: "org_other" });

    const blockedCrossTenant = await executeAutomationWorkflow(
      otherTenantWorkflow,
      {
        organizationId: "org_a",
        triggerType: "incoming_message",
        eventId: "ev_cross_1",
        contactId: "contact_1",
        messageContent: "Hello",
      },
      { db: mock.db, sleep: async () => {} }
    );
    assert.equal(blockedCrossTenant.status, "skipped");
    assert.match(blockedCrossTenant.errorMessage || "", /Tenant isolation/);

    const crossAssigneeWorkflow = makeAutomation({
      organizationId: "org_a",
      actions: [{ type: "assign_conversation", assignedUserId: "agent_org_b_foreign" }],
    });
    const failedAssign = await executeAutomationWorkflow(
      crossAssigneeWorkflow,
      {
        organizationId: "org_a",
        triggerType: "incoming_message",
        eventId: "ev_cross_2",
        contactId: "contact_1",
        messageContent: "Hello",
      },
      { db: mock.db, sleep: async () => {} }
    );
    assert.equal(failedAssign.status, "failed");
    assert.match(failedAssign.errorMessage || "", /does not belong to this organization/);
  });

  await t.test("rejects invalid workflow definitions server-side", () => {
    assert.throws(() => validateAutomationInput({ name: "", triggerType: "incoming_message", actions: [] }));
    assert.throws(() =>
      validateAutomationInput({
        name: "Bad Keyword",
        triggerType: "keyword",
        triggerConfig: { keywords: [] },
        actions: [{ type: "add_contact_tag", tag: "Lead" }],
      })
    );
    assert.equal(
      evaluateConditions(
        {
          combinator: "any",
          rules: [
            { field: "contact.status", operator: "equals", value: "blocked" },
            { field: "contact.tags", operator: "has_tag", value: "Lead" },
          ],
        },
        {
          contact: { name: "A", phoneNumber: "1", status: "active", tags: "Lead, VIP" },
          conversation: { status: "open", assignedUserId: null },
        }
      ),
      true
    );
  });
});

// ==========================================
// 6. DUPLICATE WEBHOOKS, RETRIES, PAUSE/ACTIVATE, 24H WINDOW & RATE LIMITS
// ==========================================

test("Automation Stability — Idempotency, Retries, Pause/Activate, 24h Window & Rate Limits", async (t) => {
  await t.test("prevents duplicate webhook execution via idempotencyKey and concurrent P2002 guard", async () => {
    clearAutomationRateLimits();
    let sendCalls = 0;

    // 1. Existing idempotency record found
    const dupMock = makeAutomationDbMock({ duplicateExisting: { id: "exec_existing" } });
    const res1 = await executeAutomationWorkflow(
      makeAutomation(),
      {
        organizationId: "org_a",
        triggerType: "incoming_message",
        eventId: "wamid_dup_1",
        contactId: "contact_1",
        messageContent: "Hello",
      },
      {
        db: dupMock.db,
        sendMessage: async () => {
          sendCalls += 1;
          return { success: true, messageId: "wamid_never" };
        },
        sleep: async () => {},
      }
    );
    assert.equal(res1.status, "skipped");
    assert.equal(sendCalls, 0);

    // 2. Concurrent P2002 unique constraint collision
    const raceMock = makeAutomationDbMock({ createExecutionError: { code: "P2002" } });
    const res2 = await executeAutomationWorkflow(
      makeAutomation(),
      {
        organizationId: "org_a",
        triggerType: "incoming_message",
        eventId: "wamid_race_1",
        contactId: "contact_1",
        messageContent: "Hello",
      },
      {
        db: raceMock.db,
        sendMessage: async () => {
          sendCalls += 1;
          return { success: true, messageId: "wamid_never_2" };
        },
        sleep: async () => {},
      }
    );
    assert.equal(res2.status, "skipped");
    assert.equal(sendCalls, 0);
  });

  await t.test("applies bounded retries on transient failures and fails honestly when exhausted", async () => {
    clearAutomationRateLimits();
    let attemptCount = 0;
    const retryMock = makeAutomationDbMock();

    const recovered = await executeAutomationWorkflow(
      makeAutomation({ maxRetries: 3 }),
      {
        organizationId: "org_a",
        triggerType: "incoming_message",
        eventId: "wamid_retry_recover",
        contactId: "contact_1",
        messageContent: "Hello",
      },
      {
        db: retryMock.db,
        sendMessage: async () => {
          attemptCount += 1;
          if (attemptCount === 1) {
            return { success: false, status: 503, error: "Temporary upstream failure" };
          }
          return { success: true, messageId: "wamid_ok_2" };
        },
        sleep: async () => {},
      }
    );
    assert.equal(recovered.status, "succeeded");
    assert.equal(attemptCount, 2);

    // Persistent transient errors stop strictly at maxRetries and mark execution FAILED (never succeeded)
    let persistentCalls = 0;
    const failedMock = makeAutomationDbMock();
    const exhausted = await executeAutomationWorkflow(
      makeAutomation({ maxRetries: 2 }),
      {
        organizationId: "org_a",
        triggerType: "incoming_message",
        eventId: "wamid_retry_exhaust",
        contactId: "contact_1",
        messageContent: "Hello",
      },
      {
        db: failedMock.db,
        sendMessage: async () => {
          persistentCalls += 1;
          return { success: false, status: 429, error: "Too many requests" };
        },
        sleep: async () => {},
      }
    );
    assert.equal(persistentCalls, 2);
    assert.equal(exhausted.status, "failed");
    assert.match(exhausted.errorMessage || "", /Too many requests/);

    // Non-retryable quota failure stops after 1 attempt
    let nonRetryCalls = 0;
    const quotaRes = await executeAutomationWorkflow(
      makeAutomation({ maxRetries: 4 }),
      {
        organizationId: "org_a",
        triggerType: "incoming_message",
        eventId: "wamid_quota_fail",
        contactId: "contact_1",
        messageContent: "Hello",
      },
      {
        db: makeAutomationDbMock().db,
        sendMessage: async () => {
          nonRetryCalls += 1;
          return { success: false, errorType: "quota_exceeded", error: "Monthly limit reached" };
        },
        sleep: async () => {},
      }
    );
    assert.equal(nonRetryCalls, 1);
    assert.equal(quotaRes.status, "failed");
  });

  await t.test("respects paused vs active lifecycle", async () => {
    clearAutomationRateLimits();
    let sent = 0;
    const pausedWorkflow = makeAutomation({ status: "paused" });
    const skipped = await executeAutomationWorkflow(
      pausedWorkflow,
      {
        organizationId: "org_a",
        triggerType: "incoming_message",
        eventId: "wamid_paused_1",
        contactId: "contact_1",
        messageContent: "Hi",
      },
      {
        db: makeAutomationDbMock().db,
        sendMessage: async () => {
          sent += 1;
          return { success: true, messageId: "wamid_should_not_send" };
        },
        sleep: async () => {},
      }
    );
    assert.equal(skipped.status, "skipped");
    assert.equal(sent, 0);

    // Fast status toggle activates workflow cleanly
    let storedStatus = "paused";
    const toggleDb = {
      automation: {
        findFirst: async () => ({
          ...pausedWorkflow,
          triggerConfig: JSON.stringify(pausedWorkflow.triggerConfig),
          conditions: JSON.stringify(pausedWorkflow.conditions),
          actions: JSON.stringify({ thenActions: pausedWorkflow.actions, elseActions: [] }),
          status: storedStatus,
        }),
        update: async ({ data }: { data: { status: string } }) => {
          storedStatus = data.status;
          return {
            ...pausedWorkflow,
            triggerConfig: JSON.stringify(pausedWorkflow.triggerConfig),
            conditions: JSON.stringify(pausedWorkflow.conditions),
            actions: JSON.stringify({ thenActions: pausedWorkflow.actions, elseActions: [] }),
            status: storedStatus,
          };
        },
      },
    };
    const activated = await updateOrganizationAutomation("org_a", "auto_1", { status: "active" }, toggleDb);
    assert.equal(activated.status, "active");

    // Dispatch executes only active workflows
    const dispatchMock = makeAutomationDbMock({
      activeAutomations: [
        {
          ...activated,
          triggerConfig: JSON.stringify(activated.triggerConfig),
          conditions: JSON.stringify(activated.conditions),
          actions: JSON.stringify({ thenActions: activated.actions, elseActions: [] }),
        },
      ],
    });
    const dispatched = await dispatchAutomationEvent(
      {
        organizationId: "org_a",
        triggerType: "incoming_message",
        eventId: "wamid_active_dispatch",
        contactId: "contact_1",
        messageContent: "Hi there",
      },
      {
        db: dispatchMock.db,
        sendMessage: async () => {
          sent += 1;
          return { success: true, messageId: "wamid_sent_active" };
        },
        sleep: async () => {},
      }
    );
    assert.equal(dispatched.length, 1);
    assert.equal(dispatched[0].status, "succeeded");
    assert.equal(sent, 1);
  });

  await t.test("blocks free-form automated replies when 24-hour WhatsApp window is closed or rate limit is exceeded", async () => {
    clearAutomationRateLimits();
    let sendCalls = 0;

    // 25 hours ago -> closed window
    const closedWindowMock = makeAutomationDbMock({
      lastInboundTimestamp: new Date(Date.now() - 25 * 60 * 60 * 1000),
    });

    const closedRes = await executeAutomationWorkflow(
      makeAutomation({ maxRetries: 3 }),
      {
        organizationId: "org_a",
        triggerType: "incoming_message",
        eventId: "wamid_window_closed",
        contactId: "contact_1",
        messageContent: "Old message",
      },
      {
        db: closedWindowMock.db,
        sendMessage: async () => {
          sendCalls += 1;
          return { success: true, messageId: "never" };
        },
        sleep: async () => {},
      }
    );
    assert.equal(closedRes.status, "failed");
    assert.equal(closedRes.actionResults[0].errorType, "window_closed");
    assert.equal(closedRes.actionResults[0].attempts, 1); // Non-retryable
    assert.equal(sendCalls, 0);

    // Rate limit enforcement (max 2 messages per contact per minute)
    const openMock = makeAutomationDbMock({
      lastInboundTimestamp: new Date(Date.now() - 2 * 60 * 1000),
    });
    const fixedNow = () => new Date("2026-12-01T10:00:00Z");

    const r1 = await executeAutomationWorkflow(
      makeAutomation(),
      { organizationId: "org_a", triggerType: "incoming_message", eventId: "rl_1", contactId: "contact_1" },
      {
        db: openMock.db,
        sendMessage: async () => ({ success: true, messageId: "m1" }),
        sleep: async () => {},
        now: fixedNow,
        maxMessagesPerContactPerMinute: 2,
      }
    );
    const r2 = await executeAutomationWorkflow(
      makeAutomation(),
      { organizationId: "org_a", triggerType: "incoming_message", eventId: "rl_2", contactId: "contact_1" },
      {
        db: openMock.db,
        sendMessage: async () => ({ success: true, messageId: "m2" }),
        sleep: async () => {},
        now: fixedNow,
        maxMessagesPerContactPerMinute: 2,
      }
    );
    const r3 = await executeAutomationWorkflow(
      makeAutomation(),
      { organizationId: "org_a", triggerType: "incoming_message", eventId: "rl_3", contactId: "contact_1" },
      {
        db: openMock.db,
        sendMessage: async () => ({ success: true, messageId: "m3" }),
        sleep: async () => {},
        now: fixedNow,
        maxMessagesPerContactPerMinute: 2,
      }
    );

    assert.equal(r1.status, "succeeded");
    assert.equal(r2.status, "succeeded");
    assert.equal(r3.status, "failed");
    assert.equal(r3.actionResults[0].errorType, "rate_limited");
  });
});
