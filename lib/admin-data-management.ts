import { prisma } from "@/lib/prisma";
import { recordAuditLog } from "@/lib/audit-log";
import { isMissingTableOrColumnError } from "@/lib/db-errors";
import { PLAN_LIMITS } from "@/lib/quota";
import { calculateTrialState } from "@/lib/trial";
import { DEFAULT_PLATFORM_CURRENCY, normalizeCurrency } from "@/lib/currency";
import { getCustomerDetails, invalidateAdminMetricsCache } from "@/lib/admin-store";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type DbClient = any;

export interface AdminActor {
  adminId: string;
  adminEmail: string;
}

const SENSITIVE_FIELD_NAMES = new Set([
  "password",
  "passwordHash",
  "accessToken",
  "access_token",
  "refresh_token",
  "id_token",
  "webhookVerifyToken",
  "appSecret",
  "META_APP_SECRET",
  "encryptionKey",
  "ENCRYPTION_KEY",
  "tokenHash",
  "sessionToken",
]);

const PERMITTED_CUSTOMER_ROLES = new Set(["customer", "user", "admin"]);
const PERMITTED_PLAN_TIERS = new Set(["trial", "free", "starter", "growth", "pro", "enterprise"]);
const PERMITTED_USER_EDIT_KEYS = new Set(["name", "email", "role", "status"]);
const PERMITTED_ORG_EDIT_KEYS = new Set(["name", "status", "planTier", "monthlyLimit"]);

export function redactTokenArtifacts(input: string | null | undefined): string | null {
  if (typeof input !== "string") return null;
  return input
    .replace(/EAA[A-Za-z0-9_]+/g, "[REDACTED_TOKEN]")
    .replace(/Bearer\s+[A-Za-z0-9._\-]+/gi, "Bearer [REDACTED_TOKEN]")
    .replace(/\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}/g, "[REDACTED_HASH]");
}

/**
 * Defense-in-depth recursive sanitizer that strips sensitive credential keys
 * so password hashes, OAuth/Meta tokens, webhook verify tokens, or secrets
 * can never leak through Customer Data Management responses.
 */
export function stripSensitiveFields<T>(value: T): T {
  if (value === null || value === undefined) return value;
  if (value instanceof Date) return value;
  if (Array.isArray(value)) {
    return value.map((item) => stripSensitiveFields(item)) as unknown as T;
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_FIELD_NAMES.has(k)) continue;
      out[k] = typeof v === "string" && k === "lastError" ? redactTokenArtifacts(v) : stripSensitiveFields(v);
    }
    return out as T;
  }
  return value;
}

export interface ManagedCustomerListItem {
  id: string;
  name: string | null;
  email: string | null;
  role: string;
  status: string;
  organizationId: string | null;
  organization: {
    id: string;
    name: string;
    status: string;
    planTier: string;
    monthlyLimit: number;
  } | null;
  trial: ReturnType<typeof calculateTrialState>;
  billing: {
    paymentStatus: string;
    subscriptionStatus: string;
    currency: string;
    amountCents: number;
  } | null;
  whatsappStatus: string;
  createdAt: string;
  updatedAt: string;
}

export async function listManagedCustomers(
  params: {
    search?: string;
    status?: string;
    role?: string;
    planTier?: string;
    page?: number;
    pageSize?: number;
  } = {},
  db: DbClient = prisma
): Promise<{
  customers: ManagedCustomerListItem[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}> {
  const page = Math.max(1, Math.floor(params.page || 1));
  const pageSize = Math.min(50, Math.max(1, Math.floor(params.pageSize || 10)));
  const search = params.search?.trim() || "";
  const statusFilter = params.status && params.status !== "all" ? params.status.toLowerCase() : undefined;
  const roleFilter = params.role && params.role !== "all" ? params.role.toLowerCase() : undefined;
  const planFilter = params.planTier && params.planTier !== "all" ? params.planTier.toLowerCase() : undefined;

  const where: Record<string, unknown> = {};
  if (statusFilter) where.status = statusFilter;
  if (roleFilter) where.role = roleFilter;
  if (planFilter) {
    where.organization = { planTier: planFilter };
  }
  if (search) {
    where.OR = [
      { name: { contains: search, mode: "insensitive" } },
      { email: { contains: search, mode: "insensitive" } },
      { id: { contains: search, mode: "insensitive" } },
      { organization: { name: { contains: search, mode: "insensitive" } } },
    ];
  }

  let rows: Array<Record<string, unknown>> = [];
  let total = 0;

  try {
    const [foundRows, foundCount] = await Promise.all([
      db.user.findMany({
        where,
        select: {
          id: true,
          name: true,
          email: true,
          role: true,
          status: true,
          organizationId: true,
          createdAt: true,
          updatedAt: true,
          organization: {
            select: {
              id: true,
              name: true,
              status: true,
              planTier: true,
              monthlyLimit: true,
              phoneNumberId: true,
            },
          },
        },
        orderBy: { createdAt: "desc" },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      db.user.count({ where }),
    ]);
    rows = foundRows;
    total = foundCount;
  } catch (err) {
    if (isMissingTableOrColumnError(err)) {
      const baselineWhere: Record<string, unknown> = {};
      if (roleFilter) baselineWhere.role = roleFilter;
      if (search) {
        baselineWhere.OR = [
          { name: { contains: search, mode: "insensitive" } },
          { email: { contains: search, mode: "insensitive" } },
        ];
      }
      const [foundRows, foundCount] = await Promise.all([
        db.user.findMany({
          where: baselineWhere,
          select: {
            id: true,
            name: true,
            email: true,
            role: true,
            organizationId: true,
            createdAt: true,
            updatedAt: true,
            organization: {
              select: {
                id: true,
                name: true,
                phoneNumberId: true,
              },
            },
          },
          orderBy: { createdAt: "desc" },
          skip: (page - 1) * pageSize,
          take: pageSize,
        }),
        db.user.count({ where: baselineWhere }),
      ]);
      rows = foundRows.map((u: Record<string, unknown>) => ({
        ...u,
        status: "active",
        organization: u.organization
          ? {
              ...(u.organization as Record<string, unknown>),
              status: "active",
              planTier: "starter",
              monthlyLimit: 5000,
            }
          : null,
      }));
      total = foundCount;
    } else {
      throw err;
    }
  }

  const orgIds = Array.from(
    new Set(rows.map((r) => r.organizationId).filter((v): v is string => typeof v === "string" && v.length > 0))
  );

  const [billingRows, waConns] = await Promise.all([
    orgIds.length > 0 && db?.tenantBilling?.findMany
      ? db.tenantBilling
          .findMany({
            where: { organizationId: { in: orgIds } },
            select: {
              organizationId: true,
              amountCents: true,
              currency: true,
              paymentStatus: true,
              subscriptionStatus: true,
              trialStatus: true,
              trialStartedAt: true,
              trialEndsAt: true,
              trialUsed: true,
            },
          })
          .catch(() => [])
      : Promise.resolve([]),
    orgIds.length > 0 && db?.whatsAppConnection?.findMany
      ? db.whatsAppConnection
          .findMany({
            where: { organizationId: { in: orgIds }, environment: "production" },
            select: {
              organizationId: true,
              status: true,
            },
          })
          .catch(() => [])
      : Promise.resolve([]),
  ]);

  const billingByOrg = new Map<string, Record<string, unknown>>();
  for (const b of billingRows as Array<Record<string, unknown>>) {
    if (typeof b.organizationId === "string") billingByOrg.set(b.organizationId, b);
  }
  const waByOrg = new Map<string, string>();
  for (const w of waConns as Array<Record<string, unknown>>) {
    if (typeof w.organizationId === "string") waByOrg.set(w.organizationId, String(w.status || "disconnected"));
  }

  const now = new Date();
  const customers: ManagedCustomerListItem[] = rows.map((row) => {
    const org = row.organization as Record<string, unknown> | null;
    const orgId = typeof row.organizationId === "string" ? row.organizationId : null;
    const billing = orgId ? billingByOrg.get(orgId) || null : null;
    const planTier = String(org?.planTier || "starter");
    const monthlyLimit =
      typeof org?.monthlyLimit === "number" ? org.monthlyLimit : PLAN_LIMITS[planTier] || 5000;

    return stripSensitiveFields({
      id: String(row.id),
      name: (row.name as string | null) ?? null,
      email: (row.email as string | null) ?? null,
      role: String(row.role || "customer"),
      status: String(row.status || "active"),
      organizationId: orgId,
      organization: org
        ? {
            id: String(org.id),
            name: String(org.name || "Workspace"),
            status: String(org.status || "active"),
            planTier,
            monthlyLimit,
          }
        : null,
      trial: calculateTrialState(billing, now),
      billing: billing
        ? {
            paymentStatus: String(billing.paymentStatus || "pending"),
            subscriptionStatus: String(billing.subscriptionStatus || "active"),
            currency: normalizeCurrency(billing.currency as string | undefined, DEFAULT_PLATFORM_CURRENCY),
            amountCents: Number(billing.amountCents ?? 0),
          }
        : null,
      whatsappStatus:
        (orgId ? waByOrg.get(orgId) : undefined) || (org?.phoneNumberId ? "connected" : "disconnected"),
      createdAt: row.createdAt ? new Date(row.createdAt as string | Date).toISOString() : new Date().toISOString(),
      updatedAt: row.updatedAt ? new Date(row.updatedAt as string | Date).toISOString() : new Date().toISOString(),
    });
  });

  return {
    customers,
    total,
    page,
    pageSize,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
  };
}

export interface DeletionDependencyReport {
  userId: string;
  email: string | null;
  role: string;
  isSuperAdmin: boolean;
  activeSuperAdminCount: number;
  isLastSuperAdmin: boolean;
  organizationId: string | null;
  organizationName: string | null;
  organizationUsersCount: number;
  isSoleOrganizationMember: boolean;
  contactsCount: number;
  conversationsCount: number;
  messagesCount: number;
  activeWhatsAppConnections: number;
  automationsCount: number;
  hasActivePaidSubscription: boolean;
  canDelete: boolean;
  blockers: string[];
  warnings: string[];
}

export async function getCustomerDeletionDependencies(
  userId: string,
  db: DbClient = prisma
): Promise<DeletionDependencyReport | null> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let user: any;
  try {
    user = await db.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        role: true,
        status: true,
        organizationId: true,
        organization: {
          select: { id: true, name: true },
        },
      },
    });
  } catch (colErr) {
    if (isMissingTableOrColumnError(colErr)) {
      user = await db.user.findUnique({
        where: { id: userId },
        select: {
          id: true,
          email: true,
          role: true,
          organizationId: true,
          organization: {
            select: { id: true, name: true },
          },
        },
      });
      if (user) user.status = "active";
    } else {
      throw colErr;
    }
  }

  if (!user) return null;

  const activeSuperAdminCount = await db.user
    .count({
      where: { role: "super_admin", status: "active" },
    })
    .catch(async () => db.user.count({ where: { role: "super_admin" } }).catch(() => 1));

  const isSuperAdmin = user.role === "super_admin";
  const isLastSuperAdmin = isSuperAdmin && activeSuperAdminCount <= 1;
  const orgId: string | null = user.organizationId || null;

  const [
    organizationUsersCount,
    contactsCount,
    conversationsCount,
    messagesCount,
    activeWhatsAppConnections,
    automationsCount,
    billingRow,
  ] = orgId
    ? await Promise.all([
        db.user.count({ where: { organizationId: orgId } }).catch(() => 0),
        db.contact.count({ where: { organizationId: orgId } }).catch(() => 0),
        db.conversation.count({ where: { organizationId: orgId } }).catch(() => 0),
        db.message.count({ where: { organizationId: orgId } }).catch(() => 0),
        db?.whatsAppConnection?.count
          ? db.whatsAppConnection
              .count({ where: { organizationId: orgId, status: "connected" } })
              .catch(() => 0)
          : Promise.resolve(0),
        db?.automation?.count
          ? db.automation.count({ where: { organizationId: orgId } }).catch(() => 0)
          : Promise.resolve(0),
        db?.tenantBilling?.findUnique
          ? db.tenantBilling
              .findUnique({
                where: { organizationId: orgId },
                select: { paymentStatus: true, subscriptionStatus: true, amountCents: true },
              })
              .catch(() => null)
          : Promise.resolve(null),
      ])
    : [0, 0, 0, 0, 0, 0, null];

  const hasActivePaidSubscription = Boolean(
    billingRow &&
      billingRow.paymentStatus === "paid" &&
      billingRow.subscriptionStatus === "active" &&
      Number(billingRow.amountCents ?? 0) > 0
  );

  const isSoleOrganizationMember = Boolean(orgId && organizationUsersCount <= 1);
  const blockers: string[] = [];
  const warnings: string[] = [];

  if (isLastSuperAdmin) {
    blockers.push("Cannot delete the last active Super Admin account.");
  } else if (isSuperAdmin) {
    blockers.push("Super Admin accounts cannot be deleted through Customer Data Management.");
  }

  if (isSoleOrganizationMember && orgId) {
    warnings.push(
      `This user is the only member of "${user.organization?.name || "Workspace"}". Their workspace data (${contactsCount} contacts, ${conversationsCount} conversations, ${messagesCount} messages) will be preserved unless you explicitly choose to remove an empty non-paid workspace.`
    );
  }
  if (activeWhatsAppConnections > 0) {
    warnings.push(`Organization has ${activeWhatsAppConnections} active WhatsApp connection(s).`);
  }
  if (hasActivePaidSubscription) {
    warnings.push(
      "Organization has an active paid subscription. Workspace deletion is blocked while a paid subscription is active; only the user account can be removed."
    );
  }

  return {
    userId: user.id,
    email: user.email,
    role: user.role,
    isSuperAdmin,
    activeSuperAdminCount,
    isLastSuperAdmin,
    organizationId: orgId,
    organizationName: user.organization?.name || null,
    organizationUsersCount,
    isSoleOrganizationMember,
    contactsCount,
    conversationsCount,
    messagesCount,
    activeWhatsAppConnections,
    automationsCount,
    hasActivePaidSubscription,
    canDelete: blockers.length === 0,
    blockers,
    warnings,
  };
}

export async function getManagedCustomerRecord(userId: string, db: DbClient = prisma) {
  const [details, dependencies] = await Promise.all([
    getCustomerDetails(userId, db),
    getCustomerDeletionDependencies(userId, db),
  ]);
  if (!details) return null;

  return stripSensitiveFields({
    ...details,
    dependencies,
  });
}

export async function listCustomerTenantRecords(
  userId: string,
  params: {
    tab: "contacts" | "conversations" | "messages";
    page?: number;
    pageSize?: number;
    search?: string;
  },
  db: DbClient = prisma
) {
  const page = Math.max(1, Math.floor(params.page || 1));
  const pageSize = Math.min(50, Math.max(1, Math.floor(params.pageSize || 10)));
  const search = params.search?.trim() || "";

  const user = await db.user.findUnique({
    where: { id: userId },
    select: { id: true, organizationId: true },
  });

  if (!user) {
    throw new Error("Customer not found.");
  }

  const orgId = user.organizationId;
  if (!orgId) {
    return {
      tab: params.tab,
      organizationId: null,
      records: [],
      total: 0,
      page,
      pageSize,
      totalPages: 1,
    };
  }

  if (params.tab === "contacts") {
    const where: Record<string, unknown> = { organizationId: orgId };
    if (search) {
      where.OR = [
        { name: { contains: search, mode: "insensitive" } },
        { phoneNumber: { contains: search, mode: "insensitive" } },
        { tags: { contains: search, mode: "insensitive" } },
      ];
    }
    const [rows, total] = await Promise.all([
      db.contact.findMany({
        where,
        select: {
          id: true,
          name: true,
          phoneNumber: true,
          tags: true,
          status: true,
          environment: true,
          createdAt: true,
          updatedAt: true,
        },
        orderBy: { updatedAt: "desc" },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      db.contact.count({ where }),
    ]);

    return {
      tab: "contacts" as const,
      organizationId: orgId,
      records: stripSensitiveFields(rows),
      total,
      page,
      pageSize,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
    };
  }

  if (params.tab === "conversations") {
    const where: Record<string, unknown> = { organizationId: orgId };
    if (search) {
      where.contact = {
        OR: [
          { name: { contains: search, mode: "insensitive" } },
          { phoneNumber: { contains: search, mode: "insensitive" } },
        ],
      };
    }

    let rows: Array<Record<string, unknown>> = [];
    let total = 0;

    try {
      const [found, count] = await Promise.all([
        db.conversation.findMany({
          where,
          select: {
            id: true,
            status: true,
            environment: true,
            assignedUserId: true,
            lastMessageAt: true,
            createdAt: true,
            contact: {
              select: { id: true, name: true, phoneNumber: true },
            },
            assignedUser: {
              select: { id: true, name: true, email: true },
            },
          },
          orderBy: { lastMessageAt: "desc" },
          skip: (page - 1) * pageSize,
          take: pageSize,
        }),
        db.conversation.count({ where }),
      ]);
      rows = found;
      total = count;
    } catch (err) {
      if (isMissingTableOrColumnError(err)) {
        const [found, count] = await Promise.all([
          db.conversation.findMany({
            where,
            select: {
              id: true,
              status: true,
              environment: true,
              lastMessageAt: true,
              createdAt: true,
              contact: {
                select: { id: true, name: true, phoneNumber: true },
              },
            },
            orderBy: { lastMessageAt: "desc" },
            skip: (page - 1) * pageSize,
            take: pageSize,
          }),
          db.conversation.count({ where }),
        ]);
        rows = found;
        total = count;
      } else {
        throw err;
      }
    }

    return {
      tab: "conversations" as const,
      organizationId: orgId,
      records: stripSensitiveFields(rows),
      total,
      page,
      pageSize,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
    };
  }

  // tab === "messages"
  const where: Record<string, unknown> = { organizationId: orgId };
  if (search) {
    where.OR = [
      { content: { contains: search, mode: "insensitive" } },
      { status: { contains: search, mode: "insensitive" } },
      { contact: { name: { contains: search, mode: "insensitive" } } },
      { contact: { phoneNumber: { contains: search, mode: "insensitive" } } },
    ];
  }

  const [rows, total] = await Promise.all([
    db.message.findMany({
      where,
      select: {
        id: true,
        direction: true,
        content: true,
        type: true,
        status: true,
        errorMessage: true,
        environment: true,
        timestamp: true,
        contact: {
          select: { id: true, name: true, phoneNumber: true },
        },
      },
      orderBy: { timestamp: "desc" },
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
    db.message.count({ where }),
  ]);

  const sanitized = rows.map((m: Record<string, unknown>) => ({
    ...m,
    errorMessage: redactTokenArtifacts(m.errorMessage as string | null | undefined),
  }));

  return {
    tab: "messages" as const,
    organizationId: orgId,
    records: stripSensitiveFields(sanitized),
    total,
    page,
    pageSize,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
  };
}

export interface UpdateCustomerAndOrgInput {
  user?: {
    name?: string | null;
    email?: string;
    role?: string;
    status?: "active" | "suspended";
  };
  organization?: {
    name?: string;
    status?: "active" | "suspended";
    planTier?: string;
    monthlyLimit?: number | null;
  };
}

/**
 * Updates explicitly permitted customer and organization fields inside a single database transaction.
 * Rejects disallowed/arbitrary fields, enforces last-Super-Admin protection, bumps sessionVersion
 * on security-sensitive changes, and writes an AuditLog entry.
 */
export async function updateCustomerAndOrganizationRecord(
  userId: string,
  rawInput: Record<string, unknown>,
  admin: AdminActor,
  db: DbClient = prisma
) {
  if (!rawInput || typeof rawInput !== "object") {
    throw new Error("Invalid request payload.");
  }

  const userPayload =
    rawInput.user && typeof rawInput.user === "object" && !Array.isArray(rawInput.user)
      ? (rawInput.user as Record<string, unknown>)
      : undefined;
  const orgPayload =
    rawInput.organization &&
    typeof rawInput.organization === "object" &&
    !Array.isArray(rawInput.organization)
      ? (rawInput.organization as Record<string, unknown>)
      : undefined;

  // Reject arbitrary/unpermitted fields explicitly
  if (userPayload) {
    for (const key of Object.keys(userPayload)) {
      if (!PERMITTED_USER_EDIT_KEYS.has(key)) {
        throw new Error(`Editing customer field "${key}" is not permitted.`);
      }
    }
  }
  if (orgPayload) {
    for (const key of Object.keys(orgPayload)) {
      if (!PERMITTED_ORG_EDIT_KEYS.has(key)) {
        throw new Error(`Editing organization field "${key}" is not permitted.`);
      }
    }
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let existing: any;
  try {
    existing = await db.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        status: true,
        sessionVersion: true,
        organizationId: true,
        organization: {
          select: {
            id: true,
            name: true,
            status: true,
            planTier: true,
            monthlyLimit: true,
          },
        },
      },
    });
  } catch (colErr) {
    if (isMissingTableOrColumnError(colErr)) {
      existing = await db.user.findUnique({
        where: { id: userId },
        select: {
          id: true,
          name: true,
          email: true,
          role: true,
          organizationId: true,
          organization: {
            select: { id: true, name: true },
          },
        },
      });
      if (existing) {
        existing.status = "active";
        existing.sessionVersion = 1;
        if (existing.organization) {
          existing.organization.status = "active";
          existing.organization.planTier = "trial";
          existing.organization.monthlyLimit = 1000;
        }
      }
    } else {
      throw colErr;
    }
  }

  if (!existing) {
    throw new Error("Customer not found.");
  }

  const userUpdates: Record<string, unknown> = {};
  const orgUpdates: Record<string, unknown> = {};
  const auditChanges: Record<string, unknown> = {};
  let shouldRevokeSessions = false;

  if (userPayload) {
    if (userPayload.name !== undefined) {
      if (userPayload.name !== null && typeof userPayload.name !== "string") {
        throw new Error("Customer name must be a string.");
      }
      const cleanName = typeof userPayload.name === "string" ? userPayload.name.trim().slice(0, 120) : null;
      if (cleanName !== existing.name) {
        userUpdates.name = cleanName || null;
        auditChanges.userName = cleanName || null;
      }
    }

    if (userPayload.email !== undefined) {
      if (typeof userPayload.email !== "string") {
        throw new Error("Email address must be a string.");
      }
      const normalizedEmail = userPayload.email.trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
        throw new Error("Please enter a valid email address.");
      }
      if (normalizedEmail !== (existing.email || "").toLowerCase().trim()) {
        const collision = await db.user.findUnique({
          where: { email: normalizedEmail },
          select: { id: true },
        });
        if (collision && collision.id !== userId) {
          throw new Error("Another account already uses this email address.");
        }
        userUpdates.email = normalizedEmail;
        auditChanges.userEmail = normalizedEmail;
        shouldRevokeSessions = true;
      }
    }

    if (userPayload.role !== undefined) {
      if (typeof userPayload.role !== "string") {
        throw new Error("Invalid user role specified.");
      }
      const normalizedRole = userPayload.role.trim().toLowerCase();
      if (normalizedRole === "super_admin" && existing.role !== "super_admin") {
        throw new Error("Promoting accounts to super_admin is not permitted via Customer Data Management.");
      }
      if (existing.role === "super_admin" && normalizedRole !== "super_admin") {
        throw new Error("Cannot demote the designated platform owner account.");
      }
      if (existing.role !== "super_admin" && !PERMITTED_CUSTOMER_ROLES.has(normalizedRole)) {
        throw new Error("Invalid user role specified.");
      }
      if (normalizedRole !== existing.role) {
        userUpdates.role = normalizedRole;
        auditChanges.userRole = normalizedRole;
        shouldRevokeSessions = true;
      }
    }

    if (userPayload.status !== undefined) {
      if (userPayload.status !== "active" && userPayload.status !== "suspended") {
        throw new Error("Account status must be 'active' or 'suspended'.");
      }
      if (existing.role === "super_admin" && userPayload.status === "suspended") {
        throw new Error("Cannot suspend a Super Admin account.");
      }
      if (admin.adminId === userId && userPayload.status === "suspended") {
        throw new Error("Administrators cannot suspend their own account.");
      }
      if (userPayload.status !== (existing.status || "active")) {
        userUpdates.status = userPayload.status;
        auditChanges.userStatus = userPayload.status;
        shouldRevokeSessions = true;
      }
    }
  }

  if (orgPayload && existing.organizationId) {
    if (orgPayload.name !== undefined) {
      if (typeof orgPayload.name !== "string" || !orgPayload.name.trim()) {
        throw new Error("Organization name cannot be empty.");
      }
      const cleanOrgName = orgPayload.name.trim().slice(0, 120);
      if (cleanOrgName !== existing.organization?.name) {
        orgUpdates.name = cleanOrgName;
        auditChanges.organizationName = cleanOrgName;
      }
    }

    if (orgPayload.status !== undefined) {
      if (orgPayload.status !== "active" && orgPayload.status !== "suspended") {
        throw new Error("Organization status must be 'active' or 'suspended'.");
      }
      if (existing.role === "super_admin" && orgPayload.status === "suspended") {
        throw new Error("Cannot suspend the Super Admin's workspace from customer data management.");
      }
      if (orgPayload.status !== (existing.organization?.status || "active")) {
        orgUpdates.status = orgPayload.status;
        auditChanges.organizationStatus = orgPayload.status;
      }
    }

    if (orgPayload.planTier !== undefined) {
      if (typeof orgPayload.planTier !== "string") {
        throw new Error("Invalid subscription plan tier.");
      }
      const cleanPlan = orgPayload.planTier.trim().toLowerCase();
      if (!PERMITTED_PLAN_TIERS.has(cleanPlan)) {
        throw new Error("Invalid subscription plan tier.");
      }
      if (cleanPlan !== existing.organization?.planTier) {
        orgUpdates.planTier = cleanPlan;
        auditChanges.organizationPlanTier = cleanPlan;
      }
    }

    if (orgPayload.monthlyLimit !== undefined) {
      if (orgPayload.monthlyLimit === null) {
        orgUpdates.monthlyLimit = null;
        auditChanges.organizationMonthlyLimit = null;
      } else if (
        typeof orgPayload.monthlyLimit === "number" &&
        Number.isFinite(orgPayload.monthlyLimit) &&
        orgPayload.monthlyLimit >= 0 &&
        orgPayload.monthlyLimit <= 10_000_000
      ) {
        const cleanLimit = Math.floor(orgPayload.monthlyLimit);
        orgUpdates.monthlyLimit = cleanLimit;
        auditChanges.organizationMonthlyLimit = cleanLimit;
      } else {
        throw new Error("Monthly limit must be a non-negative integer up to 10,000,000.");
      }
    }
  }

  if (Object.keys(userUpdates).length === 0 && Object.keys(orgUpdates).length === 0) {
    return {
      user: stripSensitiveFields(existing),
      organization: existing.organization ? stripSensitiveFields(existing.organization) : null,
      sessionsRevoked: false,
      changed: false,
    };
  }

  if (shouldRevokeSessions) {
    userUpdates.sessionVersion = { increment: 1 };
  }

  const runMutations = async (tx: DbClient) => {
    let updatedUser = existing;
    let updatedOrg = existing.organization || null;

    if (Object.keys(userUpdates).length > 0) {
      updatedUser = await tx.user.update({
        where: { id: userId },
        data: userUpdates,
        select: {
          id: true,
          name: true,
          email: true,
          role: true,
          status: true,
          sessionVersion: true,
          organizationId: true,
          createdAt: true,
          updatedAt: true,
        },
      });
    }

    if (Object.keys(orgUpdates).length > 0 && existing.organizationId) {
      updatedOrg = await tx.organization.update({
        where: { id: existing.organizationId },
        data: orgUpdates,
        select: {
          id: true,
          name: true,
          status: true,
          planTier: true,
          monthlyLimit: true,
          createdAt: true,
          updatedAt: true,
        },
      });
    }

    return { updatedUser, updatedOrg };
  };

  const { updatedUser, updatedOrg } =
    typeof db.$transaction === "function" ? await db.$transaction(runMutations) : await runMutations(db);

  await recordAuditLog(
    {
      actorId: admin.adminId,
      actorEmail: admin.adminEmail,
      action: "CUSTOMER_DATA_MANAGEMENT_UPDATE",
      targetType: "USER",
      targetId: userId,
      details: {
        organizationId: existing.organizationId,
        changes: auditChanges,
        sessionsRevoked: shouldRevokeSessions,
      },
    },
    db
  );

  invalidateAdminMetricsCache();

  return {
    user: stripSensitiveFields(updatedUser),
    organization: updatedOrg ? stripSensitiveFields(updatedOrg) : null,
    sessionsRevoked: shouldRevokeSessions,
    changed: true,
  };
}

/**
 * Safely deletes a customer account after verifying explicit confirmation and dependency rules.
 * Protects Super Admin accounts (especially the last active Super Admin), runs inside a transaction,
 * and records an immutable AuditLog entry.
 */
export async function deleteCustomerAccountSafely(
  userId: string,
  options: {
    confirmEmail: string;
    confirmPhrase: string;
    deleteOrganizationIfEmpty?: boolean;
  },
  admin: AdminActor,
  db: DbClient = prisma
) {
  if (admin.adminId === userId) {
    throw new Error("Administrators cannot delete their own account.");
  }

  if (options.confirmPhrase !== "DELETE") {
    throw new Error('Deletion confirmation phrase must be exactly "DELETE".');
  }

  const dependencies = await getCustomerDeletionDependencies(userId, db);
  if (!dependencies) {
    throw new Error("Customer not found.");
  }

  if (!dependencies.canDelete) {
    throw new Error(dependencies.blockers[0] || "This account cannot be deleted.");
  }

  const expectedEmail = (dependencies.email || "").trim().toLowerCase();
  const providedEmail = (options.confirmEmail || "").trim().toLowerCase();
  if (!expectedEmail || providedEmail !== expectedEmail) {
    throw new Error("Confirmation email does not match the customer's account email.");
  }

  const shouldDeleteOrg = Boolean(
    options.deleteOrganizationIfEmpty &&
      dependencies.organizationId &&
      dependencies.isSoleOrganizationMember &&
      !dependencies.hasActivePaidSubscription
  );

  if (options.deleteOrganizationIfEmpty && dependencies.hasActivePaidSubscription) {
    throw new Error(
      "Cannot delete organization workspace while an active paid subscription exists. Cancel or update billing first, or delete only the user account."
    );
  }

  const executeDelete = async (tx: DbClient) => {
    // Re-verify last Super Admin protection inside the transaction
    const targetUser = await tx.user.findUnique({
      where: { id: userId },
      select: { id: true, email: true, role: true, organizationId: true },
    });
    if (!targetUser) {
      throw new Error("Customer not found.");
    }
    if (targetUser.role === "super_admin") {
      throw new Error("Cannot delete a Super Admin account.");
    }

    if (tx?.passwordResetToken?.deleteMany) {
      await tx.passwordResetToken.deleteMany({ where: { userId } }).catch(() => {});
    }
    if (tx?.session?.deleteMany) {
      await tx.session.deleteMany({ where: { userId } }).catch(() => {});
    }
    if (tx?.account?.deleteMany) {
      await tx.account.deleteMany({ where: { userId } }).catch(() => {});
    }

    await tx.user.delete({ where: { id: userId } });

    let organizationDeleted = false;
    if (shouldDeleteOrg && targetUser.organizationId) {
      const remainingMembers = await tx.user.count({
        where: { organizationId: targetUser.organizationId },
      });
      if (remainingMembers === 0) {
        await tx.organization.delete({ where: { id: targetUser.organizationId } });
        organizationDeleted = true;
      }
    }

    return { organizationDeleted };
  };

  const { organizationDeleted } =
    typeof db.$transaction === "function" ? await db.$transaction(executeDelete) : await executeDelete(db);

  await recordAuditLog(
    {
      actorId: admin.adminId,
      actorEmail: admin.adminEmail,
      action: "CUSTOMER_ACCOUNT_DELETED",
      targetType: "USER",
      targetId: userId,
      details: {
        deletedEmail: dependencies.email,
        organizationId: dependencies.organizationId,
        organizationDeleted,
        preservedContacts: organizationDeleted ? 0 : dependencies.contactsCount,
        preservedMessages: organizationDeleted ? 0 : dependencies.messagesCount,
      },
    },
    db
  );

  invalidateAdminMetricsCache();

  return {
    deletedUserId: userId,
    deletedEmail: dependencies.email,
    organizationDeleted,
  };
}
