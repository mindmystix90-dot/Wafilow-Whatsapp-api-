-- Additive, Non-Destructive Migration:
-- 1. Creates SubscriptionPlan catalog table (INR default, integer paise).
-- 2. Creates SubscriptionHistory audit trail table for trials, plan changes, renewals, and discounts.
-- 3. Extends TenantBilling with trial lifecycle, plan reference, and discount columns.
--    IMPORTANT: Does NOT modify or reinterpret any existing TenantBilling.currency or amountCents values.
--    Sets column default for NEW rows only to 'INR'.
-- 4. Adds performance indexes on Message, Contact, Conversation, and TenantBilling.

CREATE TABLE IF NOT EXISTS "SubscriptionPlan" (
    "id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "currency" TEXT NOT NULL DEFAULT 'INR',
    "monthlyPricePaise" INTEGER NOT NULL DEFAULT 0,
    "annualPricePaise" INTEGER NOT NULL DEFAULT 0,
    "messageLimit" INTEGER NOT NULL DEFAULT 5000,
    "whatsappAccountLimit" INTEGER NOT NULL DEFAULT 1,
    "teamMemberLimit" INTEGER NOT NULL DEFAULT 3,
    "features" TEXT NOT NULL DEFAULT '[]',
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "isPopular" BOOLEAN NOT NULL DEFAULT false,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SubscriptionPlan_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "SubscriptionPlan_slug_key" ON "SubscriptionPlan"("slug");
CREATE INDEX IF NOT EXISTS "SubscriptionPlan_isActive_sortOrder_idx" ON "SubscriptionPlan"("isActive", "sortOrder");

ALTER TABLE "TenantBilling" ADD COLUMN IF NOT EXISTS "subscriptionPlanId" TEXT;
ALTER TABLE "TenantBilling" ADD COLUMN IF NOT EXISTS "trialStartedAt" TIMESTAMP(3);
ALTER TABLE "TenantBilling" ADD COLUMN IF NOT EXISTS "trialEndsAt" TIMESTAMP(3);
ALTER TABLE "TenantBilling" ADD COLUMN IF NOT EXISTS "trialStatus" TEXT NOT NULL DEFAULT 'none';
ALTER TABLE "TenantBilling" ADD COLUMN IF NOT EXISTS "trialUsed" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "TenantBilling" ADD COLUMN IF NOT EXISTS "trialExtendedCount" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "TenantBilling" ADD COLUMN IF NOT EXISTS "trialNotice3dSentAt" TIMESTAMP(3);
ALTER TABLE "TenantBilling" ADD COLUMN IF NOT EXISTS "trialNotice1dSentAt" TIMESTAMP(3);
ALTER TABLE "TenantBilling" ADD COLUMN IF NOT EXISTS "trialNoticeExpiredSentAt" TIMESTAMP(3);
ALTER TABLE "TenantBilling" ADD COLUMN IF NOT EXISTS "discountPercent" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "TenantBilling" ADD COLUMN IF NOT EXISTS "discountAmountPaise" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "TenantBilling" ADD COLUMN IF NOT EXISTS "discountNotes" TEXT;
ALTER TABLE "TenantBilling" ADD COLUMN IF NOT EXISTS "subscriptionStatus" TEXT NOT NULL DEFAULT 'active';

-- New rows default to INR; existing rows preserve their stored currency & amount values untouched.
ALTER TABLE "TenantBilling" ALTER COLUMN "currency" SET DEFAULT 'INR';
ALTER TABLE "TenantBilling" ALTER COLUMN "paymentStatus" SET DEFAULT 'pending';

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'TenantBilling_subscriptionPlanId_fkey'
    ) THEN
        ALTER TABLE "TenantBilling"
            ADD CONSTRAINT "TenantBilling_subscriptionPlanId_fkey"
            FOREIGN KEY ("subscriptionPlanId") REFERENCES "SubscriptionPlan"("id")
            ON DELETE SET NULL ON UPDATE CASCADE;
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS "TenantBilling_trialStatus_trialEndsAt_idx" ON "TenantBilling"("trialStatus", "trialEndsAt");
CREATE INDEX IF NOT EXISTS "TenantBilling_subscriptionPlanId_idx" ON "TenantBilling"("subscriptionPlanId");

CREATE TABLE IF NOT EXISTS "SubscriptionHistory" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "previousPlanSlug" TEXT,
    "newPlanSlug" TEXT,
    "billingCycle" TEXT,
    "amountPaise" INTEGER,
    "discountPercent" INTEGER,
    "currency" TEXT NOT NULL DEFAULT 'INR',
    "paymentStatus" TEXT,
    "periodStart" TIMESTAMP(3),
    "periodEnd" TIMESTAMP(3),
    "notes" TEXT,
    "actorId" TEXT,
    "actorEmail" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SubscriptionHistory_pkey" PRIMARY KEY ("id")
);

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'SubscriptionHistory_organizationId_fkey'
    ) THEN
        ALTER TABLE "SubscriptionHistory"
            ADD CONSTRAINT "SubscriptionHistory_organizationId_fkey"
            FOREIGN KEY ("organizationId") REFERENCES "Organization"("id")
            ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS "SubscriptionHistory_organizationId_createdAt_idx" ON "SubscriptionHistory"("organizationId", "createdAt" DESC);
CREATE INDEX IF NOT EXISTS "SubscriptionHistory_eventType_idx" ON "SubscriptionHistory"("eventType");

-- Performance Indexes for Customer & Super Admin Dashboards
CREATE INDEX IF NOT EXISTS "Contact_organizationId_environment_updatedAt_idx" ON "Contact"("organizationId", "environment", "updatedAt" DESC);
CREATE INDEX IF NOT EXISTS "Contact_organizationId_environment_status_idx" ON "Contact"("organizationId", "environment", "status");
CREATE INDEX IF NOT EXISTS "Conversation_organizationId_environment_lastMessageAt_idx" ON "Conversation"("organizationId", "environment", "lastMessageAt" DESC);
CREATE INDEX IF NOT EXISTS "Message_organizationId_direction_timestamp_idx" ON "Message"("organizationId", "direction", "timestamp" DESC);
CREATE INDEX IF NOT EXISTS "Message_organizationId_environment_status_idx" ON "Message"("organizationId", "environment", "status");
CREATE INDEX IF NOT EXISTS "Message_contactId_environment_timestamp_idx" ON "Message"("contactId", "environment", "timestamp" DESC);
CREATE INDEX IF NOT EXISTS "Message_status_idx" ON "Message"("status");
CREATE INDEX IF NOT EXISTS "Message_timestamp_idx" ON "Message"("timestamp" DESC);
