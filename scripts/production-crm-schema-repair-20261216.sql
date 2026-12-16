-- =============================================================================
-- Wafilow Production Database Additive Migration — CRM, Reminders & Follow-ups
-- Target: Neon PostgreSQL (public schema)
-- Safety Rules:
--   * Strictly additive and idempotent (IF NOT EXISTS everywhere).
--   * Zero destructive DDL/DML (no DROP, TRUNCATE, DELETE, UPDATE, or RENAME).
--   * Zero manipulation of _prisma_migrations.
--   * Safe to run inside an explicit transaction with lock_timeout/statement_timeout.
-- =============================================================================

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

-- Pre-flight parent table assertions
DO $$
BEGIN
  IF to_regclass('public."Organization"') IS NULL THEN
    RAISE EXCEPTION 'Pre-flight check failed: public."Organization" table is missing.';
  END IF;
  IF to_regclass('public."User"') IS NULL THEN
    RAISE EXCEPTION 'Pre-flight check failed: public."User" table is missing.';
  END IF;
  IF to_regclass('public."Contact"') IS NULL THEN
    RAISE EXCEPTION 'Pre-flight check failed: public."Contact" table is missing.';
  END IF;
  IF to_regclass('public."Conversation"') IS NULL THEN
    RAISE EXCEPTION 'Pre-flight check failed: public."Conversation" table is missing.';
  END IF;
  IF to_regclass('public."Automation"') IS NULL THEN
    RAISE EXCEPTION 'Pre-flight check failed: public."Automation" table is missing.';
  END IF;
  IF to_regclass('public."Template"') IS NULL THEN
    RAISE EXCEPTION 'Pre-flight check failed: public."Template" table is missing.';
  END IF;
END $$;

-- 1. User phone fields
ALTER TABLE "public"."User" ADD COLUMN IF NOT EXISTS "phoneCountryCode" TEXT;
ALTER TABLE "public"."User" ADD COLUMN IF NOT EXISTS "phoneNumber" TEXT;
CREATE INDEX IF NOT EXISTS "User_phoneNumber_idx" ON "public"."User"("phoneNumber");

-- 2. Contact CRM fields
ALTER TABLE "public"."Contact" ADD COLUMN IF NOT EXISTS "email" TEXT;
ALTER TABLE "public"."Contact" ADD COLUMN IF NOT EXISTS "company" TEXT;
ALTER TABLE "public"."Contact" ADD COLUMN IF NOT EXISTS "photoUrl" TEXT;
ALTER TABLE "public"."Contact" ADD COLUMN IF NOT EXISTS "source" TEXT DEFAULT 'manual';
ALTER TABLE "public"."Contact" ADD COLUMN IF NOT EXISTS "assignedUserId" TEXT;
ALTER TABLE "public"."Contact" ADD COLUMN IF NOT EXISTS "leadStatus" TEXT NOT NULL DEFAULT 'new';
ALTER TABLE "public"."Contact" ADD COLUMN IF NOT EXISTS "nextFollowUpAt" TIMESTAMP(3);
ALTER TABLE "public"."Contact" ADD COLUMN IF NOT EXISTS "lastInteractionAt" TIMESTAMP(3);
ALTER TABLE "public"."Contact" ADD COLUMN IF NOT EXISTS "customFields" TEXT NOT NULL DEFAULT '{}';

CREATE INDEX IF NOT EXISTS "Contact_organizationId_environment_leadStatus_idx" ON "public"."Contact"("organizationId", "environment", "leadStatus");
CREATE INDEX IF NOT EXISTS "Contact_organizationId_assignedUserId_idx" ON "public"."Contact"("organizationId", "assignedUserId");
CREATE INDEX IF NOT EXISTS "Contact_organizationId_nextFollowUpAt_idx" ON "public"."Contact"("organizationId", "nextFollowUpAt");

-- 3. Template tenant scoping
ALTER TABLE "public"."Template" ADD COLUMN IF NOT EXISTS "organizationId" TEXT;
ALTER TABLE "public"."Template" ADD COLUMN IF NOT EXISTS "environment" TEXT NOT NULL DEFAULT 'production';
CREATE INDEX IF NOT EXISTS "Template_organizationId_status_idx" ON "public"."Template"("organizationId", "status");

-- 4. ContactNote
CREATE TABLE IF NOT EXISTS "public"."ContactNote" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "contactId" TEXT NOT NULL,
  "authorUserId" TEXT,
  "authorName" TEXT,
  "content" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ContactNote_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "ContactNote_organizationId_contactId_createdAt_idx" ON "public"."ContactNote"("organizationId", "contactId", "createdAt" DESC);

-- 5. CrmCustomFieldDefinition
CREATE TABLE IF NOT EXISTS "public"."CrmCustomFieldDefinition" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "key" TEXT NOT NULL,
  "label" TEXT NOT NULL,
  "fieldType" TEXT NOT NULL DEFAULT 'text',
  "optionsJson" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CrmCustomFieldDefinition_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "CrmCustomFieldDefinition_organizationId_key_key" ON "public"."CrmCustomFieldDefinition"("organizationId", "key");
CREATE INDEX IF NOT EXISTS "CrmCustomFieldDefinition_organizationId_fieldType_idx" ON "public"."CrmCustomFieldDefinition"("organizationId", "fieldType");

-- 6. Reminder
CREATE TABLE IF NOT EXISTS "public"."Reminder" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "environment" TEXT NOT NULL DEFAULT 'production',
  "contactId" TEXT,
  "conversationId" TEXT,
  "assignedUserId" TEXT,
  "createdByUserId" TEXT,
  "title" TEXT NOT NULL,
  "phoneNumber" TEXT,
  "description" TEXT,
  "scheduledDate" TEXT NOT NULL,
  "scheduledTime" TEXT NOT NULL,
  "timezone" TEXT NOT NULL DEFAULT 'UTC',
  "dueAt" TIMESTAMP(3) NOT NULL,
  "snoozedUntil" TIMESTAMP(3),
  "reminderType" TEXT NOT NULL DEFAULT 'follow_up_lead',
  "deliveryMethod" TEXT NOT NULL DEFAULT 'in_app',
  "payloadJson" TEXT NOT NULL DEFAULT '{}',
  "status" TEXT NOT NULL DEFAULT 'pending',
  "processingLockAt" TIMESTAMP(3),
  "attemptCount" INTEGER NOT NULL DEFAULT 0,
  "maxAttempts" INTEGER NOT NULL DEFAULT 3,
  "nextRetryAt" TIMESTAMP(3),
  "lastAttemptAt" TIMESTAMP(3),
  "deliveredAt" TIMESTAMP(3),
  "completedAt" TIMESTAMP(3),
  "cancelledAt" TIMESTAMP(3),
  "lastError" TEXT,
  "idempotencyKey" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Reminder_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "Reminder_idempotencyKey_key" ON "public"."Reminder"("idempotencyKey");
CREATE INDEX IF NOT EXISTS "Reminder_organizationId_status_dueAt_idx" ON "public"."Reminder"("organizationId", "status", "dueAt");
CREATE INDEX IF NOT EXISTS "Reminder_status_dueAt_idx" ON "public"."Reminder"("status", "dueAt");
CREATE INDEX IF NOT EXISTS "Reminder_organizationId_contactId_idx" ON "public"."Reminder"("organizationId", "contactId");
CREATE INDEX IF NOT EXISTS "Reminder_organizationId_assignedUserId_idx" ON "public"."Reminder"("organizationId", "assignedUserId");

-- 7. ReminderDeliveryAttempt
CREATE TABLE IF NOT EXISTS "public"."ReminderDeliveryAttempt" (
  "id" TEXT NOT NULL,
  "reminderId" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "channel" TEXT NOT NULL,
  "attemptNumber" INTEGER NOT NULL DEFAULT 1,
  "status" TEXT NOT NULL,
  "errorMessage" TEXT,
  "externalMessageId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ReminderDeliveryAttempt_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "ReminderDeliveryAttempt_reminderId_createdAt_idx" ON "public"."ReminderDeliveryAttempt"("reminderId", "createdAt" DESC);
CREATE INDEX IF NOT EXISTS "ReminderDeliveryAttempt_organizationId_createdAt_idx" ON "public"."ReminderDeliveryAttempt"("organizationId", "createdAt" DESC);

-- 8. ScheduledMessage
CREATE TABLE IF NOT EXISTS "public"."ScheduledMessage" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "environment" TEXT NOT NULL DEFAULT 'production',
  "contactId" TEXT NOT NULL,
  "conversationId" TEXT,
  "createdByUserId" TEXT,
  "assignedUserId" TEXT,
  "messageType" TEXT NOT NULL DEFAULT 'text',
  "content" TEXT NOT NULL,
  "templateName" TEXT,
  "templateLanguage" TEXT DEFAULT 'en_US',
  "templateComponents" TEXT,
  "timezone" TEXT NOT NULL DEFAULT 'UTC',
  "scheduledAt" TIMESTAMP(3) NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'scheduled',
  "processingLockAt" TIMESTAMP(3),
  "messageId" TEXT,
  "wamId" TEXT,
  "attemptCount" INTEGER NOT NULL DEFAULT 0,
  "maxAttempts" INTEGER NOT NULL DEFAULT 3,
  "lastAttemptAt" TIMESTAMP(3),
  "sentAt" TIMESTAMP(3),
  "cancelledAt" TIMESTAMP(3),
  "errorMessage" TEXT,
  "idempotencyKey" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ScheduledMessage_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "ScheduledMessage_idempotencyKey_key" ON "public"."ScheduledMessage"("idempotencyKey");
CREATE INDEX IF NOT EXISTS "ScheduledMessage_organizationId_status_scheduledAt_idx" ON "public"."ScheduledMessage"("organizationId", "status", "scheduledAt");
CREATE INDEX IF NOT EXISTS "ScheduledMessage_status_scheduledAt_idx" ON "public"."ScheduledMessage"("status", "scheduledAt");
CREATE INDEX IF NOT EXISTS "ScheduledMessage_organizationId_contactId_idx" ON "public"."ScheduledMessage"("organizationId", "contactId");
CREATE INDEX IF NOT EXISTS "ScheduledMessage_wamId_idx" ON "public"."ScheduledMessage"("wamId");

-- 9. AutomationEnrollment
CREATE TABLE IF NOT EXISTS "public"."AutomationEnrollment" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "automationId" TEXT NOT NULL,
  "contactId" TEXT NOT NULL,
  "environment" TEXT NOT NULL DEFAULT 'production',
  "status" TEXT NOT NULL DEFAULT 'active',
  "enrolledByUserId" TEXT,
  "currentStep" INTEGER NOT NULL DEFAULT 0,
  "lastTriggeredAt" TIMESTAMP(3),
  "nextRunAt" TIMESTAMP(3),
  "lastError" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AutomationEnrollment_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "AutomationEnrollment_organizationId_automationId_contactId_key" ON "public"."AutomationEnrollment"("organizationId", "automationId", "contactId");
CREATE INDEX IF NOT EXISTS "AutomationEnrollment_organizationId_status_nextRunAt_idx" ON "public"."AutomationEnrollment"("organizationId", "status", "nextRunAt");
CREATE INDEX IF NOT EXISTS "AutomationEnrollment_organizationId_contactId_idx" ON "public"."AutomationEnrollment"("organizationId", "contactId");

-- 10. Notification
CREATE TABLE IF NOT EXISTS "public"."Notification" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "userId" TEXT,
  "contactId" TEXT,
  "reminderId" TEXT,
  "type" TEXT NOT NULL DEFAULT 'reminder_due',
  "title" TEXT NOT NULL,
  "message" TEXT NOT NULL,
  "linkUrl" TEXT,
  "isRead" BOOLEAN NOT NULL DEFAULT false,
  "readAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Notification_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "Notification_organizationId_userId_isRead_createdAt_idx" ON "public"."Notification"("organizationId", "userId", "isRead", "createdAt" DESC);
CREATE INDEX IF NOT EXISTS "Notification_organizationId_createdAt_idx" ON "public"."Notification"("organizationId", "createdAt" DESC);

-- 11. Foreign keys (guarded cleanly via pg_constraint)
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace WHERE n.nspname = 'public' AND c.conname = 'Contact_assignedUserId_fkey') THEN
    ALTER TABLE "public"."Contact" ADD CONSTRAINT "Contact_assignedUserId_fkey" FOREIGN KEY ("assignedUserId") REFERENCES "public"."User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace WHERE n.nspname = 'public' AND c.conname = 'Template_organizationId_fkey') THEN
    ALTER TABLE "public"."Template" ADD CONSTRAINT "Template_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "public"."Organization"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace WHERE n.nspname = 'public' AND c.conname = 'ContactNote_organizationId_fkey') THEN
    ALTER TABLE "public"."ContactNote" ADD CONSTRAINT "ContactNote_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "public"."Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace WHERE n.nspname = 'public' AND c.conname = 'ContactNote_contactId_fkey') THEN
    ALTER TABLE "public"."ContactNote" ADD CONSTRAINT "ContactNote_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "public"."Contact"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace WHERE n.nspname = 'public' AND c.conname = 'ContactNote_authorUserId_fkey') THEN
    ALTER TABLE "public"."ContactNote" ADD CONSTRAINT "ContactNote_authorUserId_fkey" FOREIGN KEY ("authorUserId") REFERENCES "public"."User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace WHERE n.nspname = 'public' AND c.conname = 'CrmCustomFieldDefinition_organizationId_fkey') THEN
    ALTER TABLE "public"."CrmCustomFieldDefinition" ADD CONSTRAINT "CrmCustomFieldDefinition_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "public"."Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace WHERE n.nspname = 'public' AND c.conname = 'Reminder_organizationId_fkey') THEN
    ALTER TABLE "public"."Reminder" ADD CONSTRAINT "Reminder_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "public"."Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace WHERE n.nspname = 'public' AND c.conname = 'Reminder_contactId_fkey') THEN
    ALTER TABLE "public"."Reminder" ADD CONSTRAINT "Reminder_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "public"."Contact"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace WHERE n.nspname = 'public' AND c.conname = 'Reminder_conversationId_fkey') THEN
    ALTER TABLE "public"."Reminder" ADD CONSTRAINT "Reminder_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "public"."Conversation"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace WHERE n.nspname = 'public' AND c.conname = 'Reminder_assignedUserId_fkey') THEN
    ALTER TABLE "public"."Reminder" ADD CONSTRAINT "Reminder_assignedUserId_fkey" FOREIGN KEY ("assignedUserId") REFERENCES "public"."User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace WHERE n.nspname = 'public' AND c.conname = 'Reminder_createdByUserId_fkey') THEN
    ALTER TABLE "public"."Reminder" ADD CONSTRAINT "Reminder_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "public"."User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace WHERE n.nspname = 'public' AND c.conname = 'ReminderDeliveryAttempt_reminderId_fkey') THEN
    ALTER TABLE "public"."ReminderDeliveryAttempt" ADD CONSTRAINT "ReminderDeliveryAttempt_reminderId_fkey" FOREIGN KEY ("reminderId") REFERENCES "public"."Reminder"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace WHERE n.nspname = 'public' AND c.conname = 'ReminderDeliveryAttempt_organizationId_fkey') THEN
    ALTER TABLE "public"."ReminderDeliveryAttempt" ADD CONSTRAINT "ReminderDeliveryAttempt_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "public"."Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace WHERE n.nspname = 'public' AND c.conname = 'ScheduledMessage_organizationId_fkey') THEN
    ALTER TABLE "public"."ScheduledMessage" ADD CONSTRAINT "ScheduledMessage_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "public"."Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace WHERE n.nspname = 'public' AND c.conname = 'ScheduledMessage_contactId_fkey') THEN
    ALTER TABLE "public"."ScheduledMessage" ADD CONSTRAINT "ScheduledMessage_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "public"."Contact"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace WHERE n.nspname = 'public' AND c.conname = 'ScheduledMessage_conversationId_fkey') THEN
    ALTER TABLE "public"."ScheduledMessage" ADD CONSTRAINT "ScheduledMessage_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "public"."Conversation"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace WHERE n.nspname = 'public' AND c.conname = 'ScheduledMessage_createdByUserId_fkey') THEN
    ALTER TABLE "public"."ScheduledMessage" ADD CONSTRAINT "ScheduledMessage_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "public"."User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace WHERE n.nspname = 'public' AND c.conname = 'ScheduledMessage_assignedUserId_fkey') THEN
    ALTER TABLE "public"."ScheduledMessage" ADD CONSTRAINT "ScheduledMessage_assignedUserId_fkey" FOREIGN KEY ("assignedUserId") REFERENCES "public"."User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace WHERE n.nspname = 'public' AND c.conname = 'AutomationEnrollment_organizationId_fkey') THEN
    ALTER TABLE "public"."AutomationEnrollment" ADD CONSTRAINT "AutomationEnrollment_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "public"."Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace WHERE n.nspname = 'public' AND c.conname = 'AutomationEnrollment_automationId_fkey') THEN
    ALTER TABLE "public"."AutomationEnrollment" ADD CONSTRAINT "AutomationEnrollment_automationId_fkey" FOREIGN KEY ("automationId") REFERENCES "public"."Automation"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace WHERE n.nspname = 'public' AND c.conname = 'AutomationEnrollment_contactId_fkey') THEN
    ALTER TABLE "public"."AutomationEnrollment" ADD CONSTRAINT "AutomationEnrollment_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "public"."Contact"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace WHERE n.nspname = 'public' AND c.conname = 'Notification_organizationId_fkey') THEN
    ALTER TABLE "public"."Notification" ADD CONSTRAINT "Notification_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "public"."Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace WHERE n.nspname = 'public' AND c.conname = 'Notification_userId_fkey') THEN
    ALTER TABLE "public"."Notification" ADD CONSTRAINT "Notification_userId_fkey" FOREIGN KEY ("userId") REFERENCES "public"."User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace WHERE n.nspname = 'public' AND c.conname = 'Notification_contactId_fkey') THEN
    ALTER TABLE "public"."Notification" ADD CONSTRAINT "Notification_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "public"."Contact"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace WHERE n.nspname = 'public' AND c.conname = 'Notification_reminderId_fkey') THEN
    ALTER TABLE "public"."Notification" ADD CONSTRAINT "Notification_reminderId_fkey" FOREIGN KEY ("reminderId") REFERENCES "public"."Reminder"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

COMMIT;
