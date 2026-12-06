import { prisma } from "@/lib/prisma";
import { isMissingTableOrColumnError } from "@/lib/db-errors";
import { recordAuditLog } from "@/lib/audit-log";
import {
  DEFAULT_PLATFORM_CURRENCY,
  getPlatformDefaultCurrency,
  normalizeCurrency,
} from "@/lib/currency";
import { PLAN_LIMITS, getMonthStart, getNextResetDate } from "@/lib/quota";
import { evaluateAndSyncTrialStatus, TrialState } from "@/lib/trial";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type DbClient = any;

export interface SubscriptionPlanDTO {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  currency: string;
  monthlyPricePaise: number;
  annualPricePaise: number;
  messageLimit: number;
  whatsappAccountLimit: number;
  teamMemberLimit: number;
  features: string[];
  isActive: boolean;
  isPopular: boolean;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

export interface SubscriptionHistoryDTO {
  id: string;
  organizationId: string;
  eventType: string;
  previousPlanSlug: string | null;
  newPlanSlug: string | null;
  billingCycle: string | null;
  amountPaise: number;
  discountPercent: number;
  currency: string;
  paymentStatus: string | null;
  periodStart: string | null;
  periodEnd: string | null;
  notes: string | null;
  actorEmail: string | null;
  createdAt: string;
}

export const DEFAULT_SUBSCRIPTION_PLANS: Array<{
  slug: string;
  name: string;
  description: string;
  currency: string;
  monthlyPricePaise: number;
  annualPricePaise: number;
  messageLimit: number;
  whatsappAccountLimit: number;
  teamMemberLimit: number;
  features: string[];
  isActive: boolean;
  isPopular: boolean;
  sortOrder: number;
}> = [
  {
    slug: "starter",
    name: "Starter",
    description: "Essential WhatsApp Business messaging for growing Indian teams.",
    currency: "INR",
    monthlyPricePaise: 49900, // ₹499/mo
    annualPricePaise: 479000, // ₹4,790/yr (~20% savings)
    messageLimit: 5000,
    whatsappAccountLimit: 1,
    teamMemberLimit: 3,
    features: [
      "Up to 5,000 outbound messages / month",
      "1 WhatsApp Business number (Cloud API)",
      "Up to 3 team members",
      "Shared team inbox & quick replies",
      "Approved Meta template sync",
    ],
    isActive: true,
    isPopular: false,
    sortOrder: 1,
  },
  {
    slug: "growth",
    name: "Growth",
    description: "Built for multi-agent support, broadcast campaigns, and automation.",
    currency: "INR",
    monthlyPricePaise: 99900, // ₹999/mo
    annualPricePaise: 959000, // ₹9,590/yr
    messageLimit: 25000,
    whatsappAccountLimit: 3,
    teamMemberLimit: 10,
    features: [
      "Up to 25,000 outbound messages / month",
      "Up to 3 WhatsApp Business numbers",
      "Up to 10 team members",
      "Campaign broadcasts & keyword automation",
      "Delivery & read-rate analytics",
    ],
    isActive: true,
    isPopular: true,
    sortOrder: 2,
  },
  {
    slug: "pro",
    name: "Pro",
    description: "High-volume customer engagement with dedicated capacity and controls.",
    currency: "INR",
    monthlyPricePaise: 249900, // ₹2,499/mo
    annualPricePaise: 2399000, // ₹23,990/yr
    messageLimit: 50000,
    whatsappAccountLimit: 5,
    teamMemberLimit: 25,
    features: [
      "Up to 50,000 outbound messages / month",
      "Up to 5 WhatsApp Business numbers",
      "Up to 25 team members",
      "Priority webhook processing & audit visibility",
      "Priority onboarding & WhatsApp compliance review",
    ],
    isActive: true,
    isPopular: false,
    sortOrder: 3,
  },
  {
    slug: "enterprise",
    name: "Enterprise",
    description: "Custom scale, high-throughput messaging, and SLA-backed operations.",
    currency: "INR",
    monthlyPricePaise: 599900, // ₹5,999/mo
    annualPricePaise: 5759000, // ₹57,590/yr
    messageLimit: 250000,
    whatsappAccountLimit: 15,
    teamMemberLimit: 100,
    features: [
      "Up to 2,50,000 outbound messages / month",
      "Up to 15 WhatsApp Business numbers",
      "Up to 100 team members",
      "Custom invoicing & dedicated account manager",
      "Custom message quota overrides & SLA",
    ],
    isActive: true,
    isPopular: false,
    sortOrder: 4,
  },
];

export const PLAN_PRICING_INR_PAISE: Record<string, number> = {
  free: 0,
  starter: 49900,
  growth: 99900,
  pro: 249900,
  enterprise: 599900,
};

function parseFeatures(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw.map((item) => String(item).trim()).filter(Boolean);
  }
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed.map((item) => String(item).trim()).filter(Boolean);
      }
    } catch {
      return raw
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean);
    }
  }
  return [];
}

function mapPlanRow(row: Record<string, unknown>): SubscriptionPlanDTO {
  return {
    id: String(row.id),
    slug: String(row.slug),
    name: String(row.name),
    description: row.description ? String(row.description) : null,
    currency: normalizeCurrency(row.currency as string | undefined, DEFAULT_PLATFORM_CURRENCY),
    monthlyPricePaise: Number(row.monthlyPricePaise ?? 0),
    annualPricePaise: Number(row.annualPricePaise ?? 0),
    messageLimit: Number(row.messageLimit ?? 5000),
    whatsappAccountLimit: Number(row.whatsappAccountLimit ?? 1),
    teamMemberLimit: Number(row.teamMemberLimit ?? 3),
    features: parseFeatures(row.features),
    isActive: row.isActive !== false,
    isPopular: Boolean(row.isPopular),
    sortOrder: Number(row.sortOrder ?? 0),
    createdAt: row.createdAt ? new Date(row.createdAt as string | Date).toISOString() : new Date().toISOString(),
    updatedAt: row.updatedAt ? new Date(row.updatedAt as string | Date).toISOString() : new Date().toISOString(),
  };
}

function fallbackDefaultPlans(): SubscriptionPlanDTO[] {
  const nowIso = new Date().toISOString();
  return DEFAULT_SUBSCRIPTION_PLANS.map((p) => ({
    id: `default_${p.slug}`,
    ...p,
    createdAt: nowIso,
    updatedAt: nowIso,
  }));
}

/**
 * Lists database-backed subscription plans.
 * Seeds default INR plans idempotently if the SubscriptionPlan table exists and is empty.
 * Degrades cleanly if the SubscriptionPlan migration has not been applied yet.
 */
export async function listSubscriptionPlans(
  options?: { includeInactive?: boolean },
  db: DbClient = prisma
): Promise<{ plans: SubscriptionPlanDTO[]; schemaReady: boolean }> {
  if (!db?.subscriptionPlan?.findMany) {
    const defaults = fallbackDefaultPlans();
    return {
      plans: options?.includeInactive ? defaults : defaults.filter((p) => p.isActive),
      schemaReady: false,
    };
  }

  try {
    let rows = await db.subscriptionPlan.findMany({
      orderBy: [{ sortOrder: "asc" }, { monthlyPricePaise: "asc" }],
    });

    if (rows.length === 0 && db?.subscriptionPlan?.upsert) {
      for (const seed of DEFAULT_SUBSCRIPTION_PLANS) {
        await db.subscriptionPlan.upsert({
          where: { slug: seed.slug },
          update: {},
          create: {
            slug: seed.slug,
            name: seed.name,
            description: seed.description,
            currency: seed.currency,
            monthlyPricePaise: seed.monthlyPricePaise,
            annualPricePaise: seed.annualPricePaise,
            messageLimit: seed.messageLimit,
            whatsappAccountLimit: seed.whatsappAccountLimit,
            teamMemberLimit: seed.teamMemberLimit,
            features: JSON.stringify(seed.features),
            isActive: seed.isActive,
            isPopular: seed.isPopular,
            sortOrder: seed.sortOrder,
          },
        });
      }
      rows = await db.subscriptionPlan.findMany({
        orderBy: [{ sortOrder: "asc" }, { monthlyPricePaise: "asc" }],
      });
    }

    const mapped = rows.map(mapPlanRow);
    return {
      plans: options?.includeInactive ? mapped : mapped.filter((p: SubscriptionPlanDTO) => p.isActive),
      schemaReady: true,
    };
  } catch (err) {
    if (isMissingTableOrColumnError(err)) {
      const defaults = fallbackDefaultPlans();
      return {
        plans: options?.includeInactive ? defaults : defaults.filter((p) => p.isActive),
        schemaReady: false,
      };
    }
    throw err;
  }
}

function validatePlanInput(input: {
  slug?: string;
  name?: string;
  monthlyPricePaise?: number;
  annualPricePaise?: number;
  messageLimit?: number;
  whatsappAccountLimit?: number;
  teamMemberLimit?: number;
}) {
  if (input.slug !== undefined) {
    const slug = input.slug.trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9_-]{1,39}$/.test(slug)) {
      throw new Error(
        "Plan slug must be 2–40 lowercase letters, numbers, hyphens, or underscores."
      );
    }
  }
  if (input.name !== undefined && input.name.trim().length < 2) {
    throw new Error("Plan name must be at least 2 characters.");
  }
  if (
    input.monthlyPricePaise !== undefined &&
    (!Number.isFinite(input.monthlyPricePaise) || input.monthlyPricePaise < 0)
  ) {
    throw new Error("Monthly price must be zero or a positive amount.");
  }
  if (
    input.annualPricePaise !== undefined &&
    (!Number.isFinite(input.annualPricePaise) || input.annualPricePaise < 0)
  ) {
    throw new Error("Annual price must be zero or a positive amount.");
  }
  if (
    input.messageLimit !== undefined &&
    (!Number.isFinite(input.messageLimit) || input.messageLimit < 0)
  ) {
    throw new Error("Message limit must be zero or a positive integer.");
  }
  if (
    input.whatsappAccountLimit !== undefined &&
    (!Number.isFinite(input.whatsappAccountLimit) || input.whatsappAccountLimit < 1)
  ) {
    throw new Error("WhatsApp account limit must be at least 1.");
  }
  if (
    input.teamMemberLimit !== undefined &&
    (!Number.isFinite(input.teamMemberLimit) || input.teamMemberLimit < 1)
  ) {
    throw new Error("Team member limit must be at least 1.");
  }
}

export async function createSubscriptionPlan(
  input: {
    slug: string;
    name: string;
    description?: string | null;
    currency?: string;
    monthlyPricePaise: number;
    annualPricePaise: number;
    messageLimit: number;
    whatsappAccountLimit?: number;
    teamMemberLimit?: number;
    features?: string[];
    isActive?: boolean;
    isPopular?: boolean;
    sortOrder?: number;
  },
  admin: { adminId: string; adminEmail: string },
  db: DbClient = prisma
): Promise<SubscriptionPlanDTO> {
  validatePlanInput(input);

  const slug = input.slug.trim().toLowerCase();
  const existing = await db.subscriptionPlan.findUnique({ where: { slug } });
  if (existing) {
    throw new Error(`A subscription plan with slug "${slug}" already exists.`);
  }

  const currency = normalizeCurrency(
    input.currency || (await getPlatformDefaultCurrency(db)),
    DEFAULT_PLATFORM_CURRENCY
  );

  const created = await db.subscriptionPlan.create({
    data: {
      slug,
      name: input.name.trim(),
      description: input.description?.trim() || null,
      currency,
      monthlyPricePaise: Math.round(input.monthlyPricePaise),
      annualPricePaise: Math.round(input.annualPricePaise),
      messageLimit: Math.floor(input.messageLimit),
      whatsappAccountLimit: Math.floor(input.whatsappAccountLimit ?? 1),
      teamMemberLimit: Math.floor(input.teamMemberLimit ?? 3),
      features: JSON.stringify(parseFeatures(input.features || [])),
      isActive: input.isActive !== false,
      isPopular: Boolean(input.isPopular),
      sortOrder: Math.floor(input.sortOrder ?? 10),
    },
  });

  await recordAuditLog(
    {
      actorId: admin.adminId,
      actorEmail: admin.adminEmail,
      action: "SUBSCRIPTION_PLAN_CREATE",
      targetType: "PLAN",
      targetId: created.id,
      details: {
        slug: created.slug,
        name: created.name,
        currency: created.currency,
        monthlyPricePaise: created.monthlyPricePaise,
        annualPricePaise: created.annualPricePaise,
        messageLimit: created.messageLimit,
        whatsappAccountLimit: created.whatsappAccountLimit,
        teamMemberLimit: created.teamMemberLimit,
      },
    },
    db
  );

  return mapPlanRow(created);
}

export async function updateSubscriptionPlan(
  id: string,
  input: {
    name?: string;
    description?: string | null;
    currency?: string;
    monthlyPricePaise?: number;
    annualPricePaise?: number;
    messageLimit?: number;
    whatsappAccountLimit?: number;
    teamMemberLimit?: number;
    features?: string[];
    isActive?: boolean;
    isPopular?: boolean;
    sortOrder?: number;
  },
  admin: { adminId: string; adminEmail: string },
  db: DbClient = prisma
): Promise<SubscriptionPlanDTO> {
  validatePlanInput(input);

  const existing = await db.subscriptionPlan.findUnique({ where: { id } });
  if (!existing) {
    throw new Error("Subscription plan not found.");
  }

  const updateData: Record<string, unknown> = {};
  if (input.name !== undefined) updateData.name = input.name.trim();
  if (input.description !== undefined) updateData.description = input.description?.trim() || null;
  if (input.currency !== undefined) updateData.currency = normalizeCurrency(input.currency);
  if (input.monthlyPricePaise !== undefined) updateData.monthlyPricePaise = Math.round(input.monthlyPricePaise);
  if (input.annualPricePaise !== undefined) updateData.annualPricePaise = Math.round(input.annualPricePaise);
  if (input.messageLimit !== undefined) updateData.messageLimit = Math.floor(input.messageLimit);
  if (input.whatsappAccountLimit !== undefined) {
    updateData.whatsappAccountLimit = Math.floor(input.whatsappAccountLimit);
  }
  if (input.teamMemberLimit !== undefined) {
    updateData.teamMemberLimit = Math.floor(input.teamMemberLimit);
  }
  if (input.features !== undefined) {
    updateData.features = JSON.stringify(parseFeatures(input.features));
  }
  if (typeof input.isActive === "boolean") updateData.isActive = input.isActive;
  if (typeof input.isPopular === "boolean") updateData.isPopular = input.isPopular;
  if (typeof input.sortOrder === "number" && Number.isFinite(input.sortOrder)) {
    updateData.sortOrder = Math.floor(input.sortOrder);
  }

  const updated = await db.subscriptionPlan.update({
    where: { id },
    data: updateData,
  });

  await recordAuditLog(
    {
      actorId: admin.adminId,
      actorEmail: admin.adminEmail,
      action: "SUBSCRIPTION_PLAN_UPDATE",
      targetType: "PLAN",
      targetId: id,
      details: {
        slug: updated.slug,
        changes: updateData,
      },
    },
    db
  );

  return mapPlanRow(updated);
}

export async function setSubscriptionPlanActive(
  id: string,
  isActive: boolean,
  admin: { adminId: string; adminEmail: string },
  db: DbClient = prisma
): Promise<SubscriptionPlanDTO> {
  return updateSubscriptionPlan(id, { isActive }, admin, db);
}

export async function listSubscriptionHistory(
  organizationId: string,
  options?: { limit?: number },
  db: DbClient = prisma
): Promise<SubscriptionHistoryDTO[]> {
  if (!db?.subscriptionHistory?.findMany) return [];
  try {
    const rows = await db.subscriptionHistory.findMany({
      where: { organizationId },
      orderBy: { createdAt: "desc" },
      take: Math.min(Math.max(1, options?.limit ?? 20), 100),
    });
    return rows.map((r: Record<string, unknown>) => ({
      id: String(r.id),
      organizationId: String(r.organizationId),
      eventType: String(r.eventType),
      previousPlanSlug: r.previousPlanSlug ? String(r.previousPlanSlug) : null,
      newPlanSlug: r.newPlanSlug ? String(r.newPlanSlug) : null,
      billingCycle: r.billingCycle ? String(r.billingCycle) : null,
      amountPaise: Number(r.amountPaise ?? 0),
      discountPercent: Number(r.discountPercent ?? 0),
      currency: normalizeCurrency(r.currency as string | undefined, DEFAULT_PLATFORM_CURRENCY),
      paymentStatus: r.paymentStatus ? String(r.paymentStatus) : null,
      periodStart: r.periodStart ? new Date(r.periodStart as string | Date).toISOString() : null,
      periodEnd: r.periodEnd ? new Date(r.periodEnd as string | Date).toISOString() : null,
      notes: r.notes ? String(r.notes) : null,
      actorEmail: r.actorEmail ? String(r.actorEmail) : null,
      createdAt: r.createdAt ? new Date(r.createdAt as string | Date).toISOString() : new Date().toISOString(),
    }));
  } catch (err) {
    if (isMissingTableOrColumnError(err)) return [];
    return [];
  }
}

export interface OrganizationBillingSummary {
  organizationId: string;
  organizationName: string;
  workspaceStatus: string;
  plan: {
    slug: string;
    name: string;
    description: string | null;
    currency: string;
    monthlyPricePaise: number;
    annualPricePaise: number;
    features: string[];
  };
  limits: {
    monthlyMessages: number;
    whatsappAccounts: number;
    teamMembers: number;
  };
  usage: {
    outboundMessagesThisMonth: number;
    remainingMessages: number;
    percentageUsed: number;
    whatsappAccounts: number;
    teamMembers: number;
    resetDate: string;
  };
  trial: TrialState;
  billing: {
    billingCycle: string;
    amountMinor: number;
    currency: string;
    paymentStatus: string;
    subscriptionStatus: string;
    discountPercent: number;
    discountAmountPaise: number;
    currentPeriodStart: string | null;
    currentPeriodEnd: string | null;
    lastPaidAt: string | null;
    invoiceRef: string | null;
  };
  upgradePlans: SubscriptionPlanDTO[];
  history: SubscriptionHistoryDTO[];
}

/**
 * Returns the complete read-only billing, plan, trial, and usage summary for a single tenant.
 * Strictly scoped to organizationId — never leaks cross-tenant records.
 */
export async function getOrganizationBillingSummary(
  organizationId: string,
  db: DbClient = prisma,
  now: Date = new Date()
): Promise<OrganizationBillingSummary | null> {
  const monthStart = getMonthStart();
  const resetDate = getNextResetDate().toISOString();

  const [org, trialEval, catalogRes, whatsappAccounts, teamMembers, history] =
    await Promise.all([
      db.organization
        .findUnique({
          where: { id: organizationId },
          select: {
            id: true,
            name: true,
            status: true,
            planTier: true,
            monthlyLimit: true,
          },
        })
        .catch(async (err: unknown) => {
          if (isMissingTableOrColumnError(err)) {
            const base = await db.organization.findUnique({
              where: { id: organizationId },
              select: { id: true, name: true },
            });
            return base
              ? { ...base, status: "active", planTier: "trial", monthlyLimit: 1000 }
              : null;
          }
          throw err;
        }),
      evaluateAndSyncTrialStatus(organizationId, db, now),
      listSubscriptionPlans({ includeInactive: false }, db),
      db?.whatsAppConnection?.count
        ? db.whatsAppConnection
            .count({ where: { organizationId, status: "connected" } })
            .catch(() => 0)
        : Promise.resolve(0),
      db.user.count({ where: { organizationId } }).catch(() => 1),
      listSubscriptionHistory(organizationId, { limit: 15 }, db),
    ]);

  if (!org) return null;

  const billingRow = trialEval.billing;
  const trialStart =
    trialEval.state.isTrialing && billingRow?.trialStartedAt
      ? new Date(billingRow.trialStartedAt as string | Date)
      : null;
  const countWindowStart =
    trialStart && !Number.isNaN(trialStart.getTime()) ? trialStart : monthStart;

  const outboundMessagesThisMonth = await db.message
    .count({
      where: {
        organizationId,
        direction: "outbound",
        status: { in: ["sent", "delivered", "read"] },
        timestamp: { gte: countWindowStart },
      },
    })
    .catch(() => 0);

  const planSlug = (org.planTier || (trialEval.state.isTrialing ? "trial" : "starter")).toLowerCase();
  const trialPlanFallback = {
    id: "default-trial",
    slug: "trial",
    name: "Free Trial",
    description:
      "7-day free trial with 1,000 outbound WhatsApp messages included. No payment required and no automatic charges.",
    currency: DEFAULT_PLATFORM_CURRENCY,
    monthlyPricePaise: 0,
    annualPricePaise: 0,
    messageLimit: 1000,
    whatsappAccountLimit: 1,
    teamMemberLimit: 3,
    features: [
      "7-day full workspace access",
      "1,000 outbound WhatsApp messages included",
      "1 WhatsApp Business number",
      "Visual automation builder & Media Library",
      "No credit card required · no auto-charge",
    ],
    isActive: true,
    isPopular: false,
    sortOrder: 0,
  };

  const matchedPlan =
    planSlug === "trial"
      ? trialPlanFallback
      : catalogRes.plans.find((p) => p.slug === planSlug) ||
        fallbackDefaultPlans().find((p) => p.slug === planSlug) ||
        fallbackDefaultPlans()[0];

  const monthlyMessagesLimit =
    org.monthlyLimit ??
    (planSlug === "trial" ? 1000 : matchedPlan.messageLimit ?? PLAN_LIMITS[planSlug] ?? 5000);
  const billingCurrency = normalizeCurrency(
    (billingRow?.currency as string | undefined) || matchedPlan.currency,
    DEFAULT_PLATFORM_CURRENCY
  );

  return {
    organizationId: org.id,
    organizationName: org.name || "Workspace",
    workspaceStatus: org.status || "active",
    plan: {
      slug: planSlug,
      name: matchedPlan.name,
      description: matchedPlan.description,
      currency: matchedPlan.currency,
      monthlyPricePaise: matchedPlan.monthlyPricePaise,
      annualPricePaise: matchedPlan.annualPricePaise,
      features: matchedPlan.features,
    },
    limits: {
      monthlyMessages: monthlyMessagesLimit,
      whatsappAccounts: matchedPlan.whatsappAccountLimit,
      teamMembers: matchedPlan.teamMemberLimit,
    },
    usage: {
      outboundMessagesThisMonth,
      remainingMessages: Math.max(0, monthlyMessagesLimit - outboundMessagesThisMonth),
      percentageUsed:
        monthlyMessagesLimit > 0
          ? Math.min(100, Math.round((outboundMessagesThisMonth / monthlyMessagesLimit) * 100))
          : 0,
      whatsappAccounts,
      teamMembers,
      resetDate: trialEval.state.isTrialing && trialEval.state.endsAt ? trialEval.state.endsAt : resetDate,
    },
    trial: trialEval.state,
    billing: {
      billingCycle: String(billingRow?.billingCycle || "monthly"),
      amountMinor: Number(billingRow?.amountCents ?? 0),
      currency: billingCurrency,
      paymentStatus: String(
        billingRow?.paymentStatus || (trialEval.state.isTrialing ? "trial" : "pending")
      ),
      subscriptionStatus: String(
        billingRow?.subscriptionStatus ||
          (trialEval.state.isExpired
            ? "expired"
            : trialEval.state.isTrialing
            ? "trialing"
            : org.status || "active")
      ),
      discountPercent: Number(billingRow?.discountPercent ?? 0),
      discountAmountPaise: Number(billingRow?.discountAmountPaise ?? 0),
      currentPeriodStart: billingRow?.currentPeriodStart
        ? new Date(billingRow.currentPeriodStart as string | Date).toISOString()
        : null,
      currentPeriodEnd: billingRow?.currentPeriodEnd
        ? new Date(billingRow.currentPeriodEnd as string | Date).toISOString()
        : null,
      lastPaidAt: billingRow?.lastPaidAt
        ? new Date(billingRow.lastPaidAt as string | Date).toISOString()
        : null,
      invoiceRef: billingRow?.invoiceRef ? String(billingRow.invoiceRef) : null,
    },
    upgradePlans: catalogRes.plans,
    history,
  };
}
