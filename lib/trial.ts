import { prisma } from "@/lib/prisma";
import { isMissingTableOrColumnError } from "@/lib/db-errors";
import { recordAuditLog } from "@/lib/audit-log";
import {
  DEFAULT_PLATFORM_CURRENCY,
  applyDiscountMinorUnits,
  getPlatformDefaultCurrency,
  normalizeCurrency,
} from "@/lib/currency";
import { PLAN_LIMITS } from "@/lib/quota";

export const TRIAL_DURATION_DAYS = 7;
export const TRIAL_MESSAGE_LIMIT = 1000;
export const MS_PER_HOUR = 60 * 60 * 1000;
export const MS_PER_DAY = 24 * MS_PER_HOUR;
export const TRIAL_DEFAULT_PLAN_SLUG = "trial";

export type TrialStatus = "none" | "active" | "expired" | "converted" | "ended";
export type TrialNotificationLevel = "3d" | "1d" | "expired";

export interface TrialNotification {
  level: TrialNotificationLevel;
  title: string;
  message: string;
  sentAt: string | null;
}

export interface TrialState {
  status: TrialStatus;
  isTrialing: boolean;
  isExpired: boolean;
  trialUsed: boolean;
  startedAt: string | null;
  endsAt: string | null;
  daysRemaining: number;
  hoursRemaining: number;
  extendedCount: number;
  activeNotification: TrialNotification | null;
  notifications: TrialNotification[];
  milestonesToRecord: TrialNotificationLevel[];
}

export interface TrialBillingInput {
  trialStatus?: string | null;
  trialStartedAt?: Date | string | null;
  trialEndsAt?: Date | string | null;
  trialUsed?: boolean | null;
  trialExtendedCount?: number | null;
  trialNotice3dSentAt?: Date | string | null;
  trialNotice1dSentAt?: Date | string | null;
  trialNoticeExpiredSentAt?: Date | string | null;
  subscriptionStatus?: string | null;
  paymentStatus?: string | null;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type DbClient = any;

function toDate(val?: Date | string | null): Date | null {
  if (!val) return null;
  const d = val instanceof Date ? val : new Date(val);
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * Pure deterministic server-side UTC trial calculator.
 * Uses UTC epoch timestamps exclusively so client clock drift or timezone differences
 * cannot extend or manipulate trial duration.
 */
export function calculateTrialState(
  billing?: TrialBillingInput | null,
  now: Date = new Date()
): TrialState {
  const emptyState: TrialState = {
    status: "none",
    isTrialing: false,
    isExpired: false,
    trialUsed: Boolean(billing?.trialUsed),
    startedAt: null,
    endsAt: null,
    daysRemaining: 0,
    hoursRemaining: 0,
    extendedCount: billing?.trialExtendedCount ?? 0,
    activeNotification: null,
    notifications: [],
    milestonesToRecord: [],
  };

  if (!billing) return emptyState;

  const rawStatus = (billing.trialStatus || "none").toLowerCase() as TrialStatus;
  const startedAtDate = toDate(billing.trialStartedAt);
  const endsAtDate = toDate(billing.trialEndsAt);
  const notice3d = toDate(billing.trialNotice3dSentAt);
  const notice1d = toDate(billing.trialNotice1dSentAt);
  const noticeExpired = toDate(billing.trialNoticeExpiredSentAt);

  const startedAtIso = startedAtDate ? startedAtDate.toISOString() : null;
  const endsAtIso = endsAtDate ? endsAtDate.toISOString() : null;
  const extendedCount = billing.trialExtendedCount ?? 0;
  const trialUsed = Boolean(billing.trialUsed || rawStatus !== "none");

  if (rawStatus === "none") {
    return {
      ...emptyState,
      trialUsed,
      startedAt: startedAtIso,
      endsAt: endsAtIso,
      extendedCount,
    };
  }

  if (rawStatus === "converted") {
    return {
      status: "converted",
      isTrialing: false,
      isExpired: false,
      trialUsed: true,
      startedAt: startedAtIso,
      endsAt: endsAtIso,
      daysRemaining: 0,
      hoursRemaining: 0,
      extendedCount,
      activeNotification: null,
      notifications: [],
      milestonesToRecord: [],
    };
  }

  const nowMs = now.getTime();
  const endsAtMs = endsAtDate ? endsAtDate.getTime() : 0;
  const msRemaining = endsAtDate ? endsAtMs - nowMs : 0;

  // Trial is expired if explicitly marked expired/ended OR if active trial has passed endsAt
  const expiredByTime = rawStatus === "active" && endsAtDate !== null && msRemaining <= 0;
  if (rawStatus === "expired" || rawStatus === "ended" || expiredByTime) {
    const expiredNotification: TrialNotification = {
      level: "expired",
      title: "Free trial expired",
      message:
        "Your 7-day free trial has ended. Your contacts, conversations, and WhatsApp settings are safely preserved. Upgrade your plan to resume outbound messaging.",
      sentAt: noticeExpired ? noticeExpired.toISOString() : null,
    };

    const milestonesToRecord: TrialNotificationLevel[] = [];
    if (!noticeExpired) milestonesToRecord.push("expired");

    return {
      status: rawStatus === "ended" ? "ended" : "expired",
      isTrialing: false,
      isExpired: true,
      trialUsed: true,
      startedAt: startedAtIso,
      endsAt: endsAtIso,
      daysRemaining: 0,
      hoursRemaining: 0,
      extendedCount,
      activeNotification: expiredNotification,
      notifications: [expiredNotification],
      milestonesToRecord,
    };
  }

  // Active trial
  const daysRemaining = endsAtDate ? Math.max(1, Math.ceil(msRemaining / MS_PER_DAY)) : 0;
  const hoursRemaining = endsAtDate ? Math.max(1, Math.ceil(msRemaining / MS_PER_HOUR)) : 0;

  const notifications: TrialNotification[] = [];
  const milestonesToRecord: TrialNotificationLevel[] = [];

  if (daysRemaining <= 1) {
    const n1: TrialNotification = {
      level: "1d",
      title: "Final day of free trial",
      message: `Your free trial expires in ${hoursRemaining} ${hoursRemaining === 1 ? "hour" : "hours"}. Select a paid plan to avoid any interruption in outbound WhatsApp messaging. You will never be auto-charged.`,
      sentAt: notice1d ? notice1d.toISOString() : null,
    };
    notifications.push(n1);
    if (!notice1d) milestonesToRecord.push("1d");
    if (!notice3d) milestonesToRecord.push("3d");
  } else if (daysRemaining <= 3) {
    const n3: TrialNotification = {
      level: "3d",
      title: `${daysRemaining} days left in your free trial`,
      message: `Your 7-day free trial ends in ${daysRemaining} days. Explore our INR plans to continue messaging seamlessly — we never auto-charge when a trial ends.`,
      sentAt: notice3d ? notice3d.toISOString() : null,
    };
    notifications.push(n3);
    if (!notice3d) milestonesToRecord.push("3d");
  }

  return {
    status: "active",
    isTrialing: true,
    isExpired: false,
    trialUsed: true,
    startedAt: startedAtIso,
    endsAt: endsAtIso,
    daysRemaining,
    hoursRemaining,
    extendedCount,
    activeNotification: notifications[0] || null,
    notifications,
    milestonesToRecord,
  };
}

/**
 * Starts a 7-day free trial atomically inside an organization creation transaction.
 * Prevents duplicate trials per organization. Degrades safely if pre-migration.
 */
export async function startOrganizationTrialTx(
  tx: DbClient,
  organizationId: string,
  options?: {
    now?: Date;
    planSlug?: string;
    defaultCurrency?: string;
    actorId?: string | null;
    actorEmail?: string | null;
  }
): Promise<{
  started: boolean;
  trialStartedAt: Date;
  trialEndsAt: Date;
  daysRemaining: number;
  schemaReady: boolean;
}> {
  const now = options?.now ? new Date(options.now) : new Date();
  const trialStartedAt = now;
  const trialEndsAt = new Date(now.getTime() + TRIAL_DURATION_DAYS * MS_PER_DAY);
  const planSlug = (options?.planSlug || TRIAL_DEFAULT_PLAN_SLUG).toLowerCase();

  if (!tx?.tenantBilling?.findUnique || !tx?.tenantBilling?.upsert) {
    return {
      started: false,
      trialStartedAt,
      trialEndsAt,
      daysRemaining: TRIAL_DURATION_DAYS,
      schemaReady: false,
    };
  }

  try {
    const existing = await tx.tenantBilling.findUnique({
      where: { organizationId },
      select: {
        id: true,
        trialUsed: true,
        trialStatus: true,
      },
    });

    if (existing?.trialUsed || (existing?.trialStatus && existing.trialStatus !== "none")) {
      throw new Error("DUPLICATE_TRIAL_PROHIBITED");
    }

    const currency = normalizeCurrency(
      options?.defaultCurrency || (await getPlatformDefaultCurrency(tx)),
      DEFAULT_PLATFORM_CURRENCY
    );

    let subscriptionPlanId: string | null = null;
    try {
      if (tx?.subscriptionPlan?.findUnique) {
        const plan = await tx.subscriptionPlan.findUnique({
          where: { slug: planSlug },
          select: { id: true },
        });
        subscriptionPlanId = plan?.id || null;
      }
    } catch {
      subscriptionPlanId = null;
    }

    await tx.tenantBilling.upsert({
      where: { organizationId },
      update: {
        planTier: planSlug,
        subscriptionPlanId,
        billingCycle: "monthly",
        amountCents: 0,
        currency,
        paymentStatus: "trial",
        paymentMethod: "none",
        subscriptionStatus: "trialing",
        trialStartedAt,
        trialEndsAt,
        trialStatus: "active",
        trialUsed: true,
        trialExtendedCount: 0,
        currentPeriodStart: trialStartedAt,
        currentPeriodEnd: trialEndsAt,
        updatedBy: options?.actorEmail || "system:signup",
      },
      create: {
        organizationId,
        planTier: planSlug,
        subscriptionPlanId,
        billingCycle: "monthly",
        amountCents: 0,
        currency,
        paymentStatus: "trial",
        paymentMethod: "none",
        subscriptionStatus: "trialing",
        trialStartedAt,
        trialEndsAt,
        trialStatus: "active",
        trialUsed: true,
        trialExtendedCount: 0,
        currentPeriodStart: trialStartedAt,
        currentPeriodEnd: trialEndsAt,
        updatedBy: options?.actorEmail || "system:signup",
      },
    });

    if (tx?.subscriptionHistory?.create) {
      try {
        await tx.subscriptionHistory.create({
          data: {
            organizationId,
            eventType: "TRIAL_STARTED",
            previousPlanSlug: null,
            newPlanSlug: planSlug,
            billingCycle: "monthly",
            amountPaise: 0,
            discountPercent: 0,
            currency,
            paymentStatus: "trial",
            periodStart: trialStartedAt,
            periodEnd: trialEndsAt,
            notes: `Automatic ${TRIAL_DURATION_DAYS}-day free trial activated on organization signup. No automatic billing.`,
            actorId: options?.actorId || null,
            actorEmail: options?.actorEmail || "system:signup",
          },
        });
      } catch (histErr) {
        if (!isMissingTableOrColumnError(histErr)) {
          console.warn("[Trial] Could not record TRIAL_STARTED history:", histErr);
        }
      }
    }

    return {
      started: true,
      trialStartedAt,
      trialEndsAt,
      daysRemaining: TRIAL_DURATION_DAYS,
      schemaReady: true,
    };
  } catch (err) {
    if (err instanceof Error && err.message === "DUPLICATE_TRIAL_PROHIBITED") {
      throw err;
    }
    if (isMissingTableOrColumnError(err)) {
      return {
        started: false,
        trialStartedAt,
        trialEndsAt,
        daysRemaining: TRIAL_DURATION_DAYS,
        schemaReady: false,
      };
    }
    throw err;
  }
}

/**
 * Evaluates an organization's trial state against authoritative server-side UTC time.
 * Lazily persists automatic trial expiration (never deleting customer data) and notification timestamps.
 */
export async function evaluateAndSyncTrialStatus(
  organizationId: string,
  db: DbClient = prisma,
  now: Date = new Date()
): Promise<{ billing: Record<string, unknown> | null; state: TrialState; transitionedToExpired: boolean }> {
  if (!db?.tenantBilling?.findUnique) {
    return { billing: null, state: calculateTrialState(null, now), transitionedToExpired: false };
  }

  let billing: Record<string, unknown> | null = null;
  try {
    billing = await db.tenantBilling.findUnique({
      where: { organizationId },
    });
  } catch (err) {
    if (isMissingTableOrColumnError(err)) {
      return { billing: null, state: calculateTrialState(null, now), transitionedToExpired: false };
    }
    throw err;
  }

  const state = calculateTrialState(billing as TrialBillingInput | null, now);
  let transitionedToExpired = false;

  if (!billing) {
    return { billing: null, state, transitionedToExpired: false };
  }

  const updateFields: Record<string, unknown> = {};
  const rawStatus = String(billing.trialStatus || "none").toLowerCase();

  if (rawStatus === "active" && state.status === "expired") {
    updateFields.trialStatus = "expired";
    updateFields.subscriptionStatus = "expired";
    updateFields.trialNoticeExpiredSentAt = now;
    transitionedToExpired = true;
  }

  for (const milestone of state.milestonesToRecord) {
    if (milestone === "3d" && !billing.trialNotice3dSentAt) {
      updateFields.trialNotice3dSentAt = now;
    } else if (milestone === "1d" && !billing.trialNotice1dSentAt) {
      updateFields.trialNotice1dSentAt = now;
    } else if (milestone === "expired" && !billing.trialNoticeExpiredSentAt) {
      updateFields.trialNoticeExpiredSentAt = now;
    }
  }

  if (Object.keys(updateFields).length > 0 && db?.tenantBilling?.update) {
    try {
      billing = await db.tenantBilling.update({
        where: { organizationId },
        data: updateFields,
      });

      if (transitionedToExpired && db?.subscriptionHistory?.create) {
        try {
          await db.subscriptionHistory.create({
            data: {
              organizationId,
              eventType: "TRIAL_EXPIRED",
              previousPlanSlug: String(billing?.planTier || TRIAL_DEFAULT_PLAN_SLUG),
              newPlanSlug: String(billing?.planTier || TRIAL_DEFAULT_PLAN_SLUG),
              billingCycle: String(billing?.billingCycle || "monthly"),
              amountPaise: 0,
              discountPercent: 0,
              currency: String(billing?.currency || DEFAULT_PLATFORM_CURRENCY),
              paymentStatus: "trial",
              periodStart: toDate(billing?.trialStartedAt as Date | string | null),
              periodEnd: toDate(billing?.trialEndsAt as Date | string | null) || now,
              notes: "7-day free trial expired automatically. All customer workspace data preserved.",
              actorId: null,
              actorEmail: "system:trial-evaluator",
            },
          });
        } catch (histErr) {
          if (!isMissingTableOrColumnError(histErr)) {
            console.warn("[Trial] Could not log TRIAL_EXPIRED history:", histErr);
          }
        }
      }
    } catch (updateErr) {
      if (!isMissingTableOrColumnError(updateErr)) {
        console.warn("[Trial] Failed to sync trial status:", updateErr);
      }
    }
  }

  return {
    billing,
    state: calculateTrialState(billing as TrialBillingInput | null, now),
    transitionedToExpired,
  };
}

/**
 * Super Admin action: Extend an organization's trial by 1 to 90 days.
 */
export async function extendOrganizationTrial(
  organizationId: string,
  input: { additionalDays: number; notes?: string | null },
  admin: { adminId: string; adminEmail: string },
  db: DbClient = prisma,
  now: Date = new Date()
) {
  const additionalDays = Math.floor(Number(input.additionalDays));
  if (!Number.isFinite(additionalDays) || additionalDays < 1 || additionalDays > 90) {
    throw new Error("Additional trial days must be an integer between 1 and 90.");
  }

  const org = await db.organization.findUnique({
    where: { id: organizationId },
    select: { id: true, name: true, planTier: true },
  });
  if (!org) throw new Error("Organization not found.");

  const existing = db?.tenantBilling?.findUnique
    ? await db.tenantBilling.findUnique({ where: { organizationId } })
    : null;

  const existingEndsAt = toDate(existing?.trialEndsAt);
  const baseDate = existingEndsAt && existingEndsAt.getTime() > now.getTime() ? existingEndsAt : now;
  const newEndsAt = new Date(baseDate.getTime() + additionalDays * MS_PER_DAY);
  const startedAt = toDate(existing?.trialStartedAt) || now;
  const nextExtendedCount = (existing?.trialExtendedCount ?? 0) + 1;
  const currency = normalizeCurrency(existing?.currency || (await getPlatformDefaultCurrency(db)));
  const planSlug = org.planTier || TRIAL_DEFAULT_PLAN_SLUG;

  const updated = await db.tenantBilling.upsert({
    where: { organizationId },
    update: {
      trialStartedAt: startedAt,
      trialEndsAt: newEndsAt,
      trialStatus: "active",
      trialUsed: true,
      trialExtendedCount: nextExtendedCount,
      trialNotice3dSentAt: null,
      trialNotice1dSentAt: null,
      trialNoticeExpiredSentAt: null,
      subscriptionStatus: "trialing",
      paymentStatus: "trial",
      currentPeriodEnd: newEndsAt,
      notes: input.notes?.trim() || existing?.notes || null,
      updatedBy: admin.adminEmail,
    },
    create: {
      organizationId,
      planTier: planSlug,
      billingCycle: "monthly",
      amountCents: 0,
      currency,
      paymentStatus: "trial",
      paymentMethod: "none",
      subscriptionStatus: "trialing",
      trialStartedAt: startedAt,
      trialEndsAt: newEndsAt,
      trialStatus: "active",
      trialUsed: true,
      trialExtendedCount: 1,
      currentPeriodStart: startedAt,
      currentPeriodEnd: newEndsAt,
      notes: input.notes?.trim() || null,
      updatedBy: admin.adminEmail,
    },
  });

  if (db?.subscriptionHistory?.create) {
    try {
      await db.subscriptionHistory.create({
        data: {
          organizationId,
          eventType: "TRIAL_EXTENDED",
          previousPlanSlug: planSlug,
          newPlanSlug: planSlug,
          billingCycle: "monthly",
          amountPaise: 0,
          discountPercent: 0,
          currency,
          paymentStatus: "trial",
          periodStart: startedAt,
          periodEnd: newEndsAt,
          notes:
            input.notes?.trim() ||
            `Trial extended by ${additionalDays} day(s) by Super Admin.`,
          actorId: admin.adminId,
          actorEmail: admin.adminEmail,
        },
      });
    } catch (histErr) {
      if (!isMissingTableOrColumnError(histErr)) {
        console.warn("[Trial] Could not log TRIAL_EXTENDED history:", histErr);
      }
    }
  }

  await recordAuditLog(
    {
      actorId: admin.adminId,
      actorEmail: admin.adminEmail,
      action: "TRIAL_EXTENDED",
      targetType: "ORGANIZATION",
      targetId: organizationId,
      details: {
        organizationName: org.name,
        additionalDays,
        newTrialEndsAt: newEndsAt.toISOString(),
        extendedCount: nextExtendedCount,
        notes: input.notes?.trim() || null,
      },
    },
    db
  );

  return {
    organizationId,
    trial: calculateTrialState(updated, now),
    billing: updated,
  };
}

/**
 * Super Admin action: Immediately end an organization's trial without deleting any customer data.
 */
export async function endOrganizationTrial(
  organizationId: string,
  input: { notes?: string | null },
  admin: { adminId: string; adminEmail: string },
  db: DbClient = prisma,
  now: Date = new Date()
) {
  const org = await db.organization.findUnique({
    where: { id: organizationId },
    select: { id: true, name: true, planTier: true },
  });
  if (!org) throw new Error("Organization not found.");

  const existing = db?.tenantBilling?.findUnique
    ? await db.tenantBilling.findUnique({ where: { organizationId } })
    : null;

  const currency = normalizeCurrency(existing?.currency || (await getPlatformDefaultCurrency(db)));
  const planSlug = org.planTier || TRIAL_DEFAULT_PLAN_SLUG;

  const updated = await db.tenantBilling.upsert({
    where: { organizationId },
    update: {
      trialStatus: "ended",
      trialEndsAt: now,
      trialUsed: true,
      trialNoticeExpiredSentAt: now,
      subscriptionStatus: "expired",
      currentPeriodEnd: now,
      notes: input.notes?.trim() || existing?.notes || null,
      updatedBy: admin.adminEmail,
    },
    create: {
      organizationId,
      planTier: planSlug,
      billingCycle: "monthly",
      amountCents: 0,
      currency,
      paymentStatus: "trial",
      paymentMethod: "none",
      subscriptionStatus: "expired",
      trialStartedAt: now,
      trialEndsAt: now,
      trialStatus: "ended",
      trialUsed: true,
      trialNoticeExpiredSentAt: now,
      currentPeriodStart: now,
      currentPeriodEnd: now,
      notes: input.notes?.trim() || null,
      updatedBy: admin.adminEmail,
    },
  });

  if (db?.subscriptionHistory?.create) {
    try {
      await db.subscriptionHistory.create({
        data: {
          organizationId,
          eventType: "TRIAL_ENDED",
          previousPlanSlug: planSlug,
          newPlanSlug: planSlug,
          billingCycle: existing?.billingCycle || "monthly",
          amountPaise: 0,
          discountPercent: 0,
          currency,
          paymentStatus: "trial",
          periodStart: toDate(existing?.trialStartedAt) || now,
          periodEnd: now,
          notes:
            input.notes?.trim() ||
            "Trial ended early by Super Admin. Customer workspace data preserved.",
          actorId: admin.adminId,
          actorEmail: admin.adminEmail,
        },
      });
    } catch (histErr) {
      if (!isMissingTableOrColumnError(histErr)) {
        console.warn("[Trial] Could not log TRIAL_ENDED history:", histErr);
      }
    }
  }

  await recordAuditLog(
    {
      actorId: admin.adminId,
      actorEmail: admin.adminEmail,
      action: "TRIAL_ENDED",
      targetType: "ORGANIZATION",
      targetId: organizationId,
      details: {
        organizationName: org.name,
        endedAt: now.toISOString(),
        notes: input.notes?.trim() || null,
      },
    },
    db
  );

  return {
    organizationId,
    trial: calculateTrialState(updated, now),
    billing: updated,
  };
}

/**
 * Super Admin action: Convert an organization from trial (or expired trial) into a paid subscription.
 * Never claims payment succeeded automatically: requires explicit paymentStatus ("paid" | "pending" | "waived").
 */
export async function convertTrialToPaidSubscription(
  organizationId: string,
  input: {
    planSlug: string;
    billingCycle?: "monthly" | "quarterly" | "annual" | "custom";
    amountPaise?: number;
    currency?: string;
    paymentStatus?: "paid" | "pending" | "overdue" | "waived";
    paymentMethod?: string;
    discountPercent?: number;
    discountAmountPaise?: number;
    discountNotes?: string | null;
    invoiceRef?: string | null;
    notes?: string | null;
    periodDays?: number;
  },
  admin: { adminId: string; adminEmail: string },
  db: DbClient = prisma,
  now: Date = new Date()
) {
  const org = await db.organization.findUnique({
    where: { id: organizationId },
    select: { id: true, name: true, planTier: true, monthlyLimit: true },
  });
  if (!org) throw new Error("Organization not found.");

  const planSlug = input.planSlug.trim().toLowerCase();
  const billingCycle = input.billingCycle || "monthly";
  const paymentStatus = input.paymentStatus || "pending";

  let planRecord: {
    id: string;
    slug: string;
    currency: string;
    monthlyPricePaise: number;
    annualPricePaise: number;
    messageLimit: number;
  } | null = null;

  try {
    if (db?.subscriptionPlan?.findUnique) {
      planRecord = await db.subscriptionPlan.findUnique({
        where: { slug: planSlug },
      });
    }
  } catch {
    planRecord = null;
  }

  const currency = normalizeCurrency(
    input.currency || planRecord?.currency || (await getPlatformDefaultCurrency(db)),
    DEFAULT_PLATFORM_CURRENCY
  );

  const basePricePaise =
    typeof input.amountPaise === "number" && Number.isFinite(input.amountPaise) && input.amountPaise >= 0
      ? Math.round(input.amountPaise)
      : planRecord
      ? billingCycle === "annual"
        ? planRecord.annualPricePaise
        : billingCycle === "quarterly"
        ? planRecord.monthlyPricePaise * 3
        : planRecord.monthlyPricePaise
      : 0;

  const discountPercent = Math.max(0, Math.min(100, Math.floor(input.discountPercent ?? 0)));
  const discountAmountPaise = Math.max(0, Math.round(input.discountAmountPaise ?? 0));
  const finalAmountPaise =
    typeof input.amountPaise === "number" && Number.isFinite(input.amountPaise)
      ? Math.round(input.amountPaise)
      : applyDiscountMinorUnits(basePricePaise, discountPercent, discountAmountPaise);

  const defaultPeriodDays =
    billingCycle === "annual" ? 365 : billingCycle === "quarterly" ? 90 : 30;
  const periodDays =
    typeof input.periodDays === "number" && input.periodDays >= 1 && input.periodDays <= 1095
      ? Math.floor(input.periodDays)
      : defaultPeriodDays;

  const periodEnd = new Date(now.getTime() + periodDays * MS_PER_DAY);
  const newLimit = planRecord?.messageLimit ?? (PLAN_LIMITS[planSlug] || org.monthlyLimit || 5000);

  await db.organization.update({
    where: { id: organizationId },
    data: {
      planTier: planSlug,
      monthlyLimit: newLimit,
      status: "active",
    },
  });

  const existing = db?.tenantBilling?.findUnique
    ? await db.tenantBilling.findUnique({ where: { organizationId } })
    : null;

  const updated = await db.tenantBilling.upsert({
    where: { organizationId },
    update: {
      planTier: planSlug,
      subscriptionPlanId: planRecord?.id || existing?.subscriptionPlanId || null,
      billingCycle,
      amountCents: finalAmountPaise,
      currency,
      paymentStatus,
      paymentMethod: input.paymentMethod?.trim() || "manual",
      invoiceRef: input.invoiceRef !== undefined ? input.invoiceRef?.trim() || null : existing?.invoiceRef || null,
      discountPercent,
      discountAmountPaise,
      discountNotes: input.discountNotes?.trim() || null,
      subscriptionStatus: "active",
      trialStatus: "converted",
      trialUsed: true,
      currentPeriodStart: now,
      currentPeriodEnd: periodEnd,
      lastPaidAt: paymentStatus === "paid" ? now : existing?.lastPaidAt || null,
      notes: input.notes?.trim() || existing?.notes || null,
      updatedBy: admin.adminEmail,
    },
    create: {
      organizationId,
      planTier: planSlug,
      subscriptionPlanId: planRecord?.id || null,
      billingCycle,
      amountCents: finalAmountPaise,
      currency,
      paymentStatus,
      paymentMethod: input.paymentMethod?.trim() || "manual",
      invoiceRef: input.invoiceRef?.trim() || null,
      discountPercent,
      discountAmountPaise,
      discountNotes: input.discountNotes?.trim() || null,
      subscriptionStatus: "active",
      trialStatus: "converted",
      trialUsed: true,
      currentPeriodStart: now,
      currentPeriodEnd: periodEnd,
      lastPaidAt: paymentStatus === "paid" ? now : null,
      notes: input.notes?.trim() || null,
      updatedBy: admin.adminEmail,
    },
  });

  if (db?.subscriptionHistory?.create) {
    try {
      await db.subscriptionHistory.create({
        data: {
          organizationId,
          eventType: "TRIAL_CONVERTED",
          previousPlanSlug: org.planTier || TRIAL_DEFAULT_PLAN_SLUG,
          newPlanSlug: planSlug,
          billingCycle,
          amountPaise: finalAmountPaise,
          discountPercent,
          currency,
          paymentStatus,
          periodStart: now,
          periodEnd,
          notes:
            input.notes?.trim() ||
            `Converted to paid ${planSlug} (${billingCycle}) plan. Payment status: ${paymentStatus}.`,
          actorId: admin.adminId,
          actorEmail: admin.adminEmail,
        },
      });
    } catch (histErr) {
      if (!isMissingTableOrColumnError(histErr)) {
        console.warn("[Trial] Could not log TRIAL_CONVERTED history:", histErr);
      }
    }
  }

  await recordAuditLog(
    {
      actorId: admin.adminId,
      actorEmail: admin.adminEmail,
      action: "TRIAL_CONVERTED_TO_PAID",
      targetType: "SUBSCRIPTION",
      targetId: `sub_${organizationId}`,
      details: {
        organizationId,
        organizationName: org.name,
        previousPlan: org.planTier,
        newPlan: planSlug,
        monthlyLimit: newLimit,
        billingCycle,
        amountPaise: finalAmountPaise,
        currency,
        discountPercent,
        discountAmountPaise,
        paymentStatus,
        periodEnd: periodEnd.toISOString(),
      },
    },
    db
  );

  return {
    organizationId,
    planSlug,
    monthlyLimit: newLimit,
    trial: calculateTrialState(updated, now),
    billing: updated,
  };
}
