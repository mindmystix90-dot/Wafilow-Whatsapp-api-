-- Additive production-safe migration:
-- 1. Adds private MediaAsset table for customer Media Library
-- 2. Adds TeamInvite table for Workspace Team & Agent invitations
-- 3. Adds nullable media metadata columns to Message
-- 4. Adds visual workflowGraph, version, and timezone columns to Automation
-- 5. Updates default planTier on Organization/TenantBilling for NEW rows only (existing rows untouched)
--
-- Non-destructive: No tables dropped, no columns dropped, no existing rows modified.

-- 1. Create MediaAsset table
CREATE TABLE IF NOT EXISTS "MediaAsset" (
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

CREATE UNIQUE INDEX IF NOT EXISTS "MediaAsset_storageKey_key" ON "MediaAsset"("storageKey");
CREATE INDEX IF NOT EXISTS "MediaAsset_organizationId_createdAt_idx" ON "MediaAsset"("organizationId", "createdAt" DESC);
CREATE INDEX IF NOT EXISTS "MediaAsset_organizationId_mediaType_idx" ON "MediaAsset"("organizationId", "mediaType");
CREATE INDEX IF NOT EXISTS "MediaAsset_organizationId_folder_idx" ON "MediaAsset"("organizationId", "folder");

DO $$
BEGIN
    ALTER TABLE "MediaAsset"
        ADD CONSTRAINT "MediaAsset_organizationId_fkey"
        FOREIGN KEY ("organizationId") REFERENCES "Organization"("id")
        ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
    ALTER TABLE "MediaAsset"
        ADD CONSTRAINT "MediaAsset_uploadedByUserId_fkey"
        FOREIGN KEY ("uploadedByUserId") REFERENCES "User"("id")
        ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;

-- 2. Create TeamInvite table
CREATE TABLE IF NOT EXISTS "TeamInvite" (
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

CREATE UNIQUE INDEX IF NOT EXISTS "TeamInvite_tokenHash_key" ON "TeamInvite"("tokenHash");
CREATE INDEX IF NOT EXISTS "TeamInvite_organizationId_status_idx" ON "TeamInvite"("organizationId", "status");
CREATE INDEX IF NOT EXISTS "TeamInvite_organizationId_email_idx" ON "TeamInvite"("organizationId", "email");
CREATE INDEX IF NOT EXISTS "TeamInvite_expiresAt_idx" ON "TeamInvite"("expiresAt");

DO $$
BEGIN
    ALTER TABLE "TeamInvite"
        ADD CONSTRAINT "TeamInvite_organizationId_fkey"
        FOREIGN KEY ("organizationId") REFERENCES "Organization"("id")
        ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
    ALTER TABLE "TeamInvite"
        ADD CONSTRAINT "TeamInvite_invitedByUserId_fkey"
        FOREIGN KEY ("invitedByUserId") REFERENCES "User"("id")
        ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;

-- 3. Add nullable media metadata columns to Message
ALTER TABLE "Message" ADD COLUMN IF NOT EXISTS "mediaAssetId" TEXT;
ALTER TABLE "Message" ADD COLUMN IF NOT EXISTS "mediaId" TEXT;
ALTER TABLE "Message" ADD COLUMN IF NOT EXISTS "mediaUrl" TEXT;
ALTER TABLE "Message" ADD COLUMN IF NOT EXISTS "mediaMimeType" TEXT;
ALTER TABLE "Message" ADD COLUMN IF NOT EXISTS "mediaFileName" TEXT;

CREATE INDEX IF NOT EXISTS "Message_mediaAssetId_idx" ON "Message"("mediaAssetId");

DO $$
BEGIN
    ALTER TABLE "Message"
        ADD CONSTRAINT "Message_mediaAssetId_fkey"
        FOREIGN KEY ("mediaAssetId") REFERENCES "MediaAsset"("id")
        ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;

-- 4. Add visual workflow graph columns to Automation
ALTER TABLE "Automation" ADD COLUMN IF NOT EXISTS "workflowGraph" TEXT;
ALTER TABLE "Automation" ADD COLUMN IF NOT EXISTS "version" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "Automation" ADD COLUMN IF NOT EXISTS "timezone" TEXT NOT NULL DEFAULT 'UTC';

-- 5. Align default planTier for newly inserted rows (does not mutate existing rows)
ALTER TABLE "Organization" ALTER COLUMN "planTier" SET DEFAULT 'trial';
ALTER TABLE "TenantBilling" ALTER COLUMN "planTier" SET DEFAULT 'trial';
