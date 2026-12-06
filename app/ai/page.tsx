"use client";

import React, { useCallback, useEffect, useState } from "react";
import AppLayout from "@/components/AppLayout";
import {
  Sparkles,
  Bot,
  BookOpen,
  FlaskConical,
  BarChart3,
  Save,
  Plus,
  Trash2,
  Send,
  Loader2,
  CheckCircle2,
  AlertTriangle,
  RefreshCw,
  ShieldCheck,
  X,
} from "lucide-react";

interface ModelSpec {
  id: string;
  provider: "gemini" | "openai";
  label: string;
  description: string;
}

interface ProviderStatus {
  envEnabled: boolean;
  defaultProvider: "gemini" | "openai";
  defaultModel: string;
  geminiConfigured: boolean;
  openaiConfigured: boolean;
  models: ModelSpec[];
}

interface AIConfig {
  organizationId: string;
  enabled: boolean;
  provider: "gemini" | "openai";
  model: string;
  monthlyTokenLimit: number;
  monthlyRequestLimit: number;
  chatbotEnabled: boolean;
  assistantName: string;
  personality: string;
  language: string;
  tone: "professional" | "friendly" | "concise" | "formal";
  businessDescription: string;
  policies: string;
  productsServices: string;
  fallbackResponse: string;
  handoffEnabled: boolean;
  handoffKeywords: string;
  handoffMessage: string;
  answerMode: "all_messages" | "unassigned_only" | "outside_hours_only";
  operatingHours: string;
  timezone: string;
  allowedBehavior: string;
  templateOutsideWindow: string;
}

interface KnowledgeEntry {
  id: string;
  question: string;
  answer: string;
  keywords: string | null;
  isActive: boolean;
  updatedAt: string;
}

interface KnowledgeDocument {
  id: string;
  title: string;
  category: string;
  content: string;
  isActive: boolean;
  updatedAt: string;
}

interface UsageHistoryRow {
  id: string;
  feature: string;
  provider: string;
  model: string;
  totalTokens: number;
  estimatedCostUsd: number;
  latencyMs: number;
  status: string;
  errorCode: string | null;
  createdAt: string;
}

export default function AIPlatformPage() {
  const [activeTab, setActiveTab] = useState<"settings" | "knowledge" | "tester" | "usage">("settings");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [globalEnabled, setGlobalEnabled] = useState(true);
  const [providerStatus, setProviderStatus] = useState<ProviderStatus | null>(null);
  const [config, setConfig] = useState<AIConfig | null>(null);
  const [monthlyUsage, setMonthlyUsage] = useState({ totalTokens: 0, requestCount: 0, estimatedCostUsd: 0 });

  // Knowledge base state
  const [entries, setEntries] = useState<KnowledgeEntry[]>([]);
  const [documents, setDocuments] = useState<KnowledgeDocument[]>([]);
  const [newFaqQ, setNewFaqQ] = useState("");
  const [newFaqA, setNewFaqA] = useState("");
  const [newFaqKw, setNewFaqKw] = useState("");
  const [newDocTitle, setNewDocTitle] = useState("");
  const [newDocCat, setNewDocCat] = useState("Policies");
  const [newDocContent, setNewDocContent] = useState("");
  const [kbSaving, setKbSaving] = useState(false);

  // Usage report state
  const [usageReport, setUsageReport] = useState<{
    summary: {
      totalRequests: number;
      successfulRequests: number;
      failedRequests: number;
      totalTokens: number;
      estimatedCostUsd: number;
    };
    byFeature: Record<string, { requests: number; tokens: number; costUsd: number }>;
    recentHistory: UsageHistoryRow[];
  } | null>(null);

  // Chatbot Test Playground state
  const [testMessages, setTestMessages] = useState<
    Array<{
      role: "user" | "assistant";
      content: string;
      meta?: string;
      handoff?: boolean;
      error?: boolean;
    }>
  >([]);
  const [testInput, setTestInput] = useState("");
  const [simulateWindowClosed, setSimulateWindowClosed] = useState(false);
  const [testing, setTesting] = useState(false);

  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [cfgRes, kbRes, usageRes] = await Promise.all([
        fetch("/api/ai/config", { cache: "no-store" }),
        fetch("/api/ai/knowledge", { cache: "no-store" }),
        fetch("/api/ai/usage?limit=50", { cache: "no-store" }),
      ]);
      const cfgData = await cfgRes.json();
      const kbData = await kbRes.json();
      const usageData = await usageRes.json();

      if (!cfgRes.ok || !cfgData.success) {
        setError(cfgData.error || "Failed to load AI configuration.");
      } else {
        setGlobalEnabled(Boolean(cfgData.globalEnabled));
        setProviderStatus(cfgData.providerStatus || null);
        setConfig(cfgData.config || null);
        setMonthlyUsage(cfgData.monthlyUsage || { totalTokens: 0, requestCount: 0, estimatedCostUsd: 0 });
      }

      if (kbRes.ok && kbData.success) {
        setEntries(kbData.entries || []);
        setDocuments(kbData.documents || []);
      }

      if (usageRes.ok && usageData.success) {
        setUsageReport({
          summary: usageData.summary,
          byFeature: usageData.byFeature || {},
          recentHistory: usageData.recentHistory || [],
        });
      }
    } catch {
      setError("Network error loading AI Platform data.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => {
      if (active) void loadAll();
    });
    return () => {
      active = false;
    };
  }, [loadAll]);

  const handleSaveConfig = async () => {
    if (!config || saving) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/ai/config", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(config),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setError(data.error || "Failed to save AI configuration.");
      } else {
        setConfig(data.config);
        setNotice("AI Platform and Chatbot settings saved.");
      }
    } catch {
      setError("Network error saving AI settings.");
    } finally {
      setSaving(false);
    }
  };

  const handleAddFaq = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newFaqQ.trim() || !newFaqA.trim() || kbSaving) return;
    setKbSaving(true);
    setError(null);
    try {
      const res = await fetch("/api/ai/knowledge", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "entry",
          question: newFaqQ.trim(),
          answer: newFaqA.trim(),
          keywords: newFaqKw.trim() || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setError(data.error || "Failed to add FAQ.");
      } else {
        setNewFaqQ("");
        setNewFaqA("");
        setNewFaqKw("");
        setNotice("FAQ added to your organization's knowledge base.");
        await loadAll();
      }
    } catch {
      setError("Network error adding FAQ.");
    } finally {
      setKbSaving(false);
    }
  };

  const handleAddDocument = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newDocTitle.trim() || !newDocContent.trim() || kbSaving) return;
    setKbSaving(true);
    setError(null);
    try {
      const res = await fetch("/api/ai/knowledge", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "document",
          title: newDocTitle.trim(),
          category: newDocCat.trim() || "General",
          content: newDocContent.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setError(data.error || "Failed to add knowledge document.");
      } else {
        setNewDocTitle("");
        setNewDocContent("");
        setNotice("Knowledge document added.");
        await loadAll();
      }
    } catch {
      setError("Network error adding knowledge document.");
    } finally {
      setKbSaving(false);
    }
  };

  const handleDeleteKnowledge = async (id: string, kind: "entry" | "document") => {
    setError(null);
    try {
      const res = await fetch(`/api/ai/knowledge/${id}?kind=${kind}`, { method: "DELETE" });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setError(data.error || "Failed to delete item.");
      } else {
        await loadAll();
      }
    } catch {
      setError("Network error deleting knowledge item.");
    }
  };

  const handleToggleKnowledge = async (id: string, kind: "entry" | "document", isActive: boolean) => {
    setError(null);
    try {
      const res = await fetch(`/api/ai/knowledge/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind, isActive }),
      });
      if (res.ok) await loadAll();
    } catch {
      setError("Network error updating item.");
    }
  };

  const handleSendTest = async (e: React.FormEvent) => {
    e.preventDefault();
    const prompt = testInput.trim();
    if (!prompt || testing) return;

    const historyForApi = testMessages
      .filter((m) => !m.error)
      .slice(-8)
      .map((m) => ({ role: m.role, content: m.content }));

    setTestMessages((prev) => [...prev, { role: "user", content: prompt }]);
    setTestInput("");
    setTesting(true);
    try {
      const res = await fetch("/api/ai/chatbot/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: prompt,
          history: historyForApi,
          simulateWindowClosed,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setTestMessages((prev) => [
          ...prev,
          {
            role: "assistant",
            content: `${data.error || "Test failed."}${
              data.fallbackPreview ? `\n\nLive fallback reply would be: "${data.fallbackPreview}"` : ""
            }`,
            error: true,
          },
        ]);
      } else {
        const metaParts = [
          data.model ? `${data.provider}/${data.model}` : null,
          typeof data.totalTokens === "number" && data.totalTokens > 0
            ? `${data.totalTokens} tokens`
            : null,
          typeof data.knowledgeSourcesUsed === "number"
            ? `${data.knowledgeSourcesUsed} KB source(s)`
            : null,
        ].filter(Boolean);
        setTestMessages((prev) => [
          ...prev,
          {
            role: "assistant",
            content: data.reply,
            meta: metaParts.join(" · "),
            handoff: Boolean(data.handoffTriggered),
          },
        ]);
      }
    } catch {
      setTestMessages((prev) => [
        ...prev,
        { role: "assistant", content: "Network error running chatbot test.", error: true },
      ]);
    } finally {
      setTesting(false);
    }
  };

  const availableModelsForProvider = (providerStatus?.models || []).filter(
    (m) => m.provider === (config?.provider || "gemini")
  );

  const tokenPercent = config?.monthlyTokenLimit
    ? Math.min(100, Math.round((monthlyUsage.totalTokens / config.monthlyTokenLimit) * 100))
    : 0;
  const reqPercent = config?.monthlyRequestLimit
    ? Math.min(100, Math.round((monthlyUsage.requestCount / config.monthlyRequestLimit) * 100))
    : 0;

  return (
    <AppLayout
      title="AI Platform & Chatbot"
      subtitle="Configure your WhatsApp AI Customer Chatbot, tenant knowledge base, and AI provider preferences"
      action={
        <button
          onClick={loadAll}
          className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold cursor-pointer"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          Refresh
        </button>
      }
    >
      <div className="p-4 sm:p-6 max-w-6xl mx-auto space-y-6">
        {!globalEnabled && (
          <div className="p-4 rounded-2xl bg-amber-50 border border-amber-200 text-amber-900 text-sm flex items-center gap-3">
            <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0" />
            <span>
              AI features are currently paused globally by the platform administrator. You can still configure your settings and knowledge base.
            </span>
          </div>
        )}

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

        {/* Navigation Tabs */}
        <div className="flex flex-wrap items-center gap-2 bg-white border border-slate-200 rounded-2xl p-1.5 w-fit">
          {(
            [
              ["settings", "Chatbot & Provider Settings", Bot],
              ["knowledge", `Knowledge Base (${entries.length + documents.length})`, BookOpen],
              ["tester", "Test Chatbot", FlaskConical],
              ["usage", "Usage & History", BarChart3],
            ] as const
          ).map(([tabId, label, Icon]) => (
            <button
              key={tabId}
              onClick={() => setActiveTab(tabId)}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold transition-colors cursor-pointer ${
                activeTab === tabId
                  ? "bg-slate-900 text-white"
                  : "text-slate-600 hover:text-slate-900 hover:bg-slate-50"
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              {label}
            </button>
          ))}
        </div>

        {loading || !config ? (
          <div className="py-16 flex flex-col items-center justify-center text-slate-500">
            <Loader2 className="w-7 h-7 animate-spin text-[#5938F5] mb-3" />
            <p className="text-sm">Loading AI Platform configuration...</p>
          </div>
        ) : (
          <>
            {/* TAB 1: SETTINGS & CHATBOT CONFIG */}
            {activeTab === "settings" && (
              <div className="space-y-6">
                {/* Provider & Master Toggles */}
                <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-5">
                  <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-100 pb-4">
                    <div>
                      <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
                        <Sparkles className="w-4 h-4 text-[#5938F5]" />
                        Workspace AI Engine & Provider
                      </h2>
                      <p className="text-xs text-slate-500 mt-0.5">
                        Credentials are managed strictly on the server via environment variables and never exposed to browsers.
                      </p>
                    </div>
                    <div className="flex items-center gap-3 text-xs">
                      <span
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg font-semibold ${
                          providerStatus?.geminiConfigured
                            ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
                            : "bg-slate-100 text-slate-500 border border-slate-200"
                        }`}
                      >
                        <ShieldCheck className="w-3.5 h-3.5" />
                        Gemini: {providerStatus?.geminiConfigured ? "Configured" : "Not Set"}
                      </span>
                      <span
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg font-semibold ${
                          providerStatus?.openaiConfigured
                            ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
                            : "bg-slate-100 text-slate-500 border border-slate-200"
                        }`}
                      >
                        <ShieldCheck className="w-3.5 h-3.5" />
                        OpenAI: {providerStatus?.openaiConfigured ? "Configured" : "Not Set"}
                      </span>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <label className="flex items-center justify-between p-4 rounded-xl border border-slate-200 bg-slate-50/50 cursor-pointer">
                      <div>
                        <p className="text-sm font-semibold text-slate-900">Enable AI for Workspace</p>
                        <p className="text-xs text-slate-500">
                          Powers Inbox Assistant, AI Automations, and Customer Chatbot.
                        </p>
                      </div>
                      <input
                        type="checkbox"
                        checked={config.enabled}
                        onChange={(e) => setConfig({ ...config, enabled: e.target.checked })}
                        className="w-4 h-4 accent-[#5938F5]"
                      />
                    </label>

                    <label className="flex items-center justify-between p-4 rounded-xl border border-slate-200 bg-slate-50/50 cursor-pointer">
                      <div>
                        <p className="text-sm font-semibold text-slate-900">Enable Live WhatsApp AI Chatbot</p>
                        <p className="text-xs text-slate-500">
                          Automatically answers inbound WhatsApp messages within the 24h window.
                        </p>
                      </div>
                      <input
                        type="checkbox"
                        checked={config.chatbotEnabled}
                        onChange={(e) => setConfig({ ...config, chatbotEnabled: e.target.checked })}
                        className="w-4 h-4 accent-[#5938F5]"
                      />
                    </label>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1.5">AI Provider</label>
                      <select
                        value={config.provider}
                        onChange={(e) => {
                          const nextProvider = e.target.value as "gemini" | "openai";
                          const firstModel =
                            (providerStatus?.models || []).find((m) => m.provider === nextProvider)?.id ||
                            (nextProvider === "openai" ? "gpt-4o-mini" : "gemini-4-hydrogen");
                          setConfig({ ...config, provider: nextProvider, model: firstModel });
                        }}
                        className="w-full px-3.5 py-2 text-sm border border-slate-200 rounded-xl bg-white"
                      >
                        <option value="gemini">Google Gemini API</option>
                        <option value="openai">OpenAI API</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1.5">Model</label>
                      <select
                        value={config.model}
                        onChange={(e) => setConfig({ ...config, model: e.target.value })}
                        className="w-full px-3.5 py-2 text-sm border border-slate-200 rounded-xl bg-white"
                      >
                        {availableModelsForProvider.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                </div>

                {/* Chatbot Persona & Business Context */}
                <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-4">
                  <h3 className="text-sm font-bold text-slate-900">Assistant Persona & Business Profile</h3>
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">Assistant Name</label>
                      <input
                        type="text"
                        value={config.assistantName}
                        onChange={(e) => setConfig({ ...config, assistantName: e.target.value })}
                        className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">Language</label>
                      <input
                        type="text"
                        value={config.language}
                        onChange={(e) => setConfig({ ...config, language: e.target.value })}
                        className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">Tone</label>
                      <select
                        value={config.tone}
                        onChange={(e) =>
                          setConfig({
                            ...config,
                            tone: e.target.value as AIConfig["tone"],
                          })
                        }
                        className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl bg-white"
                      >
                        <option value="friendly">Friendly</option>
                        <option value="professional">Professional</option>
                        <option value="concise">Concise</option>
                        <option value="formal">Formal</option>
                      </select>
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Personality</label>
                    <input
                      type="text"
                      value={config.personality}
                      onChange={(e) => setConfig({ ...config, personality: e.target.value })}
                      className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl"
                    />
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">Business Description</label>
                      <textarea
                        rows={3}
                        value={config.businessDescription}
                        onChange={(e) => setConfig({ ...config, businessDescription: e.target.value })}
                        placeholder="Describe your company, hours, location, and mission..."
                        className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">Products & Services</label>
                      <textarea
                        rows={3}
                        value={config.productsServices}
                        onChange={(e) => setConfig({ ...config, productsServices: e.target.value })}
                        placeholder="List plans, products, services, and key details..."
                        className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">Business Policies</label>
                      <textarea
                        rows={3}
                        value={config.policies}
                        onChange={(e) => setConfig({ ...config, policies: e.target.value })}
                        placeholder="Shipping, refund, warranty, and support policies..."
                        className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Allowed Response Guardrails
                      </label>
                      <textarea
                        rows={3}
                        value={config.allowedBehavior}
                        onChange={(e) => setConfig({ ...config, allowedBehavior: e.target.value })}
                        className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl"
                      />
                    </div>
                  </div>
                </div>

                {/* Handoff, Schedule & WhatsApp Compliance */}
                <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-4">
                  <h3 className="text-sm font-bold text-slate-900">
                    Human Handoff, Schedule & WhatsApp Compliance
                  </h3>

                  <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">When Chatbot Answers</label>
                      <select
                        value={config.answerMode}
                        onChange={(e) =>
                          setConfig({
                            ...config,
                            answerMode: e.target.value as AIConfig["answerMode"],
                          })
                        }
                        className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl bg-white"
                      >
                        <option value="all_messages">All Inbound Messages</option>
                        <option value="unassigned_only">Unassigned Conversations Only</option>
                        <option value="outside_hours_only">Outside Operating Hours Only</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">Operating Hours</label>
                      <input
                        type="text"
                        value={config.operatingHours}
                        onChange={(e) => setConfig({ ...config, operatingHours: e.target.value })}
                        placeholder="Mon-Fri 09:00-18:00"
                        className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">Timezone</label>
                      <input
                        type="text"
                        value={config.timezone}
                        onChange={(e) => setConfig({ ...config, timezone: e.target.value })}
                        placeholder="UTC or Asia/Kolkata"
                        className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Non-AI Fallback Response (used if AI provider fails)
                      </label>
                      <input
                        type="text"
                        value={config.fallbackResponse}
                        onChange={(e) => setConfig({ ...config, fallbackResponse: e.target.value })}
                        className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Approved Template Outside 24h Window (optional)
                      </label>
                      <input
                        type="text"
                        value={config.templateOutsideWindow}
                        onChange={(e) => setConfig({ ...config, templateOutsideWindow: e.target.value })}
                        placeholder="e.g. hello_world"
                        className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl"
                      />
                    </div>
                  </div>

                  <div className="pt-2 border-t border-slate-100 space-y-3">
                    <label className="flex items-center gap-2 text-sm font-semibold text-slate-800 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={config.handoffEnabled}
                        onChange={(e) => setConfig({ ...config, handoffEnabled: e.target.checked })}
                        className="w-4 h-4 accent-[#5938F5]"
                      />
                      Enable Automatic Human Handoff (pauses chatbot once customer asks for a human)
                    </label>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">
                          Handoff Trigger Keywords (comma-separated)
                        </label>
                        <input
                          type="text"
                          value={config.handoffKeywords}
                          onChange={(e) => setConfig({ ...config, handoffKeywords: e.target.value })}
                          className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">Handoff Message</label>
                        <input
                          type="text"
                          value={config.handoffMessage}
                          onChange={(e) => setConfig({ ...config, handoffMessage: e.target.value })}
                          className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl"
                        />
                      </div>
                    </div>
                  </div>

                  <div className="flex justify-end pt-2">
                    <button
                      onClick={handleSaveConfig}
                      disabled={saving}
                      className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[#5938F5] hover:bg-[#4d2ee0] disabled:opacity-50 text-white text-sm font-semibold shadow-sm cursor-pointer"
                    >
                      {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                      {saving ? "Saving..." : "Save AI Configuration"}
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* TAB 2: TENANT KNOWLEDGE BASE */}
            {activeTab === "knowledge" && (
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                {/* FAQ Q&A Pairs */}
                <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-4">
                  <div>
                    <h3 className="text-sm font-bold text-slate-900">FAQ Question & Answer Pairs</h3>
                    <p className="text-xs text-slate-500">
                      Strictly isolated to your organization. Grounded into chatbot & inbox AI replies.
                    </p>
                  </div>
                  <form onSubmit={handleAddFaq} className="space-y-2.5 bg-slate-50 p-3.5 rounded-xl border border-slate-200">
                    <input
                      type="text"
                      value={newFaqQ}
                      onChange={(e) => setNewFaqQ(e.target.value)}
                      placeholder="Customer question (e.g. What are your delivery times?)"
                      className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white"
                      required
                    />
                    <textarea
                      rows={3}
                      value={newFaqA}
                      onChange={(e) => setNewFaqA(e.target.value)}
                      placeholder="Approved business answer..."
                      className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white"
                      required
                    />
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        value={newFaqKw}
                        onChange={(e) => setNewFaqKw(e.target.value)}
                        placeholder="Keywords (optional: shipping, delivery)"
                        className="flex-1 px-3 py-1.5 text-xs border border-slate-200 rounded-lg bg-white"
                      />
                      <button
                        type="submit"
                        disabled={kbSaving}
                        className="inline-flex items-center gap-1 px-3.5 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold cursor-pointer"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        Add FAQ
                      </button>
                    </div>
                  </form>

                  <div className="space-y-2.5 max-h-[420px] overflow-y-auto">
                    {entries.length === 0 ? (
                      <p className="text-xs text-slate-400 text-center py-6">No FAQs added yet.</p>
                    ) : (
                      entries.map((entry) => (
                        <div
                          key={entry.id}
                          className="p-3 rounded-xl border border-slate-200 bg-white space-y-1.5"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <p className="text-xs font-semibold text-slate-900">Q: {entry.question}</p>
                            <div className="flex items-center gap-2 shrink-0">
                              <input
                                type="checkbox"
                                checked={entry.isActive}
                                onChange={(e) =>
                                  handleToggleKnowledge(entry.id, "entry", e.target.checked)
                                }
                                title="Toggle active"
                              />
                              <button
                                onClick={() => handleDeleteKnowledge(entry.id, "entry")}
                                className="text-slate-400 hover:text-red-600 cursor-pointer"
                                title="Delete FAQ"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>
                          <p className="text-xs text-slate-600 whitespace-pre-wrap">{entry.answer}</p>
                        </div>
                      ))
                    )}
                  </div>
                </div>

                {/* Knowledge Documents */}
                <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-4">
                  <div>
                    <h3 className="text-sm font-bold text-slate-900">Business Knowledge Documents</h3>
                    <p className="text-xs text-slate-500">
                      Store product guides, pricing sheets, or support playbooks for AI retrieval.
                    </p>
                  </div>
                  <form onSubmit={handleAddDocument} className="space-y-2.5 bg-slate-50 p-3.5 rounded-xl border border-slate-200">
                    <div className="grid grid-cols-3 gap-2">
                      <input
                        type="text"
                        value={newDocTitle}
                        onChange={(e) => setNewDocTitle(e.target.value)}
                        placeholder="Document title"
                        className="col-span-2 px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white"
                        required
                      />
                      <input
                        type="text"
                        value={newDocCat}
                        onChange={(e) => setNewDocCat(e.target.value)}
                        placeholder="Category"
                        className="px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white"
                      />
                    </div>
                    <textarea
                      rows={4}
                      value={newDocContent}
                      onChange={(e) => setNewDocContent(e.target.value)}
                      placeholder="Paste product details, policies, onboarding guides, or SOPs..."
                      className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white"
                      required
                    />
                    <div className="flex justify-end">
                      <button
                        type="submit"
                        disabled={kbSaving}
                        className="inline-flex items-center gap-1 px-3.5 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold cursor-pointer"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        Save Document
                      </button>
                    </div>
                  </form>

                  <div className="space-y-2.5 max-h-[420px] overflow-y-auto">
                    {documents.length === 0 ? (
                      <p className="text-xs text-slate-400 text-center py-6">No knowledge documents yet.</p>
                    ) : (
                      documents.map((doc) => (
                        <div
                          key={doc.id}
                          className="p-3 rounded-xl border border-slate-200 bg-white space-y-1.5"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div>
                              <p className="text-xs font-semibold text-slate-900">{doc.title}</p>
                              <p className="text-[11px] text-slate-400">{doc.category}</p>
                            </div>
                            <div className="flex items-center gap-2 shrink-0">
                              <input
                                type="checkbox"
                                checked={doc.isActive}
                                onChange={(e) =>
                                  handleToggleKnowledge(doc.id, "document", e.target.checked)
                                }
                                title="Toggle active"
                              />
                              <button
                                onClick={() => handleDeleteKnowledge(doc.id, "document")}
                                className="text-slate-400 hover:text-red-600 cursor-pointer"
                                title="Delete document"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>
                          <p className="text-xs text-slate-600 line-clamp-3 whitespace-pre-wrap">
                            {doc.content}
                          </p>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* TAB 3: CHATBOT TEST PLAYGROUND */}
            {activeTab === "tester" && (
              <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden flex flex-col h-[560px]">
                <div className="p-4 border-b border-slate-200 bg-slate-50/70 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                      <FlaskConical className="w-4 h-4 text-[#5938F5]" />
                      Chatbot Test Playground
                    </h3>
                    <p className="text-xs text-slate-500">
                      Test your persona, knowledge base, opt-out, and human handoff before enabling live WhatsApp replies. No real messages are sent.
                    </p>
                  </div>
                  <div className="flex items-center gap-3">
                    <label className="flex items-center gap-1.5 text-xs text-slate-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={simulateWindowClosed}
                        onChange={(e) => setSimulateWindowClosed(e.target.checked)}
                      />
                      Simulate 24h Window Closed
                    </label>
                    <button
                      onClick={() => setTestMessages([])}
                      className="text-xs font-semibold text-slate-500 hover:text-slate-900 cursor-pointer"
                    >
                      Clear Chat
                    </button>
                  </div>
                </div>

                <div className="flex-1 p-4 overflow-y-auto space-y-3 bg-slate-50/30">
                  {testMessages.length === 0 ? (
                    <div className="h-full flex flex-col items-center justify-center text-center text-slate-400 space-y-2">
                      <Bot className="w-8 h-8 text-slate-300" />
                      <p className="text-sm font-semibold text-slate-600">Send a test customer message below</p>
                      <p className="text-xs max-w-sm">
                        Try asking an FAQ question, requesting a human agent, or typing &quot;STOP&quot; to verify opt-out handling.
                      </p>
                    </div>
                  ) : (
                    testMessages.map((m, idx) => (
                      <div
                        key={idx}
                        className={`flex ${m.role === "user" ? "justify-end" : "justify-start"}`}
                      >
                        <div
                          className={`max-w-[78%] rounded-2xl px-4 py-2.5 text-sm space-y-1 ${
                            m.role === "user"
                              ? "bg-[#5938F5] text-white"
                              : m.error
                              ? "bg-rose-50 border border-rose-200 text-rose-800"
                              : "bg-white border border-slate-200 text-slate-800 shadow-xs"
                          }`}
                        >
                          <p className="whitespace-pre-wrap leading-relaxed">{m.content}</p>
                          {m.handoff && (
                            <p className="text-[11px] font-bold text-amber-700 bg-amber-50 border border-amber-200 rounded-md px-2 py-0.5 w-fit">
                              Human Handoff Triggered
                            </p>
                          )}
                          {m.meta && <p className="text-[10px] text-slate-400">{m.meta}</p>}
                        </div>
                      </div>
                    ))
                  )}
                </div>

                <form onSubmit={handleSendTest} className="p-3 border-t border-slate-200 bg-white flex items-center gap-2">
                  <input
                    type="text"
                    value={testInput}
                    onChange={(e) => setTestInput(e.target.value)}
                    placeholder="Type a simulated customer WhatsApp message..."
                    disabled={testing}
                    className="flex-1 px-3.5 py-2.5 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-[#5938F5]/20"
                  />
                  <button
                    type="submit"
                    disabled={testing || !testInput.trim()}
                    className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-[#5938F5] hover:bg-[#4d2ee0] disabled:opacity-50 text-white text-sm font-semibold cursor-pointer"
                  >
                    {testing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
                    Test
                  </button>
                </form>
              </div>
            )}

            {/* TAB 4: USAGE & REQUEST HISTORY */}
            {activeTab === "usage" && (
              <div className="space-y-5">
                <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
                  <div className="bg-white rounded-2xl border border-slate-200 p-4">
                    <p className="text-xs font-medium text-slate-500">Monthly Tokens</p>
                    <p className="text-xl font-bold text-slate-900 mt-1 tabular-nums">
                      {monthlyUsage.totalTokens.toLocaleString()}
                    </p>
                    <div className="mt-2 h-1.5 rounded-full bg-slate-100 overflow-hidden">
                      <div className="h-full bg-[#5938F5]" style={{ width: `${tokenPercent}%` }} />
                    </div>
                    <p className="text-[11px] text-slate-400 mt-1">
                      Limit: {config.monthlyTokenLimit.toLocaleString()}
                    </p>
                  </div>
                  <div className="bg-white rounded-2xl border border-slate-200 p-4">
                    <p className="text-xs font-medium text-slate-500">Monthly Requests</p>
                    <p className="text-xl font-bold text-slate-900 mt-1 tabular-nums">
                      {monthlyUsage.requestCount.toLocaleString()}
                    </p>
                    <div className="mt-2 h-1.5 rounded-full bg-slate-100 overflow-hidden">
                      <div className="h-full bg-emerald-500" style={{ width: `${reqPercent}%` }} />
                    </div>
                    <p className="text-[11px] text-slate-400 mt-1">
                      Limit: {config.monthlyRequestLimit.toLocaleString()}
                    </p>
                  </div>
                  <div className="bg-white rounded-2xl border border-slate-200 p-4">
                    <p className="text-xs font-medium text-slate-500">Estimated Cost (Month)</p>
                    <p className="text-xl font-bold text-slate-900 mt-1 tabular-nums">
                      ${(usageReport?.summary.estimatedCostUsd ?? monthlyUsage.estimatedCostUsd).toFixed(4)}
                    </p>
                    <p className="text-[11px] text-slate-400 mt-1">Actual provider calls only</p>
                  </div>
                  <div className="bg-white rounded-2xl border border-slate-200 p-4">
                    <p className="text-xs font-medium text-slate-500">Failed / Timeout Calls</p>
                    <p className="text-xl font-bold text-rose-600 mt-1 tabular-nums">
                      {usageReport?.summary.failedRequests ?? 0}
                    </p>
                    <p className="text-[11px] text-slate-400 mt-1">Zero tokens billed on failures</p>
                  </div>
                </div>

                <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
                  <div className="px-5 py-3.5 border-b border-slate-100">
                    <h3 className="text-sm font-bold text-slate-900">Recent AI Request History</h3>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-slate-50 text-slate-500 uppercase text-[10px]">
                        <tr>
                          <th className="px-4 py-2.5">Time</th>
                          <th className="px-4 py-2.5">Feature</th>
                          <th className="px-4 py-2.5">Provider / Model</th>
                          <th className="px-4 py-2.5">Tokens</th>
                          <th className="px-4 py-2.5">Est. Cost</th>
                          <th className="px-4 py-2.5">Latency</th>
                          <th className="px-4 py-2.5">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {(usageReport?.recentHistory || []).length === 0 ? (
                          <tr>
                            <td colSpan={7} className="px-4 py-8 text-center text-slate-400">
                              No AI requests recorded yet.
                            </td>
                          </tr>
                        ) : (
                          (usageReport?.recentHistory || []).map((row) => (
                            <tr key={row.id}>
                              <td className="px-4 py-2.5 text-slate-500 whitespace-nowrap">
                                {new Date(row.createdAt).toLocaleString()}
                              </td>
                              <td className="px-4 py-2.5 font-medium text-slate-800">{row.feature}</td>
                              <td className="px-4 py-2.5 text-slate-600">
                                {row.provider} / {row.model}
                              </td>
                              <td className="px-4 py-2.5 tabular-nums text-slate-700">
                                {row.totalTokens.toLocaleString()}
                              </td>
                              <td className="px-4 py-2.5 tabular-nums text-slate-700">
                                ${row.estimatedCostUsd.toFixed(5)}
                              </td>
                              <td className="px-4 py-2.5 tabular-nums text-slate-500">
                                {row.latencyMs}ms
                              </td>
                              <td className="px-4 py-2.5">
                                <span
                                  className={`px-2 py-0.5 rounded text-[11px] font-semibold ${
                                    row.status === "success"
                                      ? "bg-emerald-50 text-emerald-700"
                                      : "bg-rose-50 text-rose-700"
                                  }`}
                                >
                                  {row.status}
                                  {row.errorCode ? ` (${row.errorCode})` : ""}
                                </span>
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </AppLayout>
  );
}
