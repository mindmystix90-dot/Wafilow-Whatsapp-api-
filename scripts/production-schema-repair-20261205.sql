-- ==============================================================================
-- WAFILOW — SAFE PRODUCTION DATABASE SCHEMA REPAIR MIGRATION
-- ==============================================================================
-- Purpose:
--   Safely brings the production Neon PostgreSQL schema into parity with
--   prisma/schema.prisma for the unapplied migration
--   `20261205000000_add_media_team_invites_and_workflow_graph`.
--
-- Objects Added (Strictly Additive & Idempotent):
--   1. Table "public"."MediaAsset" (+ PK, 1 unique index, 3 indexes, 2 FKs)
--   2. Table "public"."TeamInvite" (+ PK, 1 unique index, 3 indexes, 2 FKs)
--   3. Columns on "public"."Message":
--        - "mediaAssetId"  TEXT (nullable)
--        - "mediaId"       TEXT (nullable)
--        - "mediaUrl"      TEXT (nullable)
--        - "mediaMimeType" TEXT (nullable)
--        - "mediaFileName" TEXT (nullable)
--      + Index "Message_mediaAssetId_idx"
--      + FK    "Message_mediaAssetId_fkey" -> "MediaAsset"("id") ON DELETE SET NULL
--   4. Columns on "public"."Automation":
--        - "workflowGraph" TEXT (nullable)
--        - "version"       INTEGER NOT NULL DEFAULT 1
--        - "timezone"      TEXT NOT NULL DEFAULT 'UTC'
--   5. Default alignment (metadata-only, NEW rows only; existing rows untouched):
--        - "Organization"."planTier"  SET DEFAULT 'trial'
--        - "TenantBilling"."planTier" SET DEFAULT 'trial'
--
-- Safety Guarantees:
--   - Runs inside a single atomic transaction (BEGIN ... COMMIT) with lock_timeout
--     and statement_timeout guards so it never hangs production traffic.
--   - Strictly additive: ZERO DROP, TRUNCATE, DELETE, or UPDATE on customer rows.
--   - Does NOT create or fabricate entries in "_prisma_migrations".
--   - Safe to re-run (fully idempotent via IF NOT EXISTS and pg_constraint checks).
--   - Validates parent table existence, column types, and FK referential integrity
--     before committing.
--
-- MANDATORY PRE-EXECUTION REQUIREMENT:
--   1. Create a Neon backup branch or snapshot of the production branch BEFORE
--      running this script (e.g. `prod-backup-before-schema-repair-YYYYMMDD`).
--   2. Run `scripts/verify-production-schema-repair.sql` first (read-only) to
--      capture baseline row counts and missing-object inventory.
--   3. Test this script on a temporary Neon clone branch first if desired.
--   4. Execute this script in Neon SQL Editor or psql against production.
--   5. Re-run `scripts/verify-production-schema-repair.sql` and refresh
--      `/admin/dashboard` to verify parity and unchanged customer row counts.
-- ==============================================================================

BEGIN;

-- Abort safely instead of queueing behind long-running production queries
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

-- ------------------------------------------------------------------------------
-- PRE-FLIGHT GUARD: Verify Required Parent Tables Exist in `public` Schema
-- ------------------------------------------------------------------------------
DO $$
DECLARE
    missing_parents TEXT := '';
BEGIN
    IF to_regclass('public."Organization"') IS NULL THEN
        missing_parents := missing_parents || 'Organization ';
    END IF;
    IF to_regclass('public."User"') IS NULL THEN
        missing_parents := missing_parents || 'User ';
    END IF;
    IF to_regclass('public."Automation"') IS NULL THEN
        missing_parents := missing_parents || 'Automation ';
    END IF;
    IF to_regclass('public."Message"') IS NULL THEN
        missing_parents := missing_parents || 'Message ';
    END IF;

    IF missing_parents <> '' THEN
        RAISE EXCEPTION 'SAFETY HALT: Required parent table(s) missing in public schema: %. Confirm you are connected to the Wafilow database before retrying.', trim(missing_parents);
    END IF;

    RAISE NOTICE 'Pre-flight parent table check passed (Organization, User, Automation, Message present).';
END $$;

-- ------------------------------------------------------------------------------
-- STEP 1: Create Table "public"."MediaAsset"
-- Matches prisma/schema.prisma model MediaAsset
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS "public"."MediaAsset" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "uploadedByUserId" TEXT,
    "folder" TEXT NOT NULL DEFAULT 'General',
    "fileName" TEXT NOT NULL,
    "storageKey" TEXT NOT NULL,
    "storageProvider" TEXT NOT NULL DEFAULT 'r2',
    "mimeType" TEXT NOT NULL,
    "fileSize" INTEGER NOT NULL,
    "mediaType" TEXT NOT NULL,
    "metaMediaId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MediaAsset_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "MediaAsset_storageKey_key"
    ON "public"."MediaAsset"("storageKey");

CREATE INDEX IF NOT EXISTS "MediaAsset_organizationId_createdAt_idx"
    ON "public"."MediaAsset"("organizationId", "createdAt" DESC);

CREATE INDEX IF NOT EXISTS "MediaAsset_organizationId_mediaType_idx"
    ON "public"."MediaAsset"("organizationId", "mediaType");

CREATE INDEX IF NOT EXISTS "MediaAsset_organizationId_folder_idx"
    ON "public"."MediaAsset"("organizationId", "folder");

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint c
        JOIN pg_class t ON t.oid = c.conrelid
        JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = 'public'
          AND t.relname = 'MediaAsset'
          AND c.conname = 'MediaAsset_organizationId_fkey'
          AND c.contype = 'f'
    ) THEN
        ALTER TABLE "public"."MediaAsset"
            ADD CONSTRAINT "MediaAsset_organizationId_fkey"
            FOREIGN KEY ("organizationId")
            REFERENCES "public"."Organization"("id")
            ON DELETE CASCADE ON UPDATE CASCADE;
        RAISE NOTICE 'Added foreign key MediaAsset_organizationId_fkey';
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint c
        JOIN pg_class t ON t.oid = c.conrelid
        JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = 'public'
          AND t.relname = 'MediaAsset'
          AND c.conname = 'MediaAsset_uploadedByUserId_fkey'
          AND c.contype = 'f'
    ) THEN
        ALTER TABLE "public"."MediaAsset"
            ADD CONSTRAINT "MediaAsset_uploadedByUserId_fkey"
            FOREIGN KEY ("uploadedByUserId")
            REFERENCES "public"."User"("id")
            ON DELETE SET NULL ON UPDATE CASCADE;
        RAISE NOTICE 'Added foreign key MediaAsset_uploadedByUserId_fkey';
    END IF;
END $$;

-- ------------------------------------------------------------------------------
-- STEP 2: Create Table "public"."TeamInvite"
-- Matches prisma/schema.prisma model TeamInvite
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS "public"."TeamInvite" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "role" TEXT NOT NULL DEFAULT 'agent',
    "tokenHash" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "invitedByUserId" TEXT,
    "invitedByEmail" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "acceptedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TeamInvite_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "TeamInvite_tokenHash_key"
    ON "public"."TeamInvite"("tokenHash");

CREATE INDEX IF NOT EXISTS "TeamInvite_organizationId_status_idx"
    ON "public"."TeamInvite"("organizationId", "status");

CREATE INDEX IF NOT EXISTS "TeamInvite_organizationId_email_idx"
    ON "public"."TeamInvite"("organizationId", "email");

CREATE INDEX IF NOT EXISTS "TeamInvite_expiresAt_idx"
    ON "public"."TeamInvite"("expiresAt");

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint c
        JOIN pg_class t ON t.oid = c.conrelid
        JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = 'public'
          AND t.relname = 'TeamInvite'
          AND c.conname = 'TeamInvite_organizationId_fkey'
          AND c.contype = 'f'
    ) THEN
        ALTER TABLE "public"."TeamInvite"
            ADD CONSTRAINT "TeamInvite_organizationId_fkey"
            FOREIGN KEY ("organizationId")
            REFERENCES "public"."Organization"("id")
            ON DELETE CASCADE ON UPDATE CASCADE;
        RAISE NOTICE 'Added foreign key TeamInvite_organizationId_fkey';
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint c
        JOIN pg_class t ON t.oid = c.conrelid
        JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = 'public'
          AND t.relname = 'TeamInvite'
          AND c.conname = 'TeamInvite_invitedByUserId_fkey'
          AND c.contype = 'f'
    ) THEN
        ALTER TABLE "public"."TeamInvite"
            ADD CONSTRAINT "TeamInvite_invitedByUserId_fkey"
            FOREIGN KEY ("invitedByUserId")
            REFERENCES "public"."User"("id")
            ON DELETE SET NULL ON UPDATE CASCADE;
        RAISE NOTICE 'Added foreign key TeamInvite_invitedByUserId_fkey';
    END IF;
END $$;

-- ------------------------------------------------------------------------------
-- STEP 3: Add Missing Nullable Media Columns, Index & FK on "public"."Message"
-- Matches prisma/schema.prisma model Message (lines 222-236)
-- All 5 columns are nullable: existing Message rows are preserved untouched.
-- ------------------------------------------------------------------------------
ALTER TABLE "public"."Message" ADD COLUMN IF NOT EXISTS "mediaAssetId" TEXT;
ALTER TABLE "public"."Message" ADD COLUMN IF NOT EXISTS "mediaId" TEXT;
ALTER TABLE "public"."Message" ADD COLUMN IF NOT EXISTS "mediaUrl" TEXT;
ALTER TABLE "public"."Message" ADD COLUMN IF NOT EXISTS "mediaMimeType" TEXT;
ALTER TABLE "public"."Message" ADD COLUMN IF NOT EXISTS "mediaFileName" TEXT;

-- Validate column types in case any column pre-existed with a conflicting type
DO $$
DECLARE
    col_name TEXT;
    actual_type TEXT;
BEGIN
    FOREACH col_name IN ARRAY ARRAY['mediaAssetId', 'mediaId', 'mediaUrl', 'mediaMimeType', 'mediaFileName']
    LOOP
        SELECT data_type INTO actual_type
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'Message'
          AND column_name = col_name;

        IF actual_type IS DISTINCT FROM 'text' THEN
            RAISE EXCEPTION 'TYPE CONFLICT: Message.% has type "%" (expected "text"). Rolling back safely.', col_name, actual_type;
        END IF;
    END LOOP;
END $$;

CREATE INDEX IF NOT EXISTS "Message_mediaAssetId_idx"
    ON "public"."Message"("mediaAssetId");

DO $$
DECLARE
    orphan_count BIGINT := 0;
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint c
        JOIN pg_class t ON t.oid = c.conrelid
        JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = 'public'
          AND t.relname = 'Message'
          AND c.conname = 'Message_mediaAssetId_fkey'
          AND c.contype = 'f'
    ) THEN
        -- Safety check: ensure no non-NULL Message.mediaAssetId references a missing MediaAsset
        SELECT COUNT(*) INTO orphan_count
        FROM "public"."Message" m
        WHERE m."mediaAssetId" IS NOT NULL
          AND NOT EXISTS (
              SELECT 1 FROM "public"."MediaAsset" ma WHERE ma."id" = m."mediaAssetId"
          );

        IF orphan_count > 0 THEN
            RAISE EXCEPTION 'SAFETY HALT: Found % Message row(s) with non-NULL mediaAssetId not matching MediaAsset. Resolve manually before adding Message_mediaAssetId_fkey.', orphan_count;
        END IF;

        ALTER TABLE "public"."Message"
            ADD CONSTRAINT "Message_mediaAssetId_fkey"
            FOREIGN KEY ("mediaAssetId")
            REFERENCES "public"."MediaAsset"("id")
            ON DELETE SET NULL ON UPDATE CASCADE;
        RAISE NOTICE 'Added foreign key Message_mediaAssetId_fkey';
    END IF;
END $$;

-- ------------------------------------------------------------------------------
-- STEP 4: Add Missing Visual Workflow Columns on "public"."Automation"
-- Matches prisma/schema.prisma model Automation (lines 438-440)
-- In PostgreSQL 11+ (Neon), ADD COLUMN ... NOT NULL DEFAULT <const> is a fast
-- metadata-only operation that supplies defaults for existing rows without
-- rewriting the table or modifying existing column values.
-- ------------------------------------------------------------------------------
ALTER TABLE "public"."Automation" ADD COLUMN IF NOT EXISTS "workflowGraph" TEXT;
ALTER TABLE "public"."Automation" ADD COLUMN IF NOT EXISTS "version" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "public"."Automation" ADD COLUMN IF NOT EXISTS "timezone" TEXT NOT NULL DEFAULT 'UTC';

-- Validate column types on Automation
DO $$
DECLARE
    t_graph TEXT;
    t_version TEXT;
    t_tz TEXT;
BEGIN
    SELECT data_type INTO t_graph FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'Automation' AND column_name = 'workflowGraph';

    SELECT data_type INTO t_version FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'Automation' AND column_name = 'version';

    SELECT data_type INTO t_tz FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'Automation' AND column_name = 'timezone';

    IF t_graph IS DISTINCT FROM 'text' THEN
        RAISE EXCEPTION 'TYPE CONFLICT: Automation.workflowGraph has type "%" (expected "text"). Rolling back safely.', t_graph;
    END IF;
    IF t_version IS DISTINCT FROM 'integer' THEN
        RAISE EXCEPTION 'TYPE CONFLICT: Automation.version has type "%" (expected "integer"). Rolling back safely.', t_version;
    END IF;
    IF t_tz IS DISTINCT FROM 'text' THEN
        RAISE EXCEPTION 'TYPE CONFLICT: Automation.timezone has type "%" (expected "text"). Rolling back safely.', t_tz;
    END IF;
END $$;

-- ------------------------------------------------------------------------------
-- STEP 5: Metadata-Only Default Parity for Future Rows (Existing Rows Untouched)
-- Matches prisma/schema.prisma Organization.planTier & TenantBilling.planTier
-- ------------------------------------------------------------------------------
DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'Organization' AND column_name = 'planTier'
    ) THEN
        ALTER TABLE "public"."Organization" ALTER COLUMN "planTier" SET DEFAULT 'trial';
    END IF;

    IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'TenantBilling' AND column_name = 'planTier'
    ) THEN
        ALTER TABLE "public"."TenantBilling" ALTER COLUMN "planTier" SET DEFAULT 'trial';
    END IF;
END $$;

COMMIT;
