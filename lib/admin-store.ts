import crypto from "crypto";
import { prisma } from "@/lib/prisma";
import { recordAuditLog } from "@/lib/audit-log";
import { PLAN_LIMITS, getMonthStart, getNextResetDate } from "@/lib/quota";
import { isMissingTableOrColumnError } from "@/lib/db-errors";
import {
  DEFAULT_PLATFORM_CURRENCY,
  aggregateMrrByCurrency,
  applyDiscountMinorUnits,
  getPlatformDefaultCurrency,
  normalizeCurrency,
} from "@/lib/currency";
import { calculateTrialState, MS_PER_DAY, startOrganizationTrialTx, TrialState } from "@/lib/trial";
import { listSubscriptionHistory, PLAN_PRICING_INR_PAISE } from "@/lib/plans";
import { getOrganizationStorageQuota } from "@/lib/media-storage";
import bcrypt from "bcryptjs";

export interface SuperAdminDashboardMetrics {
  success: boolean;
  cached: boolean;
  timestamp: string;
  currency: string;
  organizations: {
    total: number;
    active: number;
    suspended: number;
  };
  users: {
    total: number;
    customers: number;
    admins: number;
    superAdmins: number;
    active: number;
    suspended: number;
  };
  messaging: {
    totalAllTime: number;
    sentThisMonth: number;
    delivered: number;
    read: number;
    failed: number;
  };
  whatsapp: {
    total: number;
    connected: number;
    disconnected: number;
    error: number;
  };
  trials: {
    active: number;
    expiringSoon: number;
    expired: number;
    converted: number;
  };
  subscriptions: {
    plans: Record<string, number>;
    currency: string;
    estimatedMRRPaise: number;
    estimatedMRR: number;
    mrrByCurrency: Record<string, number>;
    foreignCurrencyMrr: Record<string, number>;
    hasLegacyForeignCurrency: boolean;
  };
}

// Strictly aggregate-only short TTL cache for Super Admin platform metrics (never tenant-scoped data)
const ADMIN_METRICS_CACHE_TTL_MS = 15_000;
let cachedAdminMetrics: { expiresAt: number; payload: SuperAdminDashboardMetrics } | null = null;

export function invalidateAdminMetricsCache() {
  cachedAdminMetrics = null;
}

export interface AdminOrganizationSummary {
  id: string;
  name: string;
  status: string;
  planTier: string;
  monthlyLimit: number;
  displayPhoneNumber: string | null;
  phoneNumberId: string | null;
  wabaId: string | null;
  userCount: number;
  contactCount: number;
  messageCount: number;
  whatsappStatus: {
    production: string;
    sandbox: string;
  };
  trial: TrialState;
  subscriptionStatus: string;
  currency: string;
  createdAt: string;
  updatedAt: string;
}

interface OrgRow {
  id: string;
  name: string | null;
  status: string;
  planTier: string;
  monthlyLimit: number | null;
  displayPhoneNumber?: string | null;
  phoneNumberId?: string | null;
  wabaId?: string | null;
  createdAt: Date;
  updatedAt: Date;
  _count?: { users: number; contacts: number; messages: number };
  whatsappConnections?: Array<{ environment: string; status: string }>;
}

interface UserRow {
  id: string;
  name: string | null;
  email: string | null;
  role: string;
  status: string;
  sessionVersion: number;
  organizationId: string | null;
  createdAt: Date;
  updatedAt: Date;
  organization?: { id: string; name: string | null; status: string; planTier?: string | null } | null;
}

interface ConnStatusRow {
  environment: string;
  status: string;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type DbClient = any;

async function fetchTenantBillingMap(db: DbClient): Promise<Map<string, Record<string, unknown>>> {
  const map = new Map<string, Record<string, unknown>>();
  if (!db?.tenantBilling?.findMany) return map;
  try {
    const rows = await db.tenantBilling.findMany();
    if (Array.isArray(rows)) {
      for (const row of rows) {
        if (row?.organizationId) {
          map.set(row.organizationId, row);
        }
      }
    }
  } catch (err) {
    if (!isMissingTableOrColumnError(err)) {
      console.warn("[AdminStore] Could not fetch TenantBilling map:", err);
    }
  }
  return map;
}

export async function listOrganizations(
  filters?: {
    search?: string;
    status?: string;
    plan?: string;
  },
  db: DbClient = prisma
): Promise<AdminOrganizationSummary[]> {
  try {
    let orgs: OrgRow[] = [];
    try {
      orgs = await db.organization.findMany({
        include: {
          _count: {
            select: {
              users: true,
              contacts: true,
              messages: true,
            },
          },
          whatsappConnections: {
            select: {
              environment: true,
              status: true,
            },
          },
        },
        orderBy: { createdAt: "desc" },
      });
    } catch (dbErr) {
      if (isMissingTableOrColumnError(dbErr)) {
        // Fallback for baseline schema (0_init) where status/planTier/monthlyLimit/whatsappConnections do not exist
        const baselineOrgs = await db.organization.findMany({
          select: {
            id: true,
            name: true,
            displayPhoneNumber: true,
            phoneNumberId: true,
            wabaId: true,
            createdAt: true,
            updatedAt: true,
            _count: {
              select: {
                users: true,
                contacts: true,
                messages: true,
              },
            },
          },
          orderBy: { createdAt: "desc" },
        });
        orgs = baselineOrgs.map((bo: { id: string; name: string | null; displayPhoneNumber?: string | null; phoneNumberId?: string | null; wabaId?: string | null; createdAt: Date; updatedAt: Date; _count?: { users: number; contacts: number; messages: number } }) => ({
          id: bo.id,
          name: bo.name,
          status: "active",
          planTier: "starter",
          monthlyLimit: 5000,
          displayPhoneNumber: bo.displayPhoneNumber ?? null,
          phoneNumberId: bo.phoneNumberId ?? null,
          wabaId: bo.wabaId ?? null,
          createdAt: bo.createdAt,
          updatedAt: bo.updatedAt,
          _count: bo._count,
          whatsappConnections: [],
        }));
      } else {
        throw dbErr;
      }
    }

    const [billingMap, defaultCurrency] = await Promise.all([
      fetchTenantBillingMap(db),
      getPlatformDefaultCurrency(db),
    ]);
    const now = new Date();

    const list: AdminOrganizationSummary[] = orgs.map((org: OrgRow) => {
      const planTier = org.planTier || "starter";
      const monthlyLimit = org.monthlyLimit ?? (PLAN_LIMITS[planTier] || 5000);

      const prodConn = org.whatsappConnections?.find((c) => c.environment === "production");
      const sandConn = org.whatsappConnections?.find((c) => c.environment === "sandbox");
      const billing = billingMap.get(org.id);
      const trial = calculateTrialState(billing || null, now);
      const subscriptionStatus = String(
        billing?.subscriptionStatus ||
          (trial.isExpired ? "expired" : trial.isTrialing ? "trialing" : org.status || "active")
      );
      const currency = normalizeCurrency(billing?.currency as string | undefined, defaultCurrency);

      return {
        id: org.id,
        name: org.name || "Unnamed Workspace",
        status: org.status || "active",
        planTier,
        monthlyLimit,
        displayPhoneNumber: org.displayPhoneNumber ?? null,
        phoneNumberId: org.phoneNumberId ?? null,
        wabaId: org.wabaId ?? null,
        userCount: org._count?.users ?? 0,
        contactCount: org._count?.contacts ?? 0,
        messageCount: org._count?.messages ?? 0,
        whatsappStatus: {
          production: prodConn?.status || (org.phoneNumberId ? "connected" : "disconnected"),
          sandbox: sandConn?.status || "disconnected",
        },
        trial,
        subscriptionStatus,
        currency,
        createdAt: org.createdAt ? new Date(org.createdAt).toISOString() : new Date().toISOString(),
        updatedAt: org.updatedAt ? new Date(org.updatedAt).toISOString() : new Date().toISOString(),
      };
    });

    return list.filter((o) => {
      if (filters?.search) {
        const q = filters.search.toLowerCase();
        if (!o.name.toLowerCase().includes(q) && !o.id.toLowerCase().includes(q)) return false;
      }
      if (filters?.status && filters.status !== "all" && o.status.toLowerCase() !== filters.status.toLowerCase()) {
        return false;
      }
      if (filters?.plan && filters.plan !== "all" && o.planTier.toLowerCase() !== filters.plan.toLowerCase()) {
        return false;
      }
      return true;
    });
  } catch (error) {
    console.error("[AdminStore] Failed to list organizations:", error instanceof Error ? error.message : "Unknown error");
    throw new Error("Unable to retrieve organization list.");
  }
}

export async function getOrganizationDetails(id: string, db: DbClient = prisma) {
  try {
    let org = null;
    try {
      org = await db.organization.findUnique({
        where: { id },
        select: {
          id: true,
          name: true,
          status: true,
          planTier: true,
          monthlyLimit: true,
          wabaId: true,
          phoneNumberId: true,
          displayPhoneNumber: true,
          createdAt: true,
          updatedAt: true,
          users: {
            select: {
              id: true,
              name: true,
              email: true,
              role: true,
              status: true,
              createdAt: true,
            },
          },
          whatsappConnections: {
            select: {
              id: true,
              environment: true,
              status: true,
              phoneNumberId: true,
              displayPhoneNumber: true,
              verifiedName: true,
              lastCheckedAt: true,
              lastError: true,
            },
          },
          _count: {
            select: {
              contacts: true,
              messages: true,
            },
          },
        },
      });
    } catch (dbErr) {
      if (isMissingTableOrColumnError(dbErr)) {
        org = await db.organization.findUnique({
          where: { id },
          select: {
            id: true,
            name: true,
            wabaId: true,
            phoneNumberId: true,
            displayPhoneNumber: true,
            createdAt: true,
            updatedAt: true,
            users: {
              select: {
                id: true,
                name: true,
                email: true,
                role: true,
                createdAt: true,
              },
            },
            _count: {
              select: {
                contacts: true,
                messages: true,
              },
            },
          },
        });
        if (org) {
          (org as Record<string, unknown>).status = "active";
          (org as Record<string, unknown>).planTier = "starter";
          (org as Record<string, unknown>).monthlyLimit = 5000;
          (org as Record<string, unknown>).whatsappConnections = [];
          if (Array.isArray(org.users)) {
            (org as Record<string, unknown>).users = org.users.map((u: Record<string, unknown>) => ({ ...u, status: "active" }));
          }
        }
      } else {
        throw dbErr;
      }
    }

    if (!org) return null;

    const [billing, subscriptionHistory, recentAuditLogs, monthOutboundMessages] = await Promise.all([
      db?.tenantBilling?.findUnique
        ? db.tenantBilling.findUnique({ where: { organizationId: id } }).catch(() => null)
        : Promise.resolve(null),
      listSubscriptionHistory(id, { limit: 15 }, db),
      db?.auditLog?.findMany
        ? db.auditLog
            .findMany({
              where: {
                OR: [{ targetId: id }, { targetId: `sub_${id}` }],
              },
              orderBy: { createdAt: "desc" },
              take: 15,
            })
            .catch(() => [])
        : Promise.resolve([]),
      db?.message?.count
        ? db.message
            .count({
              where: {
                organizationId: id,
                direction: "outbound",
                timestamp: { gte: getMonthStart() },
              },
            })
            .catch(() => 0)
        : Promise.resolve(0),
    ]);

    const planTier = org.planTier || "starter";
    const monthlyLimit = org.monthlyLimit ?? (PLAN_LIMITS[planTier] || 5000);
    return {
      ...org,
      monthlyLimit,
      monthOutboundMessages,
      trial: calculateTrialState(billing || null, new Date()),
      billing,
      subscriptionHistory,
      auditLogs: recentAuditLogs,
    };
  } catch (error) {
    console.error("[AdminStore] Failed to get organization details:", error instanceof Error ? error.message : "Unknown error");
    throw new Error("Unable to retrieve organization details.");
  }
}

export async function createOrganization(
  data: {
    name: string;
    planTier?: string;
    startTrial?: boolean;
  },
  admin: { adminId: string; adminEmail: string },
  db: DbClient = prisma
) {
  const planTier = data.planTier || "starter";
  const monthlyLimit = PLAN_LIMITS[planTier] || 5000;

  try {
    const org = await db.organization.create({
      data: {
        name: data.name.trim(),
        status: "active",
        planTier,
        monthlyLimit,
        webhookVerifyToken: `wafilow_${crypto.randomBytes(8).toString("hex")}`,
      },
      select: {
        id: true,
        name: true,
        status: true,
        planTier: true,
        monthlyLimit: true,
        wabaId: true,
        phoneNumberId: true,
        displayPhoneNumber: true,
        createdAt: true,
        updatedAt: true,
      },
    });

    if (data.startTrial !== false) {
      await startOrganizationTrialTx(db, org.id, {
        planSlug: planTier,
        actorId: admin.adminId,
        actorEmail: admin.adminEmail,
      }).catch(() => {});
    }

    await recordAuditLog(
      {
        actorId: admin.adminId,
        actorEmail: admin.adminEmail,
        action: "ORGANIZATION_CREATE",
        targetType: "ORGANIZATION",
        targetId: org.id,
        details: { name: org.name, planTier, monthlyLimit, trialStarted: data.startTrial !== false },
      },
      db
    );

    invalidateAdminMetricsCache();
    return org;
  } catch (error) {
    console.error("[AdminStore] Failed to create organization:", error instanceof Error ? error.message : "Unknown error");
    throw new Error("Unable to create organization workspace.");
  }
}

export async function updateOrganization(
  id: string,
  data: {
    name?: string;
    status?: "active" | "suspended";
    planTier?: string;
    monthlyLimit?: number;
    displayPhoneNumber?: string | null;
    phoneNumberId?: string | null;
    wabaId?: string | null;
  },
  admin: { adminId: string; adminEmail: string },
  db: DbClient = prisma
) {
  try {
    const current = await db.organization.findUnique({
      where: { id },
      select: { id: true, name: true },
    });
    if (!current) throw new Error("Organization not found");

    const updateData: {
      name?: string;
      status?: string;
      planTier?: string;
      monthlyLimit?: number;
      displayPhoneNumber?: string | null;
      phoneNumberId?: string | null;
      wabaId?: string | null;
    } = {};

    if (typeof data.name === "string" && data.name.trim()) {
      updateData.name = data.name.trim();
    }
    if (data.status === "active" || data.status === "suspended") {
      updateData.status = data.status;
    }
    if (typeof data.planTier === "string" && data.planTier.trim()) {
      updateData.planTier = data.planTier.trim().toLowerCase();
    }
    if (typeof data.monthlyLimit === "number" && !Number.isNaN(data.monthlyLimit) && data.monthlyLimit >= 0) {
      updateData.monthlyLimit = Math.floor(data.monthlyLimit);
    }
    if (data.displayPhoneNumber !== undefined) {
      updateData.displayPhoneNumber =
        data.displayPhoneNumber && data.displayPhoneNumber.trim()
          ? data.displayPhoneNumber.trim()
          : null;
    }
    if (data.phoneNumberId !== undefined) {
      updateData.phoneNumberId =
        data.phoneNumberId && data.phoneNumberId.trim()
          ? data.phoneNumberId.trim()
          : null;
    }
    if (data.wabaId !== undefined) {
      updateData.wabaId =
        data.wabaId && data.wabaId.trim() ? data.wabaId.trim() : null;
    }

    const updated = await db.organization.update({
      where: { id },
      data: updateData,
      select: {
        id: true,
        name: true,
        status: true,
        planTier: true,
        monthlyLimit: true,
        wabaId: true,
        phoneNumberId: true,
        displayPhoneNumber: true,
        createdAt: true,
        updatedAt: true,
      },
    });

    // Keep production WhatsAppConnection identifiers synchronized when present
    if (
      (data.displayPhoneNumber !== undefined ||
        data.phoneNumberId !== undefined ||
        data.wabaId !== undefined) &&
      db?.whatsAppConnection?.updateMany
    ) {
      try {
        await db.whatsAppConnection.updateMany({
          where: { organizationId: id, environment: "production" },
          data: {
            ...(data.displayPhoneNumber !== undefined
              ? { displayPhoneNumber: updateData.displayPhoneNumber }
              : {}),
            ...(data.phoneNumberId !== undefined
              ? { phoneNumberId: updateData.phoneNumberId }
              : {}),
            ...(data.wabaId !== undefined ? { wabaId: updateData.wabaId } : {}),
          },
        });
      } catch (connErr) {
        if (!isMissingTableOrColumnError(connErr)) {
          console.warn("[AdminStore] Could not sync WhatsAppConnection fields:", connErr);
        }
      }
    }

    await recordAuditLog(
      {
        actorId: admin.adminId,
        actorEmail: admin.adminEmail,
        action:
          data.status && Object.keys(updateData).length === 1
            ? "ORGANIZATION_STATUS_CHANGE"
            : "ORGANIZATION_UPDATE",
        targetType: "ORGANIZATION",
        targetId: id,
        details: { changes: updateData },
      },
      db
    );

    invalidateAdminMetricsCache();
    return updated;
  } catch (error) {
    console.error(
      "[AdminStore] Failed to update organization:",
      error instanceof Error ? error.message : "Unknown error"
    );
    throw new Error(error instanceof Error ? error.message : "Unable to update organization.");
  }
}

export async function listAllUsers(
  filters?: {
    search?: string;
    role?: string;
    status?: string;
  },
  db: DbClient = prisma
) {
  try {
    let users: UserRow[] = [];
    try {
      users = await db.user.findMany({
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
          organization: {
            select: {
              id: true,
              name: true,
              status: true,
              planTier: true,
            },
          },
        },
        orderBy: { createdAt: "desc" },
      });
    } catch (dbErr) {
      if (isMissingTableOrColumnError(dbErr)) {
        const baselineUsers = await db.user.findMany({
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
              },
            },
          },
          orderBy: { createdAt: "desc" },
        });
        users = baselineUsers.map(
          (bu: {
            id: string;
            name: string | null;
            email: string | null;
            role: string;
            organizationId: string | null;
            createdAt: Date;
            updatedAt: Date;
            organization?: { id: string; name: string | null } | null;
          }) => ({
            ...bu,
            status: "active",
            sessionVersion: 1,
            organization: bu.organization
              ? { ...bu.organization, status: "active", planTier: "starter" }
              : null,
          })
        );
      } else {
        throw dbErr;
      }
    }

    const billingMap = await fetchTenantBillingMap(db);
    const now = new Date();

    const enriched = users.map((u: UserRow) => {
      const billing = u.organizationId ? billingMap.get(u.organizationId) : undefined;
      const trial = calculateTrialState(billing || null, now);
      return {
        ...u,
        trial,
      };
    });

    return enriched.filter((u) => {
      if (filters?.search) {
        const q = filters.search.toLowerCase();
        const matchName = u.name?.toLowerCase().includes(q);
        const matchEmail = u.email?.toLowerCase().includes(q);
        const matchOrg = u.organization?.name?.toLowerCase().includes(q);
        if (!matchName && !matchEmail && !matchOrg) return false;
      }
      if (filters?.role && filters.role !== "all" && u.role.toLowerCase() !== filters.role.toLowerCase()) {
        return false;
      }
      if (filters?.status && filters.status !== "all" && (u.status || "active").toLowerCase() !== filters.status.toLowerCase()) {
        return false;
      }
      return true;
    });
  } catch (error) {
    console.error("[AdminStore] Failed to list users:", error instanceof Error ? error.message : "Unknown error");
    throw new Error("Unable to retrieve user directory.");
  }
}

export async function updateUserStatus(
  userId: string,
  newStatus: "active" | "suspended",
  admin: { adminId: string; adminEmail: string },
  db: DbClient = prisma
) {
  try {
    const user = await db.user.findUnique({
      where: { id: userId },
      select: { id: true, role: true, status: true },
    });
    if (!user) throw new Error("User not found");

    if (user.role === "super_admin" && newStatus === "suspended") {
      throw new Error("Cannot suspend the designated platform owner account.");
    }

    // Atomically bump sessionVersion in DB so existing sessions are invalidated across all instances
    const updated = await db.user.update({
      where: { id: userId },
      data: {
        status: newStatus,
        sessionVersion: { increment: 1 },
      },
      select: {
        id: true,
        status: true,
        sessionVersion: true,
      },
    });

    await recordAuditLog({
      actorId: admin.adminId,
      actorEmail: admin.adminEmail,
      action: "USER_STATUS_CHANGE",
      targetType: "USER",
      targetId: userId,
      details: {
        previousStatus: user.status,
        newStatus,
        sessionVersionBumpedTo: updated.sessionVersion,
        sessionsRevoked: true,
      },
    }, db);

    invalidateAdminMetricsCache();
    return {
      id: userId,
      status: updated.status,
      sessionVersion: updated.sessionVersion,
      sessionsRevoked: true,
    };
  } catch (error) {
    console.error("[AdminStore] Failed to update user status:", error instanceof Error ? error.message : "Unknown error");
    throw new Error(error instanceof Error ? error.message : "Unable to update user status.");
  }
}

const ALLOWED_USER_ROLES = new Set(["customer", "user", "admin", "super_admin"]);

/**
 * Full Super Admin user editor: updates name, email/Gmail, role, organization workspace,
 * status, and optional temporary password. Bumps sessionVersion on security-sensitive changes
 * and writes an audit record (never logging plaintext passwords).
 */
export async function updateUserAdmin(
  userId: string,
  data: {
    name?: string | null;
    email?: string;
    role?: string;
    organizationId?: string | null;
    status?: "active" | "suspended";
    temporaryPassword?: string;
  },
  admin: { adminId: string; adminEmail: string },
  db: DbClient = prisma
) {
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
      },
    });
  } catch (colErr) {
    if (isMissingTableOrColumnError(colErr)) {
      existing = await db.user.findUnique({
        where: { id: userId },
        select: { id: true, name: true, email: true, role: true, organizationId: true },
      });
      if (existing) {
        existing.status = "active";
        existing.sessionVersion = 1;
      }
    } else {
      throw colErr;
    }
  }
  if (!existing) {
    throw new Error("User not found.");
  }

  const updateData: Record<string, unknown> = {};
  const auditChanges: Record<string, unknown> = {};
  let shouldBumpSession = false;

  if (data.name !== undefined) {
    const cleanName = data.name ? data.name.trim() : null;
    updateData.name = cleanName;
    auditChanges.name = cleanName;
  }

  if (typeof data.email === "string" && data.email.trim()) {
    const normalizedEmail = data.email.toLowerCase().trim();
    if (!normalizedEmail.includes("@") || normalizedEmail.length < 5) {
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
      updateData.email = normalizedEmail;
      auditChanges.email = normalizedEmail;
      shouldBumpSession = true;
    }
  }

  if (typeof data.role === "string" && data.role.trim()) {
    const normalizedRole = data.role.toLowerCase().trim();
    if (!ALLOWED_USER_ROLES.has(normalizedRole)) {
      throw new Error("Invalid user role specified.");
    }

    if (normalizedRole === "super_admin" && existing.role !== "super_admin") {
      throw new Error(
        "Single-owner policy: promoting additional super_admin accounts via the panel is prohibited."
      );
    }

    if (existing.role === "super_admin" && normalizedRole !== "super_admin") {
      throw new Error("Cannot demote the designated platform owner account.");
    }

    if (normalizedRole !== existing.role) {
      updateData.role = normalizedRole;
      auditChanges.role = normalizedRole;
      shouldBumpSession = true;
    }
  }

  if (data.organizationId !== undefined) {
    const nextOrgId = data.organizationId ? data.organizationId.trim() : null;
    if (nextOrgId) {
      const orgExists = await db.organization.findUnique({
        where: { id: nextOrgId },
        select: { id: true },
      });
      if (!orgExists) {
        throw new Error("Selected organization workspace does not exist.");
      }
    }
    if (nextOrgId !== existing.organizationId) {
      updateData.organizationId = nextOrgId;
      auditChanges.organizationId = nextOrgId;
      shouldBumpSession = true;
    }
  }

  if (data.status === "active" || data.status === "suspended") {
    if (existing.role === "super_admin" && data.status === "suspended") {
      throw new Error("Cannot suspend the designated platform owner account.");
    }
    if (data.status !== (existing.status || "active")) {
      updateData.status = data.status;
      auditChanges.status = data.status;
      shouldBumpSession = true;
    }
  }

  if (typeof data.temporaryPassword === "string" && data.temporaryPassword.trim().length > 0) {
    if (data.temporaryPassword.length < 8) {
      throw new Error("Temporary password must be at least 8 characters long.");
    }
    updateData.password = await bcrypt.hash(data.temporaryPassword, 10);
    auditChanges.passwordChanged = true;
    shouldBumpSession = true;
  }

  if (Object.keys(updateData).length === 0) {
    return {
      user: {
        id: existing.id,
        name: existing.name,
        email: existing.email,
        role: existing.role,
        status: existing.status || "active",
        organizationId: existing.organizationId,
        sessionVersion: existing.sessionVersion ?? 1,
      },
      sessionsRevoked: false,
    };
  }

  if (shouldBumpSession) {
    updateData.sessionVersion = { increment: 1 };
  }

  let updated;
  try {
    updated = await db.user.update({
      where: { id: userId },
      data: updateData,
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        status: true,
        sessionVersion: true,
        organizationId: true,
        organization: {
          select: { id: true, name: true },
        },
      },
    });
  } catch (dbErr) {
    if (isMissingTableOrColumnError(dbErr)) {
      const baselineData = { ...updateData };
      delete baselineData.status;
      delete baselineData.sessionVersion;
      updated = await db.user.update({
        where: { id: userId },
        data: baselineData,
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
      updated = { ...updated, status: "active", sessionVersion: 1 };
    } else {
      throw dbErr;
    }
  }

  await recordAuditLog(
    {
      actorId: admin.adminId,
      actorEmail: admin.adminEmail,
      action: "USER_ADMIN_UPDATE",
      targetType: "USER",
      targetId: userId,
      details: {
        changes: auditChanges,
        sessionsRevoked: shouldBumpSession,
      },
    },
    db
  );

  invalidateAdminMetricsCache();
  return {
    user: updated,
    sessionsRevoked: shouldBumpSession,
  };
}

/**
 * Sets a bcrypt-hashed temporary password directly for a user, bumps sessionVersion
 * to revoke active sessions, and records an audit log entry.
 */
export async function setUserTemporaryPassword(
  userId: string,
  temporaryPassword: string,
  admin: { adminId: string; adminEmail: string },
  db: DbClient = prisma
) {
  if (!temporaryPassword || typeof temporaryPassword !== "string" || temporaryPassword.length < 8) {
    throw new Error("Temporary password must be at least 8 characters long.");
  }

  const user = await db.user.findUnique({
    where: { id: userId },
    select: { id: true, email: true },
  });
  if (!user) throw new Error("User not found");

  const hashedPassword = await bcrypt.hash(temporaryPassword, 10);

  let updated;
  try {
    updated = await db.user.update({
      where: { id: userId },
      data: {
        password: hashedPassword,
        sessionVersion: { increment: 1 },
      },
      select: {
        id: true,
        email: true,
        sessionVersion: true,
      },
    });
  } catch (dbErr) {
    if (isMissingTableOrColumnError(dbErr)) {
      updated = await db.user.update({
        where: { id: userId },
        data: { password: hashedPassword },
        select: { id: true, email: true },
      });
      updated = { ...updated, sessionVersion: 1 };
    } else {
      throw dbErr;
    }
  }

  await recordAuditLog(
    {
      actorId: admin.adminId,
      actorEmail: admin.adminEmail,
      action: "USER_TEMPORARY_PASSWORD_SET",
      targetType: "USER",
      targetId: userId,
      details: {
        sessionVersionBumpedTo: updated.sessionVersion,
        sessionsRevoked: true,
      },
    },
    db
  );

  return {
    success: true,
    mode: "temporary_password",
    userId: updated.id,
    sessionVersion: updated.sessionVersion,
    sessionsRevoked: true,
    message: "Temporary password updated securely. All active sessions have been revoked.",
  };
}

/**
 * Generates a cryptographically secure, expiring, single-use password reset token.
 * Stores only the SHA-256 hash in the database.
 */
export async function generatePasswordResetToken(
  userId: string,
  admin: { adminId: string; adminEmail: string },
  db: DbClient = prisma
) {
  const user = await db.user.findUnique({
    where: { id: userId },
    select: { id: true, email: true },
  });
  if (!user) throw new Error("User not found");

  // 1. Generate 256 bits of cryptographic entropy
  const rawToken = crypto.randomBytes(32).toString("hex");

  // 2. Hash using SHA-256 for secure storage (raw token never saved)
  const tokenHash = crypto.createHash("sha256").update(rawToken).digest("hex");

  // 3. Expiry: 1 hour (3600 seconds)
  const expiresAt = new Date(Date.now() + 60 * 60 * 1000);

  try {
    // Invalidate existing unused tokens for this user
    await db.passwordResetToken.deleteMany({
      where: {
        userId,
        usedAt: null,
      },
    });

    // Store hashed token
    await db.passwordResetToken.create({
      data: {
        userId,
        tokenHash,
        expiresAt,
      },
    });

    // Audit log records that reset was issued without logging raw token
    await recordAuditLog({
      actorId: admin.adminId,
      actorEmail: admin.adminEmail,
      action: "PASSWORD_RESET_TOKEN_GENERATED",
      targetType: "USER",
      targetId: userId,
      details: {
        expiresAt: expiresAt.toISOString(),
      },
    }, db);

    const resetUrl = `/reset-password?token=${rawToken}`;

    return {
      success: true,
      resetToken: rawToken,
      resetUrl,
      expiresAt: expiresAt.toISOString(),
      message: "Secure single-use password reset token generated. (Email delivery not configured; securely deliver reset URL directly to user).",
    };
  } catch (error) {
    console.error("[AdminStore] Failed to generate password reset token:", error instanceof Error ? error.message : "Unknown error");
    throw new Error("Unable to generate secure password reset token.");
  }
}

/**
 * Redeems an expiring single-use password reset token and updates the user's password.
 * Atomically invalidates the token and increments sessionVersion to invalidate all existing sessions.
 */
export async function redeemPasswordResetToken(
  rawToken: string,
  newPassword: string,
  db: DbClient = prisma
) {
  if (!rawToken || typeof rawToken !== "string") {
    throw new Error("Invalid password reset token.");
  }

  if (!newPassword || typeof newPassword !== "string" || newPassword.length < 8) {
    throw new Error("New password must be at least 8 characters long.");
  }

  const tokenHash = crypto.createHash("sha256").update(rawToken).digest("hex");

  let record;
  try {
    record = await db.passwordResetToken.findUnique({
      where: { tokenHash },
      include: {
        user: {
          select: { id: true, email: true, status: true },
        },
      },
    });
  } catch (colErr) {
    if (isMissingTableOrColumnError(colErr)) {
      record = await db.passwordResetToken.findUnique({
        where: { tokenHash },
        include: {
          user: {
            select: { id: true, email: true },
          },
        },
      });
      if (record?.user) {
        record.user.status = "active";
      }
    } else {
      throw colErr;
    }
  }

  if (!record || record.usedAt !== null) {
    throw new Error("Password reset token is invalid or has already been used.");
  }

  if (new Date(record.expiresAt).getTime() < Date.now()) {
    throw new Error("Password reset token has expired.");
  }

  if (!record.user || (record.user.status ?? "active") !== "active") {
    throw new Error("Cannot reset password for inactive or suspended user account.");
  }

  const hashedPassword = await bcrypt.hash(newPassword, 10);

  try {
    const executeTransaction = async (tx: DbClient) => {
      // 1. Atomically claim the token inside transaction where usedAt is still null
      if (typeof tx.passwordResetToken.updateMany === "function") {
        const claimResult = await tx.passwordResetToken.updateMany({
          where: {
            id: record.id,
            usedAt: null,
          },
          data: { usedAt: new Date() },
        });

        if (claimResult.count === 0) {
          throw new Error("Password reset token is invalid or has already been used.");
        }
      } else {
        await tx.passwordResetToken.update({
          where: { id: record.id },
          data: { usedAt: new Date() },
        });
      }

      // 2. Atomically update user password and bump sessionVersion to invalidate all existing sessions
      await tx.user.update({
        where: { id: record.userId },
        data: {
          password: hashedPassword,
          sessionVersion: { increment: 1 },
        },
      });
    };

    if (typeof db.$transaction === "function") {
      await db.$transaction(executeTransaction);
    } else {
      await executeTransaction(db);
    }

    await recordAuditLog({
      actorId: record.userId,
      actorEmail: record.user.email || "user",
      action: "USER_PASSWORD_RESET_COMPLETED",
      targetType: "USER",
      targetId: record.userId,
      details: {
        sessionsRevoked: true,
      },
    }, db);

    return {
      success: true,
      message: "Password reset completed successfully. All active sessions have been invalidated.",
    };
  } catch (error) {
    console.error("[AdminStore] Failed to redeem password reset token:", error instanceof Error ? error.message : "Unknown error");
    throw new Error(error instanceof Error ? error.message : "Failed to process password reset.");
  }
}

export async function getSystemHealthOverview(db: DbClient = prisma) {
  let dbStatus = "healthy";
  let dbLatencyMs = 0;
  const start = Date.now();

  try {
    await db.user.count();
    dbLatencyMs = Date.now() - start;
  } catch (err) {
    dbStatus = "unreachable";
    console.error("[System Health] DB check failed:", err);
  }

  try {
    const connections: ConnStatusRow[] = await db.whatsAppConnection.findMany({
      select: {
        environment: true,
        status: true,
      },
    });

    const connectedCount = connections.filter((c: ConnStatusRow) => c.status === "connected").length;
    const disconnectedCount = connections.filter((c: ConnStatusRow) => c.status === "disconnected").length;
    const errorCount = connections.filter((c: ConnStatusRow) => c.status === "error").length;

    return {
      status: dbStatus === "healthy" ? "healthy" : "degraded",
      timestamp: new Date().toISOString(),
      database: {
        status: dbStatus,
        latencyMs: dbLatencyMs,
        provider: "PostgreSQL (Neon)",
      },
      whatsappConnections: {
        total: connections.length,
        connected: connectedCount,
        disconnected: disconnectedCount,
        error: errorCount,
      },
      messageQueue: {
        status: "idle",
        pendingOutbound: 0,
        activeDispatchers: 1,
      },
      environment: {
        nodeEnv: process.env.NODE_ENV || "development",
        uptimeSeconds: Math.floor(process.uptime()),
      },
    };
  } catch (error) {
    console.error("[AdminStore] Failed to retrieve system health:", error);
    return {
      status: "degraded",
      timestamp: new Date().toISOString(),
      database: {
        status: dbStatus,
        latencyMs: dbLatencyMs,
        provider: "PostgreSQL (Neon)",
      },
      whatsappConnections: { total: 0, connected: 0, disconnected: 0, error: 0 },
      messageQueue: { status: "idle", pendingOutbound: 0, activeDispatchers: 1 },
      environment: {
        nodeEnv: process.env.NODE_ENV || "development",
        uptimeSeconds: Math.floor(process.uptime()),
      },
    };
  }
}

// Plan pricing in INR rupees (major units) for legacy compatibility; prefer PLAN_PRICING_INR_PAISE for exact paise math.
export const PLAN_PRICING: Record<string, number> = {
  free: 0,
  starter: 499,
  growth: 999,
  pro: 2499,
  enterprise: 5999,
};

export async function getSuperAdminDashboardMetrics(
  db: DbClient = prisma,
  options?: { bypassCache?: boolean; enableCacheForCustomDb?: boolean }
): Promise<SuperAdminDashboardMetrics> {
  const cacheEligible = db === prisma || options?.enableCacheForCustomDb === true;

  // Serve the 15s aggregate-only cache when eligible (never cross-tenant)
  if (
    cacheEligible &&
    !options?.bypassCache &&
    cachedAdminMetrics &&
    cachedAdminMetrics.expiresAt > Date.now()
  ) {
    return {
      ...cachedAdminMetrics.payload,
      cached: true,
    };
  }

  try {
    const monthStart = getMonthStart();
    const now = new Date();

    // Execute all aggregate reads in parallel instead of 10+ sequential queries
    const [orgs, users, messageStatusGroups, monthMessages, billingMap, connections, defaultCurrency] =
      await Promise.all([
        db.organization
          .findMany({
            select: {
              id: true,
              status: true,
              planTier: true,
            },
          })
          .catch(async (err: unknown) => {
            if (isMissingTableOrColumnError(err)) {
              const base = await db.organization.findMany({ select: { id: true } });
              return base.map((o: { id: string }) => ({
                id: o.id,
                status: "active",
                planTier: "starter",
              }));
            }
            return [];
          }),
        db.user
          .findMany({
            select: {
              id: true,
              role: true,
              status: true,
            },
          })
          .catch(async (err: unknown) => {
            if (isMissingTableOrColumnError(err)) {
              const base = await db.user.findMany({ select: { id: true, role: true } });
              return base.map((u: { id: string; role: string }) => ({
                ...u,
                status: "active",
              }));
            }
            return [];
          }),
        (async () => {
          if (typeof db?.message?.groupBy === "function") {
            try {
              return await db.message.groupBy({
                by: ["status"],
                _count: { _all: true },
              });
            } catch {
              // fallback below
            }
          }
          // Fallback for minimal mock DBs without message.groupBy
          try {
            const [total, delivered, read, failed] = await Promise.all([
              db.message.count(),
              db.message.count({ where: { status: "delivered" } }),
              db.message.count({ where: { status: "read" } }),
              db.message.count({ where: { status: "failed" } }),
            ]);
            const other = Math.max(0, total - delivered - read - failed);
            return [
              { status: "delivered", _count: { _all: delivered } },
              { status: "read", _count: { _all: read } },
              { status: "failed", _count: { _all: failed } },
              ...(other > 0 ? [{ status: "sent", _count: { _all: other } }] : []),
            ];
          } catch {
            return [];
          }
        })(),
        db.message
          .count({
            where: { timestamp: { gte: monthStart } },
          })
          .catch(() => 0),
        fetchTenantBillingMap(db),
        db?.whatsAppConnection?.findMany
          ? db.whatsAppConnection
              .findMany({
                select: {
                  environment: true,
                  status: true,
                },
              })
              .catch(() => [])
          : Promise.resolve([]),
        getPlatformDefaultCurrency(db),
      ]);

    const activeOrgs = orgs.filter((o: { status?: string }) => (o.status || "active") === "active").length;
    const suspendedOrgs = orgs.filter((o: { status?: string }) => o.status === "suspended").length;

    const customerUsers = users.filter((u: { role: string }) => u.role === "customer" || u.role === "user").length;
    const adminUsers = users.filter((u: { role: string }) => u.role === "admin").length;
    const superAdminUsers = users.filter((u: { role: string }) => u.role === "super_admin").length;
    const activeUsers = users.filter((u: { status?: string }) => (u.status || "active") === "active").length;
    const suspendedUsers = users.filter((u: { status?: string }) => u.status === "suspended").length;

    let totalMessages = 0;
    let deliveredMessages = 0;
    let readMessages = 0;
    let failedMessages = 0;

    for (const row of messageStatusGroups as Array<{ status?: string; _count?: { _all?: number } }>) {
      const cnt = Number(row?._count?._all ?? 0);
      totalMessages += cnt;
      if (row.status === "delivered") deliveredMessages += cnt;
      if (row.status === "read") readMessages += cnt;
      if (row.status === "failed") failedMessages += cnt;
    }

    const planBreakdown: Record<string, number> = {
      free: 0,
      starter: 0,
      growth: 0,
      pro: 0,
      enterprise: 0,
    };

    let activeTrials = 0;
    let expiringSoonTrials = 0;
    let expiredTrials = 0;
    let convertedTrials = 0;

    const mrrItems: Array<{
      amountMinor: number;
      billingCycle: string;
      currency: string;
      status: string;
      paymentStatus: string;
      trialStatus: string;
    }> = [];

    for (const org of orgs as Array<{ id: string; status?: string; planTier?: string }>) {
      const tier = (org.planTier || "starter").toLowerCase();
      planBreakdown[tier] = (planBreakdown[tier] || 0) + 1;

      const billing = billingMap.get(org.id);
      const trialState = calculateTrialState(billing || null, now);

      if (trialState.status === "active") {
        activeTrials += 1;
        if (trialState.daysRemaining <= 3) expiringSoonTrials += 1;
      } else if (trialState.status === "expired" || trialState.status === "ended") {
        expiredTrials += 1;
      } else if (trialState.status === "converted") {
        convertedTrials += 1;
      }

      if (billing) {
        mrrItems.push({
          amountMinor: Number(billing.amountCents ?? 0),
          billingCycle: String(billing.billingCycle || "monthly"),
          currency: normalizeCurrency(billing.currency as string | undefined, defaultCurrency),
          status: org.status || "active",
          paymentStatus: String(billing.paymentStatus || "pending"),
          trialStatus: trialState.status,
        });
      } else {
        // Legacy pre-billing workspaces without a TenantBilling row use default INR catalog estimate
        mrrItems.push({
          amountMinor: PLAN_PRICING_INR_PAISE[tier] ?? 49900,
          billingCycle: "monthly",
          currency: defaultCurrency,
          status: org.status || "active",
          paymentStatus: "paid",
          trialStatus: "none",
        });
      }
    }

    const mrrSummary = aggregateMrrByCurrency(mrrItems, defaultCurrency);

    const connList = connections as ConnStatusRow[];
    const connectedCount = connList.filter((c) => c.status === "connected").length;
    const disconnectedCount = connList.filter((c) => c.status === "disconnected").length;
    const errorCount = connList.filter((c) => c.status === "error").length;

    const payload: SuperAdminDashboardMetrics = {
      success: true,
      cached: false,
      timestamp: now.toISOString(),
      currency: defaultCurrency,
      organizations: {
        total: orgs.length,
        active: activeOrgs,
        suspended: suspendedOrgs,
      },
      users: {
        total: users.length,
        customers: customerUsers,
        admins: adminUsers,
        superAdmins: superAdminUsers,
        active: activeUsers,
        suspended: suspendedUsers,
      },
      messaging: {
        totalAllTime: totalMessages,
        sentThisMonth: monthMessages,
        delivered: deliveredMessages,
        read: readMessages,
        failed: failedMessages,
      },
      whatsapp: {
        total: connList.length,
        connected: connectedCount,
        disconnected: disconnectedCount,
        error: errorCount,
      },
      trials: {
        active: activeTrials,
        expiringSoon: expiringSoonTrials,
        expired: expiredTrials,
        converted: convertedTrials,
      },
      subscriptions: {
        plans: planBreakdown,
        currency: mrrSummary.primaryCurrency,
        estimatedMRRPaise: mrrSummary.primaryMrrMinor,
        estimatedMRR: Math.round(mrrSummary.primaryMrrMinor / 100),
        mrrByCurrency: mrrSummary.totalsByCurrency,
        foreignCurrencyMrr: mrrSummary.foreignTotals,
        hasLegacyForeignCurrency: mrrSummary.hasLegacyForeignCurrency,
      },
    };

    if (cacheEligible) {
      cachedAdminMetrics = {
        expiresAt: Date.now() + ADMIN_METRICS_CACHE_TTL_MS,
        payload,
      };
    }

    return payload;
  } catch (error) {
    console.error("[AdminStore] Failed to calculate super admin dashboard metrics:", error);
    throw new Error("Unable to calculate platform dashboard metrics.");
  }
}

export interface AdminWhatsAppConnectionItem {
  id: string;
  organizationId: string;
  organizationName: string;
  environment: string;
  status: string;
  phoneNumberId: string | null;
  displayPhoneNumber: string | null;
  verifiedName: string | null;
  wabaId: string | null;
  lastCheckedAt: string | null;
  lastError: string | null;
  stats: {
    total: number;
    sent: number;
    delivered: number;
    read: number;
    failed: number;
  };
}

export async function listAdminWhatsAppConnections(db: DbClient = prisma): Promise<AdminWhatsAppConnectionItem[]> {
  try {
    let rawConnections: Array<{
      id: string;
      organizationId: string;
      environment: string;
      wabaId: string | null;
      phoneNumberId: string | null;
      displayPhoneNumber: string | null;
      verifiedName: string | null;
      status: string;
      lastCheckedAt: Date | null;
      lastError: string | null;
      organization?: { id: string; name: string | null; status?: string } | null;
    }> = [];

    try {
      rawConnections = await db.whatsAppConnection.findMany({
        select: {
          id: true,
          organizationId: true,
          environment: true,
          wabaId: true,
          phoneNumberId: true,
          displayPhoneNumber: true,
          verifiedName: true,
          status: true,
          lastCheckedAt: true,
          lastError: true,
          organization: {
            select: {
              id: true,
              name: true,
              status: true,
            },
          },
        },
        orderBy: { createdAt: "desc" },
      });
    } catch {
      // Baseline schema fallback when WhatsAppConnection table or column is absent
      const orgs = await db.organization.findMany({
        select: {
          id: true,
          name: true,
          phoneNumberId: true,
          wabaId: true,
          displayPhoneNumber: true,
        },
      });

      rawConnections = orgs
        .filter((o: { phoneNumberId?: string | null }) => Boolean(o.phoneNumberId))
        .map((o: { id: string; name: string | null; phoneNumberId?: string | null; wabaId?: string | null; displayPhoneNumber?: string | null }) => ({
          id: `baseline_${o.id}`,
          organizationId: o.id,
          environment: "production",
          wabaId: o.wabaId || null,
          phoneNumberId: o.phoneNumberId || null,
          displayPhoneNumber: o.displayPhoneNumber || null,
          verifiedName: o.name,
          status: "connected",
          lastCheckedAt: null,
          lastError: null,
          organization: { id: o.id, name: o.name, status: "active" },
        }));
    }

    // Performance optimization: eliminate N+1 per-connection message.groupBy with ONE batched groupBy
    const statsByOrg = new Map<
      string,
      { total: number; sent: number; delivered: number; read: number; failed: number }
    >();

    const uniqueOrgIds = Array.from(new Set(rawConnections.map((c) => c.organizationId)));
    if (uniqueOrgIds.length > 0 && typeof db?.message?.groupBy === "function") {
      try {
        const grouped = await db.message.groupBy({
          by: ["organizationId", "status"],
          where: { organizationId: { in: uniqueOrgIds } },
          _count: { _all: true },
        });

        if (Array.isArray(grouped)) {
          for (const row of grouped) {
            const orgId =
              row?.organizationId || (uniqueOrgIds.length === 1 ? uniqueOrgIds[0] : undefined);
            if (!orgId) continue;
            const entry = statsByOrg.get(orgId) || {
              total: 0,
              sent: 0,
              delivered: 0,
              read: 0,
              failed: 0,
            };
            const countVal = Number(row._count?._all ?? 0);
            entry.total += countVal;
            if (row.status === "sent") entry.sent += countVal;
            if (row.status === "delivered") entry.delivered += countVal;
            if (row.status === "read") entry.read += countVal;
            if (row.status === "failed") entry.failed += countVal;
            statsByOrg.set(orgId, entry);
          }
        }
      } catch {
        // Safe fallback if mock groupBy does not support multi-column grouping
      }
    }

    // Security requirement: Ensure NEVER returning accessToken or encryption artifacts
    return rawConnections.map((conn) => ({
      id: conn.id,
      organizationId: conn.organizationId,
      organizationName: conn.organization?.name || "Workspace",
      environment: conn.environment || "production",
      status: conn.status || "disconnected",
      phoneNumberId: conn.phoneNumberId,
      displayPhoneNumber: conn.displayPhoneNumber,
      verifiedName: conn.verifiedName,
      wabaId: conn.wabaId,
      lastCheckedAt: conn.lastCheckedAt ? new Date(conn.lastCheckedAt).toISOString() : null,
      lastError: conn.lastError ? conn.lastError.replace(/EAA[A-Za-z0-9_]+/g, "[REDACTED_TOKEN]") : null,
      stats: statsByOrg.get(conn.organizationId) || {
        total: 0,
        sent: 0,
        delivered: 0,
        read: 0,
        failed: 0,
      },
    }));
  } catch (error) {
    console.error("[AdminStore] Failed to list WhatsApp connections:", error);
    throw new Error("Unable to retrieve platform WhatsApp connections.");
  }
}

export async function getCustomerDetails(userId: string, db: DbClient = prisma) {
  try {
    let user;
    try {
      user = await db.user.findUnique({
        where: { id: userId },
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
              createdAt: true,
            },
          },
        },
      });
    } catch (err) {
      if (isMissingTableOrColumnError(err)) {
        user = await db.user.findUnique({
          where: { id: userId },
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
                createdAt: true,
              },
            },
          },
        });
        if (user) {
          (user as Record<string, unknown>).status = "active";
          if (user.organization) {
            (user.organization as Record<string, unknown>).status = "active";
            (user.organization as Record<string, unknown>).planTier = "starter";
            (user.organization as Record<string, unknown>).monthlyLimit = 5000;
          }
        }
      } else {
        throw err;
      }
    }

    if (!user) return null;

    const orgId = user.organizationId;
    let contactCount = 0;
    let totalMessages = 0;
    let monthMessages = 0;
    let whatsapp = null;
    let billingRow: Record<string, unknown> | null = null;
    let subscriptionHistory: Awaited<ReturnType<typeof listSubscriptionHistory>> = [];
    let recentAuditLogs: Array<Record<string, unknown>> = [];

    const auditTargets = [userId, ...(orgId ? [orgId, `sub_${orgId}`] : [])];

    const [
      countsRes,
      whatsappRes,
      billingRes,
      historyRes,
      auditRes,
      automationStatsRes,
      mediaQuotaRes,
    ] = await Promise.all([
      orgId
        ? Promise.all([
            db.contact.count({ where: { organizationId: orgId } }).catch(() => 0),
            db.message.count({ where: { organizationId: orgId } }).catch(() => 0),
            db.message
              .count({
                where: {
                  organizationId: orgId,
                  direction: "outbound",
                  status: { in: ["sent", "delivered", "read"] },
                  timestamp: { gte: getMonthStart() },
                },
              })
              .catch(() => 0),
          ])
        : Promise.resolve([0, 0, 0] as const),
      orgId
        ? (async () => {
            try {
              return await db.whatsAppConnection.findFirst({
                where: { organizationId: orgId, environment: "production" },
                select: {
                  status: true,
                  phoneNumberId: true,
                  displayPhoneNumber: true,
                  verifiedName: true,
                  lastCheckedAt: true,
                  lastError: true,
                },
              });
            } catch {
              const orgConn = await db.organization
                .findUnique({
                  where: { id: orgId },
                  select: { phoneNumberId: true, displayPhoneNumber: true, name: true },
                })
                .catch(() => null);
              if (orgConn?.phoneNumberId) {
                return {
                  status: "connected",
                  phoneNumberId: orgConn.phoneNumberId,
                  displayPhoneNumber: orgConn.displayPhoneNumber,
                  verifiedName: orgConn.name,
                  lastCheckedAt: null,
                  lastError: null,
                };
              }
              return null;
            }
          })()
        : Promise.resolve(null),
      orgId && db?.tenantBilling?.findUnique
        ? db.tenantBilling.findUnique({ where: { organizationId: orgId } }).catch(() => null)
        : Promise.resolve(null),
      orgId ? listSubscriptionHistory(orgId, { limit: 15 }, db) : Promise.resolve([]),
      db?.auditLog?.findMany
        ? db.auditLog
            .findMany({
              where: { targetId: { in: auditTargets } },
              orderBy: { createdAt: "desc" },
              take: 15,
            })
            .catch(() => [])
        : Promise.resolve([]),
      orgId
        ? Promise.all([
            db?.automation?.count
              ? db.automation.count({ where: { organizationId: orgId } }).catch(() => 0)
              : Promise.resolve(0),
            db?.automation?.count
              ? db.automation.count({ where: { organizationId: orgId, status: "active" } }).catch(() => 0)
              : Promise.resolve(0),
            db?.automationExecution?.count
              ? db.automationExecution.count({ where: { organizationId: orgId } }).catch(() => 0)
              : Promise.resolve(0),
          ])
        : Promise.resolve([0, 0, 0] as const),
      orgId
        ? getOrganizationStorageQuota(orgId, db).catch(() => ({
            usedBytes: 0,
            limitBytes: 250 * 1024 * 1024,
            remainingBytes: 250 * 1024 * 1024,
            percentageUsed: 0,
            assetCount: 0,
            planTier: user.organization?.planTier || "trial",
          }))
        : Promise.resolve({
            usedBytes: 0,
            limitBytes: 0,
            remainingBytes: 0,
            percentageUsed: 0,
            assetCount: 0,
            planTier: "trial",
          }),
    ]);

    contactCount = countsRes[0];
    totalMessages = countsRes[1];
    monthMessages = countsRes[2];
    whatsapp = whatsappRes;
    billingRow = billingRes;
    subscriptionHistory = historyRes;
    recentAuditLogs = auditRes;
    const automationUsage = {
      totalWorkflows: automationStatsRes[0],
      activeWorkflows: automationStatsRes[1],
      totalExecutions: automationStatsRes[2],
    };
    const mediaStorage = mediaQuotaRes;

    const orgPlan = user.organization?.planTier || "starter";
    const monthlyLimit = user.organization?.monthlyLimit ?? (PLAN_LIMITS[orgPlan] || 5000);
    const trial = calculateTrialState(billingRow || null, new Date());

    return {
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
        status: user.status || "active",
        createdAt: user.createdAt ? new Date(user.createdAt).toISOString() : new Date().toISOString(),
        updatedAt: user.updatedAt ? new Date(user.updatedAt).toISOString() : new Date().toISOString(),
      },
      organization: user.organization
        ? {
            id: user.organization.id,
            name: user.organization.name || "Workspace",
            status: user.organization.status || "active",
            planTier: orgPlan,
            monthlyLimit,
            createdAt: user.organization.createdAt ? new Date(user.organization.createdAt).toISOString() : new Date().toISOString(),
          }
        : null,
      trial,
      billing: billingRow
        ? {
            billingCycle: String(billingRow.billingCycle || "monthly"),
            amountCents: Number(billingRow.amountCents ?? 0),
            currency: normalizeCurrency(billingRow.currency as string | undefined, DEFAULT_PLATFORM_CURRENCY),
            paymentStatus: String(billingRow.paymentStatus || "pending"),
            subscriptionStatus: String(billingRow.subscriptionStatus || "active"),
            currentPeriodEnd: billingRow.currentPeriodEnd
              ? new Date(billingRow.currentPeriodEnd as string | Date).toISOString()
              : null,
          }
        : null,
      usage: {
        contacts: contactCount,
        totalMessages,
        monthMessages,
        monthlyLimit,
        remaining: Math.max(0, monthlyLimit - monthMessages),
        percentageUsed: monthlyLimit > 0 ? Math.min(100, Math.round((monthMessages / monthlyLimit) * 100)) : 0,
      },
      automations: automationUsage,
      mediaStorage,
      whatsapp: whatsapp
        ? {
            ...whatsapp,
            lastError:
              typeof whatsapp.lastError === "string"
                ? whatsapp.lastError.replace(/EAA[A-Za-z0-9_]+/g, "[REDACTED_TOKEN]")
                : null,
          }
        : {
            status: "disconnected",
            phoneNumberId: null,
            displayPhoneNumber: null,
            verifiedName: null,
            lastCheckedAt: null,
            lastError: null,
          },
      subscriptionHistory,
      auditLogs: recentAuditLogs,
    };
  } catch (error) {
    console.error("[AdminStore] Failed to get customer details:", error);
    throw new Error("Unable to retrieve customer profile details.");
  }
}

export interface AdminSubscriptionBillingItem {
  id: string;
  organizationId: string;
  organizationName: string;
  status: string;
  planTier: string;
  subscriptionPlanId: string | null;
  monthlyLimit: number;
  billingCycle: string;
  amountCents: number;
  currency: string;
  paymentStatus: string;
  subscriptionStatus: string;
  paymentMethod: string;
  discountPercent: number;
  discountAmountPaise: number;
  discountNotes: string | null;
  invoiceRef: string | null;
  notes: string | null;
  currentPeriodStart: string;
  currentPeriodEnd: string;
  lastPaidAt: string | null;
  autoRenew: boolean;
  trial: TrialState;
  createdAt: string;
}

/**
 * Lists tenant subscriptions merged with persisted TenantBilling records and live UTC trial state.
 * Preserves explicit historical currency codes (never reinterprets USD rows as INR).
 * Degrades cleanly if the TenantBilling table has not yet been migrated.
 */
export async function listSubscriptionsWithBilling(
  filters?: { search?: string; plan?: string },
  db: DbClient = prisma
): Promise<{ subscriptions: AdminSubscriptionBillingItem[]; billingSchemaReady: boolean; defaultCurrency: string }> {
  const [orgs, defaultCurrency] = await Promise.all([
    listOrganizations(filters, db),
    getPlatformDefaultCurrency(db),
  ]);
  const defaultPeriodStart = getMonthStart().toISOString();
  const defaultPeriodEnd = getNextResetDate().toISOString();
  const now = new Date();

  let billingMap = new Map<string, Record<string, unknown>>();
  let billingSchemaReady = true;

  try {
    if (db?.tenantBilling?.findMany) {
      const records = await db.tenantBilling.findMany();
      for (const rec of records) {
        billingMap.set(rec.organizationId, rec);
      }
    } else {
      billingSchemaReady = false;
    }
  } catch (err) {
    if (isMissingTableOrColumnError(err)) {
      billingSchemaReady = false;
      billingMap = new Map();
    } else {
      throw err;
    }
  }

  const subscriptions: AdminSubscriptionBillingItem[] = orgs.map((org) => {
    const billing = billingMap.get(org.id);
    const defaultAmountPaise = PLAN_PRICING_INR_PAISE[org.planTier] ?? 49900;
    const trial = calculateTrialState(billing || null, now);
    const currency = normalizeCurrency(billing?.currency as string | undefined, defaultCurrency);

    return {
      id: `sub_${org.id}`,
      organizationId: org.id,
      organizationName: org.name,
      status: org.status === "active" ? "active" : "suspended",
      planTier: org.planTier,
      subscriptionPlanId: billing?.subscriptionPlanId ? String(billing.subscriptionPlanId) : null,
      monthlyLimit: org.monthlyLimit,
      billingCycle: String(billing?.billingCycle || "monthly"),
      amountCents: billing?.amountCents !== undefined ? Number(billing.amountCents) : defaultAmountPaise,
      currency,
      paymentStatus: String(billing?.paymentStatus || (trial.isTrialing ? "trial" : "pending")),
      subscriptionStatus: String(
        billing?.subscriptionStatus ||
          (trial.isExpired ? "expired" : trial.isTrialing ? "trialing" : org.status || "active")
      ),
      paymentMethod: String(billing?.paymentMethod || "manual"),
      discountPercent: Number(billing?.discountPercent ?? 0),
      discountAmountPaise: Number(billing?.discountAmountPaise ?? 0),
      discountNotes: billing?.discountNotes ? String(billing.discountNotes) : null,
      invoiceRef: billing?.invoiceRef ? String(billing.invoiceRef) : null,
      notes: billing?.notes ? String(billing.notes) : null,
      currentPeriodStart: billing?.currentPeriodStart
        ? new Date(billing.currentPeriodStart as string | Date).toISOString()
        : defaultPeriodStart,
      currentPeriodEnd: billing?.currentPeriodEnd
        ? new Date(billing.currentPeriodEnd as string | Date).toISOString()
        : defaultPeriodEnd,
      lastPaidAt: billing?.lastPaidAt ? new Date(billing.lastPaidAt as string | Date).toISOString() : null,
      autoRenew: false,
      trial,
      createdAt: org.createdAt,
    };
  });

  return { subscriptions, billingSchemaReady, defaultCurrency };
}

const VALID_BILLING_CYCLES = new Set(["monthly", "quarterly", "annual", "custom"]);
const VALID_PAYMENT_STATUSES = new Set(["paid", "pending", "overdue", "trial", "waived"]);

/**
 * Updates organization plan/quota/status and persists TenantBilling metadata,
 * optional discounts, period extensions, and SubscriptionHistory records.
 * Preserves explicit currency (defaults to configurable platform currency INR when omitted).
 */
export async function upsertTenantBilling(
  orgId: string,
  input: {
    planTier?: string;
    subscriptionPlanId?: string | null;
    monthlyLimit?: number;
    status?: "active" | "suspended";
    billingCycle?: string;
    amountCents?: number;
    currency?: string;
    paymentStatus?: string;
    paymentMethod?: string;
    discountPercent?: number;
    discountAmountPaise?: number;
    discountNotes?: string | null;
    extendDays?: number;
    invoiceRef?: string | null;
    notes?: string | null;
    currentPeriodEnd?: string | null;
    lastPaidAt?: string | null;
  },
  admin: { adminId: string; adminEmail: string },
  db: DbClient = prisma
) {
  const existingOrg = await db.organization
    .findUnique({ where: { id: orgId }, select: { id: true, planTier: true, monthlyLimit: true } })
    .catch(() => null);
  const previousPlan = existingOrg?.planTier || null;

  let resolvedPlan: {
    id: string;
    slug: string;
    currency: string;
    monthlyPricePaise: number;
    annualPricePaise: number;
    messageLimit: number;
  } | null = null;

  if (db?.subscriptionPlan?.findUnique) {
    try {
      if (input.subscriptionPlanId) {
        resolvedPlan = await db.subscriptionPlan.findUnique({
          where: { id: input.subscriptionPlanId },
        });
      } else if (input.planTier) {
        resolvedPlan = await db.subscriptionPlan.findUnique({
          where: { slug: input.planTier.trim().toLowerCase() },
        });
      }
    } catch {
      resolvedPlan = null;
    }
  }

  const targetPlanSlug = resolvedPlan?.slug || input.planTier;
  const targetLimit =
    typeof input.monthlyLimit === "number"
      ? input.monthlyLimit
      : resolvedPlan?.messageLimit;

  const updatedOrg = await updateOrganization(
    orgId,
    {
      planTier: targetPlanSlug,
      monthlyLimit: targetLimit,
      status: input.status === "active" || input.status === "suspended" ? input.status : undefined,
    },
    admin,
    db
  );

  const existingBilling = db?.tenantBilling?.findUnique
    ? await db.tenantBilling.findUnique({ where: { organizationId: orgId } }).catch(() => null)
    : null;

  const effectivePlan = updatedOrg.planTier || targetPlanSlug || "starter";
  const billingCycle =
    input.billingCycle && VALID_BILLING_CYCLES.has(input.billingCycle.toLowerCase())
      ? input.billingCycle.toLowerCase()
      : existingBilling?.billingCycle || "monthly";
  const paymentStatus =
    input.paymentStatus && VALID_PAYMENT_STATUSES.has(input.paymentStatus.toLowerCase())
      ? input.paymentStatus.toLowerCase()
      : "paid";

  const defaultCurrency = await getPlatformDefaultCurrency(db);
  const currency =
    typeof input.currency === "string" && input.currency.trim()
      ? input.currency.trim().toUpperCase().slice(0, 6)
      : existingBilling?.currency
      ? normalizeCurrency(existingBilling.currency, defaultCurrency)
      : resolvedPlan?.currency
      ? normalizeCurrency(resolvedPlan.currency, defaultCurrency)
      : defaultCurrency;

  const discountPercent =
    typeof input.discountPercent === "number" && Number.isFinite(input.discountPercent)
      ? Math.max(0, Math.min(100, Math.floor(input.discountPercent)))
      : Number(existingBilling?.discountPercent ?? 0);
  const discountAmountPaise =
    typeof input.discountAmountPaise === "number" && Number.isFinite(input.discountAmountPaise)
      ? Math.max(0, Math.round(input.discountAmountPaise))
      : Number(existingBilling?.discountAmountPaise ?? 0);

  let amountCents: number;
  if (typeof input.amountCents === "number" && Number.isFinite(input.amountCents) && input.amountCents >= 0) {
    amountCents = Math.round(input.amountCents);
  } else {
    const baseAmount = resolvedPlan
      ? billingCycle === "annual"
        ? resolvedPlan.annualPricePaise
        : billingCycle === "quarterly"
        ? resolvedPlan.monthlyPricePaise * 3
        : resolvedPlan.monthlyPricePaise
      : PLAN_PRICING_INR_PAISE[effectivePlan] ?? 49900;
    amountCents = applyDiscountMinorUnits(baseAmount, discountPercent, discountAmountPaise);
  }

  let parsedPeriodEnd = input.currentPeriodEnd ? new Date(input.currentPeriodEnd) : undefined;
  if (typeof input.extendDays === "number" && Number.isFinite(input.extendDays) && input.extendDays > 0) {
    const baseEnd =
      existingBilling?.currentPeriodEnd && new Date(existingBilling.currentPeriodEnd).getTime() > Date.now()
        ? new Date(existingBilling.currentPeriodEnd)
        : new Date();
    parsedPeriodEnd = new Date(baseEnd.getTime() + Math.floor(input.extendDays) * MS_PER_DAY);
  }

  const parsedLastPaidAt = input.lastPaidAt
    ? new Date(input.lastPaidAt)
    : paymentStatus === "paid"
    ? new Date()
    : undefined;

  const isConvertingFromTrial =
    paymentStatus !== "trial" &&
    existingBilling?.trialStatus &&
    (existingBilling.trialStatus === "active" ||
      existingBilling.trialStatus === "expired" ||
      existingBilling.trialStatus === "ended");

  const nextSubscriptionStatus =
    updatedOrg.status === "suspended"
      ? "suspended"
      : paymentStatus === "trial"
      ? "trialing"
      : "active";

  let billingPersisted = false;
  let billingRecord = null;

  if (db?.tenantBilling?.upsert) {
    try {
      const updatePayload: Record<string, unknown> = {
        planTier: effectivePlan,
        billingCycle,
        amountCents,
        currency,
        paymentStatus,
        paymentMethod: input.paymentMethod?.trim() || "manual",
        invoiceRef: input.invoiceRef !== undefined ? input.invoiceRef?.trim() || null : undefined,
        notes: input.notes !== undefined ? input.notes?.trim() || null : undefined,
        ...(parsedPeriodEnd && !Number.isNaN(parsedPeriodEnd.getTime())
          ? { currentPeriodEnd: parsedPeriodEnd }
          : {}),
        ...(parsedLastPaidAt && !Number.isNaN(parsedLastPaidAt.getTime())
          ? { lastPaidAt: parsedLastPaidAt }
          : {}),
        updatedBy: admin.adminEmail,
      };

      const createPayload: Record<string, unknown> = {
        organizationId: orgId,
        planTier: effectivePlan,
        billingCycle,
        amountCents,
        currency,
        paymentStatus,
        paymentMethod: input.paymentMethod?.trim() || "manual",
        invoiceRef: input.invoiceRef?.trim() || null,
        notes: input.notes?.trim() || null,
        currentPeriodStart: getMonthStart(),
        currentPeriodEnd:
          parsedPeriodEnd && !Number.isNaN(parsedPeriodEnd.getTime())
            ? parsedPeriodEnd
            : getNextResetDate(),
        lastPaidAt:
          parsedLastPaidAt && !Number.isNaN(parsedLastPaidAt.getTime())
            ? parsedLastPaidAt
            : null,
        updatedBy: admin.adminEmail,
      };

      // Attach extended SaaS billing columns
      const extendedFields: Record<string, unknown> = {
        subscriptionPlanId: resolvedPlan?.id ?? existingBilling?.subscriptionPlanId ?? null,
        discountPercent,
        discountAmountPaise,
        discountNotes:
          input.discountNotes !== undefined
            ? input.discountNotes?.trim() || null
            : existingBilling?.discountNotes ?? null,
        subscriptionStatus: nextSubscriptionStatus,
        ...(isConvertingFromTrial ? { trialStatus: "converted", trialUsed: true } : {}),
      };

      try {
        billingRecord = await db.tenantBilling.upsert({
          where: { organizationId: orgId },
          update: { ...updatePayload, ...extendedFields },
          create: { ...createPayload, ...extendedFields },
        });
      } catch (extErr) {
        if (isMissingTableOrColumnError(extErr)) {
          // Retry with v1 TenantBilling columns if extended columns are not yet migrated
          billingRecord = await db.tenantBilling.upsert({
            where: { organizationId: orgId },
            update: updatePayload,
            create: createPayload,
          });
        } else {
          throw extErr;
        }
      }
      billingPersisted = true;
    } catch (billingErr) {
      if (!isMissingTableOrColumnError(billingErr)) {
        throw billingErr;
      }
      console.warn(
        "[AdminStore] TenantBilling table missing (pre-migration); organization plan/quota saved."
      );
    }
  }

  if (db?.subscriptionHistory?.create) {
    try {
      const eventType =
        input.extendDays && input.extendDays > 0
          ? "SUBSCRIPTION_EXTENDED"
          : isConvertingFromTrial
          ? "TRIAL_CONVERTED"
          : previousPlan && previousPlan !== effectivePlan
          ? "PLAN_CHANGED"
          : "SUBSCRIPTION_UPDATED";

      await db.subscriptionHistory.create({
        data: {
          organizationId: orgId,
          eventType,
          previousPlanSlug: previousPlan,
          newPlanSlug: effectivePlan,
          billingCycle,
          amountPaise: amountCents,
          discountPercent,
          currency,
          paymentStatus,
          periodStart: billingRecord?.currentPeriodStart || getMonthStart(),
          periodEnd: billingRecord?.currentPeriodEnd || parsedPeriodEnd || getNextResetDate(),
          notes:
            input.notes?.trim() ||
            (input.extendDays
              ? `Subscription extended by ${input.extendDays} day(s).`
              : `Subscription updated to ${effectivePlan} (${billingCycle}).`),
          actorId: admin.adminId,
          actorEmail: admin.adminEmail,
        },
      });
    } catch (histErr) {
      if (!isMissingTableOrColumnError(histErr)) {
        console.warn("[AdminStore] Could not record SubscriptionHistory:", histErr);
      }
    }
  }

  await recordAuditLog(
    {
      actorId: admin.adminId,
      actorEmail: admin.adminEmail,
      action: "SUBSCRIPTION_UPDATE",
      targetType: "SUBSCRIPTION",
      targetId: `sub_${orgId}`,
      details: {
        planTier: effectivePlan,
        monthlyLimit: updatedOrg.monthlyLimit,
        status: updatedOrg.status,
        billingCycle,
        amountCents,
        currency,
        discountPercent,
        discountAmountPaise,
        paymentStatus,
        paymentMethod: input.paymentMethod || "manual",
        invoiceRef: input.invoiceRef ?? null,
        extendDays: input.extendDays ?? null,
        billingPersisted,
      },
    },
    db
  );

  invalidateAdminMetricsCache();

  return {
    id: `sub_${orgId}`,
    organizationId: orgId,
    organizationName: updatedOrg.name,
    planTier: effectivePlan,
    subscriptionPlanId: billingRecord?.subscriptionPlanId ?? resolvedPlan?.id ?? null,
    monthlyLimit: updatedOrg.monthlyLimit ?? (PLAN_LIMITS[effectivePlan] || 5000),
    status: updatedOrg.status || "active",
    billingCycle: billingRecord?.billingCycle || billingCycle,
    amountCents: billingRecord?.amountCents ?? amountCents,
    currency: billingRecord?.currency || currency,
    paymentStatus: billingRecord?.paymentStatus || paymentStatus,
    subscriptionStatus: billingRecord?.subscriptionStatus || nextSubscriptionStatus,
    paymentMethod: billingRecord?.paymentMethod || input.paymentMethod || "manual",
    discountPercent: billingRecord?.discountPercent ?? discountPercent,
    discountAmountPaise: billingRecord?.discountAmountPaise ?? discountAmountPaise,
    discountNotes: billingRecord?.discountNotes ?? input.discountNotes ?? null,
    invoiceRef: billingRecord?.invoiceRef ?? input.invoiceRef ?? null,
    notes: billingRecord?.notes ?? input.notes ?? null,
    currentPeriodEnd: billingRecord?.currentPeriodEnd
      ? new Date(billingRecord.currentPeriodEnd).toISOString()
      : getNextResetDate().toISOString(),
    billingPersisted,
  };
}


