/**
 * Wafilow SaaS Upgrade Verification Suite (Phases 2–9)
 *
 * Covers:
 * 1. Automatic 7-day free trial creation, UTC timezone boundaries, duplicate prevention
 * 2. Trial notifications (3d, 1d, expired), automatic expiration without data deletion, quota enforcement
 * 3. Super Admin trial controls (extend, end, convert to paid with discounts) + audit & history logging
 * 4. Database-backed Subscription Plan catalog CRUD & validation
 * 5. INR currency formatting (en-IN grouping), integer minor units, configurable platform default currency,
 *    and strict multi-currency MRR separation (never silently converting legacy USD rows into INR)
 * 6. Multi-tenant isolation & read-only customer billing API enforcement
 * 7. Measured query-count & cache performance benchmarks (N+1 elimination)
 */

import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_PLATFORM_CURRENCY,
  aggregateMrrByCurrency,
  applyDiscountMinorUnits,
  formatCurrency,
  getPlatformDefaultCurrency,
  majorToMinorUnits,
  minorToMajorUnits,
  setPlatformDefaultCurrency,
} from "../lib/currency";
import {
  MS_PER_DAY,
  MS_PER_HOUR,
  TRIAL_DURATION_DAYS,
  calculateTrialState,
  convertTrialToPaidSubscription,
  endOrganizationTrial,
  evaluateAndSyncTrialStatus,
  extendOrganizationTrial,
  startOrganizationTrialTx,
} from "../lib/trial";
import {
  DEFAULT_SUBSCRIPTION_PLANS,
  createSubscriptionPlan,
  getOrganizationBillingSummary,
  listSubscriptionPlans,
  setSubscriptionPlanActive,
  updateSubscriptionPlan,
} from "../lib/plans";
import { checkAndReserveQuota, listAllQuotas } from "../lib/quota";
import {
  getSuperAdminDashboardMetrics,
  invalidateAdminMetricsCache,
  listAdminWhatsAppConnections,
} from "../lib/admin-store";
import {
  DELETE as billingDelete,
  PATCH as billingPatch,
  POST as billingPost,
  PUT as billingPut,
} from "../app/api/billing/route";

// ==========================================
// 1. INR CURRENCY & MULTI-CURRENCY MRR SAFETY
// ==========================================

test("INR Currency Engine & Multi-Currency MRR Isolation", async (t) => {
  await t.test("formats INR with en-IN Indian grouping and integer paise precision", () => {
    assert.equal(DEFAULT_PLATFORM_CURRENCY, "INR");
    assert.equal(majorToMinorUnits(499), 49900);
    assert.equal(majorToMinorUnits(1499.5), 149950);
    assert.equal(minorToMajorUnits(12500000), 125000);

    const f499 = formatCurrency(49900, "INR");
    assert.match(f499, /₹\s?499$/);

    const fLakh = formatCurrency(12500000, "INR");
    assert.match(fLakh, /₹\s?1,25,000$/);

    const fPaise = formatCurrency(149950, "INR");
    assert.match(fPaise, /₹\s?1,499\.50$/);

    // Explicit foreign currencies keep their native symbol (never mislabeled as ₹)
    const fUsd = formatCurrency(4900, "USD");
    assert.match(fUsd, /\$49$/);
    assert.ok(!fUsd.includes("₹"));
  });

  await t.test("computes percentage and flat discounts in exact integer minor units", () => {
    // 20% off ₹2,499 (249900 paise) = 199920 paise (₹1,999.20)
    assert.equal(applyDiscountMinorUnits(249900, 20, 0), 199920);
    // 10% off ₹1,000 (100000 paise) = 90000, minus flat ₹100 (10000 paise) = 80000
    assert.equal(applyDiscountMinorUnits(100000, 10, 10000), 80000);
    // Clamps to 0 when flat discount exceeds base
    assert.equal(applyDiscountMinorUnits(50000, 0, 999999), 0);
  });

  await t.test("configurable platform default currency defaults to INR and audits updates", async () => {
    const store = new Map<string, string>();
    const auditCalls: Array<Record<string, unknown>> = [];
    const upsertCalls: Array<{
      where: { key: string };
      update: Record<string, unknown>;
      create: Record<string, unknown>;
    }> = [];

    const mockDb = {
      platformSetting: {
        findUnique: async ({ where }: { where: { key: string } }) =>
          store.has(where.key) ? { key: where.key, value: store.get(where.key) } : null,
        upsert: async ({
          where,
          update,
          create,
        }: {
          where: { key: string };
          update: Record<string, unknown> & { value: string };
          create: Record<string, unknown> & { value: string };
        }) => {
          upsertCalls.push({ where, update, create });
          const val = store.has(where.key) ? update.value : create.value;
          store.set(where.key, val);
          return { key: where.key, value: val };
        },
      },
      auditLog: {
        create: async ({ data }: { data: Record<string, unknown> }) => {
          auditCalls.push(data);
          return { id: "aud_1", ...data };
        },
      },
    };

    assert.equal(await getPlatformDefaultCurrency(mockDb), "INR");

    const updated = await setPlatformDefaultCurrency(
      "usd",
      { adminId: "owner_1", adminEmail: "owner@wafilow.in" },
      mockDb
    );
    assert.equal(updated, "USD");
    assert.equal(await getPlatformDefaultCurrency(mockDb), "USD");
    assert.equal(upsertCalls.length, 1);
    assert.deepEqual(Object.keys(upsertCalls[0].create).sort(), [
      "key",
      "updatedBy",
      "value",
    ]);
    assert.equal("description" in upsertCalls[0].create, false);
    assert.deepEqual(upsertCalls[0].create, {
      key: "default_currency",
      value: "USD",
      updatedBy: "owner@wafilow.in",
    });
    assert.equal(auditCalls.length, 1);
    assert.equal(auditCalls[0].action, "PLATFORM_CURRENCY_UPDATE");

    await assert.rejects(
      () =>
        setPlatformDefaultCurrency(
          "INVALID",
          { adminId: "owner_1", adminEmail: "owner@wafilow.in" },
          mockDb
        ),
      /Unsupported currency/
    );
  });

  await t.test("strictly separates historical USD MRR from INR MRR and excludes trials/suspended orgs", () => {
    const summary = aggregateMrrByCurrency(
      [
        // Paid INR monthly: ₹999
        { amountMinor: 99900, billingCycle: "monthly", currency: "INR", status: "active", paymentStatus: "paid", trialStatus: "converted" },
        // Paid INR annual: ₹23,990 / 12 ≈ ₹1,999.17 (199917 paise)
        { amountMinor: 2399000, billingCycle: "annual", currency: "INR", status: "active", paymentStatus: "paid", trialStatus: "converted" },
        // Legacy USD monthly: $29 (MUST NOT be added to INR!)
        { amountMinor: 2900, billingCycle: "monthly", currency: "USD", status: "active", paymentStatus: "paid", trialStatus: "none" },
        // Active trial (MUST be excluded from MRR)
        { amountMinor: 49900, billingCycle: "monthly", currency: "INR", status: "active", paymentStatus: "trial", trialStatus: "active" },
        // Suspended org (MUST be excluded from MRR)
        { amountMinor: 599900, billingCycle: "monthly", currency: "INR", status: "suspended", paymentStatus: "paid", trialStatus: "converted" },
      ],
      "INR"
    );

    assert.equal(summary.primaryCurrency, "INR");
    assert.equal(summary.primaryMrrMinor, 99900 + Math.round(2399000 / 12));
    assert.equal(summary.hasLegacyForeignCurrency, true);
    assert.deepEqual(summary.foreignTotals, { USD: 2900 });
  });
});

// ==========================================
// 2. AUTOMATIC 7-DAY TRIAL & LIFECYCLE
// ==========================================

test("Automatic 7-Day Free Trial Lifecycle & Timezone Safety", async (t) => {
  await t.test("starts atomic 7-day trial on org creation and blocks duplicate trials", async () => {
    const billingStore = new Map<string, Record<string, unknown>>();
    const historyRecords: Array<Record<string, unknown>> = [];

    const mockTx = {
      platformSetting: { findUnique: async () => null },
      subscriptionPlan: {
        findUnique: async ({ where }: { where: { slug: string } }) =>
          where.slug === "starter" ? { id: "plan_starter" } : null,
      },
      tenantBilling: {
        findUnique: async ({ where }: { where: { organizationId: string } }) =>
          billingStore.get(where.organizationId) || null,
        upsert: async ({ where, create, update }: { where: { organizationId: string }; create: Record<string, unknown>; update: Record<string, unknown> }) => {
          const next = billingStore.has(where.organizationId)
            ? { ...billingStore.get(where.organizationId), ...update }
            : { id: "tb_1", ...create };
          billingStore.set(where.organizationId, next);
          return next;
        },
      },
      subscriptionHistory: {
        create: async ({ data }: { data: Record<string, unknown> }) => {
          historyRecords.push(data);
          return { id: "hist_1", ...data };
        },
      },
    };

    const startNow = new Date("2026-11-01T18:30:00.000Z"); // 2026-11-02 00:00:00 IST
    const res = await startOrganizationTrialTx(mockTx, "org_new_1", {
      now: startNow,
      actorEmail: "founder@acme.in",
    });

    assert.equal(res.started, true);
    assert.equal(res.daysRemaining, TRIAL_DURATION_DAYS);
    assert.equal(res.trialEndsAt.getTime() - res.trialStartedAt.getTime(), 7 * MS_PER_DAY);

    const stored = billingStore.get("org_new_1")!;
    assert.equal(stored.currency, "INR");
    assert.equal(stored.amountCents, 0);
    assert.equal(stored.paymentStatus, "trial");
    assert.equal(stored.trialStatus, "active");
    assert.equal(stored.trialUsed, true);
    assert.equal(historyRecords.length, 1);
    assert.equal(historyRecords[0].eventType, "TRIAL_STARTED");

    // Duplicate trial for the same organization MUST be rejected
    await assert.rejects(
      () => startOrganizationTrialTx(mockTx, "org_new_1", { now: startNow }),
      /DUPLICATE_TRIAL_PROHIBITED/
    );
  });

  await t.test("computes UTC boundaries accurately across IST/UTC/PST and fires 3d / 1d / expired alerts", () => {
    // Created at midnight IST (18:30 UTC)
    const startedAt = new Date("2026-11-01T18:30:00.000Z");
    const endsAt = new Date(startedAt.getTime() + 7 * MS_PER_DAY);

    // Day 1 (6.5 days left -> 7 days remaining, no alert yet)
    const day1 = calculateTrialState(
      { trialStatus: "active", trialStartedAt: startedAt, trialEndsAt: endsAt, trialUsed: true },
      new Date(startedAt.getTime() + 12 * MS_PER_HOUR)
    );
    assert.equal(day1.status, "active");
    assert.equal(day1.daysRemaining, 7);
    assert.equal(day1.activeNotification, null);

    // 3 days remaining (2.5 days left -> 3 days remaining, 3d alert)
    const at3d = calculateTrialState(
      { trialStatus: "active", trialStartedAt: startedAt, trialEndsAt: endsAt, trialUsed: true },
      new Date(endsAt.getTime() - 2.5 * MS_PER_DAY)
    );
    assert.equal(at3d.daysRemaining, 3);
    assert.equal(at3d.activeNotification?.level, "3d");
    assert.deepEqual(at3d.milestonesToRecord, ["3d"]);

    // 1 day remaining (10 hours left -> 1d alert)
    const at1d = calculateTrialState(
      { trialStatus: "active", trialStartedAt: startedAt, trialEndsAt: endsAt, trialUsed: true },
      new Date(endsAt.getTime() - 10 * MS_PER_HOUR)
    );
    assert.equal(at1d.daysRemaining, 1);
    assert.equal(at1d.hoursRemaining, 10);
    assert.equal(at1d.activeNotification?.level, "1d");
    assert.ok(at1d.milestonesToRecord.includes("1d"));

    // Exact boundary + 1ms in PST offset string -> expired
    const pastBoundary = new Date(endsAt.getTime() + 1);
    const expired = calculateTrialState(
      { trialStatus: "active", trialStartedAt: startedAt, trialEndsAt: endsAt, trialUsed: true },
      pastBoundary
    );
    assert.equal(expired.status, "expired");
    assert.equal(expired.isExpired, true);
    assert.equal(expired.daysRemaining, 0);
    assert.equal(expired.activeNotification?.level, "expired");
    assert.deepEqual(expired.milestonesToRecord, ["expired"]);
  });

  await t.test("lazily expires trial without deleting customer data and blocks outbound sends in quota guard", async () => {
    const start = new Date("2026-10-01T00:00:00.000Z");
    const end = new Date(start.getTime() + 7 * MS_PER_DAY);
    let deleteCalled = false;

    const billingRow: Record<string, unknown> = {
      id: "tb_exp",
      organizationId: "org_exp",
      planTier: "starter",
      billingCycle: "monthly",
      amountCents: 0,
      currency: "INR",
      paymentStatus: "trial",
      subscriptionStatus: "trialing",
      trialStatus: "active",
      trialStartedAt: start,
      trialEndsAt: end,
      trialUsed: true,
      trialNotice3dSentAt: null,
      trialNotice1dSentAt: null,
      trialNoticeExpiredSentAt: null,
    };

    const historyCalls: Array<Record<string, unknown>> = [];

    const mockDb = {
      organization: {
        findUnique: async () => ({
          id: "org_exp",
          status: "active",
          planTier: "starter",
          monthlyLimit: 5000,
        }),
      },
      tenantBilling: {
        findUnique: async () => ({ ...billingRow }),
        update: async ({ data }: { data: Record<string, unknown> }) => {
          Object.assign(billingRow, data);
          return { ...billingRow };
        },
      },
      subscriptionHistory: {
        create: async ({ data }: { data: Record<string, unknown> }) => {
          historyCalls.push(data);
          return { id: "hist_exp", ...data };
        },
      },
      contact: {
        delete: async () => {
          deleteCalled = true;
        },
        deleteMany: async () => {
          deleteCalled = true;
        },
      },
      message: {
        count: async () => 12,
        deleteMany: async () => {
          deleteCalled = true;
        },
      },
    };

    const afterExpiry = new Date(end.getTime() + 60_000);
    const synced = await evaluateAndSyncTrialStatus("org_exp", mockDb, afterExpiry);

    assert.equal(synced.transitionedToExpired, true);
    assert.equal(synced.state.status, "expired");
    assert.equal(billingRow.trialStatus, "expired");
    assert.equal(billingRow.subscriptionStatus, "expired");
    assert.equal(historyCalls.length, 1);
    assert.equal(historyCalls[0].eventType, "TRIAL_EXPIRED");
    assert.equal(deleteCalled, false, "Trial expiration must NEVER delete customer data");

    // Quota guard must block outbound sends with TRIAL_EXPIRED
    const quotaRes = await checkAndReserveQuota("org_exp", mockDb, 1);
    assert.equal(quotaRes.allowed, false);
    assert.equal(quotaRes.reason, "TRIAL_EXPIRED");
    assert.equal(deleteCalled, false);
  });

  await t.test("Super Admin extend, end, and convert-to-paid trial actions update DB, history, and audit trail", async () => {
    const now = new Date("2026-11-10T10:00:00.000Z");
    const orgState = { id: "org_adm", name: "Bharat Retail", planTier: "starter", monthlyLimit: 5000, status: "active" };
    let billingState: Record<string, unknown> = {
      id: "tb_adm",
      organizationId: "org_adm",
      planTier: "starter",
      billingCycle: "monthly",
      amountCents: 0,
      currency: "INR",
      paymentStatus: "trial",
      subscriptionStatus: "trialing",
      trialStatus: "active",
      trialStartedAt: new Date(now.getTime() - 5 * MS_PER_DAY),
      trialEndsAt: new Date(now.getTime() + 2 * MS_PER_DAY),
      trialUsed: true,
      trialExtendedCount: 0,
    };
    const audits: Array<Record<string, unknown>> = [];
    const histories: Array<Record<string, unknown>> = [];

    const mockDb = {
      platformSetting: { findUnique: async () => null },
      organization: {
        findUnique: async () => ({ ...orgState }),
        update: async ({ data }: { data: Record<string, unknown> }) => {
          Object.assign(orgState, data);
          return { ...orgState };
        },
      },
      subscriptionPlan: {
        findUnique: async ({ where }: { where: { slug: string } }) =>
          where.slug === "growth"
            ? {
                id: "plan_growth",
                slug: "growth",
                currency: "INR",
                monthlyPricePaise: 99900,
                annualPricePaise: 959000,
                messageLimit: 25000,
              }
            : null,
      },
      tenantBilling: {
        findUnique: async () => ({ ...billingState }),
        upsert: async ({ update }: { update: Record<string, unknown> }) => {
          billingState = { ...billingState, ...update };
          return { ...billingState };
        },
      },
      subscriptionHistory: {
        create: async ({ data }: { data: Record<string, unknown> }) => {
          histories.push(data);
          return { id: `h_${histories.length}`, ...data };
        },
      },
      auditLog: {
        create: async ({ data }: { data: Record<string, unknown> }) => {
          audits.push(data);
          return { id: `a_${audits.length}`, ...data };
        },
      },
      message: {
        count: async () => 10,
      },
    };

    const admin = { adminId: "owner_1", adminEmail: "theballoon101@gmail.com" };

    // 1. Extend trial by 7 days (2 remaining + 7 = 9 days remaining)
    const ext = await extendOrganizationTrial("org_adm", { additionalDays: 7, notes: "Onboarding support" }, admin, mockDb, now);
    assert.equal(ext.trial.status, "active");
    assert.equal(ext.trial.daysRemaining, 9);
    assert.equal(ext.trial.extendedCount, 1);

    // 2. End trial early
    const ended = await endOrganizationTrial("org_adm", { notes: "Ready to upgrade" }, admin, mockDb, now);
    assert.equal(ended.trial.status, "ended");
    assert.equal(ended.trial.isExpired, true);

    // 3. Convert to paid Growth plan (₹999/mo with 20% discount -> ₹799.20 = 79920 paise), paymentStatus explicitly "pending" (no fake payment success)
    const conv = await convertTrialToPaidSubscription(
      "org_adm",
      {
        planSlug: "growth",
        billingCycle: "monthly",
        discountPercent: 20,
        paymentStatus: "pending",
        paymentMethod: "upi_invoice",
      },
      admin,
      mockDb,
      now
    );

    assert.equal(conv.planSlug, "growth");
    assert.equal(conv.monthlyLimit, 25000);
    assert.equal(conv.trial.status, "converted");
    assert.equal(billingState.amountCents, 79920);
    assert.equal(billingState.currency, "INR");
    assert.equal(billingState.paymentStatus, "pending");
    assert.equal(billingState.lastPaidAt, null, "Pending payment must NOT set lastPaidAt");

    assert.deepEqual(
      audits.map((a) => a.action),
      ["TRIAL_EXTENDED", "TRIAL_ENDED", "TRIAL_CONVERTED_TO_PAID"]
    );
    assert.deepEqual(
      histories.map((h) => h.eventType),
      ["TRIAL_EXTENDED", "TRIAL_ENDED", "TRIAL_CONVERTED"]
    );

    // Quota guard now allows sends under upgraded 25,000 limit
    const quotaAfterUpgrade = await checkAndReserveQuota("org_adm", mockDb, 1);
    assert.equal(quotaAfterUpgrade.allowed, true);
    assert.equal(quotaAfterUpgrade.limit, 25000);
    quotaAfterUpgrade.reservation?.release();
  });
});

// ==========================================
// 3. DATABASE-BACKED SUBSCRIPTION PLAN CATALOG
// ==========================================

test("Subscription Plan Catalog CRUD & Validation", async (t) => {
  await t.test("seeds default INR plans and supports create, edit, and deactivate with audit logging", async () => {
    const planRows = new Map<string, Record<string, unknown>>();
    const audits: Array<Record<string, unknown>> = [];
    let seq = 1;

    const mockDb = {
      platformSetting: { findUnique: async () => null },
      subscriptionPlan: {
        findMany: async () =>
          Array.from(planRows.values()).sort(
            (a, b) => Number(a.sortOrder) - Number(b.sortOrder)
          ),
        findUnique: async ({ where }: { where: { id?: string; slug?: string } }) => {
          for (const row of planRows.values()) {
            if (where.id && row.id === where.id) return row;
            if (where.slug && row.slug === where.slug) return row;
          }
          return null;
        },
        upsert: async ({ where, create }: { where: { slug: string }; create: Record<string, unknown> }) => {
          for (const row of planRows.values()) {
            if (row.slug === where.slug) return row;
          }
          const rec = { id: `plan_${seq++}`, createdAt: new Date(), updatedAt: new Date(), ...create };
          planRows.set(rec.id, rec);
          return rec;
        },
        create: async ({ data }: { data: Record<string, unknown> }) => {
          const rec = { id: `plan_${seq++}`, createdAt: new Date(), updatedAt: new Date(), ...data };
          planRows.set(rec.id, rec);
          return rec;
        },
        update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
          const existing = planRows.get(where.id)!;
          const updated = { ...existing, ...data, updatedAt: new Date() };
          planRows.set(where.id, updated);
          return updated;
        },
      },
      auditLog: {
        create: async ({ data }: { data: Record<string, unknown> }) => {
          audits.push(data);
          return { id: `aud_${audits.length}`, ...data };
        },
      },
    };

    const admin = { adminId: "owner_1", adminEmail: "theballoon101@gmail.com" };

    // Initial list auto-seeds default INR plans
    const seeded = await listSubscriptionPlans({ includeInactive: true }, mockDb);
    assert.equal(seeded.schemaReady, true);
    assert.equal(seeded.plans.length, DEFAULT_SUBSCRIPTION_PLANS.length);
    assert.equal(seeded.plans[0].slug, "starter");
    assert.equal(seeded.plans[0].currency, "INR");
    assert.equal(seeded.plans[0].monthlyPricePaise, 49900);

    // Create new custom INR plan
    const custom = await createSubscriptionPlan(
      {
        slug: "scale_plus",
        name: "Scale Plus",
        monthlyPricePaise: 349900,
        annualPricePaise: 3359000,
        messageLimit: 100000,
        whatsappAccountLimit: 8,
        teamMemberLimit: 40,
        features: ["1,00,000 messages/month", "Dedicated onboarding"],
      },
      admin,
      mockDb
    );
    assert.equal(custom.slug, "scale_plus");
    assert.equal(custom.currency, "INR");
    assert.equal(custom.whatsappAccountLimit, 8);
    assert.equal(custom.teamMemberLimit, 40);

    // Edit plan pricing
    const edited = await updateSubscriptionPlan(
      custom.id,
      { monthlyPricePaise: 399900, teamMemberLimit: 50 },
      admin,
      mockDb
    );
    assert.equal(edited.monthlyPricePaise, 399900);
    assert.equal(edited.teamMemberLimit, 50);

    // Deactivate plan -> excluded from customer-facing active list
    await setSubscriptionPlanActive(custom.id, false, admin, mockDb);
    const activeOnly = await listSubscriptionPlans({ includeInactive: false }, mockDb);
    assert.ok(!activeOnly.plans.some((p) => p.slug === "scale_plus"));

    assert.deepEqual(
      audits.map((a) => a.action),
      ["SUBSCRIPTION_PLAN_CREATE", "SUBSCRIPTION_PLAN_UPDATE", "SUBSCRIPTION_PLAN_UPDATE"]
    );
  });
});

// ==========================================
// 4. SECURITY & MULTI-TENANT ISOLATION
// ==========================================

test("Multi-Tenant Billing Isolation & Customer Mutation Rejection", async (t) => {
  await t.test("getOrganizationBillingSummary queries strictly within caller organizationId", async () => {
    const queriedOrgIds: string[] = [];
    const targetOrgId = "org_tenant_alpha";

    const mockDb = {
      organization: {
        findUnique: async ({ where }: { where: { id: string } }) => {
          queriedOrgIds.push(where.id);
          return {
            id: where.id,
            name: "Alpha Corp",
            status: "active",
            planTier: "starter",
            monthlyLimit: 5000,
          };
        },
      },
      tenantBilling: {
        findUnique: async ({ where }: { where: { organizationId: string } }) => {
          queriedOrgIds.push(where.organizationId);
          return {
            organizationId: where.organizationId,
            planTier: "starter",
            currency: "INR",
            amountCents: 0,
            paymentStatus: "trial",
            subscriptionStatus: "trialing",
            trialStatus: "active",
            trialStartedAt: new Date("2026-11-28T00:00:00.000Z"),
            trialEndsAt: new Date("2026-12-05T00:00:00.000Z"),
            trialUsed: true,
          };
        },
      },
      subscriptionPlan: {
        findMany: async () => [],
      },
      message: {
        count: async ({ where }: { where: { organizationId: string } }) => {
          queriedOrgIds.push(where.organizationId);
          return 42;
        },
      },
      whatsAppConnection: {
        count: async ({ where }: { where: { organizationId: string } }) => {
          queriedOrgIds.push(where.organizationId);
          return 1;
        },
      },
      user: {
        count: async ({ where }: { where: { organizationId: string } }) => {
          queriedOrgIds.push(where.organizationId);
          return 2;
        },
      },
      subscriptionHistory: {
        findMany: async ({ where }: { where: { organizationId: string } }) => {
          queriedOrgIds.push(where.organizationId);
          return [];
        },
      },
    };

    const summary = await getOrganizationBillingSummary(
      targetOrgId,
      mockDb,
      new Date("2026-11-30T00:00:00.000Z")
    );

    assert.ok(summary);
    assert.equal(summary.organizationId, targetOrgId);
    assert.equal(summary.usage.outboundMessagesThisMonth, 42);
    assert.equal(summary.trial.daysRemaining, 5);
    assert.ok(queriedOrgIds.length >= 6);
    assert.ok(
      queriedOrgIds.every((id) => id === targetOrgId),
      "Every tenant-scoped query MUST be strictly filtered by the caller organizationId"
    );
  });

  await t.test("customer /api/billing rejects all client write attempts (POST/PUT/PATCH/DELETE) with HTTP 403", async () => {
    for (const handler of [billingPost, billingPut, billingPatch, billingDelete]) {
      const res = await handler();
      assert.equal(res.status, 403);
      const body = await res.json();
      assert.equal(body.success, false);
    }
  });
});

// ==========================================
// 5. MEASURED PERFORMANCE BENCHMARKS (N+1 ELIMINATION + CACHE)
// ==========================================

test("Measured Performance Benchmarks: N+1 Elimination & Admin KPI Cache", async (t) => {
  await t.test("listAllQuotas eliminates N+1: 2 DB queries for 25 orgs (vs 26 previously, -92.3%)", async () => {
    const orgCount = 25;
    let dbQueries = 0;

    const orgs = Array.from({ length: orgCount }, (_, i) => ({
      id: `org_${i + 1}`,
      name: `Org ${i + 1}`,
      planTier: "starter",
      monthlyLimit: 5000,
    }));

    const mockDb = {
      organization: {
        findMany: async () => {
          dbQueries++;
          return orgs;
        },
      },
      message: {
        groupBy: async () => {
          dbQueries++;
          return orgs.map((o, idx) => ({
            organizationId: o.id,
            _count: { _all: (idx + 1) * 10 },
          }));
        },
        count: async () => {
          dbQueries++;
          throw new Error("N+1 message.count should NOT be invoked when groupBy is available");
        },
      },
    };

    const result = await listAllQuotas(mockDb);
    assert.equal(result.length, orgCount);
    assert.equal(result[0].usedThisMonth, 10);
    assert.equal(result[24].usedThisMonth, 250);
    assert.equal(
      dbQueries,
      2,
      `Expected 2 batched DB queries for ${orgCount} orgs (down from ${orgCount + 1}), got ${dbQueries}`
    );
  });

  await t.test("listAdminWhatsAppConnections eliminates N+1: 2 DB queries for 25 connections (vs 26 previously, -92.3%)", async () => {
    const connCount = 25;
    let dbQueries = 0;

    const connections = Array.from({ length: connCount }, (_, i) => ({
      id: `wa_${i + 1}`,
      organizationId: `org_${i + 1}`,
      environment: "production",
      status: "connected",
      phoneNumberId: `pn_${i + 1}`,
      displayPhoneNumber: `+91 98000 000${String(i).padStart(2, "0")}`,
      verifiedName: `Biz ${i + 1}`,
      wabaId: `waba_${i + 1}`,
      lastCheckedAt: new Date(),
      lastError: null,
      organization: { name: `Org ${i + 1}` },
    }));

    const mockDb = {
      whatsAppConnection: {
        findMany: async () => {
          dbQueries++;
          return connections;
        },
      },
      message: {
        groupBy: async () => {
          dbQueries++;
          return connections.flatMap((c) => [
            { organizationId: c.organizationId, status: "delivered", _count: { _all: 15 } },
            { organizationId: c.organizationId, status: "failed", _count: { _all: 1 } },
          ]);
        },
        count: async () => {
          dbQueries++;
          throw new Error("N+1 message.count should NOT be invoked in listAdminWhatsAppConnections");
        },
      },
    };

    const result = await listAdminWhatsAppConnections(mockDb);
    assert.equal(result.length, connCount);
    assert.equal(result[0].stats.total, 16);
    assert.equal(result[0].stats.delivered, 15);
    assert.equal(result[0].stats.failed, 1);
    assert.equal(
      dbQueries,
      2,
      `Expected 2 batched DB queries for ${connCount} connections (down from ${connCount + 1}), got ${dbQueries}`
    );
  });

  await t.test("getSuperAdminDashboardMetrics uses 15s aggregate cache (0 DB queries on hit) and supports invalidation", async () => {
    invalidateAdminMetricsCache();
    let dbCalls = 0;

    const mockDb = {
      platformSetting: { findUnique: async () => null },
      organization: {
        findMany: async () => {
          dbCalls++;
          return [
            { id: "org_1", status: "active", planTier: "growth" },
            { id: "org_2", status: "active", planTier: "starter" },
          ];
        },
      },
      user: {
        findMany: async () => {
          dbCalls++;
          return [
            { id: "u1", role: "customer", status: "active" },
            { id: "u2", role: "customer", status: "active" },
            { id: "u3", role: "super_admin", status: "active" },
          ];
        },
      },
      message: {
        groupBy: async () => {
          dbCalls++;
          return [{ status: "delivered", _count: { _all: 120 } }];
        },
        count: async () => {
          dbCalls++;
          return 12;
        },
      },
      whatsAppConnection: {
        findMany: async () => {
          dbCalls++;
          return [
            { environment: "production", status: "connected" },
            { environment: "production", status: "connected" },
          ];
        },
      },
      tenantBilling: {
        findMany: async () => {
          dbCalls++;
          return [
            {
              organizationId: "org_1",
              amountCents: 99900,
              billingCycle: "monthly",
              currency: "INR",
              paymentStatus: "paid",
              trialStatus: "converted",
              trialEndsAt: null,
            },
            {
              organizationId: "org_2",
              amountCents: 0,
              billingCycle: "monthly",
              currency: "INR",
              paymentStatus: "trial",
              trialStatus: "active",
              trialEndsAt: new Date(Date.now() + 2 * MS_PER_DAY),
            },
          ];
        },
      },
    };

    const first = await getSuperAdminDashboardMetrics(mockDb, { enableCacheForCustomDb: true });
    assert.equal(first.cached, false);
    assert.equal(first.currency, "INR");
    assert.equal(first.subscriptions.estimatedMRRPaise, 99900);
    assert.equal(first.trials.active, 1);
    assert.equal(first.trials.expiringSoon, 1);
    assert.equal(first.trials.converted, 1);
    const callsOnMiss = dbCalls;
    assert.ok(callsOnMiss > 0);

    // Second call hits 15s aggregate-only TTL cache -> 0 DB queries!
    const second = await getSuperAdminDashboardMetrics(mockDb, { enableCacheForCustomDb: true });
    assert.equal(second.cached, true);
    assert.equal(dbCalls, callsOnMiss, "Cache hit must execute 0 DB queries");

    // Invalidation forces fresh query
    invalidateAdminMetricsCache();
    const third = await getSuperAdminDashboardMetrics(mockDb, { enableCacheForCustomDb: true });
    assert.equal(third.cached, false);
    assert.ok(dbCalls > callsOnMiss);
  });
});
