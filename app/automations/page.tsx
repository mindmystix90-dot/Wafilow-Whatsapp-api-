"use client";

import React, { useCallback, useEffect, useState } from "react";
import AppLayout from "@/components/AppLayout";
import AutomationCanvasBuilder, {
  BuilderMediaAsset,
  BuilderSavePayload,
  BuilderTeamMember,
} from "@/components/AutomationCanvasBuilder";
import {
  AutomationAction,
  AutomationConditionGroup,
  AutomationStatus,
  AutomationTriggerConfig,
  AutomationTriggerType,
  WorkflowGraph,
  buildGraphFromLinearAutomation,
  triggerLabel,
} from "@/lib/automation-graph";
import {
  Bot,
  Plus,
  Play,
  Pause,
  Copy,
  Trash2,
  Edit3,
  FlaskConical,
  History,
  CheckCircle2,
  XCircle,
  Clock,
  Loader2,
  RefreshCw,
  X,
  Workflow,
  ChevronDown,
  ChevronRight,
  Sparkles,
} from "lucide-react";

interface AutomationItem {
  id: string;
  name: string;
  description: string | null;
  status: AutomationStatus;
  triggerType: AutomationTriggerType;
  triggerConfig: AutomationTriggerConfig;
  conditions: AutomationConditionGroup;
  actions: AutomationAction[];
  elseActions: AutomationAction[];
  workflowGraph: WorkflowGraph | null;
  version: number;
  timezone: string;
  maxRetries: number;
  runCount: number;
  lastRunAt: string | null;
  updatedAt: string;
}

interface ActionStepResult {
  actionType: string;
  branch?: "then" | "else";
  success: boolean;
  attempts?: number;
  messageId?: string;
  error?: string;
  simulated?: boolean;
}

interface ExecutionItem {
  id: string;
  automationId: string;
  automationName: string;
  triggerType: string;
  status: "running" | "succeeded" | "failed" | "skipped";
  isTest: boolean;
  attempts: number;
  matchedConditions: boolean;
  actionsExecuted: number;
  actionsSucceeded: number;
  actionResults?: ActionStepResult[];
  errorMessage: string | null;
  createdAt: string | null;
}

function createStarterGraph(): WorkflowGraph {
  return {
    nodes: [
      {
        id: "trigger-1",
        type: "trigger",
        position: { x: 240, y: 40 },
        data: {
          label: "Keyword Match",
          triggerType: "keyword",
          triggerConfig: { keywords: ["pricing", "demo"], matchMode: "contains" },
        },
      },
      {
        id: "condition-1",
        type: "condition",
        position: { x: 240, y: 200 },
        data: {
          label: "Business Hours Check",
          conditionGroup: {
            combinator: "all",
            rules: [
              {
                field: "time.business_hours",
                operator: "in_business_hours",
                value: "Mon-Fri 09:00-18:00",
              },
            ],
          },
        },
      },
      {
        id: "action-1",
        type: "action",
        position: { x: 80, y: 390 },
        data: {
          label: "Send WhatsApp Text",
          action: {
            type: "send_whatsapp_text",
            message: "Hi {{contact.name}}, thanks for reaching out! Our team will reply shortly.",
          },
        },
      },
      {
        id: "action-2",
        type: "action",
        position: { x: 410, y: 390 },
        data: {
          label: "After-Hours Reply",
          action: {
            type: "send_whatsapp_text",
            message: "Hi {{contact.name}}, we're currently outside business hours (Mon-Fri 9am-6pm) and will respond first thing next business day.",
          },
        },
      },
    ],
    edges: [
      { id: "e-t1-c1", source: "trigger-1", target: "condition-1" },
      { id: "e-c1-a1", source: "condition-1", target: "action-1", sourceHandle: "true", label: "TRUE" },
      { id: "e-c1-a2", source: "condition-1", target: "action-2", sourceHandle: "false", label: "FALSE" },
    ],
  };
}

export default function AutomationsPage() {
  const [automations, setAutomations] = useState<AutomationItem[]>([]);
  const [executions, setExecutions] = useState<ExecutionItem[]>([]);
  const [teamMembers, setTeamMembers] = useState<BuilderTeamMember[]>([]);
  const [mediaAssets, setMediaAssets] = useState<BuilderMediaAsset[]>([]);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<"workflows" | "history">("workflows");

  const [builderMode, setBuilderMode] = useState<"closed" | "create" | "edit">("closed");
  const [editingAutomation, setEditingAutomation] = useState<AutomationItem | null>(null);
  const [saving, setSaving] = useState(false);

  const [testingAutomation, setTestingAutomation] = useState<AutomationItem | null>(null);
  const [testMessage, setTestMessage] = useState("Hi, I would like pricing info");
  const [testDryRun, setTestDryRun] = useState(true);
  const [testRunning, setTestRunning] = useState(false);
  const [testResult, setTestResult] = useState<Record<string, unknown> | null>(null);

  const [expandedExecutionId, setExpandedExecutionId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // AI Automation Builder (natural-language -> draft preview -> explicit user approval)
  const [showAiGenerator, setShowAiGenerator] = useState(false);
  const [aiPrompt, setAiPrompt] = useState("");
  const [aiGenerating, setAiGenerating] = useState(false);
  const [aiGenError, setAiGenError] = useState<string | null>(null);
  const [aiPreview, setAiPreview] = useState<{
    name: string;
    description: string;
    triggerType: AutomationTriggerType;
    triggerConfig: AutomationTriggerConfig;
    conditions: AutomationConditionGroup;
    actions: AutomationAction[];
    workflowGraph: WorkflowGraph;
    nodeExplanations: Array<{ nodeId: string; label: string; kind: string; explanation: string }>;
    provider?: string;
    model?: string;
  } | null>(null);
  const [aiDraftSeed, setAiDraftSeed] = useState<{
    name: string;
    description: string;
    graph: WorkflowGraph;
  } | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [autoRes, execRes] = await Promise.all([
        fetch("/api/automations", { cache: "no-store" }),
        fetch("/api/automations/executions?limit=40", { cache: "no-store" }),
      ]);
      const autoData = await autoRes.json();
      const execData = await execRes.json();

      if (!autoRes.ok || !autoData.success) {
        setError(autoData.error || "Unable to load automations.");
      } else {
        setAutomations(autoData.automations || []);
        setTeamMembers(autoData.teamMembers || []);
        setMediaAssets(autoData.mediaAssets || []);
      }

      if (execRes.ok && execData.success) {
        setExecutions(execData.executions || []);
      }
    } catch {
      setError("Network error loading automations.");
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

  const openCreateBuilder = () => {
    setEditingAutomation(null);
    setAiDraftSeed(null);
    setBuilderMode("create");
    setError(null);
    setNotice(null);
  };

  const handleGenerateWithAI = async () => {
    if (!aiPrompt.trim() || aiGenerating) return;
    setAiGenerating(true);
    setAiGenError(null);
    setAiPreview(null);
    try {
      const res = await fetch("/api/ai/automations/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt: aiPrompt.trim() }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setAiGenError(data.error || "Unable to generate workflow preview.");
      } else {
        setAiPreview({
          name: data.name,
          description: data.description,
          triggerType: data.triggerType,
          triggerConfig: data.triggerConfig,
          conditions: data.conditions,
          actions: data.actions,
          workflowGraph: data.workflowGraph,
          nodeExplanations: data.nodeExplanations || [],
          provider: data.provider,
          model: data.model,
        });
      }
    } catch {
      setAiGenError("Network error contacting AI automation builder.");
    } finally {
      setAiGenerating(false);
    }
  };

  const approveAndLoadAiDraft = () => {
    if (!aiPreview) return;
    setEditingAutomation(null);
    setAiDraftSeed({
      name: aiPreview.name,
      description: aiPreview.description,
      graph: aiPreview.workflowGraph,
    });
    setShowAiGenerator(false);
    setBuilderMode("create");
    setNotice(
      "AI draft loaded into the visual builder as PAUSED/DRAFT. Review each node and explicitly save or activate when ready."
    );
  };

  const openEditBuilder = (item: AutomationItem) => {
    setEditingAutomation(item);
    setAiDraftSeed(null);
    setBuilderMode("edit");
    setError(null);
    setNotice(null);
  };

  const handleSaveBuilder = async (payload: BuilderSavePayload) => {
    setSaving(true);
    setError(null);
    try {
      const isEdit = builderMode === "edit" && editingAutomation;
      const url = isEdit ? `/api/automations/${editingAutomation.id}` : "/api/automations";
      const method = isEdit ? "PATCH" : "POST";

      const res = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || "Failed to save workflow.");
      }
      setNotice(
        isEdit
          ? `Workflow "${payload.name}" updated.`
          : `Workflow "${payload.name}" created.`
      );
      setBuilderMode("closed");
      setEditingAutomation(null);
      await loadAll();
    } finally {
      setSaving(false);
    }
  };

  const toggleStatus = async (item: AutomationItem) => {
    const nextStatus: AutomationStatus = item.status === "active" ? "paused" : "active";
    setError(null);
    try {
      const res = await fetch(`/api/automations/${item.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: nextStatus }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setError(data.error || "Unable to update workflow status.");
      } else {
        setNotice(`Workflow "${item.name}" is now ${nextStatus}.`);
        await loadAll();
      }
    } catch {
      setError("Network error updating workflow status.");
    }
  };

  const duplicateWorkflow = async (item: AutomationItem) => {
    setError(null);
    try {
      const res = await fetch(`/api/automations/${item.id}/duplicate`, { method: "POST" });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setError(data.error || "Unable to duplicate workflow.");
      } else {
        setNotice(`Duplicated "${item.name}".`);
        await loadAll();
      }
    } catch {
      setError("Network error duplicating workflow.");
    }
  };

  const deleteWorkflow = async (item: AutomationItem) => {
    setError(null);
    try {
      const res = await fetch(`/api/automations/${item.id}`, { method: "DELETE" });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setError(data.error || "Unable to delete workflow.");
      } else {
        setNotice(`Deleted "${item.name}".`);
        await loadAll();
      }
    } catch {
      setError("Network error deleting workflow.");
    }
  };

  const runTest = async () => {
    if (!testingAutomation) return;
    setTestRunning(true);
    setTestResult(null);
    try {
      const res = await fetch(`/api/automations/${testingAutomation.id}/test`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          messageContent: testMessage,
          dryRun: testDryRun,
        }),
      });
      const data = await res.json();
      setTestResult(data);
      await loadAll();
    } catch {
      setTestResult({ success: false, error: "Network error running workflow test." });
    } finally {
      setTestRunning(false);
    }
  };

  const activeCount = automations.filter((a) => a.status === "active").length;
  const totalRuns = automations.reduce((sum, a) => sum + (a.runCount || 0), 0);

  return (
    <AppLayout
      title="Automations"
      subtitle="Visual drag-and-drop WhatsApp workflow builder with branching conditions, media replies, and execution history"
    >
      <div className="p-4 sm:p-6 max-w-7xl mx-auto space-y-6">
        {/* Top Action Bar */}
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div className="flex items-center gap-2 bg-white border border-slate-200 rounded-xl p-1 w-fit">
            <button
              onClick={() => setActiveTab("workflows")}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                activeTab === "workflows"
                  ? "bg-slate-900 text-white"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              Visual Workflows ({automations.length})
            </button>
            <button
              onClick={() => setActiveTab("history")}
              className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                activeTab === "history"
                  ? "bg-slate-900 text-white"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              <History className="w-3.5 h-3.5" />
              Execution History ({executions.length})
            </button>
          </div>

          <div className="flex items-center gap-2.5">
            <button
              onClick={loadAll}
              className="p-2 text-slate-500 hover:text-slate-900 bg-white border border-slate-200 rounded-xl"
              title="Refresh"
            >
              <RefreshCw className="w-4 h-4" />
            </button>
            <button
              onClick={() => {
                setShowAiGenerator(true);
                setAiGenError(null);
              }}
              className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold text-violet-700 bg-violet-50 border border-violet-200 rounded-xl hover:bg-violet-100 transition-colors cursor-pointer"
            >
              <Sparkles className="w-4 h-4" />
              Generate with AI
            </button>
            <button
              onClick={openCreateBuilder}
              className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold text-white bg-emerald-600 rounded-xl hover:bg-emerald-700 shadow-sm transition-colors cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              New Visual Workflow
            </button>
          </div>
        </div>

        {/* Summary KPI Strip */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div className="bg-white rounded-2xl border border-slate-200 p-4">
            <p className="text-xs font-medium text-slate-500">Total Workflows</p>
            <p className="text-2xl font-bold text-slate-900 mt-1 tabular-nums">{automations.length}</p>
          </div>
          <div className="bg-white rounded-2xl border border-slate-200 p-4">
            <p className="text-xs font-medium text-slate-500">Active Workflows</p>
            <p className="text-2xl font-bold text-emerald-700 mt-1 tabular-nums">{activeCount}</p>
          </div>
          <div className="bg-white rounded-2xl border border-slate-200 p-4">
            <p className="text-xs font-medium text-slate-500">Total Executions</p>
            <p className="text-2xl font-bold text-slate-900 mt-1 tabular-nums">{totalRuns.toLocaleString()}</p>
          </div>
        </div>

        {/* Feedback Alerts */}
        {error && (
          <div className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-red-700 text-sm flex items-center justify-between">
            <span>{error}</span>
            <button onClick={() => setError(null)}><X className="w-4 h-4" /></button>
          </div>
        )}
        {notice && (
          <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-sm flex items-center justify-between">
            <span>{notice}</span>
            <button onClick={() => setNotice(null)}><X className="w-4 h-4" /></button>
          </div>
        )}

        {/* AI Workflow Generator Panel (Preview -> Explicit User Approval -> Draft Builder) */}
        {showAiGenerator && (
          <div className="bg-white rounded-2xl border-2 border-violet-200 shadow-sm p-5 space-y-4">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
                  <Sparkles className="w-4 h-4 text-violet-600" />
                  AI Automation Builder
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Describe your WhatsApp workflow in plain English. AI generates a validated draft preview — nothing is saved or activated without your approval.
                </p>
              </div>
              <button
                onClick={() => setShowAiGenerator(false)}
                className="text-slate-400 hover:text-slate-700"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-2">
              <textarea
                rows={3}
                value={aiPrompt}
                onChange={(e) => setAiPrompt(e.target.value)}
                placeholder='Example: "When a customer messages about pricing or demo, qualify the lead with AI, detect sentiment, and send a helpful AI reply during business hours or hand off to a human if urgent."'
                className="w-full px-3.5 py-2.5 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-violet-500/20"
              />
              <div className="flex items-center justify-between gap-3">
                <p className="text-[11px] text-slate-500">
                  Uses only allowlisted Wafilow triggers, conditions, and AI actions. Always starts as Draft/Paused.
                </p>
                <button
                  onClick={handleGenerateWithAI}
                  disabled={aiGenerating || aiPrompt.trim().length < 6}
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-violet-600 hover:bg-violet-700 disabled:opacity-50 rounded-xl cursor-pointer"
                >
                  {aiGenerating ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
                  {aiGenerating ? "Drafting workflow..." : "Generate Draft Preview"}
                </button>
              </div>
            </div>

            {aiGenError && (
              <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700">
                {aiGenError}
              </div>
            )}

            {aiPreview && (
              <div className="border border-violet-100 bg-violet-50/40 rounded-xl p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-sm font-bold text-slate-900">{aiPreview.name}</p>
                    <p className="text-xs text-slate-600">{aiPreview.description}</p>
                  </div>
                  <span className="text-[11px] font-semibold px-2.5 py-1 rounded-lg bg-amber-100 text-amber-800">
                    Draft Preview · Requires Approval
                  </span>
                </div>

                <div className="space-y-2">
                  <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                    Step-by-Step Node Explanations ({aiPreview.nodeExplanations.length} nodes)
                  </p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {aiPreview.nodeExplanations.map((n, idx) => (
                      <div key={n.nodeId} className="bg-white border border-slate-200 rounded-lg p-2.5">
                        <p className="text-xs font-semibold text-slate-900">
                          {idx + 1}. {n.label}{" "}
                          <span className="text-[10px] font-medium uppercase text-violet-600">({n.kind})</span>
                        </p>
                        <p className="text-[11px] text-slate-600 mt-0.5">{n.explanation}</p>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="flex items-center justify-end gap-2 pt-1">
                  <button
                    onClick={() => setAiPreview(null)}
                    className="px-3 py-1.5 text-xs font-semibold text-slate-600 hover:text-slate-900"
                  >
                    Discard
                  </button>
                  <button
                    onClick={approveAndLoadAiDraft}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-xl cursor-pointer"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    Review & Edit in Visual Builder (Draft)
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Visual Drag-and-Drop Builder */}
        {builderMode !== "closed" && (
          <AutomationCanvasBuilder
            key={editingAutomation?.id || (aiDraftSeed ? `ai-draft-${aiDraftSeed.name}` : "new-workflow")}
            initialName={editingAutomation?.name || aiDraftSeed?.name || ""}
            initialDescription={editingAutomation?.description || aiDraftSeed?.description || ""}
            initialStatus={editingAutomation?.status || (aiDraftSeed ? "draft" : "paused")}
            initialTimezone={editingAutomation?.timezone || "UTC"}
            initialMaxRetries={editingAutomation?.maxRetries || 3}
            initialGraph={
              editingAutomation
                ? editingAutomation.workflowGraph ||
                  buildGraphFromLinearAutomation({
                    triggerType: editingAutomation.triggerType,
                    triggerConfig: editingAutomation.triggerConfig,
                    conditions: editingAutomation.conditions,
                    actions: editingAutomation.actions,
                    elseActions: editingAutomation.elseActions,
                  })
                : aiDraftSeed?.graph || createStarterGraph()
            }
            version={editingAutomation?.version}
            teamMembers={teamMembers}
            mediaAssets={mediaAssets}
            saving={saving}
            onSave={handleSaveBuilder}
            onCancel={() => {
              setBuilderMode("closed");
              setEditingAutomation(null);
              setAiDraftSeed(null);
            }}
          />
        )}

        {/* Workflows List */}
        {activeTab === "workflows" && builderMode === "closed" && (
          loading ? (
            <div className="py-16 flex flex-col items-center justify-center text-slate-500">
              <Loader2 className="w-7 h-7 animate-spin text-emerald-600 mb-3" />
              <p className="text-sm">Loading workflows...</p>
            </div>
          ) : automations.length === 0 ? (
            <div className="bg-white rounded-2xl border border-slate-200 py-16 px-6 text-center">
              <div className="w-12 h-12 rounded-2xl bg-emerald-50 text-emerald-600 flex items-center justify-center mx-auto mb-3">
                <Workflow className="w-6 h-6" />
              </div>
              <h3 className="text-base font-semibold text-slate-900">Build your first visual WhatsApp workflow</h3>
              <p className="text-sm text-slate-500 mt-1 max-w-md mx-auto">
                Drag triggers, conditions, business-hours rules, media replies, and agent assignments onto an interactive canvas.
              </p>
              <button
                onClick={openCreateBuilder}
                className="mt-5 inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold text-white bg-emerald-600 rounded-xl hover:bg-emerald-700"
              >
                <Plus className="w-4 h-4" /> Open Visual Builder
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {automations.map((item) => {
                const nodeCount = item.workflowGraph?.nodes?.length || item.actions.length + 1;
                return (
                  <div
                    key={item.id}
                    className="bg-white rounded-2xl border border-slate-200 p-5 flex flex-col justify-between gap-4 hover:border-slate-300 transition-colors"
                  >
                    <div>
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <Bot className="w-4 h-4 text-emerald-600 shrink-0" />
                            <h3 className="text-base font-semibold text-slate-900 truncate">{item.name}</h3>
                          </div>
                          {item.description && (
                            <p className="text-xs text-slate-500 mt-1 line-clamp-2">{item.description}</p>
                          )}
                        </div>
                        <span
                          className={`px-2.5 py-1 rounded-md text-[11px] font-semibold uppercase tracking-wide shrink-0 ${
                            item.status === "active"
                              ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
                              : "bg-slate-100 text-slate-600 border border-slate-200"
                          }`}
                        >
                          {item.status}
                        </span>
                      </div>

                      <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-slate-500 tabular-nums">
                        <span>Trigger: <strong className="text-slate-700">{triggerLabel(item.triggerType)}</strong></span>
                        <span>Nodes: <strong className="text-slate-700">{nodeCount}</strong></span>
                        <span>Runs: <strong className="text-slate-700">{item.runCount}</strong></span>
                        <span>Version: <strong className="text-slate-700">v{item.version}</strong></span>
                      </div>
                    </div>

                    <div className="pt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <button
                          onClick={() => openEditBuilder(item)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-800 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors"
                        >
                          <Edit3 className="w-3.5 h-3.5" /> Edit Canvas
                        </button>
                        <button
                          onClick={() => {
                            setTestingAutomation(item);
                            setTestResult(null);
                          }}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-lg transition-colors"
                        >
                          <FlaskConical className="w-3.5 h-3.5" /> Test
                        </button>
                      </div>

                      <div className="flex items-center gap-1">
                        <button
                          onClick={() => toggleStatus(item)}
                          title={item.status === "active" ? "Pause workflow" : "Activate workflow"}
                          className={`p-1.5 rounded-lg transition-colors ${
                            item.status === "active"
                              ? "text-amber-600 hover:bg-amber-50"
                              : "text-emerald-600 hover:bg-emerald-50"
                          }`}
                        >
                          {item.status === "active" ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
                        </button>
                        <button
                          onClick={() => duplicateWorkflow(item)}
                          title="Duplicate workflow"
                          className="p-1.5 text-slate-500 hover:text-slate-800 hover:bg-slate-100 rounded-lg"
                        >
                          <Copy className="w-4 h-4" />
                        </button>
                        <button
                          onClick={() => deleteWorkflow(item)}
                          title="Delete workflow"
                          className="p-1.5 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-lg"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )
        )}

        {/* Execution History Table */}
        {activeTab === "history" && (
          <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
            {executions.length === 0 ? (
              <div className="py-16 text-center text-slate-500 text-sm">
                No automation executions recorded yet.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                      <th className="px-4 py-3">Workflow</th>
                      <th className="px-4 py-3">Status</th>
                      <th className="px-4 py-3">Actions</th>
                      <th className="px-4 py-3">Mode</th>
                      <th className="px-4 py-3">Details</th>
                      <th className="px-4 py-3 text-right">Time</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-xs">
                    {executions.map((ex) => {
                      const isExpanded = expandedExecutionId === ex.id;
                      const steps = Array.isArray(ex.actionResults) ? ex.actionResults : [];
                      return (
                        <React.Fragment key={ex.id}>
                          <tr
                            onClick={() => setExpandedExecutionId(isExpanded ? null : ex.id)}
                            className="hover:bg-slate-50/70 cursor-pointer"
                          >
                            <td className="px-4 py-3 font-semibold text-slate-900">
                              <div className="inline-flex items-center gap-1.5">
                                {isExpanded ? (
                                  <ChevronDown className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                                ) : (
                                  <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                                )}
                                <span>{ex.automationName}</span>
                              </div>
                            </td>
                            <td className="px-4 py-3">
                              <span className="inline-flex items-center gap-1 font-semibold capitalize">
                                {ex.status === "succeeded" && <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />}
                                {ex.status === "failed" && <XCircle className="w-3.5 h-3.5 text-red-600" />}
                                {ex.status !== "succeeded" && ex.status !== "failed" && (
                                  <Clock className="w-3.5 h-3.5 text-slate-400" />
                                )}
                                {ex.status}
                              </span>
                            </td>
                            <td className="px-4 py-3 tabular-nums text-slate-700">
                              {ex.actionsSucceeded}/{ex.actionsExecuted}
                            </td>
                            <td className="px-4 py-3 text-slate-600">{ex.isTest ? "Test" : "Live"}</td>
                            <td className="px-4 py-3 text-slate-500 max-w-xs truncate">
                              {ex.errorMessage || (ex.matchedConditions ? "Conditions matched" : "No matching branch")}
                            </td>
                            <td className="px-4 py-3 text-right text-slate-500 tabular-nums">
                              {ex.createdAt ? new Date(ex.createdAt).toLocaleString() : "—"}
                            </td>
                          </tr>
                          {isExpanded && (
                            <tr className="bg-slate-50/80">
                              <td colSpan={6} className="px-6 py-3.5">
                                <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-2">
                                  Per-Step Execution Breakdown
                                </p>
                                {steps.length === 0 ? (
                                  <p className="text-xs text-slate-500">
                                    No action steps executed ({ex.errorMessage || "Trigger or conditions did not match"}).
                                  </p>
                                ) : (
                                  <div className="space-y-1.5">
                                    {steps.map((step, idx) => (
                                      <div
                                        key={`${ex.id}-step-${idx}`}
                                        className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-lg bg-white border border-slate-200"
                                      >
                                        <div className="flex items-center gap-2 min-w-0">
                                          {step.success ? (
                                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                                          ) : (
                                            <XCircle className="w-3.5 h-3.5 text-red-600 shrink-0" />
                                          )}
                                          <span className="font-semibold text-slate-900">
                                            Step {idx + 1}: {step.actionType.replace(/_/g, " ")}
                                          </span>
                                          {step.branch && (
                                            <span className="px-1.5 py-0.5 rounded bg-slate-100 text-[10px] font-semibold uppercase text-slate-600">
                                              {step.branch}
                                            </span>
                                          )}
                                          {step.simulated && (
                                            <span className="px-1.5 py-0.5 rounded bg-blue-50 text-[10px] font-semibold text-blue-700">
                                              Dry Run
                                            </span>
                                          )}
                                        </div>
                                        <div className="text-[11px] text-slate-600">
                                          {step.success ? (
                                            <span className="text-emerald-700 font-medium">
                                              Succeeded{step.attempts && step.attempts > 1 ? ` (${step.attempts} attempts)` : ""}
                                              {step.messageId ? ` · ID: ${step.messageId.slice(0, 18)}…` : ""}
                                            </span>
                                          ) : (
                                            <span className="text-red-600 font-medium">
                                              Failed: {step.error || "Action error"}
                                            </span>
                                          )}
                                        </div>
                                      </div>
                                    ))}
                                  </div>
                                )}
                              </td>
                            </tr>
                          )}
                        </React.Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* Test Workflow Modal */}
        {testingAutomation && (
          <div className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-xs flex items-center justify-center p-4">
            <div className="bg-white rounded-2xl border border-slate-200 max-w-lg w-full p-6 space-y-4 shadow-xl">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-base font-bold text-slate-900">Test Workflow</h3>
                  <p className="text-xs text-slate-500">{testingAutomation.name}</p>
                </div>
                <button
                  onClick={() => setTestingAutomation(null)}
                  className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Simulated Incoming Customer Message
                </label>
                <input
                  type="text"
                  value={testMessage}
                  onChange={(e) => setTestMessage(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl"
                />
              </div>

              <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={testDryRun}
                  onChange={(e) => setTestDryRun(e.target.checked)}
                  className="rounded border-slate-300 text-emerald-600"
                />
                Dry-run mode (evaluate graph & conditions without sending a live WhatsApp message)
              </label>

              {testResult && (
                <pre className="p-3 rounded-xl bg-slate-900 text-emerald-300 text-[11px] overflow-x-auto max-h-56">
                  {JSON.stringify(testResult, null, 2)}
                </pre>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  onClick={() => setTestingAutomation(null)}
                  className="px-4 py-2 text-xs font-semibold text-slate-600 bg-slate-100 rounded-xl hover:bg-slate-200"
                >
                  Close
                </button>
                <button
                  onClick={runTest}
                  disabled={testRunning}
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-emerald-600 rounded-xl hover:bg-emerald-700 disabled:opacity-50"
                >
                  {testRunning ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
                  Run Test
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </AppLayout>
  );
}
