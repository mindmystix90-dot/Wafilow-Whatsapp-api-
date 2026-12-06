/**
 * Client-safe normalizers and redirect helpers for the Super Admin dashboard & login flow.
 * Prevents render crashes when optional/partial payloads are returned by admin APIs.
 */

export interface NormalizedSchemaHealthStatus {
  healthy: boolean;
  missingTables: string[];
  missingColumns: Array<{ table: string; column: string }>;
  appliedMigrationsCount: number;
  hasMigrationsTable: boolean;
}

export interface NormalizedAdminDashboardMetrics {
  currency: string;
  cached?: boolean;
  timestamp: string;
  organizations: {
    total: number;
    active: number;
    suspended: number;
  };
  users: {
    total: number;
    customers: number;
    admins: number;
    superAdmins: number;
    active: number;
    suspended: number;
  };
  messaging: {
    totalAllTime: number;
    sentThisMonth: number;
    delivered: number;
    read: number;
    failed: number;
  };
  whatsapp: {
    total: number;
    connected: number;
    disconnected: number;
    error: number;
  };
  trials: {
    active: number;
    expiringSoon: number;
    expired: number;
    converted: number;
  };
  subscriptions: {
    plans: Record<string, number>;
    currency: string;
    estimatedMRRPaise: number;
    estimatedMRR: number;
    mrrByCurrency: Record<string, number>;
    foreignCurrencyMrr: Record<string, number>;
    hasLegacyForeignCurrency: boolean;
  };
}

function asNonNegativeNumber(value: unknown, fallback = 0): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function asNumberRecord(value: unknown): Record<string, number> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const result: Record<string, number> = {};
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    const n = Number(val);
    if (Number.isFinite(n)) {
      result[key] = n;
    }
  }
  return result;
}

/**
 * Normalizes /api/admin/schema-status payloads across both legacy (`ready` + `checks`)
 * and enriched (`healthy` + `missingTables` + `missingColumns`) response shapes.
 */
export function normalizeSchemaHealthStatus(
  raw: unknown
): NormalizedSchemaHealthStatus | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }

  const data = raw as Record<string, unknown>;
  if (data.success === false) {
    return null;
  }

  const missingTables: string[] = [];
  const missingColumns: Array<{ table: string; column: string }> = [];

  if (Array.isArray(data.missingTables)) {
    for (const table of data.missingTables) {
      if (typeof table === "string" && table.trim()) {
        missingTables.push(table);
      }
    }
  }

  if (Array.isArray(data.missingColumns)) {
    for (const item of data.missingColumns) {
      if (
        item &&
        typeof item === "object" &&
        typeof (item as Record<string, unknown>).table === "string" &&
        typeof (item as Record<string, unknown>).column === "string"
      ) {
        missingColumns.push({
          table: (item as Record<string, string>).table,
          column: (item as Record<string, string>).column,
        });
      }
    }
  }

  // Derive missing tables & columns from `checks` when the API returns the check-array format
  if (
    missingTables.length === 0 &&
    missingColumns.length === 0 &&
    Array.isArray(data.checks)
  ) {
    for (const check of data.checks) {
      if (!check || typeof check !== "object") continue;
      const entry = check as Record<string, unknown>;
      const tableName = typeof entry.table === "string" ? entry.table : "";
      if (!tableName) continue;

      if (entry.tableExists === false) {
        missingTables.push(tableName);
      } else if (Array.isArray(entry.missingColumns)) {
        for (const col of entry.missingColumns) {
          if (typeof col === "string" && col.trim()) {
            missingColumns.push({ table: tableName, column: col });
          }
        }
      }
    }
  }

  const healthy =
    typeof data.healthy === "boolean"
      ? data.healthy
      : typeof data.ready === "boolean"
      ? data.ready
      : missingTables.length === 0 && missingColumns.length === 0;

  return {
    healthy,
    missingTables,
    missingColumns,
    appliedMigrationsCount: asNonNegativeNumber(data.appliedMigrationsCount, 0),
    hasMigrationsTable: Boolean(data.hasMigrationsTable),
  };
}

/**
 * Normalizes /api/admin/dashboard/stats payloads defensively so missing or optional
 * nested sections never cause render-time TypeErrors.
 */
export function normalizeDashboardMetrics(
  raw: unknown
): NormalizedAdminDashboardMetrics | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }

  const data = raw as Record<string, unknown>;
  if (data.success === false) {
    return null;
  }

  const orgs = (data.organizations as Record<string, unknown>) || {};
  const users = (data.users as Record<string, unknown>) || {};
  const messaging = (data.messaging as Record<string, unknown>) || {};
  const whatsapp = (data.whatsapp as Record<string, unknown>) || {};
  const trials = (data.trials as Record<string, unknown>) || {};
  const subscriptions = (data.subscriptions as Record<string, unknown>) || {};

  const currency =
    typeof data.currency === "string" && data.currency.trim()
      ? data.currency.trim().toUpperCase()
      : "INR";

  const subCurrency =
    typeof subscriptions.currency === "string" && subscriptions.currency.trim()
      ? subscriptions.currency.trim().toUpperCase()
      : currency;

  const rawPlans = asNumberRecord(subscriptions.plans);
  const plans =
    Object.keys(rawPlans).length > 0
      ? rawPlans
      : { free: 0, starter: 0, growth: 0, pro: 0, enterprise: 0 };

  const foreignCurrencyMrr = asNumberRecord(subscriptions.foreignCurrencyMrr);
  const mrrByCurrency = asNumberRecord(subscriptions.mrrByCurrency);

  return {
    currency,
    cached: Boolean(data.cached),
    timestamp:
      typeof data.timestamp === "string" && data.timestamp
        ? data.timestamp
        : new Date().toISOString(),
    organizations: {
      total: asNonNegativeNumber(orgs.total),
      active: asNonNegativeNumber(orgs.active),
      suspended: asNonNegativeNumber(orgs.suspended),
    },
    users: {
      total: asNonNegativeNumber(users.total),
      customers: asNonNegativeNumber(users.customers),
      admins: asNonNegativeNumber(users.admins),
      superAdmins: asNonNegativeNumber(users.superAdmins),
      active: asNonNegativeNumber(users.active),
      suspended: asNonNegativeNumber(users.suspended),
    },
    messaging: {
      totalAllTime: asNonNegativeNumber(messaging.totalAllTime),
      sentThisMonth: asNonNegativeNumber(messaging.sentThisMonth),
      delivered: asNonNegativeNumber(messaging.delivered),
      read: asNonNegativeNumber(messaging.read),
      failed: asNonNegativeNumber(messaging.failed),
    },
    whatsapp: {
      total: asNonNegativeNumber(whatsapp.total),
      connected: asNonNegativeNumber(whatsapp.connected),
      disconnected: asNonNegativeNumber(whatsapp.disconnected),
      error: asNonNegativeNumber(whatsapp.error),
    },
    trials: {
      active: asNonNegativeNumber(trials.active),
      expiringSoon: asNonNegativeNumber(trials.expiringSoon),
      expired: asNonNegativeNumber(trials.expired),
      converted: asNonNegativeNumber(trials.converted),
    },
    subscriptions: {
      plans,
      currency: subCurrency,
      estimatedMRRPaise: asNonNegativeNumber(subscriptions.estimatedMRRPaise),
      estimatedMRR: asNonNegativeNumber(subscriptions.estimatedMRR),
      mrrByCurrency,
      foreignCurrencyMrr,
      hasLegacyForeignCurrency:
        Boolean(subscriptions.hasLegacyForeignCurrency) &&
        Object.keys(foreignCurrencyMrr).length > 0,
    },
  };
}

/**
 * Validates that a post-login redirect target on /admin/login stays strictly inside /admin/*
 * (and never loops back to /admin/login or redirects to external origins).
 */
export function sanitizeAdminLoginCallbackUrl(
  candidate: string | null | undefined
): string {
  const fallback = "/admin/dashboard";
  if (!candidate || typeof candidate !== "string") {
    return fallback;
  }

  let pathCandidate = candidate.trim();
  if (!pathCandidate) return fallback;

  // Handle full same-path URLs emitted by NextAuth middleware (?callbackUrl=https://.../admin/users)
  if (/^https?:\/\//i.test(pathCandidate)) {
    try {
      const parsed = new URL(pathCandidate);
      pathCandidate = `${parsed.pathname}${parsed.search}${parsed.hash}`;
    } catch {
      return fallback;
    }
  }

  if (!pathCandidate.startsWith("/admin") || pathCandidate.startsWith("//")) {
    return fallback;
  }

  if (pathCandidate === "/admin" || pathCandidate === "/admin/" || pathCandidate.startsWith("/admin/login")) {
    return fallback;
  }

  if (pathCandidate !== "/admin" && !pathCandidate.startsWith("/admin/")) {
    return fallback;
  }

  return pathCandidate;
}
