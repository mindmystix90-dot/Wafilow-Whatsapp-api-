-- ==============================================================================
-- WAFILOW — READ-ONLY PRODUCTION SCHEMA REPAIR VERIFICATION SCRIPT
-- ==============================================================================
-- Purpose:
--   100% read-only audit to run BEFORE and AFTER executing
--   `scripts/production-schema-repair-20261205.sql`.
--   Verifies:
--     1. Connection identity & active database/branch
--     2. Presence of MediaAsset & TeamInvite tables
--     3. Presence, data types, nullability, and defaults of all repaired columns
--        on Automation and Message
--     4. Presence of all expected unique indexes, secondary indexes, and FKs
--     5. Exact live row counts on existing customer tables (before/after parity)
--     6. Non-invasive check of `_prisma_migrations` presence (read-only)
--
-- SAFETY: Zero DDL, zero DML, zero writes, zero customer PII returned.
-- ==============================================================================

-- 1. Connection & Branch Identity
SELECT
    current_setting('neon.branch_name', true) AS active_neon_branch,
    current_database() AS database_name,
    current_user AS connected_user,
    now() AS audited_at;

-- 2. Required Tables Check (MediaAsset, TeamInvite + Core Tables)
SELECT
    expected.table_name,
    CASE
        WHEN to_regclass(format('public."%s"', expected.table_name)) IS NOT NULL
        THEN 'PRESENT'
        ELSE 'MISSING'
    END AS status
FROM (
    VALUES
        ('MediaAsset'),
        ('TeamInvite'),
        ('Automation'),
        ('Message'),
        ('Conversation'),
        ('Contact'),
        ('Organization'),
        ('User')
) AS expected(table_name)
ORDER BY expected.table_name;

-- 3. Repaired Columns Audit (Types, Nullability, Defaults)
SELECT
    req.table_name,
    req.column_name,
    req.expected_type,
    req.expected_nullable,
    CASE
        WHEN c.column_name IS NULL THEN 'MISSING'
        WHEN c.data_type <> req.expected_type THEN 'TYPE_MISMATCH (' || c.data_type || ')'
        WHEN c.is_nullable <> req.expected_nullable THEN 'NULLABILITY_MISMATCH (' || c.is_nullable || ')'
        ELSE 'OK'
    END AS audit_status,
    c.data_type AS actual_type,
    c.is_nullable AS actual_nullable,
    c.column_default AS actual_default
FROM (
    VALUES
        ('Automation', 'workflowGraph', 'text', 'YES'),
        ('Automation', 'version', 'integer', 'NO'),
        ('Automation', 'timezone', 'text', 'NO'),
        ('Message', 'mediaAssetId', 'text', 'YES'),
        ('Message', 'mediaId', 'text', 'YES'),
        ('Message', 'mediaUrl', 'text', 'YES'),
        ('Message', 'mediaMimeType', 'text', 'YES'),
        ('Message', 'mediaFileName', 'text', 'YES'),
        ('MediaAsset', 'id', 'text', 'NO'),
        ('MediaAsset', 'organizationId', 'text', 'NO'),
        ('MediaAsset', 'storageKey', 'text', 'NO'),
        ('MediaAsset', 'fileSize', 'integer', 'NO'),
        ('TeamInvite', 'id', 'text', 'NO'),
        ('TeamInvite', 'organizationId', 'text', 'NO'),
        ('TeamInvite', 'tokenHash', 'text', 'NO'),
        ('TeamInvite', 'expiresAt', 'timestamp without time zone', 'NO')
) AS req(table_name, column_name, expected_type, expected_nullable)
LEFT JOIN information_schema.columns c
    ON c.table_schema = 'public'
   AND c.table_name = req.table_name
   AND c.column_name = req.column_name
ORDER BY req.table_name, req.column_name;

-- 4. Required Indexes Audit
SELECT
    req.table_name,
    req.index_name,
    CASE
        WHEN idx.indexname IS NOT NULL THEN 'PRESENT'
        ELSE 'MISSING'
    END AS status
FROM (
    VALUES
        ('MediaAsset', 'MediaAsset_pkey'),
        ('MediaAsset', 'MediaAsset_storageKey_key'),
        ('MediaAsset', 'MediaAsset_organizationId_createdAt_idx'),
        ('MediaAsset', 'MediaAsset_organizationId_mediaType_idx'),
        ('MediaAsset', 'MediaAsset_organizationId_folder_idx'),
        ('TeamInvite', 'TeamInvite_pkey'),
        ('TeamInvite', 'TeamInvite_tokenHash_key'),
        ('TeamInvite', 'TeamInvite_organizationId_status_idx'),
        ('TeamInvite', 'TeamInvite_organizationId_email_idx'),
        ('TeamInvite', 'TeamInvite_expiresAt_idx'),
        ('Message', 'Message_mediaAssetId_idx')
) AS req(table_name, index_name)
LEFT JOIN pg_indexes idx
    ON idx.schemaname = 'public'
   AND idx.tablename = req.table_name
   AND idx.indexname = req.index_name
ORDER BY req.table_name, req.index_name;

-- 5. Required Foreign Key Constraints Audit
SELECT
    req.table_name,
    req.constraint_name,
    CASE
        WHEN c.conname IS NOT NULL THEN 'PRESENT'
        ELSE 'MISSING'
    END AS status
FROM (
    VALUES
        ('MediaAsset', 'MediaAsset_organizationId_fkey'),
        ('MediaAsset', 'MediaAsset_uploadedByUserId_fkey'),
        ('TeamInvite', 'TeamInvite_organizationId_fkey'),
        ('TeamInvite', 'TeamInvite_invitedByUserId_fkey'),
        ('Message', 'Message_mediaAssetId_fkey')
) AS req(table_name, constraint_name)
LEFT JOIN (
    SELECT t.relname AS table_name, con.conname
    FROM pg_constraint con
    JOIN pg_class t ON t.oid = con.conrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
    WHERE n.nspname = 'public' AND con.contype = 'f'
) c
    ON c.table_name = req.table_name
   AND c.conname = req.constraint_name
ORDER BY req.table_name, req.constraint_name;

-- 6. Customer Data Preservation Row-Count Baseline (Compare Before vs After)
SELECT 'Organization' AS table_name, COUNT(*)::bigint AS row_count FROM "public"."Organization"
UNION ALL
SELECT 'User', COUNT(*)::bigint FROM "public"."User"
UNION ALL
SELECT 'WhatsAppConnection', COUNT(*)::bigint FROM "public"."WhatsAppConnection"
UNION ALL
SELECT 'Contact', COUNT(*)::bigint FROM "public"."Contact"
UNION ALL
SELECT 'Conversation', COUNT(*)::bigint FROM "public"."Conversation"
UNION ALL
SELECT 'Message', COUNT(*)::bigint FROM "public"."Message"
UNION ALL
SELECT 'Automation', COUNT(*)::bigint FROM "public"."Automation"
ORDER BY table_name;

-- 7. Read-Only Check of `_prisma_migrations` Presence
SELECT
    CASE
        WHEN to_regclass('public."_prisma_migrations"') IS NOT NULL
        THEN 'PRESENT'
        ELSE 'ABSENT (manual SQL workflow — do not fabricate history)'
    END AS prisma_migrations_table_status;
