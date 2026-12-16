-- Additive Migration: Signup Phone Fields, Advanced CRM, Reminders, Scheduled WhatsApp Follow-ups & Notifications
-- Safe & non-destructive: adds nullable/defaulted columns, creates new tables, and never drops or alters existing rows.

-- 1. User phone fields (separate from WhatsApp Business API phone numbers)
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "phoneCountryCode" TEXT;
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "phoneNumber" TEXT;
CREATE INDEX IF NOT EXISTS "User_phoneNumber_idx" ON "User"("phoneNumber");

-- 2. Contact CRM fields
ALTER TABLE "Contact" ADD COLUMN IF NOT EXISTS "email" TEXT;
ALTER TABLE "Contact" ADD COLUMN IF NOT EXISTS "company" TEXT;
ALTER TABLE "Contact" ADD COLUMN IF NOT EXISTS "photoUrl" TEXT;
ALTER TABLE "Contact" ADD COLUMN IF NOT EXISTS "source" TEXT DEFAULT 'manual';
ALTER TABLE "Contact" ADD COLUMN IF NOT EXISTS "assignedUserId" TEXT;
ALTER TABLE "Contact" ADD COLUMN IF NOT EXISTS "leadStatus" TEXT NOT NULL DEFAULT 'new';
ALTER TABLE "Contact" ADD COLUMN IF NOT EXISTS "nextFollowUpAt" TIMESTAMP(3);
ALTER TABLE "Contact" ADD COLUMN IF NOT EXISTS "lastInteractionAt" TIMESTAMP(3);
ALTER TABLE "Contact" ADD COLUMN IF NOT EXISTS "customFields" TEXT NOT NULL DEFAULT '{}';

CREATE INDEX IF NOT EXISTS "Contact_organizationId_environment_leadStatus_idx" ON "Contact"("organizationId", "environment", "leadStatus");
CREATE INDEX IF NOT EXISTS "Contact_organizationId_assignedUserId_idx" ON "Contact"("organizationId", "assignedUserId");
CREATE INDEX IF NOT EXISTS "Contact_organizationId_nextFollowUpAt_idx" ON "Contact"("organizationId", "nextFollowUpAt");

-- 3. Template tenant scoping (nullable for existing template rows)
ALTER TABLE "Template" ADD COLUMN IF NOT EXISTS "organizationId" TEXT;
ALTER TABLE "Template" ADD COLUMN IF NOT EXISTS "environment" TEXT NOT NULL DEFAULT 'production';
CREATE INDEX IF NOT EXISTS "Template_organizationId_status_idx" ON "Template"("organizationId", "status");

-- 4. ContactNote
CREATE TABLE IF NOT EXISTS "ContactNote" (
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
CREATE INDEX IF NOT EXISTS "ContactNote_organizationId_contactId_createdAt_idx" ON "ContactNote"("organizationId", "contactId", "createdAt" DESC);

-- 5. CrmCustomFieldDefinition
CREATE TABLE IF NOT EXISTS "CrmCustomFieldDefinition" (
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
CREATE UNIQUE INDEX IF NOT EXISTS "CrmCustomFieldDefinition_organizationId_key_key" ON "CrmCustomFieldDefinition"("organizationId", "key");
CREATE INDEX IF NOT EXISTS "CrmCustomFieldDefinition_organizationId_fieldType_idx" ON "CrmCustomFieldDefinition"("organizationId", "fieldType");

-- 6. Reminder
CREATE TABLE IF NOT EXISTS "Reminder" (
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
CREATE UNIQUE INDEX IF NOT EXISTS "Reminder_idempotencyKey_key" ON "Reminder"("idempotencyKey");
CREATE INDEX IF NOT EXISTS "Reminder_organizationId_status_dueAt_idx" ON "Reminder"("organizationId", "status", "dueAt");
CREATE INDEX IF NOT EXISTS "Reminder_status_dueAt_idx" ON "Reminder"("status", "dueAt");
CREATE INDEX IF NOT EXISTS "Reminder_organizationId_contactId_idx" ON "Reminder"("organizationId", "contactId");
CREATE INDEX IF NOT EXISTS "Reminder_organizationId_assignedUserId_idx" ON "Reminder"("organizationId", "assignedUserId");

-- 7. ReminderDeliveryAttempt
CREATE TABLE IF NOT EXISTS "ReminderDeliveryAttempt" (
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
CREATE INDEX IF NOT EXISTS "ReminderDeliveryAttempt_reminderId_createdAt_idx" ON "ReminderDeliveryAttempt"("reminderId", "createdAt" DESC);
CREATE INDEX IF NOT EXISTS "ReminderDeliveryAttempt_organizationId_createdAt_idx" ON "ReminderDeliveryAttempt"("organizationId", "createdAt" DESC);

-- 8. ScheduledMessage
CREATE TABLE IF NOT EXISTS "ScheduledMessage" (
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
CREATE UNIQUE INDEX IF NOT EXISTS "ScheduledMessage_idempotencyKey_key" ON "ScheduledMessage"("idempotencyKey");
CREATE INDEX IF NOT EXISTS "ScheduledMessage_organizationId_status_scheduledAt_idx" ON "ScheduledMessage"("organizationId", "status", "scheduledAt");
CREATE INDEX IF NOT EXISTS "ScheduledMessage_status_scheduledAt_idx" ON "ScheduledMessage"("status", "scheduledAt");
CREATE INDEX IF NOT EXISTS "ScheduledMessage_organizationId_contactId_idx" ON "ScheduledMessage"("organizationId", "contactId");
CREATE INDEX IF NOT EXISTS "ScheduledMessage_wamId_idx" ON "ScheduledMessage"("wamId");

-- 9. AutomationEnrollment
CREATE TABLE IF NOT EXISTS "AutomationEnrollment" (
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
CREATE UNIQUE INDEX IF NOT EXISTS "AutomationEnrollment_organizationId_automationId_contactId_key" ON "AutomationEnrollment"("organizationId", "automationId", "contactId");
CREATE INDEX IF NOT EXISTS "AutomationEnrollment_organizationId_status_nextRunAt_idx" ON "AutomationEnrollment"("organizationId", "status", "nextRunAt");
CREATE INDEX IF NOT EXISTS "AutomationEnrollment_organizationId_contactId_idx" ON "AutomationEnrollment"("organizationId", "contactId");

-- 10. Notification
CREATE TABLE IF NOT EXISTS "Notification" (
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
CREATE INDEX IF NOT EXISTS "Notification_organizationId_userId_isRead_createdAt_idx" ON "Notification"("organizationId", "userId", "isRead", "createdAt" DESC);
CREATE INDEX IF NOT EXISTS "Notification_organizationId_createdAt_idx" ON "Notification"("organizationId", "createdAt" DESC);

-- 11. Foreign keys guarded by existence checks
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Contact_assignedUserId_fkey') THEN
    ALTER TABLE "Contact" ADD CONSTRAINT "Contact_assignedUserId_fkey" FOREIGN KEY ("assignedUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Template_organizationId_fkey') THEN
    ALTER TABLE "Template" ADD CONSTRAINT "Template_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ContactNote_organizationId_fkey') THEN
    ALTER TABLE "ContactNote" ADD CONSTRAINT "ContactNote_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ContactNote_contactId_fkey') THEN
    ALTER TABLE "ContactNote" ADD CONSTRAINT "ContactNote_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "Contact"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ContactNote_authorUserId_fkey') THEN
    ALTER TABLE "ContactNote" ADD CONSTRAINT "ContactNote_authorUserId_fkey" FOREIGN KEY ("authorUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'CrmCustomFieldDefinition_organizationId_fkey') THEN
    ALTER TABLE "CrmCustomFieldDefinition" ADD CONSTRAINT "CrmCustomFieldDefinition_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Reminder_organizationId_fkey') THEN
    ALTER TABLE "Reminder" ADD CONSTRAINT "Reminder_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Reminder_contactId_fkey') THEN
    ALTER TABLE "Reminder" ADD CONSTRAINT "Reminder_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "Contact"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Reminder_conversationId_fkey') THEN
    ALTER TABLE "Reminder" ADD CONSTRAINT "Reminder_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "Conversation"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Reminder_assignedUserId_fkey') THEN
    ALTER TABLE "Reminder" ADD CONSTRAINT "Reminder_assignedUserId_fkey" FOREIGN KEY ("assignedUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Reminder_createdByUserId_fkey') THEN
    ALTER TABLE "Reminder" ADD CONSTRAINT "Reminder_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ReminderDeliveryAttempt_reminderId_fkey') THEN
    ALTER TABLE "ReminderDeliveryAttempt" ADD CONSTRAINT "ReminderDeliveryAttempt_reminderId_fkey" FOREIGN KEY ("reminderId") REFERENCES "Reminder"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ReminderDeliveryAttempt_organizationId_fkey') THEN
    ALTER TABLE "ReminderDeliveryAttempt" ADD CONSTRAINT "ReminderDeliveryAttempt_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ScheduledMessage_organizationId_fkey') THEN
    ALTER TABLE "ScheduledMessage" ADD CONSTRAINT "ScheduledMessage_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ScheduledMessage_contactId_fkey') THEN
    ALTER TABLE "ScheduledMessage" ADD CONSTRAINT "ScheduledMessage_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "Contact"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ScheduledMessage_conversationId_fkey') THEN
    ALTER TABLE "ScheduledMessage" ADD CONSTRAINT "ScheduledMessage_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "Conversation"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ScheduledMessage_createdByUserId_fkey') THEN
    ALTER TABLE "ScheduledMessage" ADD CONSTRAINT "ScheduledMessage_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ScheduledMessage_assignedUserId_fkey') THEN
    ALTER TABLE "ScheduledMessage" ADD CONSTRAINT "ScheduledMessage_assignedUserId_fkey" FOREIGN KEY ("assignedUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'AutomationEnrollment_organizationId_fkey') THEN
    ALTER TABLE "AutomationEnrollment" ADD CONSTRAINT "AutomationEnrollment_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'AutomationEnrollment_automationId_fkey') THEN
    ALTER TABLE "AutomationEnrollment" ADD CONSTRAINT "AutomationEnrollment_automationId_fkey" FOREIGN KEY ("automationId") REFERENCES "Automation"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'AutomationEnrollment_contactId_fkey') THEN
    ALTER TABLE "AutomationEnrollment" ADD CONSTRAINT "AutomationEnrollment_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "Contact"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Notification_organizationId_fkey') THEN
    ALTER TABLE "Notification" ADD CONSTRAINT "Notification_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Notification_userId_fkey') THEN
    ALTER TABLE "Notification" ADD CONSTRAINT "Notification_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Notification_contactId_fkey') THEN
    ALTER TABLE "Notification" ADD CONSTRAINT "Notification_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "Contact"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Notification_reminderId_fkey') THEN
    ALTER TABLE "Notification" ADD CONSTRAINT "Notification_reminderId_fkey" FOREIGN KEY ("reminderId") REFERENCES "Reminder"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;
