import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { normalizeSchemaHealthStatus } from "../lib/admin-dashboard-helpers";

const ROOT = process.cwd();
const REPAIR_SQL_PATH = path.join(ROOT, "scripts/production-schema-repair-20261205.sql");
const VERIFY_SQL_PATH = path.join(ROOT, "scripts/verify-production-schema-repair.sql");
const PRISMA_SCHEMA_PATH = path.join(ROOT, "prisma/schema.prisma");
const ORIGINAL_MIGRATION_PATH = path.join(
  ROOT,
  "prisma/migrations/20261205000000_add_media_team_invites_and_workflow_graph/migration.sql"
);
const SCHEMA_STATUS_ROUTE_PATH = path.join(ROOT, "app/api/admin/schema-status/route.ts");
const ADMIN_DASHBOARD_PATH = path.join(ROOT, "app/admin/dashboard/page.tsx");

function stripSqlComments(sql: string): string {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .map((line) => line.replace(/--.*$/, ""))
    .join("\n");
}

function extractPrismaModelBlock(schemaText: string, modelName: string): string {
  const regex = new RegExp(`model\\s+${modelName}\\s*\\{([\\s\\S]*?)\\n\\}`, "m");
  const match = schemaText.match(regex);
  assert.ok(match, `Model ${modelName} must exist in prisma/schema.prisma`);
  return match[1];
}

test("Production Schema Repair SQL — Safety, Idempotency & Prisma Parity", async (t) => {
  const rawRepairSql = fs.readFileSync(REPAIR_SQL_PATH, "utf8");
  const cleanRepairSql = stripSqlComments(rawRepairSql);
  const rawVerifySql = fs.readFileSync(VERIFY_SQL_PATH, "utf8");
  const cleanVerifySql = stripSqlComments(rawVerifySql);
  const prismaSchema = fs.readFileSync(PRISMA_SCHEMA_PATH, "utf8");
  const originalMigrationSql = fs.readFileSync(ORIGINAL_MIGRATION_PATH, "utf8");

  await t.test("1. Repair SQL is atomic, lock-safe, and strictly non-destructive", () => {
    assert.match(cleanRepairSql, /\bBEGIN\s*;/i, "Must run inside an explicit BEGIN transaction");
    assert.match(cleanRepairSql, /\bCOMMIT\s*;/i, "Must close with an explicit COMMIT");
    assert.match(cleanRepairSql, /SET\s+LOCAL\s+lock_timeout\s*=/i, "Must guard against lock waits");
    assert.match(
      cleanRepairSql,
      /SET\s+LOCAL\s+statement_timeout\s*=/i,
      "Must guard against runaway statements"
    );

    // Strictly zero destructive DDL/DML statements
    const forbiddenPatterns: Array<[string, RegExp]> = [
      ["DROP TABLE", /\bDROP\s+TABLE\b/i],
      ["DROP COLUMN", /\bDROP\s+COLUMN\b/i],
      ["DROP CONSTRAINT", /\bDROP\s+CONSTRAINT\b/i],
      ["DROP INDEX", /\bDROP\s+INDEX\b/i],
      ["TRUNCATE", /\bTRUNCATE\b/i],
      ["DELETE FROM", /\bDELETE\s+FROM\b/i],
      ["UPDATE table", /(?<!ON\s)\bUPDATE\s+"?[A-Za-z_][A-Za-z0-9_."]*"?\s+SET\b/i],
      ["RENAME TO", /\bRENAME\s+TO\b/i],
      ["INSERT INTO", /\bINSERT\s+INTO\b/i],
      ["_prisma_migrations reference", /_prisma_migrations/i],
    ];

    for (const [label, regex] of forbiddenPatterns) {
      assert.equal(
        regex.test(cleanRepairSql),
        false,
        `Repair SQL must NEVER contain destructive or history-fabricating operation: ${label}`
      );
    }
  });

  await t.test("2. Repair SQL is fully idempotent across every CREATE/ALTER/INDEX/FK", () => {
    // Every CREATE TABLE must use IF NOT EXISTS
    const createTableMatches = cleanRepairSql.match(/\bCREATE\s+TABLE\b[^\n]*/gi) || [];
    assert.equal(createTableMatches.length, 2, "Should create exactly MediaAsset and TeamInvite");
    for (const stmt of createTableMatches) {
      assert.match(stmt, /CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS/i, `Non-idempotent statement: ${stmt}`);
    }

    // Every ADD COLUMN must use IF NOT EXISTS
    const addColMatches = cleanRepairSql.match(/\bADD\s+COLUMN\b[^\n]*/gi) || [];
    assert.equal(
      addColMatches.length,
      8,
      "Should add 5 Message media columns + 3 Automation workflow columns"
    );
    for (const stmt of addColMatches) {
      assert.match(stmt, /ADD\s+COLUMN\s+IF\s+NOT\s+EXISTS/i, `Non-idempotent statement: ${stmt}`);
    }

    // Every CREATE [UNIQUE] INDEX must use IF NOT EXISTS
    const indexMatches = cleanRepairSql.match(/\bCREATE\s+(?:UNIQUE\s+)?INDEX\b[^\n]*/gi) || [];
    assert.equal(indexMatches.length, 9, "Should create all 9 indexes across MediaAsset, TeamInvite, Message");
    for (const stmt of indexMatches) {
      assert.match(
        stmt,
        /CREATE\s+(?:UNIQUE\s+)?INDEX\s+IF\s+NOT\s+EXISTS/i,
        `Non-idempotent index statement: ${stmt}`
      );
    }

    // Every FK must be guarded with pg_constraint existence check
    const fkNames = [
      "MediaAsset_organizationId_fkey",
      "MediaAsset_uploadedByUserId_fkey",
      "TeamInvite_organizationId_fkey",
      "TeamInvite_invitedByUserId_fkey",
      "Message_mediaAssetId_fkey",
    ];
    for (const fk of fkNames) {
      assert.match(
        cleanRepairSql,
        new RegExp(`c\\.conname\\s*=\\s*'${fk}'`),
        `FK ${fk} must be guarded via pg_constraint lookup`
      );
      assert.match(
        cleanRepairSql,
        new RegExp(`ADD\\s+CONSTRAINT\\s+"${fk}"`),
        `FK ${fk} must be added`
      );
    }

    // Pre-flight parent-table and orphan checks must exist
    assert.match(cleanRepairSql, /to_regclass\('public\."Organization"'\)/);
    assert.match(cleanRepairSql, /to_regclass\('public\."User"'\)/);
    assert.match(cleanRepairSql, /to_regclass\('public\."Automation"'\)/);
    assert.match(cleanRepairSql, /to_regclass\('public\."Message"'\)/);
    assert.match(cleanRepairSql, /orphan_count/i, "Must verify no orphan Message.mediaAssetId rows before FK");
  });

  await t.test("3. Repair SQL matches Prisma schema & 20261205 migration definitions exactly", () => {
    const mediaAssetModel = extractPrismaModelBlock(prismaSchema, "MediaAsset");
    const teamInviteModel = extractPrismaModelBlock(prismaSchema, "TeamInvite");
    const automationModel = extractPrismaModelBlock(prismaSchema, "Automation");
    const messageModel = extractPrismaModelBlock(prismaSchema, "Message");

    // Verify MediaAsset fields exist in both prisma/schema.prisma and repair SQL
    const mediaAssetFields = [
      "id",
      "organizationId",
      "uploadedByUserId",
      "folder",
      "fileName",
      "storageKey",
      "storageProvider",
      "mimeType",
      "fileSize",
      "mediaType",
      "metaMediaId",
      "createdAt",
      "updatedAt",
    ];
    for (const field of mediaAssetFields) {
      assert.match(mediaAssetModel, new RegExp(`\\b${field}\\b`), `Prisma MediaAsset missing ${field}`);
      assert.match(cleanRepairSql, new RegExp(`"${field}"`), `Repair SQL missing MediaAsset.${field}`);
    }

    // Verify TeamInvite fields exist in both prisma/schema.prisma and repair SQL
    const teamInviteFields = [
      "id",
      "organizationId",
      "email",
      "role",
      "tokenHash",
      "status",
      "invitedByUserId",
      "invitedByEmail",
      "expiresAt",
      "acceptedAt",
      "createdAt",
      "updatedAt",
    ];
    for (const field of teamInviteFields) {
      assert.match(teamInviteModel, new RegExp(`\\b${field}\\b`), `Prisma TeamInvite missing ${field}`);
      assert.match(cleanRepairSql, new RegExp(`"${field}"`), `Repair SQL missing TeamInvite.${field}`);
    }

    // Verify Automation columns match types & safe defaults
    assert.match(automationModel, /workflowGraph\s+String\?/);
    assert.match(automationModel, /version\s+Int\s+@default\(1\)/);
    assert.match(automationModel, /timezone\s+String\s+@default\("UTC"\)/);

    assert.match(
      cleanRepairSql,
      /ALTER\s+TABLE\s+"public"\."Automation"\s+ADD\s+COLUMN\s+IF\s+NOT\s+EXISTS\s+"workflowGraph"\s+TEXT;/i
    );
    assert.match(
      cleanRepairSql,
      /ALTER\s+TABLE\s+"public"\."Automation"\s+ADD\s+COLUMN\s+IF\s+NOT\s+EXISTS\s+"version"\s+INTEGER\s+NOT\s+NULL\s+DEFAULT\s+1;/i
    );
    assert.match(
      cleanRepairSql,
      /ALTER\s+TABLE\s+"public"\."Automation"\s+ADD\s+COLUMN\s+IF\s+NOT\s+EXISTS\s+"timezone"\s+TEXT\s+NOT\s+NULL\s+DEFAULT\s+'UTC';/i
    );

    // Verify Message media columns are all nullable TEXT
    const messageMediaCols = [
      "mediaAssetId",
      "mediaId",
      "mediaUrl",
      "mediaMimeType",
      "mediaFileName",
    ];
    for (const col of messageMediaCols) {
      assert.match(messageModel, new RegExp(`\\b${col}\\s+String\\?`), `Prisma Message.${col} must be String?`);
      assert.match(
        cleanRepairSql,
        new RegExp(`ALTER\\s+TABLE\\s+"public"\\."Message"\\s+ADD\\s+COLUMN\\s+IF\\s+NOT\\s+EXISTS\\s+"${col}"\\s+TEXT;`, "i"),
        `Repair SQL must add nullable Message.${col} TEXT`
      );
      assert.match(
        originalMigrationSql,
        new RegExp(`"${col}"\\s+TEXT`, "i"),
        `Original 20261205 migration must also declare Message.${col}`
      );
    }

    // Verify every index from 20261205 migration is present
    const expectedIndexes = [
      "MediaAsset_storageKey_key",
      "MediaAsset_organizationId_createdAt_idx",
      "MediaAsset_organizationId_mediaType_idx",
      "MediaAsset_organizationId_folder_idx",
      "TeamInvite_tokenHash_key",
      "TeamInvite_organizationId_status_idx",
      "TeamInvite_organizationId_email_idx",
      "TeamInvite_expiresAt_idx",
      "Message_mediaAssetId_idx",
    ];
    for (const idx of expectedIndexes) {
      assert.match(cleanRepairSql, new RegExp(`"${idx}"`), `Repair SQL missing index ${idx}`);
      assert.match(originalMigrationSql, new RegExp(`"${idx}"`), `Original migration missing index ${idx}`);
    }
  });

  await t.test("4. Verification SQL script is strictly read-only and covers all repaired objects", () => {
    const writeKeywords: Array<[string, RegExp]> = [
      ["CREATE", /\bCREATE\b/i],
      ["ALTER", /\bALTER\b/i],
      ["DROP", /\bDROP\b/i],
      ["INSERT", /\bINSERT\b/i],
      ["UPDATE", /\bUPDATE\b/i],
      ["DELETE", /\bDELETE\b/i],
      ["TRUNCATE", /\bTRUNCATE\b/i],
    ];
    for (const [label, regex] of writeKeywords) {
      assert.equal(
        regex.test(cleanVerifySql),
        false,
        `Read-only verification script must NOT contain ${label}`
      );
    }

    for (const expectedName of [
      "MediaAsset",
      "TeamInvite",
      "workflowGraph",
      "version",
      "timezone",
      "mediaAssetId",
      "mediaId",
      "mediaUrl",
      "mediaMimeType",
      "mediaFileName",
      "Message_mediaAssetId_idx",
      "Message_mediaAssetId_fkey",
      "MediaAsset_organizationId_fkey",
      "TeamInvite_organizationId_fkey",
    ]) {
      assert.ok(
        cleanVerifySql.includes(expectedName),
        `Verification script should audit ${expectedName}`
      );
    }
  });

  await t.test("5. Super Admin schema-status route & dashboard preserve honest warning behavior", () => {
    const schemaStatusRoute = fs.readFileSync(SCHEMA_STATUS_ROUTE_PATH, "utf8");
    const dashboardPage = fs.readFileSync(ADMIN_DASHBOARD_PATH, "utf8");

    // Schema status route must still inspect all 9 reported objects + sibling mediaUrl
    for (const expected of [
      '"MediaAsset"',
      '"TeamInvite"',
      '"workflowGraph"',
      '"version"',
      '"timezone"',
      '"mediaAssetId"',
      '"mediaId"',
      '"mediaUrl"',
      '"mediaMimeType"',
      '"mediaFileName"',
    ]) {
      assert.ok(
        schemaStatusRoute.includes(expected),
        `app/api/admin/schema-status/route.ts must still check ${expected}`
      );
    }

    // Dashboard must NOT suppress the pending migrations warning
    assert.match(dashboardPage, /Pending Database Migrations Detected/);
    assert.match(dashboardPage, /!schemaHealth\.healthy/);

    // Verify normalization before vs after repair
    const beforeRepair = normalizeSchemaHealthStatus({
      success: true,
      ready: false,
      healthy: false,
      missingTables: ["MediaAsset", "TeamInvite"],
      missingColumns: [
        { table: "Automation", column: "workflowGraph" },
        { table: "Automation", column: "version" },
        { table: "Automation", column: "timezone" },
        { table: "Message", column: "mediaAssetId" },
        { table: "Message", column: "mediaId" },
        { table: "Message", column: "mediaUrl" },
        { table: "Message", column: "mediaMimeType" },
        { table: "Message", column: "mediaFileName" },
      ],
    });
    assert.ok(beforeRepair);
    assert.equal(beforeRepair.healthy, false);
    assert.equal(beforeRepair.missingTables.length, 2);
    assert.equal(beforeRepair.missingColumns.length, 8);

    const afterRepair = normalizeSchemaHealthStatus({
      success: true,
      ready: true,
      healthy: true,
      missingTables: [],
      missingColumns: [],
    });
    assert.ok(afterRepair);
    assert.equal(afterRepair.healthy, true);
    assert.deepEqual(afterRepair.missingTables, []);
    assert.deepEqual(afterRepair.missingColumns, []);
  });
});
