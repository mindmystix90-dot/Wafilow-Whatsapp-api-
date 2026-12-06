-- Additive Migration: AI Platform Models
-- Safe for existing production databases: creates new tables, indexes, and foreign keys only.
-- Never drops or alters existing customer tables or data.

CREATE TABLE IF NOT EXISTS "AIConfiguration" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "provider" TEXT NOT NULL DEFAULT 'gemini',
    "model" TEXT NOT NULL DEFAULT 'gemini-4-hydrogen',
    "monthlyTokenLimit" INTEGER NOT NULL DEFAULT 500000,
    "monthlyRequestLimit" INTEGER NOT NULL DEFAULT 2000,
    "chatbotEnabled" BOOLEAN NOT NULL DEFAULT false,
    "assistantName" TEXT NOT NULL DEFAULT 'Wafilow Assistant',
    "personality" TEXT NOT NULL DEFAULT 'Helpful, concise, and polite customer support specialist.',
    "language" TEXT NOT NULL DEFAULT 'English',
    "tone" TEXT NOT NULL DEFAULT 'friendly',
    "businessDescription" TEXT,
    "policies" TEXT,
    "productsServices" TEXT,
    "fallbackResponse" TEXT NOT NULL DEFAULT 'Thank you for your message! Our team will get back to you shortly.',
    "handoffEnabled" BOOLEAN NOT NULL DEFAULT true,
    "handoffKeywords" TEXT NOT NULL DEFAULT 'human,agent,support,representative,manager,talk to someone',
    "handoffMessage" TEXT NOT NULL DEFAULT 'I am connecting you to a human team member right away.',
    "answerMode" TEXT NOT NULL DEFAULT 'all_messages',
    "operatingHours" TEXT NOT NULL DEFAULT 'Mon-Fri 09:00-18:00',
    "timezone" TEXT NOT NULL DEFAULT 'UTC',
    "allowedBehavior" TEXT NOT NULL DEFAULT 'Answer strictly based on the business profile and knowledge base. Never invent prices, policies, or order statuses.',
    "templateOutsideWindow" TEXT,
    "updatedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AIConfiguration_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "AIUsage" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "userId" TEXT,
    "feature" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "promptTokens" INTEGER NOT NULL DEFAULT 0,
    "completionTokens" INTEGER NOT NULL DEFAULT 0,
    "totalTokens" INTEGER NOT NULL DEFAULT 0,
    "estimatedCostUsd" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "latencyMs" INTEGER NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'success',
    "errorCode" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AIUsage_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "AIKnowledgeDocument" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "category" TEXT NOT NULL DEFAULT 'General',
    "content" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AIKnowledgeDocument_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "AIKnowledgeEntry" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "documentId" TEXT,
    "question" TEXT NOT NULL,
    "answer" TEXT NOT NULL,
    "keywords" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AIKnowledgeEntry_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "AIConversationState" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "contactId" TEXT NOT NULL,
    "environment" TEXT NOT NULL DEFAULT 'production',
    "handoffActive" BOOLEAN NOT NULL DEFAULT false,
    "handoffReason" TEXT,
    "handoffAt" TIMESTAMP(3),
    "optedOut" BOOLEAN NOT NULL DEFAULT false,
    "lastProcessedInboundWamId" TEXT,
    "lastBotReplyWamId" TEXT,
    "lastIntent" TEXT,
    "lastSentiment" TEXT,
    "leadQualification" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AIConversationState_pkey" PRIMARY KEY ("id")
);

-- Indexes
CREATE UNIQUE INDEX IF NOT EXISTS "AIConfiguration_organizationId_key" ON "AIConfiguration"("organizationId");
CREATE INDEX IF NOT EXISTS "AIConfiguration_enabled_chatbotEnabled_idx" ON "AIConfiguration"("enabled", "chatbotEnabled");

CREATE INDEX IF NOT EXISTS "AIUsage_organizationId_createdAt_idx" ON "AIUsage"("organizationId", "createdAt" DESC);
CREATE INDEX IF NOT EXISTS "AIUsage_organizationId_feature_createdAt_idx" ON "AIUsage"("organizationId", "feature", "createdAt" DESC);
CREATE INDEX IF NOT EXISTS "AIUsage_provider_createdAt_idx" ON "AIUsage"("provider", "createdAt" DESC);
CREATE INDEX IF NOT EXISTS "AIUsage_status_idx" ON "AIUsage"("status");

CREATE INDEX IF NOT EXISTS "AIKnowledgeDocument_organizationId_isActive_idx" ON "AIKnowledgeDocument"("organizationId", "isActive");
CREATE INDEX IF NOT EXISTS "AIKnowledgeDocument_organizationId_updatedAt_idx" ON "AIKnowledgeDocument"("organizationId", "updatedAt" DESC);

CREATE INDEX IF NOT EXISTS "AIKnowledgeEntry_organizationId_isActive_idx" ON "AIKnowledgeEntry"("organizationId", "isActive");
CREATE INDEX IF NOT EXISTS "AIKnowledgeEntry_documentId_idx" ON "AIKnowledgeEntry"("documentId");

CREATE UNIQUE INDEX IF NOT EXISTS "AIConversationState_organizationId_contactId_environment_key" ON "AIConversationState"("organizationId", "contactId", "environment");
CREATE INDEX IF NOT EXISTS "AIConversationState_organizationId_handoffActive_idx" ON "AIConversationState"("organizationId", "handoffActive");
CREATE INDEX IF NOT EXISTS "AIConversationState_contactId_idx" ON "AIConversationState"("contactId");

-- Foreign Keys (idempotent DO blocks)
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'AIConfiguration_organizationId_fkey') THEN
        ALTER TABLE "AIConfiguration"
            ADD CONSTRAINT "AIConfiguration_organizationId_fkey"
            FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'AIUsage_organizationId_fkey') THEN
        ALTER TABLE "AIUsage"
            ADD CONSTRAINT "AIUsage_organizationId_fkey"
            FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'AIKnowledgeDocument_organizationId_fkey') THEN
        ALTER TABLE "AIKnowledgeDocument"
            ADD CONSTRAINT "AIKnowledgeDocument_organizationId_fkey"
            FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'AIKnowledgeEntry_organizationId_fkey') THEN
        ALTER TABLE "AIKnowledgeEntry"
            ADD CONSTRAINT "AIKnowledgeEntry_organizationId_fkey"
            FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'AIKnowledgeEntry_documentId_fkey') THEN
        ALTER TABLE "AIKnowledgeEntry"
            ADD CONSTRAINT "AIKnowledgeEntry_documentId_fkey"
            FOREIGN KEY ("documentId") REFERENCES "AIKnowledgeDocument"("id") ON DELETE SET NULL ON UPDATE CASCADE;
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'AIConversationState_organizationId_fkey') THEN
        ALTER TABLE "AIConversationState"
            ADD CONSTRAINT "AIConversationState_organizationId_fkey"
            FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'AIConversationState_contactId_fkey') THEN
        ALTER TABLE "AIConversationState"
            ADD CONSTRAINT "AIConversationState_contactId_fkey"
            FOREIGN KEY ("contactId") REFERENCES "Contact"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
END $$;
