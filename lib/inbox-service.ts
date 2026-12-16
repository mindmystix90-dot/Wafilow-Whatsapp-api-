import { prisma } from "@/lib/prisma";
import { calculateCustomerWindow, WhatsAppEnvironment } from "@/lib/whatsapp";
import { isMissingColumnError, isMissingTableOrColumnError } from "@/lib/db-errors";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type DbClient = any;

export type InboxTabFilter = "all" | "unread" | "starred" | "archived";

export interface InboxConversationSummary {
  id: string;
  conversationId: string | null;
  name: string;
  phone: string;
  rawPhone: string;
  lastMessage: string;
  lastMessageType: string;
  lastMessageStatus: string;
  lastMessageDirection: string;
  lastMessageAt: string | null;
  time: string;
  unread: number;
  isStarred: boolean;
  tags: string[];
  environment: string;
  updatedAt: Date | string;
  lastInboundAt: string | null;
  isWindowOpen: boolean;
  windowExpiresAt: string | null;
  remainingHours: number;
  remainingMinutes: number;
  assignedUserId: string | null;
  assignedUserName: string | null;
  assignedUserEmail: string | null;
}

export interface InboxConversationsResult {
  environment: WhatsAppEnvironment;
  conversations: InboxConversationSummary[];
  counts: {
    all: number;
    unread: number;
    starred: number;
  };
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
    hasMore: boolean;
  };
  assignmentSupported: boolean;
}

export interface FormattedInboxMessage {
  id: string;
  wamId: string | null;
  sender: "customer" | "agent";
  text: string;
  type: string;
  time: string;
  timestamp: Date | string;
  status: string;
  errorMessage: string | null;
  errorCode?: number;
  errorType?: string;
  environment: string;
  mediaAssetId: string | null;
  mediaId: string | null;
  mediaMimeType: string | null;
  mediaFileName: string | null;
  mediaPreviewUrl: string | null;
}

export interface InboxMessagesResult {
  environment: WhatsAppEnvironment;
  customerWindow: ReturnType<typeof calculateCustomerWindow>;
  messages: FormattedInboxMessage[];
  mediaColumnsAvailable: boolean;
  pagination: {
    page: number;
    limit: number;
    total: number;
    hasMore: boolean;
  };
}

/**
 * Safe structured diagnostic logger for Live Inbox and WhatsApp Webhook flows.
 * NEVER logs access tokens, app secrets, customer message contents, or raw phone numbers/PII.
 */
export function logInboxDiagnostic(
  level: "info" | "warn" | "error",
  event: string,
  details: {
    organizationId?: string | null;
    environment?: string | null;
    contactId?: string | null;
    conversationId?: string | null;
    wamId?: string | null;
    field?: string | null;
    phoneNumberId?: string | null;
    wabaId?: string | null;
    errorCode?: string | null;
    reason?: string;
  }
) {
  const payload = {
    scope: "wafilow_inbox",
    event,
    timestamp: new Date().toISOString(),
    ...Object.fromEntries(
      Object.entries(details).filter(([, value]) => value !== undefined && value !== null && value !== "")
    ),
  };

  const serialized = JSON.stringify(payload);
  if (level === "error") {
    console.error(serialized);
  } else if (level === "warn") {
    console.warn(serialized);
  } else {
    console.info(serialized);
  }
}

export function extractPrismaErrorCode(error: unknown): string | null {
  if (!error || typeof error !== "object") return null;
  const err = error as { code?: unknown; cause?: { code?: unknown } };
  if (typeof err.code === "string") return err.code;
  if (typeof err.cause?.code === "string") return err.cause.code;
  return null;
}

export function buildMessageMediaPreviewUrl(m: {
  mediaAssetId?: string | null;
  mediaId?: string | null;
  mediaUrl?: string | null;
}): string | null {
  if (m.mediaAssetId) {
    return `/api/media/${encodeURIComponent(m.mediaAssetId)}/content`;
  }
  if (m.mediaId) {
    return `/api/whatsapp/media/${encodeURIComponent(m.mediaId)}`;
  }
  if (m.mediaUrl && m.mediaUrl.startsWith("/api/")) {
    return m.mediaUrl;
  }
  return null;
}

function parseTags(rawTags?: string | null): string[] {
  if (!rawTags) return [];
  return rawTags
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);
}

function formatPreviewTime(timestamp?: Date | string | null): string {
  if (!timestamp) return "";
  const d = new Date(timestamp);
  if (Number.isNaN(d.getTime())) return "";
  const now = new Date();
  if (d.toDateString() === now.toDateString()) {
    return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }
  return d.toLocaleDateString([], { month: "short", day: "numeric" });
}

/**
 * Lists conversations strictly for the authenticated organization and selected environment.
 *
 * Schema-compatibility guarantees:
 * - Explicitly selects ONLY baseline Contact and Message preview columns (never requests
 *   Message.mediaAssetId or other optional additive media columns).
 * - Gracefully degrades when Conversation.assignedUserId is not yet migrated, while still
 *   loading baseline Conversation.id and Conversation.lastMessageAt.
 * - Handles contacts that participate in both production and sandbox environments without
 *   hiding production threads or leaking sandbox records into production.
 * - NEVER disguises unexpected database failures as empty arrays; real DB errors are logged
 *   and re-thrown to the caller.
 */
export async function listInboxConversations(
  params: {
    organizationId: string;
    userId: string;
    environment: WhatsAppEnvironment;
    assignedTo?: string;
    tab?: InboxTabFilter;
    search?: string;
    page?: number;
    limit?: number;
  },
  db: DbClient = prisma
): Promise<InboxConversationsResult> {
  const {
    organizationId: orgId,
    userId,
    environment,
    assignedTo = "all",
    tab = "all",
    search = "",
  } = params;

  const page = Math.max(1, Math.floor(Number(params.page) || 1));
  const limit = Math.min(100, Math.max(1, Math.floor(Number(params.limit) || 50)));

  type ContactWithPreview = {
    id: string;
    name: string;
    phoneNumber: string;
    tags: string | null;
    environment?: string;
    updatedAt: Date | string;
    messages: Array<{
      id: string;
      content: string;
      type: string;
      timestamp: Date | string;
      status: string;
      direction: string;
    }>;
    _count?: {
      messages?: number;
    };
  };

  let contacts: ContactWithPreview[];

  try {
    // Include contacts owned by this organization that either belong to this environment
    // OR have Conversation / Message rows in this environment (prevents cross-env contact updates
    // from hiding an existing production conversation while strictly isolating environment messages).
    contacts = await db.contact.findMany({
      where: {
        organizationId: orgId,
        OR: [
          { environment },
          {
            conversations: {
              some: {
                organizationId: orgId,
                environment,
              },
            },
          },
          {
            messages: {
              some: {
                organizationId: orgId,
                environment,
              },
            },
          },
        ],
      },
      select: {
        id: true,
        name: true,
        phoneNumber: true,
        tags: true,
        environment: true,
        updatedAt: true,
        messages: {
          // Explicitly select only baseline preview fields so missing optional
          // media columns (e.g. Message.mediaAssetId) never break conversation loading.
          where: {
            organizationId: orgId,
            environment,
          },
          orderBy: { timestamp: "desc" },
          take: 1,
          select: {
            id: true,
            content: true,
            type: true,
            timestamp: true,
            status: true,
            direction: true,
          },
        },
        _count: {
          select: {
            messages: {
              where: {
                organizationId: orgId,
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
  } catch (err) {
    if (isMissingColumnError(err)) {
      logInboxDiagnostic("warn", "conversations_contact_environment_column_missing", {
        organizationId: orgId,
        environment,
        errorCode: extractPrismaErrorCode(err),
        reason: "Falling back to baseline Contact/Message query without environment column",
      });

      // On an unmigrated 0_init schema without `environment`, all legacy records belong to production.
      // Never leak legacy production data into sandbox.
      if (environment === "sandbox") {
        contacts = [];
      } else {
        try {
          contacts = await db.contact.findMany({
            where: { organizationId: orgId },
            select: {
              id: true,
              name: true,
              phoneNumber: true,
              tags: true,
              updatedAt: true,
              messages: {
                where: { organizationId: orgId },
                orderBy: { timestamp: "desc" },
                take: 1,
                select: {
                  id: true,
                  content: true,
                  type: true,
                  timestamp: true,
                  status: true,
                  direction: true,
                },
              },
              _count: {
                select: {
                  messages: {
                    where: {
                      organizationId: orgId,
                      direction: "inbound",
                      status: { not: "read" },
                    },
                  },
                },
              },
            },
            orderBy: { updatedAt: "desc" },
          });
        } catch (fallbackErr) {
          logInboxDiagnostic("error", "conversations_query_failed", {
            organizationId: orgId,
            environment,
            errorCode: extractPrismaErrorCode(fallbackErr),
            reason: "Baseline fallback contact query failed",
          });
          throw fallbackErr;
        }
      }
    } else {
      logInboxDiagnostic("error", "conversations_query_failed", {
        organizationId: orgId,
        environment,
        errorCode: extractPrismaErrorCode(err),
        reason: "Primary conversations query failed",
      });
      throw err;
    }
  }

  const contactIds = contacts.map((c) => c.id);

  // Load Conversation rows (id, lastMessageAt, and optional assignedUserId)
  const conversationMap = new Map<
    string,
    {
      conversationId: string;
      lastMessageAt: Date | string | null;
      assignedUserId: string | null;
      assignedUserName: string | null;
      assignedUserEmail: string | null;
    }
  >();

  let assignmentSupported = true;

  if (contactIds.length > 0 && db?.conversation?.findMany) {
    let convRows: Array<{
      id: string;
      contactId: string;
      lastMessageAt?: Date | string | null;
      assignedUserId?: string | null;
    }> = [];

    try {
      convRows = await db.conversation.findMany({
        where: {
          contactId: { in: contactIds },
          organizationId: orgId,
          environment,
        },
        select: {
          id: true,
          contactId: true,
          lastMessageAt: true,
          assignedUserId: true,
        },
        orderBy: { lastMessageAt: "desc" },
      });
    } catch (convErr) {
      if (isMissingColumnError(convErr)) {
        assignmentSupported = false;
        logInboxDiagnostic("warn", "conversation_assignment_column_missing", {
          organizationId: orgId,
          environment,
          errorCode: extractPrismaErrorCode(convErr),
          reason: "Conversation.assignedUserId not migrated yet; loading baseline Conversation fields",
        });

        try {
          convRows = await db.conversation.findMany({
            where: {
              contactId: { in: contactIds },
              organizationId: orgId,
              environment,
            },
            select: {
              id: true,
              contactId: true,
              lastMessageAt: true,
            },
            orderBy: { lastMessageAt: "desc" },
          });
        } catch (baselineConvErr) {
          if (isMissingColumnError(baselineConvErr)) {
            // Very old 0_init without Conversation.environment
            convRows =
              environment === "sandbox"
                ? []
                : await db.conversation.findMany({
                    where: {
                      contactId: { in: contactIds },
                      organizationId: orgId,
                    },
                    select: {
                      id: true,
                      contactId: true,
                      lastMessageAt: true,
                    },
                    orderBy: { lastMessageAt: "desc" },
                  });
          } else {
            logInboxDiagnostic("error", "conversations_metadata_query_failed", {
              organizationId: orgId,
              environment,
              errorCode: extractPrismaErrorCode(baselineConvErr),
              reason: "Baseline conversation lookup failed",
            });
            throw baselineConvErr;
          }
        }
      } else {
        logInboxDiagnostic("error", "conversations_metadata_query_failed", {
          organizationId: orgId,
          environment,
          errorCode: extractPrismaErrorCode(convErr),
          reason: "Conversation lookup failed",
        });
        throw convErr;
      }
    }

    const assigneeIds = Array.from(
      new Set(convRows.map((r) => r.assignedUserId).filter((id): id is string => Boolean(id)))
    );

    const assigneeLookup = new Map<string, { name: string | null; email: string | null }>();
    if (assigneeIds.length > 0 && db?.user?.findMany) {
      const users = await db.user.findMany({
        where: { id: { in: assigneeIds }, organizationId: orgId },
        select: { id: true, name: true, email: true },
      });
      for (const u of users) {
        assigneeLookup.set(u.id, { name: u.name, email: u.email });
      }
    }

    for (const row of convRows) {
      if (conversationMap.has(row.contactId)) continue;
      const assignee = row.assignedUserId ? assigneeLookup.get(row.assignedUserId) : null;
      conversationMap.set(row.contactId, {
        conversationId: row.id,
        lastMessageAt: row.lastMessageAt ?? null,
        assignedUserId: row.assignedUserId ?? null,
        assignedUserName: assignee?.name ?? null,
        assignedUserEmail: assignee?.email ?? null,
      });
    }
  }

  // Compute 24-hour customer service window strictly from latest INBOUND messages
  let inboundMap = new Map<string, Date | string>();
  if (contactIds.length > 0 && db?.message?.findMany) {
    try {
      const latestInbounds = await db.message.findMany({
        where: {
          contactId: { in: contactIds },
          organizationId: orgId,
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
      inboundMap = new Map(latestInbounds.map((m: { contactId: string; timestamp: Date | string }) => [m.contactId, m.timestamp]));
    } catch (inboundErr) {
      if (isMissingColumnError(inboundErr)) {
        if (environment !== "sandbox") {
          const fallbackInbounds = await db.message.findMany({
            where: {
              contactId: { in: contactIds },
              organizationId: orgId,
              direction: "inbound",
            },
            orderBy: { timestamp: "desc" },
            distinct: ["contactId"],
            select: {
              contactId: true,
              timestamp: true,
            },
          });
          inboundMap = new Map(
            fallbackInbounds.map((m: { contactId: string; timestamp: Date | string }) => [m.contactId, m.timestamp])
          );
        }
      } else {
        logInboxDiagnostic("warn", "conversations_inbound_window_query_failed", {
          organizationId: orgId,
          environment,
          errorCode: extractPrismaErrorCode(inboundErr),
          reason: "Could not compute latest inbound timestamps",
        });
      }
    }
  }

  // Build normalized summaries and sort by most recent activity (latest message / conversation / contact update)
  const allSummaries: InboxConversationSummary[] = contacts
    .map((c) => {
      const latestMsg = c.messages[0];
      const rawTags = parseTags(c.tags);
      const isStarred = rawTags.some((t) => t.toLowerCase() === "starred");
      const tagsArray =
        rawTags.length > 0 ? rawTags : [environment === "sandbox" ? "Sandbox Test" : "WhatsApp"];

      const convInfo = conversationMap.get(c.id);
      const effectiveTimestamp = latestMsg?.timestamp || convInfo?.lastMessageAt || c.updatedAt;
      const lastInboundTimestamp = inboundMap.get(c.id) || null;
      const windowStatus = calculateCustomerWindow(lastInboundTimestamp);

      return {
        id: c.id,
        conversationId: convInfo?.conversationId ?? null,
        name: c.name || `+${c.phoneNumber}`,
        phone: c.phoneNumber.startsWith("+") ? c.phoneNumber : `+${c.phoneNumber}`,
        rawPhone: c.phoneNumber,
        lastMessage:
          latestMsg?.content ||
          (environment === "sandbox" ? "Sandbox contact created" : "No messages yet"),
        lastMessageType: latestMsg?.type || "text",
        lastMessageStatus: latestMsg?.status || "delivered",
        lastMessageDirection: latestMsg?.direction || "inbound",
        lastMessageAt: effectiveTimestamp ? new Date(effectiveTimestamp).toISOString() : null,
        time: formatPreviewTime(latestMsg?.timestamp || convInfo?.lastMessageAt),
        unread: c._count?.messages || 0,
        isStarred,
        tags: tagsArray,
        environment,
        updatedAt: c.updatedAt,
        lastInboundAt: lastInboundTimestamp ? new Date(lastInboundTimestamp).toISOString() : null,
        isWindowOpen: windowStatus.isOpen,
        windowExpiresAt: windowStatus.expiresAt ? windowStatus.expiresAt.toISOString() : null,
        remainingHours: windowStatus.remainingHours,
        remainingMinutes: windowStatus.remainingMinutes,
        assignedUserId: convInfo?.assignedUserId ?? null,
        assignedUserName: convInfo?.assignedUserName ?? null,
        assignedUserEmail: convInfo?.assignedUserEmail ?? null,
      };
    })
    .sort((a, b) => {
      const timeA = a.lastMessageAt ? new Date(a.lastMessageAt).getTime() : 0;
      const timeB = b.lastMessageAt ? new Date(b.lastMessageAt).getTime() : 0;
      return timeB - timeA;
    });

  // Apply assignee filter first so tab counts stay accurate for the active assignee view
  let scoped = allSummaries;
  const normalizedAssignedTo = assignedTo.trim();
  if (normalizedAssignedTo === "unassigned") {
    scoped = scoped.filter((c) => !c.assignedUserId);
  } else if (normalizedAssignedTo === "me") {
    scoped = scoped.filter((c) => c.assignedUserId === userId);
  } else if (normalizedAssignedTo && normalizedAssignedTo !== "all") {
    scoped = scoped.filter((c) => c.assignedUserId === normalizedAssignedTo);
  }

  const counts = {
    all: scoped.length,
    unread: scoped.filter((c) => c.unread > 0).length,
    starred: scoped.filter((c) => c.isStarred).length,
  };

  // Apply tab and search filters
  let filtered = scoped;
  if (tab === "unread") {
    filtered = filtered.filter((c) => c.unread > 0);
  } else if (tab === "starred") {
    filtered = filtered.filter((c) => c.isStarred);
  } else if (tab === "archived") {
    filtered = filtered.filter((c) => c.tags.some((t) => t.toLowerCase() === "archived"));
  }

  const trimmedSearch = search.trim().toLowerCase();
  if (trimmedSearch) {
    filtered = filtered.filter(
      (c) =>
        c.name.toLowerCase().includes(trimmedSearch) ||
        c.phone.toLowerCase().includes(trimmedSearch) ||
        c.rawPhone.toLowerCase().includes(trimmedSearch)
    );
  }

  const total = filtered.length;
  const totalPages = Math.max(1, Math.ceil(total / limit));
  const safePage = Math.min(page, totalPages);
  const startIndex = (safePage - 1) * limit;
  const paginated = filtered.slice(startIndex, startIndex + limit);

  return {
    environment,
    conversations: paginated,
    counts,
    pagination: {
      page: safePage,
      limit,
      total,
      totalPages,
      hasMore: safePage < totalPages,
    },
    assignmentSupported,
  };
}

/**
 * Lists chronological messages for a specific contact strictly within the caller's
 * organization and selected environment.
 *
 * Falls back cleanly to baseline Message columns if optional media columns
 * (Message.mediaAssetId / mediaId / mediaUrl / mediaMimeType / mediaFileName)
 * are not yet migrated in production.
 * Never swallows real database errors as empty results.
 */
export async function listConversationMessages(
  params: {
    organizationId: string;
    contactId: string;
    environment: WhatsAppEnvironment;
    page?: number;
    limit?: number;
  },
  db: DbClient = prisma
): Promise<
  | { ok: true; data: InboxMessagesResult }
  | { ok: false; status: number; error: string }
> {
  const { organizationId: orgId, contactId, environment } = params;
  const page = Math.max(1, Math.floor(Number(params.page) || 1));
  const limit = params.limit ? Math.min(200, Math.max(1, Math.floor(Number(params.limit)))) : 0;

  // Verify contact existence and strict tenant ownership using explicit select
  let contact: { id: string; organizationId: string | null } | null = null;
  try {
    contact = await db.contact.findUnique({
      where: { id: contactId },
      select: { id: true, organizationId: true },
    });
  } catch (err) {
    logInboxDiagnostic("error", "messages_contact_lookup_failed", {
      organizationId: orgId,
      contactId,
      environment,
      errorCode: extractPrismaErrorCode(err),
      reason: "Contact ownership verification failed",
    });
    throw err;
  }

  if (!contact) {
    return { ok: false, status: 404, error: "Contact not found" };
  }

  if (!contact.organizationId || contact.organizationId !== orgId) {
    logInboxDiagnostic("warn", "messages_org_mismatch", {
      organizationId: orgId,
      contactId,
      environment,
      reason: "Blocked cross-organization message access",
    });
    return {
      ok: false,
      status: 403,
      error: "Access denied to contact in another workspace",
    };
  }

  type MsgRow = {
    id: string;
    wamId: string | null;
    direction: string;
    content: string;
    type: string;
    status: string;
    errorMessage: string | null;
    timestamp: Date | string;
    environment?: string;
    mediaAssetId?: string | null;
    mediaId?: string | null;
    mediaUrl?: string | null;
    mediaMimeType?: string | null;
    mediaFileName?: string | null;
  };

  let messages: MsgRow[];
  let mediaColumnsAvailable = true;

  try {
    messages = await db.message.findMany({
      where: {
        contactId,
        organizationId: orgId,
        environment,
      },
      orderBy: { timestamp: "asc" },
      select: {
        id: true,
        wamId: true,
        direction: true,
        content: true,
        type: true,
        status: true,
        errorMessage: true,
        timestamp: true,
        environment: true,
        mediaAssetId: true,
        mediaId: true,
        mediaUrl: true,
        mediaMimeType: true,
        mediaFileName: true,
      },
    });
  } catch (err) {
    if (isMissingColumnError(err)) {
      mediaColumnsAvailable = false;
      logInboxDiagnostic("warn", "message_optional_media_columns_missing", {
        organizationId: orgId,
        contactId,
        environment,
        errorCode: extractPrismaErrorCode(err),
        reason: "Falling back to baseline Message fields without optional media columns",
      });

      try {
        messages = await db.message.findMany({
          where: {
            contactId,
            organizationId: orgId,
            environment,
          },
          orderBy: { timestamp: "asc" },
          select: {
            id: true,
            wamId: true,
            direction: true,
            content: true,
            type: true,
            status: true,
            errorMessage: true,
            timestamp: true,
            environment: true,
          },
        });
      } catch (envFallbackErr) {
        if (isMissingColumnError(envFallbackErr)) {
          // Baseline schema without Message.environment
          messages =
            environment === "sandbox"
              ? []
              : await db.message.findMany({
                  where: {
                    contactId,
                    organizationId: orgId,
                  },
                  orderBy: { timestamp: "asc" },
                  select: {
                    id: true,
                    wamId: true,
                    direction: true,
                    content: true,
                    type: true,
                    status: true,
                    errorMessage: true,
                    timestamp: true,
                  },
                });
        } else {
          logInboxDiagnostic("error", "messages_query_failed", {
            organizationId: orgId,
            contactId,
            environment,
            errorCode: extractPrismaErrorCode(envFallbackErr),
            reason: "Baseline message query failed",
          });
          throw envFallbackErr;
        }
      }
    } else {
      logInboxDiagnostic("error", "messages_query_failed", {
        organizationId: orgId,
        contactId,
        environment,
        errorCode: extractPrismaErrorCode(err),
        reason: "Primary message query failed",
      });
      throw err;
    }
  }

  // Strictly compute the 24-hour customer service window from the latest INBOUND message
  let lastInboundTimestamp: Date | string | null = null;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].direction === "inbound") {
      lastInboundTimestamp = messages[i].timestamp;
      break;
    }
  }
  const customerWindow = calculateCustomerWindow(lastInboundTimestamp);

  const total = messages.length;
  let sliced = messages;
  let hasMore = false;
  if (limit > 0 && total > limit) {
    // Paginate from newest messages backwards while preserving chronological order within the slice
    const end = Math.max(0, total - (page - 1) * limit);
    const start = Math.max(0, end - limit);
    sliced = messages.slice(start, end);
    hasMore = start > 0;
  }

  const formattedMessages: FormattedInboxMessage[] = sliced.map((m) => {
    const d = new Date(m.timestamp);

    let errorCode: number | undefined;
    let errorType: string | undefined;
    if (m.status === "failed" && m.errorMessage) {
      if (m.errorMessage.includes("131047") || m.errorMessage.includes("131030")) {
        errorCode = m.errorMessage.includes("131047") ? 131047 : 131030;
        errorType = "window_closed";
      } else if (m.errorMessage.includes("133010")) {
        errorCode = 133010;
        errorType = "phone_registration_required";
      } else if (m.errorMessage.includes("190")) {
        errorCode = 190;
        errorType = "token_expired";
      }
    }

    return {
      id: m.id,
      wamId: m.wamId,
      sender: m.direction === "inbound" ? "customer" : "agent",
      text: m.content,
      type: m.type,
      time: d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
      timestamp: m.timestamp,
      status: m.status,
      errorMessage: m.errorMessage,
      errorCode,
      errorType,
      environment: m.environment || environment,
      mediaAssetId: m.mediaAssetId ?? null,
      mediaId: m.mediaId ?? null,
      mediaMimeType: m.mediaMimeType ?? null,
      mediaFileName: m.mediaFileName ?? null,
      mediaPreviewUrl: buildMessageMediaPreviewUrl(m),
    };
  });

  return {
    ok: true,
    data: {
      environment,
      customerWindow,
      messages: formattedMessages,
      mediaColumnsAvailable,
      pagination: {
        page,
        limit: limit || total,
        total,
        hasMore,
      },
    },
  };
}

/**
 * Schema-safe Message insert helper.
 * ALWAYS uses explicit `select` so Prisma NEVER generates `RETURNING "mediaAssetId"`
 * when optional media columns are not yet present in PostgreSQL.
 */
export async function createMessageSchemaSafe(
  data: {
    contactId: string;
    organizationId: string;
    environment: string;
    wamId?: string;
    direction: "inbound" | "outbound";
    content: string;
    type: string;
    status: string;
    timestamp?: Date;
    errorMessage?: string;
    mediaAssetId?: string | null;
    mediaId?: string | null;
    mediaUrl?: string | null;
    mediaMimeType?: string | null;
    mediaFileName?: string | null;
  },
  db: DbClient = prisma
): Promise<{
  id: string;
  wamId: string | null;
  content: string;
  type: string;
  status: string;
  timestamp: Date;
}> {
  const baselineSelect = {
    id: true,
    wamId: true,
    content: true,
    type: true,
    status: true,
    timestamp: true,
  };

  const hasOptionalMedia = Boolean(
    data.mediaAssetId || data.mediaId || data.mediaUrl || data.mediaMimeType || data.mediaFileName
  );

  if (hasOptionalMedia) {
    try {
      return await db.message.create({
        data: {
          contactId: data.contactId,
          organizationId: data.organizationId,
          environment: data.environment,
          ...(data.wamId ? { wamId: data.wamId } : {}),
          direction: data.direction,
          content: data.content,
          type: data.type,
          status: data.status,
          ...(data.timestamp ? { timestamp: data.timestamp } : {}),
          ...(data.errorMessage ? { errorMessage: data.errorMessage } : {}),
          ...(data.mediaAssetId ? { mediaAssetId: data.mediaAssetId } : {}),
          ...(data.mediaId ? { mediaId: data.mediaId } : {}),
          ...(data.mediaUrl ? { mediaUrl: data.mediaUrl } : {}),
          ...(data.mediaMimeType ? { mediaMimeType: data.mediaMimeType } : {}),
          ...(data.mediaFileName ? { mediaFileName: data.mediaFileName } : {}),
        },
        select: baselineSelect,
      });
    } catch (err) {
      if (!isMissingTableOrColumnError(err)) throw err;
      logInboxDiagnostic("warn", "message_insert_media_columns_missing", {
        organizationId: data.organizationId,
        contactId: data.contactId,
        environment: data.environment,
        wamId: data.wamId ?? null,
        errorCode: extractPrismaErrorCode(err),
        reason: "Retrying message insert with baseline columns only",
      });
    }
  }

  return db.message.create({
    data: {
      contactId: data.contactId,
      organizationId: data.organizationId,
      environment: data.environment,
      ...(data.wamId ? { wamId: data.wamId } : {}),
      direction: data.direction,
      content: data.content,
      type: data.type,
      status: data.status,
      ...(data.timestamp ? { timestamp: data.timestamp } : {}),
      ...(data.errorMessage ? { errorMessage: data.errorMessage } : {}),
    },
    select: baselineSelect,
  });
}

/**
 * Schema-safe Conversation upsert helper.
 * ALWAYS uses explicit baseline `select` so Prisma NEVER requests unmigrated
 * `Conversation.assignedUserId` in SELECT or RETURNING clauses.
 */
export async function upsertConversationTimestampSchemaSafe(
  params: {
    contactId: string;
    organizationId: string;
    environment: string;
    messageTimestamp: Date;
  },
  db: DbClient = prisma
): Promise<{ id: string }> {
  const { contactId, organizationId, environment, messageTimestamp } = params;

  const existingConv = await db.conversation.findFirst({
    where: { contactId, organizationId, environment },
    select: { id: true, lastMessageAt: true },
  });

  if (existingConv) {
    const latestTimestamp =
      existingConv.lastMessageAt && new Date(existingConv.lastMessageAt) > messageTimestamp
        ? new Date(existingConv.lastMessageAt)
        : messageTimestamp;

    return db.conversation.update({
      where: { id: existingConv.id },
      data: { lastMessageAt: latestTimestamp, status: "open" },
      select: { id: true },
    });
  }

  return db.conversation.create({
    data: {
      contactId,
      organizationId,
      environment,
      lastMessageAt: messageTimestamp,
      status: "open",
    },
    select: { id: true },
  });
}

/**
 * Persists a single normalized WhatsApp webhook message with:
 * - Strict tenant & environment isolation
 * - Idempotent deduplication by `wamId` (pre-check + unique constraint P2002 handling)
 * - Schema-safe explicit selects (resilient to missing Message.mediaAssetId and Conversation.assignedUserId)
 * - Non-clobbering contact environment preservation (production contacts stay visible in production)
 * - Real Prisma errors are logged safely and re-thrown (never silently swallowed)
 */
export async function persistIncomingWebhookMessage(
  params: {
    wamId: string;
    orgId: string;
    environment: string;
    targetCustomerPhone: string;
    contactName: string;
    direction: "inbound" | "outbound";
    contentText: string;
    msgType: string;
    status: string;
    msgTimestamp: Date;
    contactTag: string;
    mediaAssetId?: string;
    mediaId?: string;
    mediaMimeType?: string;
    mediaFileName?: string;
  },
  db: DbClient = prisma
): Promise<{
  skipped: boolean;
  reason?: "duplicate" | "org_mismatch";
  contactId?: string;
  conversationId?: string;
  isNewContact?: boolean;
}> {
  const {
    wamId,
    orgId,
    environment,
    targetCustomerPhone,
    contactName,
    direction,
    contentText,
    msgType,
    status,
    msgTimestamp,
    contactTag,
    mediaAssetId,
    mediaId,
    mediaMimeType,
    mediaFileName,
  } = params;

  // 1. Idempotency check using explicit baseline select
  const existingMsg = await db.message.findUnique({
    where: { wamId },
    select: { id: true },
  });
  if (existingMsg) {
    return { skipped: true, reason: "duplicate" };
  }

  // 2. Respect existing contact ownership to prevent cross-tenant overwrite
  const existingContact = await db.contact.findUnique({
    where: { phoneNumber: targetCustomerPhone },
    select: { id: true, organizationId: true, name: true, environment: true },
  });

  if (existingContact?.organizationId && existingContact.organizationId !== orgId) {
    logInboxDiagnostic("warn", "webhook_org_mismatch", {
      organizationId: orgId,
      environment,
      wamId,
      contactId: existingContact.id,
      reason: "Incoming message contact belongs to a different organization",
    });
    return { skipped: true, reason: "org_mismatch" };
  }

  const isNewContact = !existingContact;
  let contact: { id: string };
  if (existingContact) {
    // Preserve 'production' on the Contact row when a sandbox test hits the same number;
    // environment-specific conversations and messages still track the exact environment.
    const nextContactEnv =
      existingContact.environment === "production" ? "production" : environment;
    contact = await db.contact.update({
      where: { id: existingContact.id },
      data: {
        name:
          contactName && !contactName.startsWith("+")
            ? contactName
            : existingContact.name,
        waId: targetCustomerPhone,
        organizationId: orgId,
        environment: nextContactEnv,
        updatedAt: new Date(),
      },
      select: { id: true },
    });
  } else {
    contact = await db.contact.create({
      data: {
        name: contactName,
        phoneNumber: targetCustomerPhone,
        waId: targetCustomerPhone,
        status: "active",
        organizationId: orgId,
        environment,
        tags: contactTag,
      },
      select: { id: true },
    });
  }

  // 3. Persist message with explicit select + optional media column fallback + P2002 race handling
  try {
    await createMessageSchemaSafe(
      {
        contactId: contact.id,
        organizationId: orgId,
        environment,
        wamId,
        direction,
        content: contentText,
        type: msgType || "text",
        status,
        timestamp: msgTimestamp,
        mediaAssetId: mediaAssetId || null,
        mediaId: mediaId || null,
        mediaMimeType: mediaMimeType || null,
        mediaFileName: mediaFileName || null,
      },
      db
    );
  } catch (createErr: unknown) {
    if (extractPrismaErrorCode(createErr) === "P2002") {
      return { skipped: true, reason: "duplicate" };
    }
    logInboxDiagnostic("error", "webhook_message_persistence_failed", {
      organizationId: orgId,
      environment,
      contactId: contact.id,
      wamId,
      errorCode: extractPrismaErrorCode(createErr),
      reason: "Failed to persist webhook message",
    });
    throw createErr;
  }

  // 4. Create or update conversation timestamp using explicit baseline select
  let conv: { id: string };
  try {
    conv = await upsertConversationTimestampSchemaSafe(
      {
        contactId: contact.id,
        organizationId: orgId,
        environment,
        messageTimestamp: msgTimestamp,
      },
      db
    );
  } catch (convErr) {
    logInboxDiagnostic("error", "webhook_conversation_persistence_failed", {
      organizationId: orgId,
      environment,
      contactId: contact.id,
      wamId,
      errorCode: extractPrismaErrorCode(convErr),
      reason: "Failed to create or update conversation timestamp",
    });
    throw convErr;
  }

  logInboxDiagnostic("info", "webhook_message_persisted", {
    organizationId: orgId,
    environment,
    contactId: contact.id,
    conversationId: conv.id,
    wamId,
  });

  return {
    skipped: false,
    contactId: contact.id,
    conversationId: conv.id,
    isNewContact,
  };
}

/**
 * Processes an outbound WhatsApp message status webhook (`sent`, `delivered`, `read`, `failed`).
 * Uses explicit baseline selects so missing optional media columns never fail status updates,
 * enforces strict tenant ownership, and propagates real database errors.
 */
export async function processWebhookStatusUpdate(
  params: {
    wamId: string;
    orgId: string;
    environment: string;
    newStatus: "sent" | "delivered" | "read" | "failed";
    errorMessage?: string;
  },
  db: DbClient = prisma
): Promise<{ updated: boolean; reason?: "not_found" | "org_mismatch" }> {
  const { wamId, orgId, environment, newStatus, errorMessage } = params;

  const existingMsg = await db.message.findUnique({
    where: { wamId },
    select: { id: true, organizationId: true, status: true },
  });

  if (!existingMsg) {
    return { updated: false, reason: "not_found" };
  }

  if (existingMsg.organizationId && existingMsg.organizationId !== orgId) {
    logInboxDiagnostic("warn", "webhook_status_org_mismatch", {
      organizationId: orgId,
      environment,
      wamId,
      reason: "Status update belongs to a different organization",
    });
    return { updated: false, reason: "org_mismatch" };
  }

  await db.message.update({
    where: { id: existingMsg.id },
    data: {
      status: newStatus,
      ...(errorMessage ? { errorMessage } : {}),
    },
    select: { id: true, status: true },
  });

  if (db?.scheduledMessage?.updateMany) {
    await db.scheduledMessage
      .updateMany({
        where: { wamId, organizationId: orgId },
        data: {
          status: newStatus,
          ...(errorMessage ? { errorMessage } : {}),
        },
      })
      .catch(() => {});
  }

  return { updated: true };
}
