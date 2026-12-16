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
  KeyRound,
  Activity,
  Trash2,
  Globe,
} from "lucide-react";

type ProviderId = "gemini" | "openai" | "custom";

interface SupportedModel {
  id: string;
  provider: ProviderId;
  label: string;
  description: string;
}

interface CredentialStatus {
  configured: boolean;
  source: "encrypted_db" | "environment" | "none";
  maskedIndicator: string | null;
}

interface CustomProviderSummary {
  enabled: boolean;
  displayName: string;
  baseUrl: string;
  chatCompletionsUrl: string;
  modelId: string;
  organizationId: string;
  baseUrlValid: boolean;
  modelValid: boolean;
  validationError: string | null;
}

interface OrgAIRow {
  organizationId: string;
  name: string;
  planTier: string;
  orgStatus: string;
  aiEnabled: boolean;
  chatbotEnabled: boolean;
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
  centralConfig: {
    globalEnabled: boolean;
    provider: ProviderId;
    model: string;
    modelValid: boolean;
    modelValidationError: string | null;
    globalMonthlySpendLimitUsd: number;
    globalMonthlyRequestLimit: number;
    globalRateLimitPerMin: number;
    encryptionKeyConfigured: boolean;
    credentials: Record<ProviderId, CredentialStatus>;
    customProvider: CustomProviderSummary;
    supportedModels: SupportedModel[];
  };
  aggregate: {
    totalRequests: number;
    totalFailedRequests: number;
    totalTokens: number;
    totalEstimatedCostUsd: number;
    hasUnpricedUsage?: boolean;
    providerTotals: Record<
      string,
      { requests: number; tokens: number; costUsd: number; costAvailable?: boolean }
    >;
  };
  organizations: OrgAIRow[];
}

export default function SuperAdminAIControlPage() {
  const [data, setData] = useState<AdminAIData | null>(null);
  const [loading, setLoading] = useState(true);
  const [togglingGlobal, setTogglingGlobal] = useState(false);

  // Central Provider & Limits Draft
  const [centralProvider, setCentralProvider] = useState<ProviderId>("gemini");
  const [centralModel, setCentralModel] = useState("gemini-4-hydrogen");
  const [globalSpendLimit, setGlobalSpendLimit] = useState(100);
  const [globalRequestLimit, setGlobalRequestLimit] = useState(50000);
  const [globalRateLimit, setGlobalRateLimit] = useState(120);
  const [savingCentral, setSavingCentral] = useState(false);

  // Custom OpenAI-Compatible / FreeAPI LM Configuration Draft
  const [customDisplayName, setCustomDisplayName] = useState("FreeAPI LM");
  const [customBaseUrl, setCustomBaseUrl] = useState("");
  const [customModelId, setCustomModelId] = useState("");
  const [customOrgId, setCustomOrgId] = useState("");
  const [customApiKeyInput, setCustomApiKeyInput] = useState("");
  const [customEnabled, setCustomEnabled] = useState(false);
  const [savingCustom, setSavingCustom] = useState(false);

  // Write-only Credential Input (NEVER prefilled, immediately cleared on save)
  const [credProvider, setCredProvider] = useState<ProviderId>("gemini");
  const [credInput, setCredInput] = useState("");
  const [savingCred, setSavingCred] = useState(false);
  const [clearingCred, setClearingCred] = useState<ProviderId | null>(null);

  // Connection Test Result (ONLY pass/fail, latency, safe error category)
  const [testingConn, setTestingConn] = useState(false);
  const [testResult, setTestResult] = useState<{
    success: boolean;
    latencyMs: number;
    errorCategory: string | null;
    message: string;
  } | null>(null);

  // Org Quota Drafts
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
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success || !json?.centralConfig) {
        setError(json?.error || "Unable to load Super Admin AI controls.");
      } else {
        setData(json);
        const prov = (json.centralConfig.provider || "gemini") as ProviderId;
        setCentralProvider(prov);
        setCentralModel(json.centralConfig.model || "gemini-4-hydrogen");
        setGlobalSpendLimit(json.centralConfig.globalMonthlySpendLimitUsd ?? 100);
        setGlobalRequestLimit(json.centralConfig.globalMonthlyRequestLimit ?? 50000);
        setGlobalRateLimit(json.centralConfig.globalRateLimitPerMin ?? 120);
        setCredProvider(prov);

        const custom = json.centralConfig.customProvider as CustomProviderSummary | undefined;
        if (custom) {
          setCustomDisplayName(custom.displayName || "FreeAPI LM");
          setCustomBaseUrl(custom.baseUrl || "");
          setCustomModelId(custom.modelId || "");
          setCustomOrgId(custom.organizationId || "");
          setCustomEnabled(Boolean(custom.enabled));
        }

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

  const handleSaveCentralConfig = async () => {
    if (savingCentral) return;
    setSavingCentral(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/admin/ai", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "update_central_config",
          provider: centralProvider,
          model: centralProvider === "custom" ? customModelId : centralModel,
          globalMonthlySpendLimitUsd: Math.max(0, Number(globalSpendLimit) || 0),
          globalMonthlyRequestLimit: Math.max(0, Math.floor(Number(globalRequestLimit) || 0)),
          globalRateLimitPerMin: Math.max(1, Math.floor(Number(globalRateLimit) || 120)),
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        setError(json.error || "Failed to update central AI configuration.");
      } else {
        setNotice("Central Wafilow AI provider, model, and global limits updated.");
        await loadData();
      }
    } catch {
      setError("Network error updating central AI configuration.");
    } finally {
      setSavingCentral(false);
    }
  };

  const handleSaveCustomProvider = async (setAsActive: boolean) => {
    if (savingCustom) return;
    setSavingCustom(true);
    setError(null);
    setNotice(null);
    setTestResult(null);
    const pendingKey = customApiKeyInput.trim();
    try {
      const res = await fetch("/api/admin/ai", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "save_custom_provider",
          displayName: customDisplayName,
          baseUrl: customBaseUrl,
          modelId: customModelId,
          organizationId: customOrgId,
          ...(pendingKey ? { apiKey: pendingKey } : {}),
          enabled: setAsActive ? true : customEnabled,
          setAsActive,
        }),
      });
      // Immediately clear write-only API key from browser memory regardless of outcome
      setCustomApiKeyInput("");
      const json = await res.json();
      if (!res.ok || !json.success) {
        setError(json.error || "Failed to save custom AI provider configuration.");
        if (typeof json.latencyMs === "number") {
          setTestResult({
            success: false,
            latencyMs: json.latencyMs,
            errorCategory: json.errorCategory || "provider_error",
            message: json.error || "Connection verification failed.",
          });
        }
      } else {
        setNotice(json.message || "Custom AI provider configuration saved.");
        if (typeof json.latencyMs === "number") {
          setTestResult({
            success: true,
            latencyMs: json.latencyMs,
            errorCategory: null,
            message: json.message || "Verified and saved.",
          });
        }
        await loadData();
      }
    } catch {
      setCustomApiKeyInput("");
      setError("Network error saving custom AI provider configuration.");
    } finally {
      setSavingCustom(false);
    }
  };

  const handleSaveCredential = async (e: React.FormEvent) => {
    e.preventDefault();
    const raw = credInput.trim();
    if (!raw || savingCred) return;
    setSavingCred(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/admin/ai", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "set_credential",
          provider: credProvider,
          apiKey: raw,
        }),
      });
      // Immediately scrub from browser React state regardless of outcome
      setCredInput("");
      const json = await res.json();
      if (!res.ok || !json.success) {
        setError(json.error || "Failed to save encrypted credential.");
      } else {
        setNotice(
          `Central ${credProvider.toUpperCase()} credential encrypted and stored (${json.credentialStatus?.maskedIndicator || "configured"}).`
        );
        await loadData();
      }
    } catch {
      setCredInput("");
      setError("Network error saving credential.");
    } finally {
      setSavingCred(false);
    }
  };

  const handleClearCredential = async (provider: ProviderId) => {
    if (clearingCred) return;
    setClearingCred(provider);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/admin/ai", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "clear_credential", provider }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        setError(json.error || "Failed to clear stored credential.");
      } else {
        setNotice(`Removed encrypted DB credential for ${provider.toUpperCase()}.`);
        await loadData();
      }
    } catch {
      setError("Network error clearing credential.");
    } finally {
      setClearingCred(null);
    }
  };

  const handleTestConnection = async (mode: "active" | "custom_draft" = "active") => {
    if (testingConn) return;
    setTestingConn(true);
    setTestResult(null);
    setError(null);
    try {
      const payload =
        mode === "custom_draft"
          ? {
              provider: "custom" as const,
              baseUrl: customBaseUrl.trim(),
              modelId: customModelId.trim(),
              organizationId: customOrgId.trim(),
              ...(customApiKeyInput.trim() ? { apiKey: customApiKeyInput.trim() } : {}),
            }
          : undefined;

      const res = await fetch("/api/admin/ai", {
        method: "POST",
        ...(payload
          ? {
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(payload),
            }
          : {}),
      });
      const json = await res.json();
      setTestResult({
        success: Boolean(json.success),
        latencyMs: Number(json.latencyMs ?? 0),
        errorCategory: json.errorCategory || null,
        message: json.message || json.error || "Test completed.",
      });
    } catch {
      setTestResult({
        success: false,
        latencyMs: 0,
        errorCategory: "network_error",
        message: "Network error reaching Super Admin AI test endpoint.",
      });
    } finally {
      setTestingConn(false);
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
        setNotice("Organization AI access and quota updated.");
        await loadData();
      }
    } catch {
      setError("Network error updating organization limits.");
    } finally {
      setSavingOrgId(null);
    }
  };

  const modelsForSelectedProvider = (data?.centralConfig.supportedModels || []).filter(
    (m) => m.provider === centralProvider
  );

  return (
    <AdminLayout
      title="Central AI Provider & Controls"
      subtitle="Wafilow-owned AI provider, model selection, encrypted server credentials, global spend guardrails, and per-organization quotas"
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
            <p className="text-sm">Loading central AI configuration...</p>
          </div>
        ) : (
          <>
            {!data.schemaReady && (
              <div className="p-4 rounded-2xl bg-amber-50 border border-amber-200 text-amber-900 text-xs flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                AI usage tables are pending migration. Usage metrics will populate once migrated.
              </div>
            )}

            {!data.centralConfig.modelValid && (
              <div className="p-4 rounded-2xl bg-rose-50 border border-rose-200 text-rose-900 text-xs flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
                <span>
                  Invalid central model configuration: {data.centralConfig.modelValidationError} Select a valid configuration below and save.
                </span>
              </div>
            )}

            {/* Global Kill Switch */}
            <div className="bg-white rounded-2xl border border-slate-200 p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
              <div className="space-y-1">
                <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
                  <Sparkles className="w-4 h-4 text-[#5938F5]" />
                  Global AI Kill Switch
                </h2>
                <p className="text-xs text-slate-500">
                  Defaults to OFF when unconfigured. All customer organizations inherit Wafilow&apos;s central AI configuration and never see provider names, endpoints, models, or credentials.
                </p>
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

            {/* Central Provider, Model & Global Safety Limits */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-4">
                <div>
                  <h3 className="text-sm font-bold text-slate-900">
                    Central Provider, Model & Global Limits
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Every AI completion across Chatbot, Live Inbox, and Automations uses this server-side configuration.
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Active Provider</label>
                    <select
                      value={centralProvider}
                      onChange={(e) => {
                        const nextProv = e.target.value as ProviderId;
                        setCentralProvider(nextProv);
                        setTestResult(null);
                        if (nextProv !== "custom") {
                          const firstModel = data.centralConfig.supportedModels.find(
                            (m) => m.provider === nextProv
                          );
                          if (firstModel) setCentralModel(firstModel.id);
                        }
                      }}
                      className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl bg-white"
                    >
                      <option value="gemini">Google Gemini</option>
                      <option value="openai">OpenAI</option>
                      <option value="custom">FreeAPI LM (Custom OpenAI-Compatible)</option>
                    </select>
                  </div>

                  {centralProvider !== "custom" ? (
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">Active Model</label>
                      <select
                        value={centralModel}
                        onChange={(e) => setCentralModel(e.target.value)}
                        className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl bg-white"
                      >
                        {modelsForSelectedProvider.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  ) : (
                    <div className="flex items-end">
                      <div className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-slate-50 text-xs text-slate-600">
                        Status:{" "}
                        <strong className={customEnabled ? "text-emerald-700" : "text-slate-700"}>
                          {customEnabled ? "Enabled" : "Disabled"}
                        </strong>
                      </div>
                    </div>
                  )}
                </div>

                {centralProvider === "custom" && (
                  <div className="p-4 rounded-xl border border-indigo-200/80 bg-indigo-50/40 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-xs font-bold text-slate-900">
                        <Globe className="w-4 h-4 text-[#5938F5]" />
                        FreeAPI LM / OpenAI-Compatible Endpoint Configuration
                      </div>
                      <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={customEnabled}
                          onChange={(e) => setCustomEnabled(e.target.checked)}
                          className="w-4 h-4 accent-[#5938F5]"
                        />
                        Enable Provider
                      </label>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">
                          Provider Display Name
                        </label>
                        <input
                          type="text"
                          value={customDisplayName}
                          onChange={(e) => setCustomDisplayName(e.target.value)}
                          placeholder="e.g. FreeAPI LM"
                          maxLength={80}
                          className="w-full px-3 py-2 text-xs border border-slate-200 rounded-xl bg-white"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">
                          Model ID
                        </label>
                        <input
                          type="text"
                          value={customModelId}
                          onChange={(e) => setCustomModelId(e.target.value)}
                          placeholder="Enter provider model ID"
                          maxLength={160}
                          className="w-full px-3 py-2 text-xs border border-slate-200 rounded-xl bg-white font-mono"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        API Base URL (HTTPS)
                      </label>
                      <input
                        type="url"
                        value={customBaseUrl}
                        onChange={(e) => setCustomBaseUrl(e.target.value)}
                        placeholder="https://provider-domain.example/v1"
                        maxLength={512}
                        className="w-full px-3 py-2 text-xs border border-slate-200 rounded-xl bg-white font-mono"
                      />
                      <p className="text-[11px] text-slate-500 mt-1">
                        Normalized automatically without duplicating <code className="font-mono">/v1</code> or <code className="font-mono">/chat/completions</code>. Internal/private network addresses are blocked.
                      </p>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">
                          API Key (Write-Only)
                        </label>
                        <input
                          type="password"
                          autoComplete="new-password"
                          value={customApiKeyInput}
                          onChange={(e) => setCustomApiKeyInput(e.target.value)}
                          placeholder={
                            data.centralConfig.credentials.custom?.configured
                              ? `Stored (${data.centralConfig.credentials.custom.maskedIndicator || "configured"}) — enter to replace`
                              : "Enter provider API key"
                          }
                          disabled={!data.centralConfig.encryptionKeyConfigured && !data.centralConfig.credentials.custom?.configured}
                          className="w-full px-3 py-2 text-xs border border-slate-200 rounded-xl bg-white"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">
                          Organization / Project ID (Optional)
                        </label>
                        <input
                          type="text"
                          value={customOrgId}
                          onChange={(e) => setCustomOrgId(e.target.value)}
                          placeholder="Optional identifier"
                          maxLength={120}
                          className="w-full px-3 py-2 text-xs border border-slate-200 rounded-xl bg-white"
                        />
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => handleTestConnection("custom_draft")}
                        disabled={testingConn || savingCustom}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-800 text-xs font-semibold cursor-pointer"
                      >
                        {testingConn ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Activity className="w-3.5 h-3.5 text-[#5938F5]" />
                        )}
                        {testingConn ? "Testing..." : "Test Connection"}
                      </button>

                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => handleSaveCustomProvider(false)}
                          disabled={savingCustom || testingConn}
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs font-semibold cursor-pointer"
                        >
                          <Save className="w-3.5 h-3.5" />
                          Save Configuration
                        </button>
                        <button
                          type="button"
                          onClick={() => handleSaveCustomProvider(true)}
                          disabled={savingCustom || testingConn}
                          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#5938F5] hover:bg-[#4d2ee0] disabled:opacity-50 text-white text-xs font-semibold cursor-pointer"
                        >
                          {savingCustom ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <CheckCircle2 className="w-3.5 h-3.5" />
                          )}
                          Verify, Save & Activate
                        </button>
                      </div>
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Monthly Spend Limit (USD)
                    </label>
                    <input
                      type="number"
                      min={0}
                      step="1"
                      value={globalSpendLimit}
                      onChange={(e) => setGlobalSpendLimit(Number(e.target.value))}
                      className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Monthly Request Limit
                    </label>
                    <input
                      type="number"
                      min={0}
                      step="100"
                      value={globalRequestLimit}
                      onChange={(e) => setGlobalRequestLimit(Number(e.target.value))}
                      className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Global Rate Limit (/Min)
                    </label>
                    <input
                      type="number"
                      min={1}
                      value={globalRateLimit}
                      onChange={(e) => setGlobalRateLimit(Number(e.target.value))}
                      className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl tabular-nums"
                    />
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => handleTestConnection("active")}
                    disabled={testingConn}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-800 text-xs font-semibold cursor-pointer"
                  >
                    {testingConn ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Activity className="w-3.5 h-3.5 text-[#5938F5]" />
                    )}
                    {testingConn ? "Testing..." : "Test Active Connection"}
                  </button>

                  <button
                    type="button"
                    onClick={handleSaveCentralConfig}
                    disabled={savingCentral}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#5938F5] hover:bg-[#4d2ee0] disabled:opacity-50 text-white text-xs font-semibold cursor-pointer"
                  >
                    {savingCentral ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                    {centralProvider === "custom" ? "Save Global Limits & Activate" : "Save Central Config"}
                  </button>
                </div>

                {testResult && (
                  <div
                    className={`p-3 rounded-xl border text-xs space-y-1 ${
                      testResult.success
                        ? "bg-emerald-50 border-emerald-200 text-emerald-900"
                        : "bg-rose-50 border-rose-200 text-rose-900"
                    }`}
                  >
                    <div className="flex items-center justify-between font-semibold">
                      <span>{testResult.success ? "Connection Verified" : "Connection Test Failed"}</span>
                      <span className="tabular-nums">{testResult.latencyMs}ms</span>
                    </div>
                    <p>{testResult.message}</p>
                    {testResult.errorCategory && (
                      <p className="text-[11px] opacity-80">Category: {testResult.errorCategory}</p>
                    )}
                  </div>
                )}
              </div>

              {/* Central Credential Vault (Super Admin Write-Only) */}
              <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-4">
                <div>
                  <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                    <KeyRound className="w-4 h-4 text-[#5938F5]" />
                    Central Provider Credentials (Super Admin Only)
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Server environment variables are supported out of the box. Stored overrides are encrypted at rest (AES-256-GCM) and never returned to any client or log.
                  </p>
                </div>

                <div className="space-y-2">
                  {(["gemini", "openai", "custom"] as const).map((prov) => {
                    const st = data.centralConfig.credentials[prov];
                    const label =
                      prov === "custom"
                        ? `${data.centralConfig.customProvider.displayName || "FreeAPI LM"} (Custom)`
                        : prov.toUpperCase();
                    return (
                      <div
                        key={prov}
                        className="flex items-center justify-between gap-2 p-3 rounded-xl border border-slate-200 bg-slate-50/70 text-xs"
                      >
                        <div className="flex items-center gap-2">
                          <ShieldCheck
                            className={`w-4 h-4 ${
                              st.configured ? "text-emerald-600" : "text-slate-400"
                            }`}
                          />
                          <div>
                            <p className="font-semibold text-slate-900">{label}</p>
                            <p className="text-[11px] text-slate-500">
                              {st.configured
                                ? `${st.source === "encrypted_db" ? "Encrypted DB" : "Server Env"} · ${st.maskedIndicator || "••••••••"}`
                                : "Not configured"}
                            </p>
                          </div>
                        </div>
                        {st.source === "encrypted_db" && (
                          <button
                            type="button"
                            onClick={() => handleClearCredential(prov)}
                            disabled={clearingCred === prov}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-rose-200 bg-white hover:bg-rose-50 text-rose-700 text-[11px] font-semibold cursor-pointer"
                          >
                            <Trash2 className="w-3 h-3" />
                            Clear DB Key
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>

                {!data.centralConfig.encryptionKeyConfigured && (
                  <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs">
                    Set <code className="font-mono">AI_CREDENTIALS_ENCRYPTION_KEY</code> (or <code className="font-mono">ENCRYPTION_KEY</code>) in server environment variables to enable encrypted DB credential overrides, or configure server API keys directly in deployment environment variables.
                  </div>
                )}

                <form onSubmit={handleSaveCredential} className="space-y-2.5 pt-1">
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <select
                      value={credProvider}
                      onChange={(e) => setCredProvider(e.target.value as ProviderId)}
                      className="px-3 py-2 text-xs border border-slate-200 rounded-xl bg-white font-semibold"
                    >
                      <option value="gemini">Google Gemini</option>
                      <option value="openai">OpenAI</option>
                      <option value="custom">FreeAPI LM (Custom)</option>
                    </select>
                    <input
                      type="password"
                      autoComplete="new-password"
                      value={credInput}
                      onChange={(e) => setCredInput(e.target.value)}
                      placeholder="Enter replacement credential (write-only)"
                      disabled={!data.centralConfig.encryptionKeyConfigured || savingCred}
                      className="sm:col-span-2 px-3 py-2 text-xs border border-slate-200 rounded-xl bg-white disabled:bg-slate-100"
                    />
                  </div>
                  <div className="flex justify-end">
                    <button
                      type="submit"
                      disabled={
                        !data.centralConfig.encryptionKeyConfigured ||
                        savingCred ||
                        credInput.trim().length < 10
                      }
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white text-xs font-semibold cursor-pointer"
                    >
                      {savingCred ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                      Encrypt & Save Credential
                    </button>
                  </div>
                </form>
              </div>
            </div>

            {/* Aggregate KPI Strip */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="bg-white rounded-2xl border border-slate-200 p-4">
                <p className="text-xs font-medium text-slate-500">Monthly AI Requests</p>
                <p className="text-2xl font-bold text-slate-900 mt-1 tabular-nums">
                  {data.aggregate.totalRequests.toLocaleString()}
                </p>
                <p className="text-[11px] text-slate-500 mt-1">
                  Cap: {data.centralConfig.globalMonthlyRequestLimit.toLocaleString()} req ·{" "}
                  <span className="text-rose-600">{data.aggregate.totalFailedRequests} failed</span>
                </p>
              </div>
              <div className="bg-white rounded-2xl border border-slate-200 p-4">
                <p className="text-xs font-medium text-slate-500">Monthly Total Tokens</p>
                <p className="text-2xl font-bold text-slate-900 mt-1 tabular-nums">
                  {data.aggregate.totalTokens.toLocaleString()}
                </p>
              </div>
              <div className="bg-white rounded-2xl border border-slate-200 p-4">
                <p className="text-xs font-medium text-slate-500">Est. Total Spend (Month)</p>
                <p className="text-2xl font-bold text-emerald-700 mt-1 tabular-nums">
                  ${data.aggregate.totalEstimatedCostUsd.toFixed(4)}
                </p>
                <p className="text-[11px] text-slate-400 mt-1">
                  Global cap: ${data.centralConfig.globalMonthlySpendLimitUsd.toFixed(2)}
                  {data.aggregate.hasUnpricedUsage ? " (excludes custom provider)" : ""}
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
                <p className="text-xs text-slate-700 tabular-nums">
                  {data.centralConfig.customProvider.displayName || "Custom"}:{" "}
                  <strong className="text-slate-500">Pricing unavailable</strong> (
                  {data.aggregate.providerTotals.custom?.requests ?? 0} req)
                </p>
              </div>
            </div>

            {/* Per-Organization Access & Quota Table */}
            <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-100">
                <h3 className="text-sm font-bold text-slate-900">
                  Organization AI Access & Quotas ({data.organizations.length})
                </h3>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-slate-500 uppercase text-[10px]">
                    <tr>
                      <th className="px-4 py-3">Organization</th>
                      <th className="px-4 py-3">AI Enabled</th>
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
