"use client";

import { useState, useEffect, useCallback } from "react";
import AppLayout from "@/components/AppLayout";
import {
  Loader2,
  RefreshCw,
  ArrowUpRight,
  CheckCircle2,
  AlertTriangle,
  Gauge,
  CalendarClock,
} from "lucide-react";
import Link from "next/link";

interface Stats {
  totalMessages: number;
  totalOutbound: number;
  totalInbound: number;
  deliveredOutbound: number;
  readMessages: number;
  totalContacts: number;
  activeContacts: number;
  messagesSentToday: number;
  messagesDeliveredToday: number;
  openConversations: number;
  deliveryRate: number;
  readRate: number;
}

interface SubscriptionSummary {
  planSlug: string;
  planName: string;
  monthlyLimit: number;
  usedThisMonth: number;
  remainingMessages: number;
  percentageUsed: number;
  resetDate: string;
  subscriptionStatus: string;
  trial?: {
    isTrialing: boolean;
    isExpired: boolean;
    daysRemaining: number;
    endsAt: string | null;
    status: string;
  };
}

interface ConnectionSummary {
  production?: {
    configured: boolean;
    status: string;
    displayPhoneNumber: string | null;
  };
}

export default function AnalyticsPage() {
  const [stats, setStats] = useState<Stats | null>(null);
  const [subscription, setSubscription] = useState<SubscriptionSummary | null>(null);
  const [connections, setConnections] = useState<ConnectionSummary | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const fetchStats = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/dashboard/stats", { cache: "no-store" });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setError(data.error || "Unable to load workspace analytics.");
      } else {
        setStats(data.stats || null);
        setSubscription(data.subscription || null);
        setConnections(data.connections || null);
      }
    } catch {
      setError("Network error while loading workspace analytics.");
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => {
      if (active) void fetchStats();
    });
    return () => {
      active = false;
    };
  }, [fetchStats]);

  const total = stats?.totalMessages || 0;
  const outboundPct = total > 0 ? Math.round(((stats?.totalOutbound || 0) / total) * 100) : 0;
  const inboundPct = total > 0 ? 100 - outboundPct : 0;
  const quotaPct = subscription?.percentageUsed ?? 0;

  return (
    <AppLayout
      title="Analytics & Delivery Performance"
      subtitle="Live database reporting on WhatsApp delivery rates, message quota usage, and conversation volume"
      action={
        <button
          onClick={() => void fetchStats()}
          disabled={isLoading}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs sm:text-sm font-medium transition-colors shadow-sm disabled:opacity-50"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? "animate-spin" : ""}`} />
          Refresh Stats
        </button>
      }
    >
      {error && (
        <div className="mb-5 p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-medium flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Real Metric Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
        <div className="p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm">
          <span className="text-xs font-semibold text-slate-500 uppercase tracking-wider">
            Total Messages Logged
          </span>
          <div className="mt-2 text-2xl font-bold text-slate-900 dark:text-white tabular-nums">
            {isLoading ? <Loader2 className="w-5 h-5 animate-spin text-slate-400" /> : (stats?.totalMessages ?? 0).toLocaleString()}
          </div>
          <div className="mt-1 text-xs text-slate-500 tabular-nums">
            {stats?.totalInbound ?? 0} inbound • {stats?.totalOutbound ?? 0} outbound
          </div>
        </div>

        <div className="p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm">
          <span className="text-xs font-semibold text-slate-500 uppercase tracking-wider">
            Outbound Delivery Rate
          </span>
          <div className="mt-2 text-2xl font-bold text-emerald-600 tabular-nums">
            {isLoading ? (
              <Loader2 className="w-5 h-5 animate-spin text-slate-400" />
            ) : (
              `${stats?.deliveryRate ?? 0}%`
            )}
          </div>
          <div className="mt-1 text-xs text-slate-500 tabular-nums">
            {stats?.deliveredOutbound ?? 0} confirmed delivered • {stats?.messagesSentToday ?? 0} sent today
          </div>
        </div>

        <div className="p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm">
          <span className="text-xs font-semibold text-slate-500 uppercase tracking-wider">
            Read Receipt Rate
          </span>
          <div className="mt-2 text-2xl font-bold text-blue-600 tabular-nums">
            {isLoading ? (
              <Loader2 className="w-5 h-5 animate-spin text-slate-400" />
            ) : (
              `${stats?.readRate ?? 0}%`
            )}
          </div>
          <div className="mt-1 text-xs text-slate-500 tabular-nums">
            {stats?.readMessages ?? 0} marked as read
          </div>
        </div>

        <div className="p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm">
          <span className="text-xs font-semibold text-slate-500 uppercase tracking-wider">
            Active Contacts & Chats
          </span>
          <div className="mt-2 text-2xl font-bold text-violet-600 tabular-nums">
            {isLoading ? <Loader2 className="w-5 h-5 animate-spin text-slate-400" /> : (stats?.totalContacts ?? 0).toLocaleString()}
          </div>
          <div className="mt-1 text-xs text-slate-500 tabular-nums">
            {stats?.activeContacts ?? 0} active contacts • {stats?.openConversations ?? 0} conversations
          </div>
        </div>
      </div>

      {/* Breakdown & Quota Cards */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm flex flex-col justify-between">
          <div>
            <h3 className="font-bold text-base text-slate-900 dark:text-white mb-4">
              Message Direction Breakdown
            </h3>
            <div className="space-y-4">
              <div>
                <div className="flex justify-between text-xs font-medium mb-1.5">
                  <span className="text-slate-700 dark:text-slate-300">Outbound Messages (Agents, Templates & Automations)</span>
                  <span className="text-slate-500 tabular-nums">
                    {(stats?.totalOutbound ?? 0).toLocaleString()} ({outboundPct}%)
                  </span>
                </div>
                <div className="w-full h-2.5 bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden">
                  <div
                    className="h-full bg-emerald-500 rounded-full transition-all duration-500"
                    style={{ width: `${outboundPct}%` }}
                  />
                </div>
              </div>

              <div>
                <div className="flex justify-between text-xs font-medium mb-1.5">
                  <span className="text-slate-700 dark:text-slate-300">Inbound Messages (Customer Replies)</span>
                  <span className="text-slate-500 tabular-nums">
                    {(stats?.totalInbound ?? 0).toLocaleString()} ({inboundPct}%)
                  </span>
                </div>
                <div className="w-full h-2.5 bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden">
                  <div
                    className="h-full bg-blue-500 rounded-full transition-all duration-500"
                    style={{ width: `${inboundPct}%` }}
                  />
                </div>
              </div>
            </div>
          </div>

          <div className="mt-6 pt-4 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between text-xs">
            <span className="text-slate-500">Live delivery & read statuses synced from WhatsApp</span>
            <Link href="/inbox" className="text-emerald-600 hover:text-emerald-700 font-medium flex items-center gap-1">
              Open Live Inbox <ArrowUpRight className="w-3.5 h-3.5" />
            </Link>
          </div>
        </div>

        <div className="p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between gap-2 mb-4">
              <div className="flex items-center gap-2">
                <Gauge className="w-4 h-4 text-emerald-600" />
                <h3 className="font-bold text-base text-slate-900 dark:text-white">
                  Plan Quota & Connection Status
                </h3>
              </div>
              <span className="px-2.5 py-0.5 rounded-md text-[11px] font-semibold bg-slate-100 text-slate-700 border border-slate-200">
                {subscription?.planName || "Free Trial"}
              </span>
            </div>

            <div className="space-y-4">
              <div>
                <div className="flex justify-between text-xs font-medium mb-1.5 tabular-nums">
                  <span className="text-slate-700 dark:text-slate-300">Accepted Outbound Messages Used</span>
                  <span className="text-slate-900 dark:text-white font-semibold">
                    {(subscription?.usedThisMonth ?? 0).toLocaleString()} / {(subscription?.monthlyLimit ?? 1000).toLocaleString()}
                  </span>
                </div>
                <div className="w-full h-2.5 bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all duration-500 ${
                      quotaPct >= 90 ? "bg-rose-500" : quotaPct >= 75 ? "bg-amber-500" : "bg-emerald-500"
                    }`}
                    style={{ width: `${Math.min(100, quotaPct)}%` }}
                  />
                </div>
                <p className="text-[11px] text-slate-500 mt-1.5 tabular-nums">
                  {(subscription?.remainingMessages ?? 1000).toLocaleString()} outbound messages remaining. Failed sends never consume quota.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-800/50 border border-slate-200/70 dark:border-slate-800">
                  <div className="flex items-center gap-1.5 text-slate-500 mb-1">
                    <CalendarClock className="w-3.5 h-3.5" />
                    <span>Trial / Billing Window</span>
                  </div>
                  <div className="font-semibold text-slate-900 dark:text-white">
                    {subscription?.trial?.isTrialing
                      ? `${subscription.trial.daysRemaining} day${subscription.trial.daysRemaining === 1 ? "" : "s"} left in Free Trial`
                      : subscription?.trial?.isExpired
                      ? "Trial expired — upgrade required"
                      : "Active Subscription"}
                  </div>
                </div>

                <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-800/50 border border-slate-200/70 dark:border-slate-800">
                  <div className="flex items-center gap-1.5 text-slate-500 mb-1">
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                    <span>WhatsApp Channel</span>
                  </div>
                  <div className="font-semibold text-slate-900 dark:text-white">
                    {connections?.production?.configured
                      ? connections.production.displayPhoneNumber || "WhatsApp Connected"
                      : "Not Connected Yet"}
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div className="mt-5 pt-4 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between text-xs">
            <Link
              href="/billing"
              className="text-emerald-600 hover:text-emerald-700 font-semibold inline-flex items-center gap-1"
            >
              Manage Plan & Upgrade <ArrowUpRight className="w-3.5 h-3.5" />
            </Link>
            <Link
              href="/dashboard"
              className="text-slate-600 hover:text-slate-900 font-medium"
            >
              Back to Dashboard &rarr;
            </Link>
          </div>
        </div>
      </div>
    </AppLayout>
  );
}
