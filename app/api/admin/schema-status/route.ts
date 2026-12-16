import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireSuperAdmin, handleAuthError } from "@/lib/admin-auth";

export const dynamic = "force-dynamic";

interface RequiredColumnSpec {
  table: string;
  columns: string[];
  migration: string;
}

const REQUIRED_SCHEMA: RequiredColumnSpec[] = [
  {
    table: "User",
    columns: ["id", "email", "role", "status", "sessionVersion", "organizationId"],
    migration: "20261020000000_add_super_admin_persistence",
  },
  {
    table: "Organization",
    columns: ["id", "name", "status", "planTier", "monthlyLimit"],
    migration: "20261020000000_add_super_admin_persistence",
  },
  {
    table: "WhatsAppConnection",
    columns: ["id", "organizationId", "environment", "phoneNumberId", "accessToken", "status"],
    migration: "20261016000000_add_whatsapp_connection",
  },
  {
    table: "AuditLog",
    columns: ["id", "actorId", "action", "targetType", "targetId"],
    migration: "20261020000000_add_super_admin_persistence",
  },
  {
    table: "TenantBilling",
    columns: [
      "id",
      "organizationId",
      "planTier",
      "trialStartedAt",
      "trialEndsAt",
      "trialStatus",
      "subscriptionStatus",
    ],
    migration: "20261130000000_add_saas_plans_trials_inr_indexes",
  },
  {
    table: "SubscriptionPlan",
    columns: ["id", "slug", "name", "currency", "monthlyPricePaise", "messageLimit"],
    migration: "20261130000000_add_saas_plans_trials_inr_indexes",
  },
  {
    table: "Conversation",
    columns: ["id", "contactId", "organizationId", "assignedUserId"],
    migration: "20261201000000_add_automations_and_conversation_assignment",
  },
  {
    table: "Automation",
    columns: ["id", "organizationId", "triggerType", "workflowGraph", "version", "timezone"],
    migration: "20261205000000_add_media_team_invites_and_workflow_graph",
  },
  {
    table: "Message",
    columns: ["id", "contactId", "organizationId", "mediaAssetId", "mediaId", "mediaUrl", "mediaMimeType", "mediaFileName"],
    migration: "20261205000000_add_media_team_invites_and_workflow_graph",
  },
  {
    table: "MediaAsset",
    columns: ["id", "organizationId", "folder", "fileName", "storageKey", "mimeType", "fileSize", "mediaType"],
    migration: "20261205000000_add_media_team_invites_and_workflow_graph",
  },
  {
    table: "TeamInvite",
    columns: ["id", "organizationId", "email", "role", "tokenHash", "status", "expiresAt"],
    migration: "20261205000000_add_media_team_invites_and_workflow_graph",
  },
  {
    table: "Contact",
    columns: ["id", "organizationId", "phoneNumber", "leadStatus", "assignedUserId", "nextFollowUpAt", "customFields"],
    migration: "20261216000000_add_crm_reminders_scheduled_messages",
  },
  {
    table: "ContactNote",
    columns: ["id", "organizationId", "contactId", "content"],
    migration: "20261216000000_add_crm_reminders_scheduled_messages",
  },
  {
    table: "Reminder",
    columns: ["id", "organizationId", "title", "dueAt", "timezone", "reminderType", "deliveryMethod", "status"],
    migration: "20261216000000_add_crm_reminders_scheduled_messages",
  },
  {
    table: "ScheduledMessage",
    columns: ["id", "organizationId", "contactId", "messageType", "scheduledAt", "status"],
    migration: "20261216000000_add_crm_reminders_scheduled_messages",
  },
  {
    table: "AutomationEnrollment",
    columns: ["id", "organizationId", "automationId", "contactId", "status"],
    migration: "20261216000000_add_crm_reminders_scheduled_messages",
  },
  {
    table: "Notification",
    columns: ["id", "organizationId", "title", "message", "isRead"],
    migration: "20261216000000_add_crm_reminders_scheduled_messages",
  },
];

/**
 * GET /api/admin/schema-status
 * Read-only Super Admin diagnostic that inspects PostgreSQL information_schema
 * to surface any pending database migrations cleanly without executing writes.
 */
export async function GET() {
  try {
    await requireSuperAdmin();

    const rows = await prisma.$queryRaw<Array<{ table_name: string; column_name: string }>>`
      SELECT table_name, column_name
      FROM information_schema.columns
      WHERE table_schema = 'public'
    `;

    const presentMap = new Map<string, Set<string>>();
    for (const r of rows) {
      if (!presentMap.has(r.table_name)) {
        presentMap.set(r.table_name, new Set());
      }
      presentMap.get(r.table_name)!.add(r.column_name);
    }

    const checks = REQUIRED_SCHEMA.map((spec) => {
      const cols = presentMap.get(spec.table);
      const tableExists = Boolean(cols);
      const missingColumns = spec.columns.filter((c) => !cols?.has(c));
      return {
        table: spec.table,
        migration: spec.migration,
        tableExists,
        missingColumns,
        ready: tableExists && missingColumns.length === 0,
      };
    });

    const allReady = checks.every((c) => c.ready);
    const missingTables = checks.filter((c) => !c.tableExists).map((c) => c.table);
    const missingColumns = checks.flatMap((c) =>
      c.tableExists
        ? c.missingColumns.map((column) => ({ table: c.table, column }))
        : []
    );

    let hasMigrationsTable = false;
    let appliedMigrationsCount = 0;
    try {
      const migRows = await prisma.$queryRaw<Array<{ count: bigint | number }>>`
        SELECT COUNT(*)::int AS count
        FROM "_prisma_migrations"
        WHERE finished_at IS NOT NULL
      `;
      hasMigrationsTable = true;
      appliedMigrationsCount = Number(migRows?.[0]?.count ?? 0);
    } catch {
      // _prisma_migrations may not exist in pre-baseline databases; treat safely as absent
      hasMigrationsTable = false;
      appliedMigrationsCount = 0;
    }

    return NextResponse.json({
      success: true,
      ready: allReady,
      healthy: allReady,
      missingCount: checks.filter((c) => !c.ready).length,
      missingTables,
      missingColumns,
      appliedMigrationsCount,
      hasMigrationsTable,
      checks,
    });
  } catch (error) {
    return handleAuthError(error);
  }
}
