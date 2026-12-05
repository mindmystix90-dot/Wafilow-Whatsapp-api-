-- Additive, idempotent migration for Wafilow Automation Engine and Conversation Assignment.
-- Safe to run on production Neon PostgreSQL after previous migrations. Does not alter or drop existing data.

-- 1. Add optional Conversation.assignedUserId for conversation assignment trigger & action
ALTER TABLE "public"."Conversation"
  ADD COLUMN IF NOT EXISTS "assignedUserId" TEXT;

CREATE INDEX IF NOT EXISTS "Conversation_organizationId_assignedUserId_idx"
  ON "public"."Conversation"("organizationId", "assignedUserId");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'Conversation_assignedUserId_fkey'
      AND conrelid = 'public."Conversation"'::regclass
  ) THEN
    ALTER TABLE "public"."Conversation"
      ADD CONSTRAINT "Conversation_assignedUserId_fkey"
      FOREIGN KEY ("assignedUserId")
      REFERENCES "public"."User"("id")
      ON DELETE SET NULL
      ON UPDATE CASCADE;
  END IF;
END $$;

-- 2. Create Automation workflow table
CREATE TABLE IF NOT EXISTS "public"."Automation" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "description" TEXT,
  "status" TEXT NOT NULL DEFAULT 'paused',
  "triggerType" TEXT NOT NULL,
  "triggerConfig" TEXT NOT NULL DEFAULT '{}',
  "conditions" TEXT NOT NULL DEFAULT '{"combinator":"all","rules":[]}',
  "actions" TEXT NOT NULL DEFAULT '[]',
  "maxRetries" INTEGER NOT NULL DEFAULT 3,
  "runCount" INTEGER NOT NULL DEFAULT 0,
  "lastRunAt" TIMESTAMP(3),
  "createdBy" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "Automation_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "Automation_organizationId_status_triggerType_idx"
  ON "public"."Automation"("organizationId", "status", "triggerType");

CREATE INDEX IF NOT EXISTS "Automation_organizationId_updatedAt_idx"
  ON "public"."Automation"("organizationId", "updatedAt" DESC);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'Automation_organizationId_fkey'
      AND conrelid = 'public."Automation"'::regclass
  ) THEN
    ALTER TABLE "public"."Automation"
      ADD CONSTRAINT "Automation_organizationId_fkey"
      FOREIGN KEY ("organizationId")
      REFERENCES "public"."Organization"("id")
      ON DELETE CASCADE
      ON UPDATE CASCADE;
  END IF;
END $$;

-- 3. Create AutomationExecution audit & idempotency log table
CREATE TABLE IF NOT EXISTS "public"."AutomationExecution" (
  "id" TEXT NOT NULL,
  "automationId" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "triggerType" TEXT NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "eventId" TEXT,
  "contactId" TEXT,
  "conversationId" TEXT,
  "status" TEXT NOT NULL DEFAULT 'running',
  "isTest" BOOLEAN NOT NULL DEFAULT false,
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "maxAttempts" INTEGER NOT NULL DEFAULT 3,
  "matchedConditions" BOOLEAN NOT NULL DEFAULT true,
  "actionsExecuted" INTEGER NOT NULL DEFAULT 0,
  "actionsSucceeded" INTEGER NOT NULL DEFAULT 0,
  "actionResults" TEXT NOT NULL DEFAULT '[]',
  "errorMessage" TEXT,
  "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "completedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "AutomationExecution_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "AutomationExecution_idempotencyKey_key"
  ON "public"."AutomationExecution"("idempotencyKey");

CREATE INDEX IF NOT EXISTS "AutomationExecution_automationId_createdAt_idx"
  ON "public"."AutomationExecution"("automationId", "createdAt" DESC);

CREATE INDEX IF NOT EXISTS "AutomationExecution_organizationId_createdAt_idx"
  ON "public"."AutomationExecution"("organizationId", "createdAt" DESC);

CREATE INDEX IF NOT EXISTS "AutomationExecution_organizationId_status_idx"
  ON "public"."AutomationExecution"("organizationId", "status");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'AutomationExecution_automationId_fkey'
      AND conrelid = 'public."AutomationExecution"'::regclass
  ) THEN
    ALTER TABLE "public"."AutomationExecution"
      ADD CONSTRAINT "AutomationExecution_automationId_fkey"
      FOREIGN KEY ("automationId")
      REFERENCES "public"."Automation"("id")
      ON DELETE CASCADE
      ON UPDATE CASCADE;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'AutomationExecution_organizationId_fkey'
      AND conrelid = 'public."AutomationExecution"'::regclass
  ) THEN
    ALTER TABLE "public"."AutomationExecution"
      ADD CONSTRAINT "AutomationExecution_organizationId_fkey"
      FOREIGN KEY ("organizationId")
      REFERENCES "public"."Organization"("id")
      ON DELETE CASCADE
      ON UPDATE CASCADE;
  END IF;
END $$;
