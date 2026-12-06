"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import AdminLayout from "@/components/AdminLayout";
import { AdminAlert } from "@/components/admin/AdminUI";
import { formatCurrency } from "@/lib/currency";
import {
  Building2,
  Users,
  MessageSquare,
  Smartphone,
  CreditCard,
  Clock,
  RefreshCw,
  ArrowUpRight,
  CheckCircle2,
  XCircle,
  Database,
} from "lucide-react";

interface SchemaHealthStatus {
  healthy: boolean;
  missingTables: string[];
  missingColumns: Array<{ table: string; column: string }>;
  appliedMigrationsCount: number;
  hasMigrationsTable: boolean;
}

interface DashboardMetrics {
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

export default function AdminDashboardPage() {
  const [metrics, setMetrics] = useState<DashboardMetrics | null>(null);
  const [schemaHealth, setSchemaHealth] = useState<SchemaHealthStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadMetrics = useCallback(async (forceRefresh = false) => {
    setLoading(true);
    setError(null);
    try {
      const url = forceRefresh
        ? "/api/admin/dashboard/stats?refresh=1"
        : "/api/admin/dashboard/stats";
      const [res, schemaRes] = await Promise.all([
        fetch(url, { cache: "no-store" }),
        fetch("/api/admin/schema-status", { cache: "no-store" }).catch(() => null),
      ]);
      const data = await res.json();
      if (res.ok && data.success) {
        setMetrics(data);
      } else {
        setError(data.error || "Failed to load platform metrics.");
      }
      if (schemaRes && schemaRes.ok) {
        const schemaData = await schemaRes.json().catch(() => null);
        if (schemaData?.success) {
          setSchemaHealth(schemaData);
        }
      }
    } catch {
      setError("Network error while loading platform metrics.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    Promise.resolve().then(() => {
      if (active) loadMetrics(false);
    });
    return () => {
      active = false;
    };
  }, [loadMetrics]);

  const totalPlans = metrics
    ? Object.values(metrics.subscriptions.plans).reduce((acc, v) => acc + v, 0)
    : 0;

  return (
    <AdminLayout
      title="Platform Overview"
      subtitle="Live multi-tenant organizations, 7-day trials, INR recurring revenue, and WhatsApp Cloud API throughput"
      action={
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => loadMetrics(true)}
            disabled={loading}
            className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 transition-colors cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin text-orange-600" : ""}`} />
            Refresh
          </button>
          <Link
            href="/admin/subscriptions"
            className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold bg-orange-600 hover:bg-orange-700 text-white transition-colors"
          >
            <CreditCard className="w-3.5 h-3.5" />
            Manage Plans
          </Link>
        </div>
      }
    >
      {error && (
        <AdminAlert variant="error" message={error} onDismiss={() => setError(null)} />
      )}

      {schemaHealth && !schemaHealth.healthy && (
        <div className="mb-5 p-4 rounded-xl border border-amber-300 bg-amber-50 text-amber-950 text-xs flex items-start gap-3">
          <Database className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
          <div className="space-y-1">
            <div className="font-bold">Pending Database Migrations Detected</div>
            <p className="leading-relaxed">
              This database is missing{" "}
              {schemaHealth.missingTables.length > 0
                ? `tables (${schemaHealth.missingTables.join(", ")})`
                : ""}
              {schemaHealth.missingTables.length > 0 && schemaHealth.missingColumns.length > 0
                ? " and "
                : ""}
              {schemaHealth.missingColumns.length > 0
                ? `columns (${schemaHealth.missingColumns
                    .map((c) => `${c.table}.${c.column}`)
                    .slice(0, 8)
                    .join(", ")}${schemaHealth.missingColumns.length > 8 ? "…" : ""})`
                : ""}
              . Run the reviewed Prisma baseline and <code className="font-mono">npx prisma migrate deploy</code> sequence to activate full schema parity.
            </p>
          </div>
        </div>
      )}

      {loading && !metrics ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <div
              key={i}
              className="h-32 rounded-xl border border-slate-200 bg-slate-50/70 p-5 animate-pulse space-y-3"
            >
              <div className="h-3 w-24 rounded bg-slate-200" />
              <div className="h-7 w-32 rounded bg-slate-200" />
              <div className="h-3 w-40 rounded bg-slate-100" />
            </div>
          ))}
        </div>
      ) : metrics ? (
        <div className="space-y-6">
          {/* Primary KPI Strip */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {/* INR MRR */}
            <div className="p-5 rounded-xl border border-slate-200 bg-white space-y-2">
              <div className="flex items-center justify-between text-xs font-medium text-slate-500">
                <span>Est. Monthly Revenue ({metrics.subscriptions.currency})</span>
                <CreditCard className="w-4 h-4 text-orange-600" />
              </div>
              <div className="text-2xl font-bold text-slate-900 tabular-nums tracking-tight">
                {formatCurrency(
                  metrics.subscriptions.estimatedMRRPaise,
                  metrics.subscriptions.currency
                )}
              </div>
              <div className="text-xs text-slate-500 pt-2 border-t border-slate-100">
                {metrics.subscriptions.hasLegacyForeignCurrency ? (
                  <span className="text-amber-700 font-medium">
                    + Legacy:{" "}
                    {Object.entries(metrics.subscriptions.foreignCurrencyMrr)
                      .map(([curr, amt]) => formatCurrency(amt, curr))
                      .join(", ")}
                  </span>
                ) : (
                  <span>Excludes unpaid trials & suspended tenants</span>
                )}
              </div>
            </div>

            {/* Active Trials */}
            <div className="p-5 rounded-xl border border-slate-200 bg-white space-y-2">
              <div className="flex items-center justify-between text-xs font-medium text-slate-500">
                <span>7-Day Free Trials</span>
                <Clock className="w-4 h-4 text-amber-600" />
              </div>
              <div className="text-2xl font-bold text-slate-900 tabular-nums tracking-tight">
                {metrics.trials.active.toLocaleString("en-IN")}
                <span className="text-xs font-normal text-slate-500 ml-1.5">active</span>
              </div>
              <div className="text-xs text-slate-500 pt-2 border-t border-slate-100 flex items-center gap-2 tabular-nums">
                <span className="text-amber-700 font-medium">
                  {metrics.trials.expiringSoon} ending ≤3d
                </span>
                <span>·</span>
                <span>{metrics.trials.expired} expired</span>
                <span>·</span>
                <span className="text-emerald-700">{metrics.trials.converted} paid</span>
              </div>
            </div>

            {/* Organizations */}
            <div className="p-5 rounded-xl border border-slate-200 bg-white space-y-2">
              <div className="flex items-center justify-between text-xs font-medium text-slate-500">
                <span>Organizations</span>
                <Building2 className="w-4 h-4 text-slate-500" />
              </div>
              <div className="text-2xl font-bold text-slate-900 tabular-nums tracking-tight">
                {metrics.organizations.total.toLocaleString("en-IN")}
              </div>
              <div className="text-xs text-slate-500 pt-2 border-t border-slate-100 flex items-center gap-2 tabular-nums">
                <span className="text-emerald-700 font-medium">
                  {metrics.organizations.active} active
                </span>
                <span>·</span>
                <span className={metrics.organizations.suspended > 0 ? "text-rose-600 font-medium" : ""}>
                  {metrics.organizations.suspended} suspended
                </span>
              </div>
            </div>

            {/* Customers */}
            <div className="p-5 rounded-xl border border-slate-200 bg-white space-y-2">
              <div className="flex items-center justify-between text-xs font-medium text-slate-500">
                <span>Customer Accounts</span>
                <Users className="w-4 h-4 text-slate-500" />
              </div>
              <div className="text-2xl font-bold text-slate-900 tabular-nums tracking-tight">
                {metrics.users.total.toLocaleString("en-IN")}
              </div>
              <div className="text-xs text-slate-500 pt-2 border-t border-slate-100 flex items-center gap-2 tabular-nums">
                <span>{metrics.users.customers} customers</span>
                <span>·</span>
                <span>{metrics.users.active} active</span>
              </div>
            </div>
          </div>

          {/* Secondary Row: Messaging + WhatsApp Fleet + Plan Distribution */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            {/* Messaging Throughput */}
            <div className="p-5 rounded-xl border border-slate-200 bg-white space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                  <MessageSquare className="w-4 h-4 text-slate-500" />
                  Messaging Volume
                </h2>
                <span className="text-xs text-slate-400 tabular-nums">All workspaces</span>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200/70">
                  <div className="text-[11px] text-slate-500 font-medium">This Month</div>
                  <div className="text-xl font-bold text-slate-900 tabular-nums mt-1">
                    {metrics.messaging.sentThisMonth.toLocaleString("en-IN")}
                  </div>
                </div>
                <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200/70">
                  <div className="text-[11px] text-slate-500 font-medium">All-Time</div>
                  <div className="text-xl font-bold text-slate-900 tabular-nums mt-1">
                    {metrics.messaging.totalAllTime.toLocaleString("en-IN")}
                  </div>
                </div>
              </div>

              <div className="space-y-2 text-xs pt-2 border-t border-slate-100 tabular-nums">
                <div className="flex justify-between">
                  <span className="text-slate-500 flex items-center gap-1.5">
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                    Delivered / Read
                  </span>
                  <span className="font-semibold text-slate-900">
                    {(metrics.messaging.delivered + metrics.messaging.read).toLocaleString("en-IN")}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500 flex items-center gap-1.5">
                    <XCircle className="w-3.5 h-3.5 text-rose-500" />
                    Failed Deliveries
                  </span>
                  <span className="font-semibold text-rose-600">
                    {metrics.messaging.failed.toLocaleString("en-IN")}
                  </span>
                </div>
              </div>
            </div>

            {/* WhatsApp Connections Fleet */}
            <div className="p-5 rounded-xl border border-slate-200 bg-white space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                  <Smartphone className="w-4 h-4 text-slate-500" />
                  WhatsApp Cloud API Fleet
                </h2>
                <Link
                  href="/admin/whatsapp"
                  className="text-xs font-semibold text-orange-600 hover:text-orange-700 inline-flex items-center gap-0.5"
                >
                  Inspect
                  <ArrowUpRight className="w-3.5 h-3.5" />
                </Link>
              </div>

              <div className="grid grid-cols-3 gap-2.5 text-center">
                <div className="p-3 rounded-lg bg-emerald-50/70 border border-emerald-200/70">
                  <div className="text-lg font-bold text-emerald-700 tabular-nums">
                    {metrics.whatsapp.connected}
                  </div>
                  <div className="text-[11px] font-medium text-emerald-800 mt-0.5">Connected</div>
                </div>
                <div className="p-3 rounded-lg bg-slate-50 border border-slate-200/70">
                  <div className="text-lg font-bold text-slate-700 tabular-nums">
                    {metrics.whatsapp.disconnected}
                  </div>
                  <div className="text-[11px] font-medium text-slate-500 mt-0.5">Idle</div>
                </div>
                <div className="p-3 rounded-lg bg-rose-50/70 border border-rose-200/70">
                  <div className="text-lg font-bold text-rose-700 tabular-nums">
                    {metrics.whatsapp.error}
                  </div>
                  <div className="text-[11px] font-medium text-rose-800 mt-0.5">Errors</div>
                </div>
              </div>

              <p className="text-xs text-slate-500 leading-relaxed pt-2 border-t border-slate-100">
                Total provisioned WhatsApp connections:{" "}
                <strong className="text-slate-900 tabular-nums">{metrics.whatsapp.total}</strong>.
                Credentials are encrypted at rest and never exposed in admin views.
              </p>
            </div>

            {/* Subscription Plan Distribution */}
            <div className="p-5 rounded-xl border border-slate-200 bg-white space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                  <CreditCard className="w-4 h-4 text-slate-500" />
                  Plan Distribution
                </h2>
                <Link
                  href="/admin/subscriptions"
                  className="text-xs font-semibold text-orange-600 hover:text-orange-700 inline-flex items-center gap-0.5"
                >
                  Catalog
                  <ArrowUpRight className="w-3.5 h-3.5" />
                </Link>
              </div>

              <div className="space-y-3">
                {Object.entries(metrics.subscriptions.plans)
                  .filter(([, count]) => count > 0 || totalPlans === 0)
                  .map(([tier, count]) => {
                    const pct = totalPlans > 0 ? Math.round((count / totalPlans) * 100) : 0;
                    return (
                      <div key={tier} className="space-y-1">
                        <div className="flex items-center justify-between text-xs">
                          <span className="capitalize font-medium text-slate-700">{tier}</span>
                          <span className="text-slate-500 tabular-nums">
                            <strong className="text-slate-900">{count}</strong> ({pct}%)
                          </span>
                        </div>
                        <div className="h-1.5 rounded-full bg-slate-100 overflow-hidden">
                          <div
                            className="h-full rounded-full bg-orange-500"
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
              </div>
            </div>
          </div>

          {/* Quick Operations Navigation */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {[
              {
                href: "/admin/organizations",
                title: "Manage Organizations",
                desc: "Inspect workspaces, trials, quotas, and suspensions",
              },
              {
                href: "/admin/users",
                title: "Customer Directory",
                desc: "Edit profiles, reset passwords securely, view audit trail",
              },
              {
                href: "/admin/subscriptions",
                title: "Plans, Trials & INR Billing",
                desc: "Configure plan catalog, apply discounts, extend trials",
              },
              {
                href: "/admin/audit-logs",
                title: "Immutable Audit Trail",
                desc: "Review every owner action across billing and access control",
              },
            ].map((item) => (
              <Link
                key={item.href}
                href={item.href}
                className="p-4 rounded-xl border border-slate-200 bg-slate-50/50 hover:bg-white hover:border-orange-300 transition-colors group"
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-slate-900 group-hover:text-orange-700">
                    {item.title}
                  </span>
                  <ArrowUpRight className="w-3.5 h-3.5 text-slate-400 group-hover:text-orange-600" />
                </div>
                <p className="text-xs text-slate-500 mt-1 leading-relaxed">{item.desc}</p>
              </Link>
            ))}
          </div>
        </div>
      ) : null}
    </AdminLayout>
  );
}
