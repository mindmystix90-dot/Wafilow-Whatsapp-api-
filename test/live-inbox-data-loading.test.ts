import test from "node:test";
import assert from "node:assert/strict";
import {
  listInboxConversations,
  listConversationMessages,
  createMessageSchemaSafe,
  persistIncomingWebhookMessage,
  processWebhookStatusUpdate,
} from "../lib/inbox-service";
import { sanitizeErrorForClient } from "../lib/db-errors";

interface MockContact {
  id: string;
  organizationId: string;
  environment: string;
  name: string;
  phoneNumber: string;
  waId?: string;
  tags: string | null;
  status: string;
  updatedAt: Date;
}

interface MockConversation {
  id: string;
  contactId: string;
  organizationId: string;
  environment: string;
  status: string;
  lastMessageAt: Date;
  assignedUserId?: string | null;
}

interface MockMessage {
  id: string;
  contactId: string;
  organizationId: string;
  environment: string;
  wamId: string | null;
  direction: "inbound" | "outbound";
  content: string;
  type: string;
  status: string;
  errorMessage: string | null;
  timestamp: Date;
  mediaAssetId?: string | null;
  mediaId?: string | null;
  mediaUrl?: string | null;
  mediaMimeType?: string | null;
  mediaFileName?: string | null;
}

interface MockUser {
  id: string;
  organizationId: string;
  name: string | null;
  email: string;
}

function makeP2022(column: string) {
  const err = new Error(`The column \`${column}\` does not exist in the current database.`) as Error & {
    code: string;
    meta?: Record<string, unknown>;
  };
  err.code = "P2022";
  err.meta = { column };
  return err;
}

/**
 * In-memory Prisma mock that accurately enforces:
 * - Prisma's real SQL behavior: calling create/update/findUnique/findMany WITHOUT `select`
 *   or with unmigrated columns in `select` throws P2022 when those columns are disabled!
 * - Multi-tenant filtering, environment isolation, and unique wamId P2002 constraints.
 */
function createInboxMockDb(options?: {
  missingMediaColumns?: boolean;
  missingAssignedUserColumn?: boolean;
  simulateDbOutage?: boolean;
  contacts?: MockContact[];
  conversations?: MockConversation[];
  messages?: MockMessage[];
  users?: MockUser[];
}) {
  const contacts: MockContact[] = [...(options?.contacts || [])];
  const conversations: MockConversation[] = [...(options?.conversations || [])];
  const messages: MockMessage[] = [...(options?.messages || [])];
  const users: MockUser[] = [...(options?.users || [])];

  const missingMedia = Boolean(options?.missingMediaColumns);
  const missingAssigned = Boolean(options?.missingAssignedUserColumn);
  const outage = Boolean(options?.simulateDbOutage);

  const checkOutage = () => {
    if (outage) {
      const err = new Error("Can't reach database server at `ep-prod.neon.tech:5432`") as Error & {
        code: string;
      };
      err.code = "P1001";
      throw err;
    }
  };

  const checkMessageSelect = (select?: Record<string, unknown>, data?: Record<string, unknown>) => {
    if (!missingMedia) return;
    // Mirror real Prisma behavior: omitting `select` selects ALL model columns including mediaAssetId!
    if (!select) {
      throw makeP2022("Message.mediaAssetId");
    }
    const mediaCols = ["mediaAssetId", "mediaId", "mediaUrl", "mediaMimeType", "mediaFileName"];
    for (const col of mediaCols) {
      if (select[col] || (data && data[col] !== undefined)) {
        throw makeP2022(`Message.${col}`);
      }
    }
  };

  const checkConversationSelect = (select?: Record<string, unknown>, data?: Record<string, unknown>) => {
    if (!missingAssigned) return;
    // Mirror real Prisma behavior: omitting `select` selects ALL model columns including assignedUserId!
    if (!select) {
      throw makeP2022("Conversation.assignedUserId");
    }
    if (select.assignedUserId || (data && data.assignedUserId !== undefined)) {
      throw makeP2022("Conversation.assignedUserId");
    }
  };

  const db = {
    _state: { contacts, conversations, messages, users },
    contact: {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      findMany: async (args: any) => {
        checkOutage();
        const where = args?.where || {};
        const orgId = where.organizationId;

        if (args?.select?.messages) {
          checkMessageSelect(args.select.messages.select);
        }
        if (args?.include?.messages) {
          checkMessageSelect(args.include.messages.select);
        }

        const matched = contacts.filter((c) => {
          if (orgId && c.organizationId !== orgId) return false;
          if (where.environment && c.environment !== where.environment) return false;
          if (Array.isArray(where.OR)) {
            const orMatch = where.OR.some((clause: Record<string, unknown>) => {
              if (clause.environment) return c.environment === clause.environment;
              if (clause.conversations && typeof clause.conversations === "object") {
                const some = (clause.conversations as { some?: { organizationId?: string; environment?: string } }).some;
                return conversations.some(
                  (conv) =>
                    conv.contactId === c.id &&
                    (!some?.organizationId || conv.organizationId === some.organizationId) &&
                    (!some?.environment || conv.environment === some.environment)
                );
              }
              if (clause.messages && typeof clause.messages === "object") {
                const some = (clause.messages as { some?: { organizationId?: string; environment?: string } }).some;
                return messages.some(
                  (msg) =>
                    msg.contactId === c.id &&
                    (!some?.organizationId || msg.organizationId === some.organizationId) &&
                    (!some?.environment || msg.environment === some.environment)
                );
              }
              return false;
            });
            if (!orMatch) return false;
          }
          return true;
        });

        const msgSelectCfg = args?.select?.messages || args?.include?.messages;
        const countWhere = args?.select?._count?.select?.messages?.where || args?.include?._count?.select?.messages?.where;

        return matched.map((c) => {
          const contactMsgs = messages
            .filter((m) => {
              if (m.contactId !== c.id) return false;
              const mw = msgSelectCfg?.where || {};
              if (mw.organizationId && m.organizationId !== mw.organizationId) return false;
              if (mw.environment && m.environment !== mw.environment) return false;
              return true;
            })
            .sort((a, b) => b.timestamp.getTime() - a.timestamp.getTime());

          const unreadCount = messages.filter((m) => {
            if (m.contactId !== c.id) return false;
            if (!countWhere) return false;
            if (countWhere.organizationId && m.organizationId !== countWhere.organizationId) return false;
            if (countWhere.environment && m.environment !== countWhere.environment) return false;
            if (countWhere.direction && m.direction !== countWhere.direction) return false;
            if (countWhere.status?.not && m.status === countWhere.status.not) return false;
            return true;
          }).length;

          return {
            ...c,
            messages: msgSelectCfg?.take ? contactMsgs.slice(0, msgSelectCfg.take) : contactMsgs,
            _count: { messages: unreadCount },
          };
        });
      },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      findUnique: async (args: any) => {
        checkOutage();
        const where = args?.where || {};
        if (where.id) return contacts.find((c) => c.id === where.id) || null;
        if (where.phoneNumber) return contacts.find((c) => c.phoneNumber === where.phoneNumber) || null;
        return null;
      },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      create: async (args: any) => {
        checkOutage();
        const row: MockContact = {
          id: `contact_${contacts.length + 1}`,
          organizationId: args.data.organizationId,
          environment: args.data.environment || "production",
          name: args.data.name,
          phoneNumber: args.data.phoneNumber,
          waId: args.data.waId,
          tags: args.data.tags ?? null,
          status: args.data.status || "active",
          updatedAt: new Date(),
        };
        contacts.push(row);
        return row;
      },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      update: async (args: any) => {
        checkOutage();
        const idx = contacts.findIndex((c) => c.id === args.where.id);
        if (idx === -1) throw new Error("Contact not found");
        contacts[idx] = { ...contacts[idx], ...args.data };
        return contacts[idx];
      },
    },
    conversation: {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      findMany: async (args: any) => {
        checkOutage();
        checkConversationSelect(args?.select);
        const where = args?.where || {};
        return conversations.filter((conv) => {
          if (where.organizationId && conv.organizationId !== where.organizationId) return false;
          if (where.environment && conv.environment !== where.environment) return false;
          if (where.contactId?.in && !where.contactId.in.includes(conv.contactId)) return false;
          return true;
        });
      },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      findFirst: async (args: any) => {
        checkOutage();
        checkConversationSelect(args?.select);
        const where = args?.where || {};
        return (
          conversations.find(
            (conv) =>
              (!where.contactId || conv.contactId === where.contactId) &&
              (!where.organizationId || conv.organizationId === where.organizationId) &&
              (!where.environment || conv.environment === where.environment)
          ) || null
        );
      },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      create: async (args: any) => {
        checkOutage();
        checkConversationSelect(args?.select, args?.data);
        const row: MockConversation = {
          id: `conv_${conversations.length + 1}`,
          contactId: args.data.contactId,
          organizationId: args.data.organizationId,
          environment: args.data.environment || "production",
          status: args.data.status || "open",
          lastMessageAt: args.data.lastMessageAt || new Date(),
          assignedUserId: args.data.assignedUserId ?? null,
        };
        conversations.push(row);
        return row;
      },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      update: async (args: any) => {
        checkOutage();
        checkConversationSelect(args?.select, args?.data);
        const idx = conversations.findIndex((c) => c.id === args.where.id);
        if (idx === -1) throw new Error("Conversation not found");
        conversations[idx] = { ...conversations[idx], ...args.data };
        return conversations[idx];
      },
    },
    message: {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      findMany: async (args: any) => {
        checkOutage();
        checkMessageSelect(args?.select);
        const where = args?.where || {};
        let rows = messages.filter((m) => {
          if (where.organizationId && m.organizationId !== where.organizationId) return false;
          if (where.environment && m.environment !== where.environment) return false;
          if (where.direction && m.direction !== where.direction) return false;
          if (typeof where.contactId === "string" && m.contactId !== where.contactId) return false;
          if (where.contactId?.in && !where.contactId.in.includes(m.contactId)) return false;
          return true;
        });
        const order = args?.orderBy?.timestamp === "desc" ? -1 : 1;
        rows = rows.sort((a, b) => (a.timestamp.getTime() - b.timestamp.getTime()) * order);
        if (Array.isArray(args?.distinct) && args.distinct.includes("contactId")) {
          const seen = new Set<string>();
          rows = rows.filter((r) => {
            if (seen.has(r.contactId)) return false;
            seen.add(r.contactId);
            return true;
          });
        }
        return rows;
      },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      findUnique: async (args: any) => {
        checkOutage();
        checkMessageSelect(args?.select);
        const where = args?.where || {};
        if (where.wamId) return messages.find((m) => m.wamId === where.wamId) || null;
        if (where.id) return messages.find((m) => m.id === where.id) || null;
        return null;
      },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      create: async (args: any) => {
        checkOutage();
        checkMessageSelect(args?.select, args?.data);
        if (args.data.wamId && messages.some((m) => m.wamId === args.data.wamId)) {
          const err = new Error("Unique constraint failed on the fields: (`wamId`)") as Error & {
            code: string;
          };
          err.code = "P2002";
          throw err;
        }
        const row: MockMessage = {
          id: `msg_${messages.length + 1}`,
          contactId: args.data.contactId,
          organizationId: args.data.organizationId,
          environment: args.data.environment || "production",
          wamId: args.data.wamId ?? null,
          direction: args.data.direction,
          content: args.data.content,
          type: args.data.type || "text",
          status: args.data.status || "sent",
          errorMessage: args.data.errorMessage ?? null,
          timestamp: args.data.timestamp || new Date(),
          mediaAssetId: args.data.mediaAssetId ?? null,
          mediaId: args.data.mediaId ?? null,
          mediaUrl: args.data.mediaUrl ?? null,
          mediaMimeType: args.data.mediaMimeType ?? null,
          mediaFileName: args.data.mediaFileName ?? null,
        };
        messages.push(row);
        return row;
      },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      update: async (args: any) => {
        checkOutage();
        checkMessageSelect(args?.select, args?.data);
        const idx = messages.findIndex((m) => m.id === args.where.id);
        if (idx === -1) throw new Error("Message not found");
        messages[idx] = { ...messages[idx], ...args.data };
        return messages[idx];
      },
    },
    user: {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      findMany: async (args: any) => {
        checkOutage();
        const where = args?.where || {};
        return users.filter(
          (u) =>
            (!where.organizationId || u.organizationId === where.organizationId) &&
            (!where.id?.in || where.id.in.includes(u.id))
        );
      },
    },
  };

  return db;
}

// ---------------------------------------------------------------------------
// 1. Existing Conversations Load + Latest Preview + Sorting + Missing Optional Columns
// ---------------------------------------------------------------------------
test("Live Inbox loads existing conversations accurately even when Message.mediaAssetId & Conversation.assignedUserId are missing (P2022)", async () => {
  const now = Date.now();
  const db = createInboxMockDb({
    missingMediaColumns: true,
    missingAssignedUserColumn: true,
    contacts: [
      {
        id: "c_older",
        organizationId: "org_a",
        environment: "production",
        name: "Rohan Sharma",
        phoneNumber: "919800000001",
        tags: "WhatsApp Inbound",
        status: "active",
        updatedAt: new Date(now - 60_000),
      },
      {
        id: "c_newer",
        organizationId: "org_a",
        environment: "production",
        name: "Ananya Verma",
        phoneNumber: "919800000002",
        tags: "Starred, VIP",
        status: "active",
        updatedAt: new Date(now - 120_000),
      },
    ],
    conversations: [
      {
        id: "conv_older",
        contactId: "c_older",
        organizationId: "org_a",
        environment: "production",
        status: "open",
        lastMessageAt: new Date(now - 30_000),
      },
      {
        id: "conv_newer",
        contactId: "c_newer",
        organizationId: "org_a",
        environment: "production",
        status: "open",
        lastMessageAt: new Date(now - 5_000),
      },
    ],
    messages: [
      {
        id: "m1",
        contactId: "c_older",
        organizationId: "org_a",
        environment: "production",
        wamId: "wamid.1",
        direction: "inbound",
        content: "First message from Rohan",
        type: "text",
        status: "delivered",
        errorMessage: null,
        timestamp: new Date(now - 30_000),
      },
      {
        id: "m2",
        contactId: "c_newer",
        organizationId: "org_a",
        environment: "production",
        wamId: "wamid.2",
        direction: "inbound",
        content: "Earlier question",
        type: "text",
        status: "read",
        errorMessage: null,
        timestamp: new Date(now - 20_000),
      },
      {
        id: "m3",
        contactId: "c_newer",
        organizationId: "org_a",
        environment: "production",
        wamId: "wamid.3",
        direction: "inbound",
        content: "Latest message preview from Ananya",
        type: "text",
        status: "delivered",
        errorMessage: null,
        timestamp: new Date(now - 5_000),
      },
    ],
  });

  const res = await listInboxConversations(
    { organizationId: "org_a", userId: "u_1", environment: "production" },
    db
  );

  assert.equal(res.conversations.length, 2);
  assert.equal(res.assignmentSupported, false, "Should cleanly detect unmigrated assignedUserId");
  assert.equal(res.counts.all, 2);
  assert.equal(res.counts.unread, 2);
  assert.equal(res.counts.starred, 1);

  // Sorted newest-first by latest message timestamp (Ananya before Rohan)
  assert.equal(res.conversations[0].id, "c_newer");
  assert.equal(res.conversations[0].conversationId, "conv_newer");
  assert.equal(res.conversations[0].name, "Ananya Verma");
  assert.equal(res.conversations[0].phone, "+919800000002");
  assert.equal(res.conversations[0].lastMessage, "Latest message preview from Ananya");
  assert.equal(res.conversations[0].isStarred, true);
  assert.equal(res.conversations[0].unread, 1);

  assert.equal(res.conversations[1].id, "c_older");
  assert.equal(res.conversations[1].conversationId, "conv_older");
  assert.equal(res.conversations[1].lastMessage, "First message from Rohan");

  // Message loading also succeeds when Message.mediaAssetId is missing
  const msgRes = await listConversationMessages(
    { organizationId: "org_a", contactId: "c_newer", environment: "production" },
    db
  );
  assert.equal(msgRes.ok, true);
  if (msgRes.ok) {
    assert.equal(msgRes.data.mediaColumnsAvailable, false);
    assert.equal(msgRes.data.messages.length, 2);
    assert.equal(msgRes.data.messages[0].text, "Earlier question");
    assert.equal(msgRes.data.messages[1].text, "Latest message preview from Ananya");
    assert.equal(msgRes.data.customerWindow.isOpen, true);
  }
});

// ---------------------------------------------------------------------------
// 2. Genuine Empty Workspace
// ---------------------------------------------------------------------------
test("Empty workspace returns an actual empty conversations list with zero counts", async () => {
  const db = createInboxMockDb({ contacts: [], conversations: [], messages: [] });
  const res = await listInboxConversations(
    { organizationId: "org_empty", userId: "u_1", environment: "production" },
    db
  );
  assert.deepEqual(res.conversations, []);
  assert.deepEqual(res.counts, { all: 0, unread: 0, starred: 0 });
  assert.equal(res.pagination.total, 0);
  assert.equal(res.pagination.totalPages, 1);
  assert.equal(res.pagination.hasMore, false);
});

// ---------------------------------------------------------------------------
// 3. Multi-Tenant Isolation (Org A cannot read Org B's conversations or messages)
// ---------------------------------------------------------------------------
test("Organization A cannot read Organization B's conversations or messages", async () => {
  const now = new Date();
  const db = createInboxMockDb({
    contacts: [
      {
        id: "c_org_a",
        organizationId: "org_a",
        environment: "production",
        name: "Org A Customer",
        phoneNumber: "919111111111",
        tags: null,
        status: "active",
        updatedAt: now,
      },
      {
        id: "c_org_b",
        organizationId: "org_b",
        environment: "production",
        name: "Org B Secret Customer",
        phoneNumber: "919222222222",
        tags: null,
        status: "active",
        updatedAt: now,
      },
    ],
    messages: [
      {
        id: "m_b",
        contactId: "c_org_b",
        organizationId: "org_b",
        environment: "production",
        wamId: "wamid.b1",
        direction: "inbound",
        content: "Confidential Org B message",
        type: "text",
        status: "delivered",
        errorMessage: null,
        timestamp: now,
      },
    ],
  });

  const orgAList = await listInboxConversations(
    { organizationId: "org_a", userId: "u_a", environment: "production" },
    db
  );
  assert.equal(orgAList.conversations.length, 1);
  assert.equal(orgAList.conversations[0].id, "c_org_a");
  assert.equal(orgAList.conversations.some((c) => c.id === "c_org_b"), false);

  const crossTenantMessages = await listConversationMessages(
    { organizationId: "org_a", contactId: "c_org_b", environment: "production" },
    db
  );
  assert.equal(crossTenantMessages.ok, false);
  if (!crossTenantMessages.ok) {
    assert.equal(crossTenantMessages.status, 403);
  }
});

// ---------------------------------------------------------------------------
// 4. Production and Sandbox Separation (including shared contact phone numbers)
// ---------------------------------------------------------------------------
test("Production and sandbox conversations and messages remain strictly separated", async () => {
  const now = new Date();
  const db = createInboxMockDb({
    contacts: [
      {
        id: "c_shared",
        organizationId: "org_a",
        // Even if Contact.environment was previously set to 'sandbox', production conversations must still load!
        environment: "sandbox",
        name: "Shared Number",
        phoneNumber: "919876543210",
        tags: null,
        status: "active",
        updatedAt: now,
      },
      {
        id: "c_sandbox_only",
        organizationId: "org_a",
        environment: "sandbox",
        name: "Sandbox Only",
        phoneNumber: "919000000999",
        tags: null,
        status: "active",
        updatedAt: now,
      },
    ],
    conversations: [
      {
        id: "conv_prod",
        contactId: "c_shared",
        organizationId: "org_a",
        environment: "production",
        status: "open",
        lastMessageAt: now,
      },
      {
        id: "conv_sbx",
        contactId: "c_shared",
        organizationId: "org_a",
        environment: "sandbox",
        status: "open",
        lastMessageAt: now,
      },
    ],
    messages: [
      {
        id: "m_prod",
        contactId: "c_shared",
        organizationId: "org_a",
        environment: "production",
        wamId: "wamid.prod1",
        direction: "inbound",
        content: "Real Production Order",
        type: "text",
        status: "delivered",
        errorMessage: null,
        timestamp: now,
      },
      {
        id: "m_sbx",
        contactId: "c_shared",
        organizationId: "org_a",
        environment: "sandbox",
        wamId: "wamid.sbx1",
        direction: "inbound",
        content: "Sandbox Test Ping",
        type: "text",
        status: "delivered",
        errorMessage: null,
        timestamp: now,
      },
    ],
  });

  const prodList = await listInboxConversations(
    { organizationId: "org_a", userId: "u_a", environment: "production" },
    db
  );
  assert.equal(prodList.conversations.length, 1);
  assert.equal(prodList.conversations[0].id, "c_shared");
  assert.equal(prodList.conversations[0].lastMessage, "Real Production Order");

  const sbxList = await listInboxConversations(
    { organizationId: "org_a", userId: "u_a", environment: "sandbox" },
    db
  );
  assert.equal(sbxList.conversations.length, 2);
  const sbxShared = sbxList.conversations.find((c) => c.id === "c_shared");
  assert.equal(sbxShared?.lastMessage, "Sandbox Test Ping");

  const prodMsgs = await listConversationMessages(
    { organizationId: "org_a", contactId: "c_shared", environment: "production" },
    db
  );
  assert.equal(prodMsgs.ok, true);
  if (prodMsgs.ok) {
    assert.equal(prodMsgs.data.messages.length, 1);
    assert.equal(prodMsgs.data.messages[0].text, "Real Production Order");
  }
});

// ---------------------------------------------------------------------------
// 5. Unread, Starred, Assignment Filters & Pagination
// ---------------------------------------------------------------------------
test("Unread, starred, assignment filters and pagination work accurately", async () => {
  const base = Date.now();
  const contacts: MockContact[] = [];
  const conversations: MockConversation[] = [];
  const messages: MockMessage[] = [];

  for (let i = 1; i <= 5; i++) {
    contacts.push({
      id: `c_${i}`,
      organizationId: "org_p",
      environment: "production",
      name: `Customer ${i}`,
      phoneNumber: `91980000010${i}`,
      tags: i % 2 === 0 ? "Starred" : "WhatsApp",
      status: "active",
      updatedAt: new Date(base + i * 1000),
    });
    conversations.push({
      id: `conv_${i}`,
      contactId: `c_${i}`,
      organizationId: "org_p",
      environment: "production",
      status: "open",
      lastMessageAt: new Date(base + i * 1000),
      assignedUserId: i <= 2 ? "agent_1" : null,
    });
    messages.push({
      id: `m_${i}`,
      contactId: `c_${i}`,
      organizationId: "org_p",
      environment: "production",
      wamId: `wamid.p_${i}`,
      direction: "inbound",
      content: `Hello #${i}`,
      type: "text",
      status: i <= 3 ? "delivered" : "read", // c_1, c_2, c_3 are unread
      errorMessage: null,
      timestamp: new Date(base + i * 1000),
    });
  }

  const db = createInboxMockDb({
    contacts,
    conversations,
    messages,
    users: [{ id: "agent_1", organizationId: "org_p", name: "Priya", email: "priya@wafilow.in" }],
  });

  // Page 1 & Page 2 pagination (limit 2 across 5 total)
  const page1 = await listInboxConversations(
    { organizationId: "org_p", userId: "agent_1", environment: "production", page: 1, limit: 2 },
    db
  );
  assert.equal(page1.conversations.length, 2);
  assert.equal(page1.pagination.total, 5);
  assert.equal(page1.pagination.totalPages, 3);
  assert.equal(page1.pagination.hasMore, true);
  assert.equal(page1.conversations[0].id, "c_5"); // newest first

  const page3 = await listInboxConversations(
    { organizationId: "org_p", userId: "agent_1", environment: "production", page: 3, limit: 2 },
    db
  );
  assert.equal(page3.conversations.length, 1);
  assert.equal(page3.pagination.hasMore, false);
  assert.equal(page3.conversations[0].id, "c_1");

  // Unread filter
  const unreadRes = await listInboxConversations(
    { organizationId: "org_p", userId: "agent_1", environment: "production", tab: "unread" },
    db
  );
  assert.equal(unreadRes.conversations.length, 3);
  assert.equal(unreadRes.counts.unread, 3);

  // Starred filter
  const starredRes = await listInboxConversations(
    { organizationId: "org_p", userId: "agent_1", environment: "production", tab: "starred" },
    db
  );
  assert.equal(starredRes.conversations.length, 2);
  assert.equal(starredRes.counts.starred, 2);

  // Assignment filter ("me" and "unassigned")
  const assignedToMe = await listInboxConversations(
    { organizationId: "org_p", userId: "agent_1", environment: "production", assignedTo: "me" },
    db
  );
  assert.equal(assignedToMe.conversations.length, 2);
  assert.equal(assignedToMe.conversations[0].assignedUserName, "Priya");

  const unassigned = await listInboxConversations(
    { organizationId: "org_p", userId: "agent_1", environment: "production", assignedTo: "unassigned" },
    db
  );
  assert.equal(unassigned.conversations.length, 3);
});

// ---------------------------------------------------------------------------
// 6. Webhook Inbound Persistence, Idempotency & Status Updates WITHOUT Optional Columns
// ---------------------------------------------------------------------------
test("Inbound webhook persists contact/conversation/message, deduplicates retries, and updates outbound statuses even when optional columns are missing (P2022)", async () => {
  const db = createInboxMockDb({
    missingMediaColumns: true,
    missingAssignedUserColumn: true,
  });

  const t1 = new Date("2026-12-06T08:00:00.000Z");
  const first = await persistIncomingWebhookMessage(
    {
      wamId: "wamid.inbound.001",
      orgId: "org_w",
      environment: "production",
      targetCustomerPhone: "919876500001",
      contactName: "Vikram Patel",
      direction: "inbound",
      contentText: "Hi, is my order ready?",
      msgType: "text",
      status: "delivered",
      msgTimestamp: t1,
      contactTag: "WhatsApp Inbound",
      // Optional media metadata present on webhook payload — must gracefully degrade on P2022!
      mediaId: "meta_media_123",
    },
    db
  );

  assert.equal(first.skipped, false);
  assert.equal(first.isNewContact, true);
  assert.equal(db._state.contacts.length, 1);
  assert.equal(db._state.conversations.length, 1);
  assert.equal(db._state.messages.length, 1);
  assert.equal(db._state.conversations[0].lastMessageAt.toISOString(), t1.toISOString());

  // Duplicate webhook delivery with same wamId must NOT create a second message
  const duplicate = await persistIncomingWebhookMessage(
    {
      wamId: "wamid.inbound.001",
      orgId: "org_w",
      environment: "production",
      targetCustomerPhone: "919876500001",
      contactName: "Vikram Patel",
      direction: "inbound",
      contentText: "Hi, is my order ready?",
      msgType: "text",
      status: "delivered",
      msgTimestamp: t1,
      contactTag: "WhatsApp Inbound",
    },
    db
  );
  assert.equal(duplicate.skipped, true);
  assert.equal(duplicate.reason, "duplicate");
  assert.equal(db._state.messages.length, 1);

  // Second inbound message updates conversation lastMessageAt
  const t2 = new Date("2026-12-06T08:05:00.000Z");
  const second = await persistIncomingWebhookMessage(
    {
      wamId: "wamid.inbound.002",
      orgId: "org_w",
      environment: "production",
      targetCustomerPhone: "919876500001",
      contactName: "Vikram Patel",
      direction: "inbound",
      contentText: "Please confirm.",
      msgType: "text",
      status: "delivered",
      msgTimestamp: t2,
      contactTag: "WhatsApp Inbound",
    },
    db
  );
  assert.equal(second.skipped, false);
  assert.equal(second.isNewContact, false);
  assert.equal(db._state.messages.length, 2);
  assert.equal(db._state.conversations[0].lastMessageAt.toISOString(), t2.toISOString());

  // Outbound message created via createMessageSchemaSafe succeeds without optional media columns
  await createMessageSchemaSafe(
    {
      contactId: first.contactId!,
      organizationId: "org_w",
      environment: "production",
      wamId: "wamid.outbound.001",
      direction: "outbound",
      content: "Yes, shipping today!",
      type: "text",
      status: "sent",
      mediaId: "ignored_when_unmigrated",
    },
    db
  );

  // Outbound status updates: delivered -> read -> failed (and cross-org rejection)
  for (const nextStatus of ["sent", "delivered", "read", "failed"] as const) {
    const res = await processWebhookStatusUpdate(
      {
        wamId: "wamid.outbound.001",
        orgId: "org_w",
        environment: "production",
        newStatus: nextStatus,
        errorMessage: nextStatus === "failed" ? "Message undeliverable" : undefined,
      },
      db
    );
    assert.equal(res.updated, true);
    const updatedRow = db._state.messages.find((m) => m.wamId === "wamid.outbound.001");
    assert.equal(updatedRow?.status, nextStatus);
  }

  // Cross-tenant status update must be blocked
  const crossOrgStatus = await processWebhookStatusUpdate(
    {
      wamId: "wamid.outbound.001",
      orgId: "org_other",
      environment: "production",
      newStatus: "read",
    },
    db
  );
  assert.equal(crossOrgStatus.updated, false);
  assert.equal(crossOrgStatus.reason, "org_mismatch");
});

// ---------------------------------------------------------------------------
// 7. Database Errors Are Reported — NEVER Disguised as Empty Results
// ---------------------------------------------------------------------------
test("Real database outages throw errors instead of silently returning empty results", async () => {
  const outageDb = createInboxMockDb({ simulateDbOutage: true });

  await assert.rejects(
    async () =>
      listInboxConversations(
        { organizationId: "org_a", userId: "u_1", environment: "production" },
        outageDb
      ),
    (err: unknown) => {
      const sanitized = sanitizeErrorForClient(err);
      assert.equal(sanitized.statusCode, 503);
      assert.doesNotMatch(sanitized.message, /neon\.tech|prisma|P1001/i);
      return true;
    }
  );

  await assert.rejects(
    async () =>
      listConversationMessages(
        { organizationId: "org_a", contactId: "c_1", environment: "production" },
        outageDb
      ),
    (err: unknown) => {
      const sanitized = sanitizeErrorForClient(err);
      assert.equal(sanitized.statusCode, 503);
      return true;
    }
  );

  await assert.rejects(
    async () =>
      persistIncomingWebhookMessage(
        {
          wamId: "wamid.outage.1",
          orgId: "org_a",
          environment: "production",
          targetCustomerPhone: "919876543210",
          contactName: "Test",
          direction: "inbound",
          contentText: "Hello",
          msgType: "text",
          status: "delivered",
          msgTimestamp: new Date(),
          contactTag: "WhatsApp Inbound",
        },
        outageDb
      ),
    (err: unknown) => {
      assert.equal((err as { code?: string })?.code, "P1001");
      return true;
    }
  );
});
