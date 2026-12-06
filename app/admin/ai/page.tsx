"use client";

import React, { useCallback, useEffect, useState } from "react";
import AdminLayout from "@/components/AdminLayout";
import {
  Sparkles,
  ShieldCheck,
  Loader2,
  RefreshCw,
  Save,
  CheckCircle2,
  AlertTriangle,
  X,
} from "lucide-react";

interface OrgAIRow {
  organizationId: string;
  name: string;
  planTier: string;
  orgStatus: string;
  aiEnabled: boolean;
  chatbotEnabled: boolean;
  provider: string;
  model: string;
  monthlyTokenLimit: number;
  monthlyRequestLimit: number;
  monthUsage: {
    requests: number;
    failedRequests: number;
    totalTokens: number;
    estimatedCostUsd: number;
  };
}

interface AdminAIData {
  schemaReady: boolean;
  globalEnabled: boolean;
  providerStatus: {
    envEnabled: boolean;
    defaultProvider: string;
    defaultModel: string;
    geminiConfigured: boolean;
    openaiConfigured: boolean;
  };
  aggregate: {
    totalRequests: number;
    totalFailedRequests: number;
    totalTokens: number;
    totalEstimatedCostUsd: number;
    providerTotals: Record<string, { requests: number; tokens: number; costUsd: number }>;
  };
  organizations: OrgAIRow[];
}

export default function SuperAdminAIControlPage() {
  const [data, setData] = useState<AdminAIData | null>(null);
  const [loading, setLoading] = useState(true);
  const [togglingGlobal, setTogglingGlobal] = useState(false);
  const [savingOrgId, setSavingOrgId] = useState<string | null>(null);
  const [draftLimits, setDraftLimits] = useState<
    Record<string, { enabled: boolean; monthlyTokenLimit: number; monthlyRequestLimit: number }>
  >({});
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/admin/ai", { cache: "no-store" });
      const json = await res.json();
      if (!res.ok || !json.success) {
        setError(json.error || "Unable to load Super Admin AI controls.");
      } else {
        setData(json);
        const nextDrafts: Record<
          string,
          { enabled: boolean; monthlyTokenLimit: number; monthlyRequestLimit: number }
        > = {};
        for (const org of json.organizations || []) {
          nextDrafts[org.organizationId] = {
            enabled: org.aiEnabled,
            monthlyTokenLimit: org.monthlyTokenLimit,
            monthlyRequestLimit: org.monthlyRequestLimit,
          };
        }
        setDraftLimits(nextDrafts);
      }
    } catch {
      setError("Network error loading AI control center.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => {
      if (active) void loadData();
    });
    return () => {
      active = false;
    };
  }, [loadData]);

  const handleToggleGlobal = async () => {
    if (!data || togglingGlobal) return;
    setTogglingGlobal(true);
    setError(null);
    setNotice(null);
    try {
      const next = !data.globalEnabled;
      const res = await fetch("/api/admin/ai", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "toggle_global", enabled: next }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        setError(json.error || "Failed to update global AI switch.");
      } else {
        setNotice(`Global AI platform is now ${next ? "ENABLED" : "DISABLED"}.`);
        await loadData();
      }
    } catch {
      setError("Network error updating global AI toggle.");
    } finally {
      setTogglingGlobal(false);
    }
  };

  const handleSaveOrgLimits = async (organizationId: string) => {
    const draft = draftLimits[organizationId];
    if (!draft || savingOrgId) return;
    setSavingOrgId(organizationId);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/admin/ai", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "update_org_limits",
          organizationId,
          enabled: draft.enabled,
          monthlyTokenLimit: Math.max(0, Number(draft.monthlyTokenLimit) || 0),
          monthlyRequestLimit: Math.max(0, Number(draft.monthlyRequestLimit) || 0),
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        setError(json.error || "Failed to update organization AI limits.");
      } else {
        setNotice("Organization AI quota and status updated.");
        await loadData();
      }
    } catch {
      setError("Network error updating organization limits.");
    } finally {
      setSavingOrgId(null);
    }
  };

  return (
    <AdminLayout
      title="AI Platform Controls"
      subtitle="Monitor aggregate AI token usage, estimated provider costs, global availability, and per-organization AI quotas"
      action={
        <button
          onClick={loadData}
          className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold cursor-pointer"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          Refresh
        </button>
      }
    >
      <div className="space-y-6">
        {error && (
          <div className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-red-700 text-sm flex items-center justify-between">
            <span>{error}</span>
            <button onClick={() => setError(null)}><X className="w-4 h-4" /></button>
          </div>
        )}
        {notice && (
          <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-sm flex items-center justify-between">
            <span className="flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4" />
              {notice}
            </span>
            <button onClick={() => setNotice(null)}><X className="w-4 h-4" /></button>
          </div>
        )}

        {loading || !data ? (
          <div className="py-16 flex flex-col items-center justify-center text-slate-500">
            <Loader2 className="w-7 h-7 animate-spin text-[#5938F5] mb-3" />
            <p className="text-sm">Loading platform AI telemetry...</p>
          </div>
        ) : (
          <>
            {!data.schemaReady && (
              <div className="p-4 rounded-2xl bg-amber-50 border border-amber-200 text-amber-900 text-xs flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                AI database tables are pending migration. Usage will populate automatically once the additive AI migration is applied.
              </div>
            )}

            {/* Global Toggle & Server Credential Health (never exposes secrets) */}
            <div className="bg-white rounded-2xl border border-slate-200 p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
              <div className="space-y-1">
                <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
                  <Sparkles className="w-4 h-4 text-[#5938F5]" />
                  Global AI Platform Switch
                </h2>
                <p className="text-xs text-slate-500">
                  Immediately enable or pause AI completions across all organizations. Provider API keys remain strictly server-side in environment variables.
                </p>
                <div className="flex flex-wrap items-center gap-2 pt-1 text-xs">
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-100 text-slate-700 font-medium">
                    <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
                    Gemini Env Key: {data.providerStatus.geminiConfigured ? "Configured" : "Missing"}
                  </span>
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-100 text-slate-700 font-medium">
                    <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
                    OpenAI Env Key: {data.providerStatus.openaiConfigured ? "Configured" : "Missing"}
                  </span>
                </div>
              </div>

              <button
                onClick={handleToggleGlobal}
                disabled={togglingGlobal}
                className={`px-5 py-2.5 rounded-xl text-sm font-semibold shadow-sm cursor-pointer transition-colors ${
                  data.globalEnabled
                    ? "bg-rose-600 hover:bg-rose-700 text-white"
                    : "bg-emerald-600 hover:bg-emerald-700 text-white"
                }`}
              >
                {togglingGlobal
                  ? "Updating..."
                  : data.globalEnabled
                  ? "Disable AI Globally"
                  : "Enable AI Globally"}
              </button>
            </div>

            {/* Aggregate KPI Strip */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="bg-white rounded-2xl border border-slate-200 p-4">
                <p className="text-xs font-medium text-slate-500">Monthly AI Requests</p>
                <p className="text-2xl font-bold text-slate-900 mt-1 tabular-nums">
                  {data.aggregate.totalRequests.toLocaleString()}
                </p>
                <p className="text-[11px] text-rose-600 mt-1">
                  {data.aggregate.totalFailedRequests} failed/timeout
                </p>
              </div>
              <div className="bg-white rounded-2xl border border-slate-200 p-4">
                <p className="text-xs font-medium text-slate-500">Monthly Total Tokens</p>
                <p className="text-2xl font-bold text-slate-900 mt-1 tabular-nums">
                  {data.aggregate.totalTokens.toLocaleString()}
                </p>
              </div>
              <div className="bg-white rounded-2xl border border-slate-200 p-4">
                <p className="text-xs font-medium text-slate-500">Est. Total Cost (Month)</p>
                <p className="text-2xl font-bold text-emerald-700 mt-1 tabular-nums">
                  ${data.aggregate.totalEstimatedCostUsd.toFixed(4)}
                </p>
              </div>
              <div className="bg-white rounded-2xl border border-slate-200 p-4 space-y-1">
                <p className="text-xs font-medium text-slate-500">Provider Cost Split</p>
                <p className="text-xs text-slate-700 tabular-nums">
                  Gemini: <strong>${(data.aggregate.providerTotals.gemini?.costUsd ?? 0).toFixed(4)}</strong> (
                  {data.aggregate.providerTotals.gemini?.requests ?? 0} req)
                </p>
                <p className="text-xs text-slate-700 tabular-nums">
                  OpenAI: <strong>${(data.aggregate.providerTotals.openai?.costUsd ?? 0).toFixed(4)}</strong> (
                  {data.aggregate.providerTotals.openai?.requests ?? 0} req)
                </p>
              </div>
            </div>

            {/* Per-Organization Usage & Quota Limits Table */}
            <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-100">
                <h3 className="text-sm font-bold text-slate-900">
                  Organization AI Usage & Limits ({data.organizations.length})
                </h3>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-slate-500 uppercase text-[10px]">
                    <tr>
                      <th className="px-4 py-3">Organization</th>
                      <th className="px-4 py-3">AI Enabled</th>
                      <th className="px-4 py-3">Provider / Model</th>
                      <th className="px-4 py-3">Month Usage</th>
                      <th className="px-4 py-3">Token Limit</th>
                      <th className="px-4 py-3">Request Limit</th>
                      <th className="px-4 py-3 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {data.organizations.map((org) => {
                      const draft = draftLimits[org.organizationId] || {
                        enabled: org.aiEnabled,
                        monthlyTokenLimit: org.monthlyTokenLimit,
                        monthlyRequestLimit: org.monthlyRequestLimit,
                      };
                      return (
                        <tr key={org.organizationId}>
                          <td className="px-4 py-3">
                            <p className="font-semibold text-slate-900">{org.name}</p>
                            <p className="text-[11px] text-slate-400">
                              {org.planTier} · Chatbot {org.chatbotEnabled ? "On" : "Off"}
                            </p>
                          </td>
                          <td className="px-4 py-3">
                            <input
                              type="checkbox"
                              checked={draft.enabled}
                              onChange={(e) =>
                                setDraftLimits((prev) => ({
                                  ...prev,
                                  [org.organizationId]: { ...draft, enabled: e.target.checked },
                                }))
                              }
                              className="w-4 h-4 accent-[#5938F5]"
                            />
                          </td>
                          <td className="px-4 py-3 text-slate-600">
                            {org.provider} / {org.model}
                          </td>
                          <td className="px-4 py-3 tabular-nums text-slate-700">
                            <div>{org.monthUsage.totalTokens.toLocaleString()} tok</div>
                            <div className="text-[11px] text-slate-400">
                              {org.monthUsage.requests} req · ${org.monthUsage.estimatedCostUsd.toFixed(4)}
                            </div>
                          </td>
                          <td className="px-4 py-3">
                            <input
                              type="number"
                              min={0}
                              value={draft.monthlyTokenLimit}
                              onChange={(e) =>
                                setDraftLimits((prev) => ({
                                  ...prev,
                                  [org.organizationId]: {
                                    ...draft,
                                    monthlyTokenLimit: Number(e.target.value),
                                  },
                                }))
                              }
                              className="w-28 px-2 py-1 text-xs border border-slate-200 rounded-lg tabular-nums"
                            />
                          </td>
                          <td className="px-4 py-3">
                            <input
                              type="number"
                              min={0}
                              value={draft.monthlyRequestLimit}
                              onChange={(e) =>
                                setDraftLimits((prev) => ({
                                  ...prev,
                                  [org.organizationId]: {
                                    ...draft,
                                    monthlyRequestLimit: Number(e.target.value),
                                  },
                                }))
                              }
                              className="w-24 px-2 py-1 text-xs border border-slate-200 rounded-lg tabular-nums"
                            />
                          </td>
                          <td className="px-4 py-3 text-right">
                            <button
                              onClick={() => handleSaveOrgLimits(org.organizationId)}
                              disabled={savingOrgId === org.organizationId}
                              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white text-xs font-semibold cursor-pointer"
                            >
                              {savingOrgId === org.organizationId ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <Save className="w-3.5 h-3.5" />
                              )}
                              Save
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          </>
        )}
      </div>
    </AdminLayout>
  );
}
