"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import AppLayout from "@/components/AppLayout";
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  Clock,
  Copy,
  Edit3,
  Filter,
  GitBranch,
  History,
  Loader2,
  MessageSquare,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Tag,
  Trash2,
  UserCheck,
  UserPlus,
  X,
  XCircle,
  Zap,
} from "lucide-react";

type AutomationTriggerType =
  | "incoming_message"
  | "keyword"
  | "new_contact"
  | "conversation_assigned";

type AutomationStatus = "active" | "paused" | "draft";

type ConditionOperator =
  | "equals"
  | "not_equals"
  | "contains"
  | "not_contains"
  | "starts_with"
  | "has_tag"
  | "missing_tag";

interface AutomationConditionRule {
  field:
    | "message.content"
    | "message.type"
    | "contact.name"
    | "contact.phoneNumber"
    | "contact.status"
    | "contact.tags"
    | "conversation.status"
    | "conversation.assignedUserId";
  operator: ConditionOperator;
  value: string;
}

interface AutomationConditionGroup {
  combinator: "all" | "any";
  rules: AutomationConditionRule[];
}

type AutomationAction =
  | { type: "send_whatsapp_text"; message: string }
  | { type: "assign_conversation"; assignedUserId: string | null }
  | { type: "add_contact_tag"; tag: string }
  | { type: "remove_contact_tag"; tag: string }
  | { type: "update_contact_field"; field: "name" | "status"; value: string };

interface AutomationTriggerConfig {
  keywords?: string[];
  matchMode?: "contains" | "exact" | "starts_with";
  caseSensitive?: boolean;
  assignedUserId?: string | null;
}

interface WorkflowRecord {
  id: string;
  organizationId: string;
  name: string;
  description: string | null;
  status: AutomationStatus;
  triggerType: AutomationTriggerType;
  triggerConfig: AutomationTriggerConfig;
  conditions: AutomationConditionGroup;
  actions: AutomationAction[];
  elseActions: AutomationAction[];
  maxRetries: number;
  runCount: number;
  lastRunAt: string | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

interface TeamMember {
  id: string;
  name: string | null;
  email: string | null;
  role: string;
}

interface WorkspaceContact {
  id: string;
  name: string;
  phone: string;
  tags: string[];
  status: string;
}

interface ActionOutcome {
  actionType: string;
  branch: "then" | "else";
  success: boolean;
  attempts: number;
  messageId?: string;
  error?: string;
  errorType?: string;
  simulated?: boolean;
}

interface ExecutionRecord {
  id: string;
  automationId: string;
  automationName: string;
  triggerType: string;
  eventId: string | null;
  contactId: string | null;
  status: string;
  isTest: boolean;
  attempts: number;
  maxAttempts: number;
  matchedConditions: boolean;
  actionsExecuted: number;
  actionsSucceeded: number;
  actionResults: ActionOutcome[];
  errorMessage: string | null;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string | null;
}

interface TestResult {
  automationId: string;
  automationName: string;
  status: "succeeded" | "failed" | "skipped";
  matchedTrigger: boolean;
  matchedConditions: boolean;
  branchExecuted: "then" | "else" | "none";
  actionsExecuted: number;
  actionsSucceeded: number;
  attempts: number;
  actionResults: ActionOutcome[];
  errorMessage: string | null;
}

interface BuilderFormState {
  id: string | null;
  name: string;
  description: string;
  status: AutomationStatus;
  triggerType: AutomationTriggerType;
  keywordsText: string;
  matchMode: "contains" | "exact" | "starts_with";
  caseSensitive: boolean;
  triggerAssignedUserId: string;
  combinator: "all" | "any";
  rules: AutomationConditionRule[];
  actions: AutomationAction[];
  elseActions: AutomationAction[];
  maxRetries: number;
}

const TRIGGER_LABELS: Record<AutomationTriggerType, string> = {
  incoming_message: "Incoming WhatsApp Message",
  keyword: "Keyword Match",
  new_contact: "New Contact Created",
  conversation_assigned: "Conversation Assigned",
};

const CONDITION_FIELDS: Array<{ value: AutomationConditionRule["field"]; label: string }> = [
  { value: "message.content", label: "Message Text" },
  { value: "message.type", label: "Message Type" },
  { value: "contact.name", label: "Contact Name" },
  { value: "contact.phoneNumber", label: "Contact Phone" },
  { value: "contact.status", label: "Contact Status" },
  { value: "contact.tags", label: "Contact Tags" },
  { value: "conversation.status", label: "Conversation Status" },
  { value: "conversation.assignedUserId", label: "Assigned Team Member ID" },
];

const CONDITION_OPERATORS: Array<{ value: ConditionOperator; label: string }> = [
  { value: "contains", label: "contains" },
  { value: "not_contains", label: "does not contain" },
  { value: "equals", label: "equals" },
  { value: "not_equals", label: "does not equal" },
  { value: "starts_with", label: "starts with" },
  { value: "has_tag", label: "has tag" },
  { value: "missing_tag", label: "does not have tag" },
];

const ACTION_LABELS: Record<AutomationAction["type"], string> = {
  send_whatsapp_text: "Send WhatsApp Reply",
  assign_conversation: "Assign Conversation",
  add_contact_tag: "Add Contact Tag",
  remove_contact_tag: "Remove Contact Tag",
  update_contact_field: "Update Contact Field",
};

function createDefaultForm(): BuilderFormState {
  return {
    id: null,
    name: "",
    description: "",
    status: "active",
    triggerType: "keyword",
    keywordsText: "pricing, quote, info",
    matchMode: "contains",
    caseSensitive: false,
    triggerAssignedUserId: "",
    combinator: "all",
    rules: [],
    actions: [
      {
        type: "send_whatsapp_text",
        message: "Hi {{contact.name}}, thanks for reaching out! Our team will get back to you shortly.",
      },
    ],
    elseActions: [],
    maxRetries: 3,
  };
}

function formFromWorkflow(wf: WorkflowRecord): BuilderFormState {
  return {
    id: wf.id,
    name: wf.name,
    description: wf.description || "",
    status: wf.status,
    triggerType: wf.triggerType,
    keywordsText: (wf.triggerConfig.keywords || []).join(", "),
    matchMode: wf.triggerConfig.matchMode || "contains",
    caseSensitive: Boolean(wf.triggerConfig.caseSensitive),
    triggerAssignedUserId: wf.triggerConfig.assignedUserId || "",
    combinator: wf.conditions?.combinator === "any" ? "any" : "all",
    rules: Array.isArray(wf.conditions?.rules) ? wf.conditions.rules : [],
    actions: Array.isArray(wf.actions) && wf.actions.length > 0 ? wf.actions : [],
    elseActions: Array.isArray(wf.elseActions) ? wf.elseActions : [],
    maxRetries: wf.maxRetries || 3,
  };
}

function createActionByType(type: AutomationAction["type"]): AutomationAction {
  switch (type) {
    case "send_whatsapp_text":
      return { type: "send_whatsapp_text", message: "" };
    case "assign_conversation":
      return { type: "assign_conversation", assignedUserId: null };
    case "add_contact_tag":
      return { type: "add_contact_tag", tag: "" };
    case "remove_contact_tag":
      return { type: "remove_contact_tag", tag: "" };
    case "update_contact_field":
      return { type: "update_contact_field", field: "status", value: "active" };
  }
}

function formatDateTime(iso: string | null): string {
  if (!iso) return "Never";
  try {
    return new Date(iso).toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return iso;
  }
}

export default function AutomationsPage() {
  const [activeTab, setActiveTab] = useState<"workflows" | "history">("workflows");
  const [automations, setAutomations] = useState<WorkflowRecord[]>([]);
  const [teamMembers, setTeamMembers] = useState<TeamMember[]>([]);
  const [contacts, setContacts] = useState<WorkspaceContact[]>([]);
  const [executions, setExecutions] = useState<ExecutionRecord[]>([]);
  const [schemaReady, setSchemaReady] = useState(true);
  const [loading, setLoading] = useState(true);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyStatusFilter, setHistoryStatusFilter] = useState<string>("all");
  const [statusFilter, setStatusFilter] = useState<string>("all");

  const [banner, setBanner] = useState<{ type: "success" | "error"; text: string } | null>(null);

  // Builder Modal State
  const [builderOpen, setBuilderOpen] = useState(false);
  const [form, setForm] = useState<BuilderFormState>(createDefaultForm);
  const [saving, setSaving] = useState(false);

  // Test Modal State
  const [testTarget, setTestTarget] = useState<WorkflowRecord | null>(null);
  const [testContactId, setTestContactId] = useState("");
  const [testMessage, setTestMessage] = useState("Hi, can you share pricing?");
  const [testDryRun, setTestDryRun] = useState(true);
  const [testRunning, setTestRunning] = useState(false);
  const [testResult, setTestResult] = useState<TestResult | null>(null);

  // Delete Confirmation Modal State
  const [deleteTarget, setDeleteTarget] = useState<WorkflowRecord | null>(null);
  const [deleting, setDeleting] = useState(false);

  // Busy row ID for quick actions
  const [busyId, setBusyId] = useState<string | null>(null);

  const showNotice = useCallback((type: "success" | "error", text: string) => {
    setBanner({ type, text });
  }, []);

  const loadWorkflows = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/automations", { cache: "no-store" });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Failed to load automation workflows.");
      }
      setAutomations(Array.isArray(data.automations) ? data.automations : []);
      setTeamMembers(Array.isArray(data.teamMembers) ? data.teamMembers : []);
      setSchemaReady(data.schemaReady !== false);
    } catch (err: unknown) {
      showNotice("error", err instanceof Error ? err.message : "Failed to load automations.");
    } finally {
      setLoading(false);
    }
  }, [showNotice]);

  const loadExecutions = useCallback(async () => {
    setHistoryLoading(true);
    try {
      const qs = new URLSearchParams({ limit: "50" });
      if (historyStatusFilter !== "all") qs.set("status", historyStatusFilter);
      const res = await fetch(`/api/automations/executions?${qs.toString()}`, { cache: "no-store" });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Failed to load execution history.");
      }
      setExecutions(Array.isArray(data.executions) ? data.executions : []);
    } catch (err: unknown) {
      showNotice("error", err instanceof Error ? err.message : "Failed to load execution history.");
    } finally {
      setHistoryLoading(false);
    }
  }, [historyStatusFilter, showNotice]);

  const loadContacts = useCallback(async () => {
    try {
      const res = await fetch("/api/contacts?environment=production", { cache: "no-store" });
      const data = await res.json();
      if (res.ok && Array.isArray(data.contacts)) {
        setContacts(data.contacts);
        if (data.contacts.length > 0 && !testContactId) {
          setTestContactId(data.contacts[0].id);
        }
      }
    } catch {
      // Non-fatal; test modal gracefully explains if no contacts are loaded
    }
  }, [testContactId]);

  useEffect(() => {
    let active = true;
    const timer = setTimeout(() => {
      if (active) {
        void loadWorkflows();
      }
    }, 0);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [loadWorkflows]);

  useEffect(() => {
    let active = true;
    const timer = setTimeout(() => {
      if (active) {
        void loadExecutions();
      }
    }, 0);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [loadExecutions]);

  const filteredWorkflows = useMemo(() => {
    if (statusFilter === "all") return automations;
    return automations.filter((w) => w.status === statusFilter);
  }, [automations, statusFilter]);

  const stats = useMemo(() => {
    const activeCount = automations.filter((w) => w.status === "active").length;
    const pausedCount = automations.filter((w) => w.status !== "active").length;
    const totalRuns = automations.reduce((sum, w) => sum + (w.runCount || 0), 0);
    const recentFailures = executions.filter((e) => e.status === "failed").length;
    return { activeCount, pausedCount, totalRuns, recentFailures };
  }, [automations, executions]);

  const openCreateModal = () => {
    setForm(createDefaultForm());
    setBuilderOpen(true);
  };

  const openEditModal = (wf: WorkflowRecord) => {
    setForm(formFromWorkflow(wf));
    setBuilderOpen(true);
  };

  const openTestModal = (wf: WorkflowRecord) => {
    setTestTarget(wf);
    setTestResult(null);
    setTestDryRun(true);
    const defaultKeyword = wf.triggerType === "keyword" && wf.triggerConfig.keywords?.[0];
    setTestMessage(defaultKeyword ? `Hello, I need help with ${defaultKeyword}` : "Hello, can you help me?");
    if (contacts.length === 0) {
      loadContacts();
    }
  };

  const handleSaveWorkflow = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setBanner(null);

    try {
      const triggerConfig: AutomationTriggerConfig = {};
      if (form.triggerType === "keyword") {
        triggerConfig.keywords = form.keywordsText
          .split(",")
          .map((k) => k.trim())
          .filter(Boolean);
        triggerConfig.matchMode = form.matchMode;
        triggerConfig.caseSensitive = form.caseSensitive;
      } else if (form.triggerType === "conversation_assigned") {
        triggerConfig.assignedUserId = form.triggerAssignedUserId || null;
      }

      const payload = {
        name: form.name.trim(),
        description: form.description.trim() || null,
        status: form.status,
        triggerType: form.triggerType,
        triggerConfig,
        conditions: {
          combinator: form.combinator,
          rules: form.rules,
        },
        actions: form.actions,
        elseActions: form.elseActions,
        maxRetries: form.maxRetries,
      };

      const url = form.id ? `/api/automations/${form.id}` : "/api/automations";
      const method = form.id ? "PATCH" : "POST";

      const res = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Failed to save automation workflow.");
      }

      setBuilderOpen(false);
      showNotice("success", form.id ? "Automation workflow updated." : "Automation workflow created.");
      await loadWorkflows();
    } catch (err: unknown) {
      showNotice("error", err instanceof Error ? err.message : "Could not save automation.");
    } finally {
      setSaving(false);
    }
  };

  const handleToggleStatus = async (wf: WorkflowRecord) => {
    const nextStatus: AutomationStatus = wf.status === "active" ? "paused" : "active";
    setBusyId(wf.id);
    setBanner(null);
    try {
      const res = await fetch(`/api/automations/${wf.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: nextStatus }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Failed to update workflow status.");
      }
      showNotice(
        "success",
        nextStatus === "active"
          ? `"${wf.name}" is now active.`
          : `"${wf.name}" has been paused.`
      );
      await loadWorkflows();
    } catch (err: unknown) {
      showNotice("error", err instanceof Error ? err.message : "Status update failed.");
    } finally {
      setBusyId(null);
    }
  };

  const handleDuplicate = async (wf: WorkflowRecord) => {
    setBusyId(wf.id);
    setBanner(null);
    try {
      const res = await fetch(`/api/automations/${wf.id}/duplicate`, {
        method: "POST",
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Failed to duplicate workflow.");
      }
      showNotice("success", `Duplicated "${wf.name}" (created in paused state).`);
      await loadWorkflows();
    } catch (err: unknown) {
      showNotice("error", err instanceof Error ? err.message : "Duplicate failed.");
    } finally {
      setBusyId(null);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    setBanner(null);
    try {
      const res = await fetch(`/api/automations/${deleteTarget.id}`, {
        method: "DELETE",
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Failed to delete workflow.");
      }
      showNotice("success", `Deleted automation "${deleteTarget.name}".`);
      setDeleteTarget(null);
      await loadWorkflows();
    } catch (err: unknown) {
      showNotice("error", err instanceof Error ? err.message : "Delete failed.");
    } finally {
      setDeleting(false);
    }
  };

  const handleRunTest = async () => {
    if (!testTarget) return;
    setTestRunning(true);
    setTestResult(null);
    try {
      const res = await fetch(`/api/automations/${testTarget.id}/test`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contactId: testContactId || undefined,
          messageContent: testMessage,
          dryRun: testDryRun,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Test run failed.");
      }
      setTestResult(data.result);
      await loadExecutions();
    } catch (err: unknown) {
      showNotice("error", err instanceof Error ? err.message : "Test execution failed.");
    } finally {
      setTestRunning(false);
    }
  };

  const updateActionList = (
    branch: "actions" | "elseActions",
    index: number,
    updated: AutomationAction
  ) => {
    setForm((prev) => {
      const list = [...prev[branch]];
      list[index] = updated;
      return { ...prev, [branch]: list };
    });
  };

  const removeActionFromList = (branch: "actions" | "elseActions", index: number) => {
    setForm((prev) => ({
      ...prev,
      [branch]: prev[branch].filter((_, idx) => idx !== index),
    }));
  };

  const addActionToList = (branch: "actions" | "elseActions", type: AutomationAction["type"]) => {
    setForm((prev) => ({
      ...prev,
      [branch]: [...prev[branch], createActionByType(type)],
    }));
  };

  const renderActionEditor = (
    branch: "actions" | "elseActions",
    action: AutomationAction,
    index: number
  ) => (
    <div
      key={`${branch}-${index}`}
      className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/50 p-3.5 space-y-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="text-xs font-semibold text-slate-500 uppercase tracking-wider">
            Step {index + 1}
          </span>
          <select
            value={action.type}
            onChange={(e) =>
              updateActionList(
                branch,
                index,
                createActionByType(e.target.value as AutomationAction["type"])
              )
            }
            className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-slate-900 dark:text-white"
          >
            {Object.entries(ACTION_LABELS).map(([val, label]) => (
              <option key={val} value={val}>
                {label}
              </option>
            ))}
          </select>
        </div>

        <button
          type="button"
          onClick={() => removeActionFromList(branch, index)}
          className="text-xs text-red-600 hover:text-red-700 dark:text-red-400 inline-flex items-center gap-1"
          title="Remove action"
        >
          <Trash2 className="w-3.5 h-3.5" />
          Remove
        </button>
      </div>

      {action.type === "send_whatsapp_text" && (
        <div>
          <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
            WhatsApp Reply Message
          </label>
          <textarea
            rows={3}
            value={action.message}
            onChange={(e) =>
              updateActionList(branch, index, { type: "send_whatsapp_text", message: e.target.value })
            }
            placeholder="Type the WhatsApp reply to send..."
            className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-sm text-slate-900 dark:text-white"
          />
          <p className="mt-1 text-[11px] text-slate-500">
            Variables: <code className="px-1 py-0.5 rounded bg-slate-200/70 dark:bg-slate-700">{"{{contact.name}}"}</code>{" "}
            <code className="px-1 py-0.5 rounded bg-slate-200/70 dark:bg-slate-700">{"{{contact.phone}}"}</code>{" "}
            <code className="px-1 py-0.5 rounded bg-slate-200/70 dark:bg-slate-700">{"{{message.content}}"}</code>. Replies only send within the active 24-hour customer messaging window.
          </p>
        </div>
      )}

      {action.type === "assign_conversation" && (
        <div>
          <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
            Assign Conversation To
          </label>
          <select
            value={action.assignedUserId || ""}
            onChange={(e) =>
              updateActionList(branch, index, {
                type: "assign_conversation",
                assignedUserId: e.target.value || null,
              })
            }
            className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-sm text-slate-900 dark:text-white"
          >
            <option value="">Unassigned</option>
            {teamMembers.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name || m.email || m.id} ({m.role})
              </option>
            ))}
          </select>
        </div>
      )}

      {(action.type === "add_contact_tag" || action.type === "remove_contact_tag") && (
        <div>
          <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
            {action.type === "add_contact_tag" ? "Tag to Add" : "Tag to Remove"}
          </label>
          <input
            type="text"
            value={action.tag}
            onChange={(e) =>
              updateActionList(branch, index, { type: action.type, tag: e.target.value })
            }
            placeholder="e.g. VIP, Lead, Support"
            className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-sm text-slate-900 dark:text-white"
          />
        </div>
      )}

      {action.type === "update_contact_field" && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
              Contact Field
            </label>
            <select
              value={action.field}
              onChange={(e) => {
                const nextField = e.target.value === "name" ? "name" : "status";
                updateActionList(branch, index, {
                  type: "update_contact_field",
                  field: nextField,
                  value: nextField === "status" ? "active" : "",
                });
              }}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-sm text-slate-900 dark:text-white"
            >
              <option value="status">Contact Status</option>
              <option value="name">Contact Name</option>
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
              New Value
            </label>
            {action.field === "status" ? (
              <select
                value={action.value}
                onChange={(e) =>
                  updateActionList(branch, index, {
                    type: "update_contact_field",
                    field: "status",
                    value: e.target.value,
                  })
                }
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-sm text-slate-900 dark:text-white"
              >
                <option value="active">Active</option>
                <option value="archived">Archived</option>
                <option value="blocked">Blocked</option>
                <option value="opted_out">Opted Out</option>
              </select>
            ) : (
              <input
                type="text"
                value={action.value}
                onChange={(e) =>
                  updateActionList(branch, index, {
                    type: "update_contact_field",
                    field: "name",
                    value: e.target.value,
                  })
                }
                placeholder="Updated contact name"
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-sm text-slate-900 dark:text-white"
              />
            )}
          </div>
        </div>
      )}
    </div>
  );

  return (
    <AppLayout
      title="Automations"
      subtitle="Build WhatsApp message workflows, keyword auto-replies, tagging, and conversation routing"
    >
      <div className="max-w-7xl mx-auto space-y-6">
        {/* Schema Pending Notice */}
        {!schemaReady && (
          <div className="rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 p-4 flex items-start gap-3">
            <AlertTriangle className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
            <div className="text-sm text-amber-900 dark:text-amber-200">
              <p className="font-semibold">Automation storage is awaiting database update</p>
              <p className="text-xs mt-0.5 opacity-90">
                Your workspace automations will become writable as soon as the pending schema migration is applied.
              </p>
            </div>
          </div>
        )}

        {/* Alert Banner */}
        {banner && (
          <div
            className={`rounded-xl border p-3.5 flex items-center justify-between gap-3 text-sm ${
              banner.type === "success"
                ? "border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-900 dark:text-emerald-200"
                : "border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-950/40 text-red-900 dark:text-red-200"
            }`}
          >
            <div className="flex items-center gap-2">
              {banner.type === "success" ? (
                <CheckCircle2 className="w-4 h-4 shrink-0" />
              ) : (
                <XCircle className="w-4 h-4 shrink-0" />
              )}
              <span>{banner.text}</span>
            </div>
            <button
              type="button"
              onClick={() => setBanner(null)}
              className="p-1 rounded hover:bg-black/5 dark:hover:bg-white/10"
              aria-label="Dismiss message"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Top KPI Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-slate-500">Active Workflows</span>
              <Zap className="w-4 h-4 text-emerald-500" />
            </div>
            <p className="mt-2 text-2xl font-bold text-slate-900 dark:text-white">{stats.activeCount}</p>
          </div>
          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-slate-500">Paused / Draft</span>
              <Pause className="w-4 h-4 text-amber-500" />
            </div>
            <p className="mt-2 text-2xl font-bold text-slate-900 dark:text-white">{stats.pausedCount}</p>
          </div>
          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-slate-500">Total Workflow Runs</span>
              <Bot className="w-4 h-4 text-blue-500" />
            </div>
            <p className="mt-2 text-2xl font-bold text-slate-900 dark:text-white">{stats.totalRuns}</p>
          </div>
          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-slate-500">Recent Failed Runs</span>
              <AlertTriangle className="w-4 h-4 text-red-500" />
            </div>
            <p className="mt-2 text-2xl font-bold text-slate-900 dark:text-white">{stats.recentFailures}</p>
          </div>
        </div>

        {/* Navigation Tabs & Primary Actions */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-3">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setActiveTab("workflows")}
              className={`px-4 py-2 rounded-xl text-sm font-semibold transition-colors inline-flex items-center gap-2 ${
                activeTab === "workflows"
                  ? "bg-emerald-600 text-white"
                  : "text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
              }`}
            >
              <GitBranch className="w-4 h-4" />
              Workflows ({automations.length})
            </button>
            <button
              type="button"
              onClick={() => {
                setActiveTab("history");
                loadExecutions();
              }}
              className={`px-4 py-2 rounded-xl text-sm font-semibold transition-colors inline-flex items-center gap-2 ${
                activeTab === "history"
                  ? "bg-emerald-600 text-white"
                  : "text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
              }`}
            >
              <History className="w-4 h-4" />
              Execution History ({executions.length})
            </button>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                loadWorkflows();
                loadExecutions();
              }}
              className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-sm font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-1.5"
            >
              <RefreshCw className="w-4 h-4" />
              Refresh
            </button>
            <button
              type="button"
              onClick={openCreateModal}
              disabled={!schemaReady}
              className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-sm font-semibold inline-flex items-center gap-1.5 shadow-sm"
            >
              <Plus className="w-4 h-4" />
              New Automation
            </button>
          </div>
        </div>

        {/* WORKFLOWS TAB */}
        {activeTab === "workflows" && (
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <Filter className="w-4 h-4 text-slate-400" />
                <select
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value)}
                  className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200"
                >
                  <option value="all">All Statuses</option>
                  <option value="active">Active</option>
                  <option value="paused">Paused</option>
                  <option value="draft">Draft</option>
                </select>
              </div>
              <span className="text-xs text-slate-500">
                Showing {filteredWorkflows.length} of {automations.length} workflows
              </span>
            </div>

            {loading ? (
              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-12 text-center">
                <Loader2 className="w-6 h-6 animate-spin text-emerald-600 mx-auto mb-2" />
                <p className="text-sm text-slate-500">Loading automation workflows...</p>
              </div>
            ) : filteredWorkflows.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 p-10 text-center">
                <div className="w-12 h-12 rounded-xl bg-emerald-50 dark:bg-emerald-950/60 text-emerald-600 dark:text-emerald-400 flex items-center justify-center mx-auto mb-4">
                  <Bot className="w-6 h-6" />
                </div>
                <h3 className="text-lg font-semibold text-slate-900 dark:text-white">
                  No automation workflows yet
                </h3>
                <p className="mt-1.5 text-sm text-slate-500 max-w-md mx-auto">
                  Automate WhatsApp greetings, keyword auto-replies, lead tagging, and team conversation assignment.
                </p>
                <button
                  type="button"
                  onClick={openCreateModal}
                  disabled={!schemaReady}
                  className="mt-5 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-sm font-semibold inline-flex items-center gap-1.5"
                >
                  <Plus className="w-4 h-4" />
                  Create First Workflow
                </button>
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-4">
                {filteredWorkflows.map((wf) => {
                  const isBusy = busyId === wf.id;
                  return (
                    <div
                      key={wf.id}
                      className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-xs hover:border-slate-300 dark:hover:border-slate-700 transition-colors"
                    >
                      <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
                        <div className="space-y-2 min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <h3 className="text-base font-bold text-slate-900 dark:text-white truncate">
                              {wf.name}
                            </h3>
                            <span
                              className={`px-2.5 py-0.5 rounded-md text-xs font-semibold capitalize ${
                                wf.status === "active"
                                  ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300"
                                  : wf.status === "paused"
                                  ? "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300"
                                  : "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300"
                              }`}
                            >
                              {wf.status}
                            </span>
                            <span className="px-2.5 py-0.5 rounded-md text-xs font-medium bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300 inline-flex items-center gap-1">
                              {wf.triggerType === "new_contact" ? (
                                <UserPlus className="w-3 h-3" />
                              ) : wf.triggerType === "conversation_assigned" ? (
                                <UserCheck className="w-3 h-3" />
                              ) : (
                                <MessageSquare className="w-3 h-3" />
                              )}
                              {TRIGGER_LABELS[wf.triggerType]}
                            </span>
                          </div>

                          {wf.description && (
                            <p className="text-sm text-slate-600 dark:text-slate-400">{wf.description}</p>
                          )}

                          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-slate-500">
                            {wf.triggerType === "keyword" && wf.triggerConfig.keywords?.length ? (
                              <span className="inline-flex items-center gap-1">
                                <Tag className="w-3.5 h-3.5" />
                                Keywords: <strong className="text-slate-700 dark:text-slate-300">{wf.triggerConfig.keywords.join(", ")}</strong>
                              </span>
                            ) : null}
                            <span>
                              Conditions: <strong className="text-slate-700 dark:text-slate-300">{wf.conditions?.rules?.length || 0}</strong>
                            </span>
                            <span>
                              Actions: <strong className="text-slate-700 dark:text-slate-300">{wf.actions.length}</strong>
                              {wf.elseActions.length > 0 ? ` (+${wf.elseActions.length} else)` : ""}
                            </span>
                            <span>
                              Runs: <strong className="text-slate-700 dark:text-slate-300">{wf.runCount}</strong>
                            </span>
                            <span className="inline-flex items-center gap-1">
                              <Clock className="w-3.5 h-3.5" />
                              Last run: {formatDateTime(wf.lastRunAt)}
                            </span>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 shrink-0">
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleToggleStatus(wf)}
                            className={`px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 border transition-colors ${
                              wf.status === "active"
                                ? "border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 hover:bg-amber-100"
                                : "border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 hover:bg-emerald-100"
                            }`}
                          >
                            {isBusy ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : wf.status === "active" ? (
                              <Pause className="w-3.5 h-3.5" />
                            ) : (
                              <Play className="w-3.5 h-3.5" />
                            )}
                            {wf.status === "active" ? "Pause" : "Activate"}
                          </button>

                          <button
                            type="button"
                            onClick={() => openTestModal(wf)}
                            className="px-3 py-1.5 rounded-lg text-xs font-semibold border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-1.5"
                          >
                            <Zap className="w-3.5 h-3.5 text-emerald-500" />
                            Test
                          </button>

                          <button
                            type="button"
                            onClick={() => openEditModal(wf)}
                            className="px-3 py-1.5 rounded-lg text-xs font-semibold border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-1.5"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                            Edit
                          </button>

                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleDuplicate(wf)}
                            className="px-3 py-1.5 rounded-lg text-xs font-semibold border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-1.5"
                          >
                            <Copy className="w-3.5 h-3.5" />
                            Duplicate
                          </button>

                          <button
                            type="button"
                            onClick={() => setDeleteTarget(wf)}
                            className="px-3 py-1.5 rounded-lg text-xs font-semibold border border-red-200 dark:border-red-900/50 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 inline-flex items-center gap-1.5"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            Delete
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* EXECUTION HISTORY TAB */}
        {activeTab === "history" && (
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <Filter className="w-4 h-4 text-slate-400" />
                <select
                  value={historyStatusFilter}
                  onChange={(e) => setHistoryStatusFilter(e.target.value)}
                  className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200"
                >
                  <option value="all">All Outcomes</option>
                  <option value="succeeded">Succeeded</option>
                  <option value="failed">Failed</option>
                  <option value="skipped">Skipped</option>
                </select>
              </div>
              <span className="text-xs text-slate-500">Latest {executions.length} executions</span>
            </div>

            {historyLoading ? (
              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-12 text-center">
                <Loader2 className="w-6 h-6 animate-spin text-emerald-600 mx-auto mb-2" />
                <p className="text-sm text-slate-500">Loading execution history...</p>
              </div>
            ) : executions.length === 0 ? (
              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-10 text-center">
                <History className="w-8 h-8 text-slate-400 mx-auto mb-3" />
                <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
                  No execution history yet
                </p>
                <p className="text-xs text-slate-500 mt-1">
                  Workflow runs and test simulations will appear here with action details and error diagnostics.
                </p>
              </div>
            ) : (
              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 text-xs uppercase text-slate-500">
                      <tr>
                        <th className="px-4 py-3 font-semibold">Workflow</th>
                        <th className="px-4 py-3 font-semibold">Status</th>
                        <th className="px-4 py-3 font-semibold">Actions</th>
                        <th className="px-4 py-3 font-semibold">Attempts</th>
                        <th className="px-4 py-3 font-semibold">Details / Error</th>
                        <th className="px-4 py-3 font-semibold">Time</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {executions.map((ex) => (
                        <tr key={ex.id} className="align-top">
                          <td className="px-4 py-3">
                            <div className="font-semibold text-slate-900 dark:text-white">
                              {ex.automationName}
                            </div>
                            <div className="text-xs text-slate-500 flex items-center gap-1.5 mt-0.5">
                              <span>{TRIGGER_LABELS[ex.triggerType as AutomationTriggerType] || ex.triggerType}</span>
                              {ex.isTest && (
                                <span className="px-1.5 py-0.5 rounded bg-violet-100 dark:bg-violet-950 text-violet-700 dark:text-violet-300 font-medium text-[10px]">
                                  TEST
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="px-4 py-3">
                            <span
                              className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-md text-xs font-semibold capitalize ${
                                ex.status === "succeeded"
                                  ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300"
                                  : ex.status === "failed"
                                  ? "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300"
                                  : "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300"
                              }`}
                            >
                              {ex.status === "succeeded" ? (
                                <CheckCircle2 className="w-3 h-3" />
                              ) : ex.status === "failed" ? (
                                <XCircle className="w-3 h-3" />
                              ) : (
                                <Clock className="w-3 h-3" />
                              )}
                              {ex.status}
                            </span>
                          </td>
                          <td className="px-4 py-3 text-xs text-slate-700 dark:text-slate-300">
                            {ex.actionsSucceeded} / {ex.actionsExecuted} succeeded
                          </td>
                          <td className="px-4 py-3 text-xs text-slate-600 dark:text-slate-400">
                            {ex.attempts}
                          </td>
                          <td className="px-4 py-3 text-xs max-w-md">
                            {ex.errorMessage ? (
                              <p className="text-red-600 dark:text-red-400 font-medium">{ex.errorMessage}</p>
                            ) : ex.actionResults.length > 0 ? (
                              <div className="space-y-1">
                                {ex.actionResults.map((ar, i) => (
                                  <div key={i} className="text-slate-600 dark:text-slate-300">
                                    <span className="font-medium">
                                      {ACTION_LABELS[ar.actionType as AutomationAction["type"]] || ar.actionType}
                                    </span>{" "}
                                    ({ar.branch}) — {ar.simulated ? "Simulated" : ar.success ? "OK" : ar.error || "Failed"}
                                  </div>
                                ))}
                              </div>
                            ) : (
                              <span className="text-slate-400">No actions executed</span>
                            )}
                          </td>
                          <td className="px-4 py-3 text-xs text-slate-500 whitespace-nowrap">
                            {formatDateTime(ex.createdAt)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* WORKFLOW BUILDER MODAL */}
      {builderOpen && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
          <div className="w-full max-w-3xl max-h-[90vh] overflow-y-auto rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl">
            <div className="sticky top-0 z-10 flex items-center justify-between px-6 py-4 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
              <div>
                <h2 className="text-lg font-bold text-slate-900 dark:text-white">
                  {form.id ? "Edit Automation Workflow" : "Create Automation Workflow"}
                </h2>
                <p className="text-xs text-slate-500">
                  Configure triggers, conditions, branching actions, and retry limits.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setBuilderOpen(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveWorkflow} className="p-6 space-y-6">
              {/* Basic Details */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="sm:col-span-2">
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Workflow Name *
                  </label>
                  <input
                    type="text"
                    required
                    value={form.name}
                    onChange={(e) => setForm((prev) => ({ ...prev, name: e.target.value }))}
                    placeholder="e.g. Pricing Auto-Reply & Tag Lead"
                    className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2 text-sm text-slate-900 dark:text-white"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Description
                  </label>
                  <input
                    type="text"
                    value={form.description}
                    onChange={(e) => setForm((prev) => ({ ...prev, description: e.target.value }))}
                    placeholder="Optional notes for your team"
                    className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2 text-sm text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Workflow Status
                  </label>
                  <select
                    value={form.status}
                    onChange={(e) =>
                      setForm((prev) => ({ ...prev, status: e.target.value as AutomationStatus }))
                    }
                    className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2 text-sm text-slate-900 dark:text-white"
                  >
                    <option value="active">Active (Runs automatically)</option>
                    <option value="paused">Paused</option>
                    <option value="draft">Draft</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Max Retries on Transient Errors (1–5)
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={5}
                    value={form.maxRetries}
                    onChange={(e) =>
                      setForm((prev) => ({
                        ...prev,
                        maxRetries: Math.min(5, Math.max(1, Number(e.target.value) || 1)),
                      }))
                    }
                    className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2 text-sm text-slate-900 dark:text-white"
                  />
                </div>
              </div>

              {/* Trigger Section */}
              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-4">
                <div className="flex items-center gap-2">
                  <Zap className="w-4 h-4 text-emerald-500" />
                  <h3 className="text-sm font-bold text-slate-900 dark:text-white">1. Trigger</h3>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Start workflow when
                  </label>
                  <select
                    value={form.triggerType}
                    onChange={(e) =>
                      setForm((prev) => ({
                        ...prev,
                        triggerType: e.target.value as AutomationTriggerType,
                      }))
                    }
                    className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2 text-sm text-slate-900 dark:text-white"
                  >
                    <option value="incoming_message">Incoming WhatsApp Message</option>
                    <option value="keyword">Keyword Match in Incoming Message</option>
                    <option value="new_contact">New Contact Created</option>
                    <option value="conversation_assigned">Conversation Assigned</option>
                  </select>
                </div>

                {form.triggerType === "keyword" && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                    <div className="sm:col-span-2">
                      <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                        Keywords (comma-separated) *
                      </label>
                      <input
                        type="text"
                        required
                        value={form.keywordsText}
                        onChange={(e) =>
                          setForm((prev) => ({ ...prev, keywordsText: e.target.value }))
                        }
                        placeholder="pricing, demo, support"
                        className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2 text-sm text-slate-900 dark:text-white"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                        Match Mode
                      </label>
                      <select
                        value={form.matchMode}
                        onChange={(e) =>
                          setForm((prev) => ({
                            ...prev,
                            matchMode: e.target.value as "contains" | "exact" | "starts_with",
                          }))
                        }
                        className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2 text-sm text-slate-900 dark:text-white"
                      >
                        <option value="contains">Message contains keyword</option>
                        <option value="exact">Exact message match</option>
                        <option value="starts_with">Message starts with keyword</option>
                      </select>
                    </div>
                    <div className="flex items-end pb-2">
                      <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={form.caseSensitive}
                          onChange={(e) =>
                            setForm((prev) => ({ ...prev, caseSensitive: e.target.checked }))
                          }
                          className="rounded border-slate-300"
                        />
                        Case-sensitive matching
                      </label>
                    </div>
                  </div>
                )}

                {form.triggerType === "conversation_assigned" && (
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      Filter by Assigned Team Member (Optional)
                    </label>
                    <select
                      value={form.triggerAssignedUserId}
                      onChange={(e) =>
                        setForm((prev) => ({ ...prev, triggerAssignedUserId: e.target.value }))
                      }
                      className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2 text-sm text-slate-900 dark:text-white"
                    >
                      <option value="">Any team member</option>
                      {teamMembers.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.name || m.email || m.id}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>

              {/* Conditions Section */}
              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <GitBranch className="w-4 h-4 text-blue-500" />
                    <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                      2. Conditions (Optional)
                    </h3>
                  </div>
                  <div className="flex items-center gap-2">
                    <select
                      value={form.combinator}
                      onChange={(e) =>
                        setForm((prev) => ({
                          ...prev,
                          combinator: e.target.value === "any" ? "any" : "all",
                        }))
                      }
                      className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1 text-xs font-medium text-slate-700 dark:text-slate-200"
                    >
                      <option value="all">Match ALL rules (AND)</option>
                      <option value="any">Match ANY rule (OR)</option>
                    </select>
                    <button
                      type="button"
                      onClick={() =>
                        setForm((prev) => ({
                          ...prev,
                          rules: [
                            ...prev.rules,
                            { field: "message.content", operator: "contains", value: "" },
                          ],
                        }))
                      }
                      className="px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      Add Rule
                    </button>
                  </div>
                </div>

                {form.rules.length === 0 ? (
                  <p className="text-xs text-slate-500">
                    No extra conditions — this workflow will run every time the trigger fires.
                  </p>
                ) : (
                  <div className="space-y-2.5">
                    {form.rules.map((rule, idx) => (
                      <div key={idx} className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center">
                        <select
                          value={rule.field}
                          onChange={(e) => {
                            const next = [...form.rules];
                            next[idx] = {
                              ...next[idx],
                              field: e.target.value as AutomationConditionRule["field"],
                            };
                            setForm((prev) => ({ ...prev, rules: next }));
                          }}
                          className="sm:col-span-4 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-white"
                        >
                          {CONDITION_FIELDS.map((f) => (
                            <option key={f.value} value={f.value}>
                              {f.label}
                            </option>
                          ))}
                        </select>
                        <select
                          value={rule.operator}
                          onChange={(e) => {
                            const next = [...form.rules];
                            next[idx] = {
                              ...next[idx],
                              operator: e.target.value as ConditionOperator,
                            };
                            setForm((prev) => ({ ...prev, rules: next }));
                          }}
                          className="sm:col-span-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-white"
                        >
                          {CONDITION_OPERATORS.map((op) => (
                            <option key={op.value} value={op.value}>
                              {op.label}
                            </option>
                          ))}
                        </select>
                        <input
                          type="text"
                          value={rule.value}
                          onChange={(e) => {
                            const next = [...form.rules];
                            next[idx] = { ...next[idx], value: e.target.value };
                            setForm((prev) => ({ ...prev, rules: next }));
                          }}
                          placeholder="Value"
                          className="sm:col-span-4 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-white"
                        />
                        <button
                          type="button"
                          onClick={() =>
                            setForm((prev) => ({
                              ...prev,
                              rules: prev.rules.filter((_, i) => i !== idx),
                            }))
                          }
                          className="sm:col-span-1 p-1.5 text-red-500 hover:bg-red-50 dark:hover:bg-red-950/40 rounded-lg justify-self-end"
                          aria-label="Remove condition"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Then Actions Section */}
              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                    3. Actions (When Conditions Match) *
                  </h3>
                  <button
                    type="button"
                    onClick={() => addActionToList("actions", "add_contact_tag")}
                    className="px-2.5 py-1 rounded-lg bg-emerald-50 dark:bg-emerald-950/60 hover:bg-emerald-100 text-xs font-semibold text-emerald-700 dark:text-emerald-300 inline-flex items-center gap-1"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Add Action
                  </button>
                </div>

                {form.actions.length === 0 ? (
                  <p className="text-xs text-red-600">At least one action is required.</p>
                ) : (
                  <div className="space-y-3">
                    {form.actions.map((action, idx) => renderActionEditor("actions", action, idx))}
                  </div>
                )}
              </div>

              {/* Else Branch Actions Section */}
              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                      4. Else Branch Actions (Optional)
                    </h3>
                    <p className="text-xs text-slate-500">
                      Runs when the trigger fires but the conditions above do not match.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => addActionToList("elseActions", "add_contact_tag")}
                    className="px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Add Else Action
                  </button>
                </div>

                {form.elseActions.length > 0 && (
                  <div className="space-y-3">
                    {form.elseActions.map((action, idx) =>
                      renderActionEditor("elseActions", action, idx)
                    )}
                  </div>
                )}
              </div>

              {/* Submit Footer */}
              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setBuilderOpen(false)}
                  className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-sm font-medium text-slate-700 dark:text-slate-300"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving || form.actions.length === 0}
                  className="px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-sm font-semibold inline-flex items-center gap-2"
                >
                  {saving && <Loader2 className="w-4 h-4 animate-spin" />}
                  {form.id ? "Save Changes" : "Create Workflow"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* TEST WORKFLOW MODAL */}
      {testTarget && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="w-full max-w-xl rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl overflow-hidden">
            <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 dark:border-slate-800">
              <div>
                <h2 className="text-base font-bold text-slate-900 dark:text-white">
                  Test Workflow: {testTarget.name}
                </h2>
                <p className="text-xs text-slate-500">
                  Verify trigger matching, conditions, and actions safely.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setTestTarget(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Test Contact
                </label>
                {contacts.length > 0 ? (
                  <select
                    value={testContactId}
                    onChange={(e) => setTestContactId(e.target.value)}
                    className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2 text-sm text-slate-900 dark:text-white"
                  >
                    {contacts.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name} ({c.phone})
                      </option>
                    ))}
                  </select>
                ) : (
                  <p className="text-xs text-amber-600 dark:text-amber-400">
                    The workspace&apos;s most recent contact will be used automatically. Add a contact first if none exist.
                  </p>
                )}
              </div>

              {(testTarget.triggerType === "incoming_message" ||
                testTarget.triggerType === "keyword") && (
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Sample Incoming Message
                  </label>
                  <input
                    type="text"
                    value={testMessage}
                    onChange={(e) => setTestMessage(e.target.value)}
                    className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2 text-sm text-slate-900 dark:text-white"
                  />
                </div>
              )}

              <label className="flex items-start gap-2.5 p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={testDryRun}
                  onChange={(e) => setTestDryRun(e.target.checked)}
                  className="mt-0.5 rounded border-slate-300"
                />
                <div className="text-xs">
                  <span className="font-semibold text-slate-900 dark:text-white block">
                    Safe Dry-Run Simulation (Recommended)
                  </span>
                  <span className="text-slate-500">
                    Evaluates triggers and conditions without sending a real WhatsApp message or editing contact records.
                  </span>
                </div>
              </label>

              {testResult && (
                <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/50 p-4 space-y-2 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-slate-900 dark:text-white">Test Result</span>
                    <span
                      className={`px-2 py-0.5 rounded font-semibold capitalize ${
                        testResult.status === "succeeded"
                          ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300"
                          : testResult.status === "failed"
                          ? "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300"
                          : "bg-slate-200 text-slate-700 dark:bg-slate-700 dark:text-slate-200"
                      }`}
                    >
                      {testResult.status}
                    </span>
                  </div>
                  <div className="grid grid-cols-3 gap-2 text-slate-600 dark:text-slate-300">
                    <div>Trigger: <strong>{testResult.matchedTrigger ? "Matched" : "No match"}</strong></div>
                    <div>Conditions: <strong>{testResult.matchedConditions ? "Matched" : "False"}</strong></div>
                    <div>Branch: <strong>{testResult.branchExecuted}</strong></div>
                  </div>
                  {testResult.errorMessage && (
                    <p className="text-red-600 dark:text-red-400 font-medium">{testResult.errorMessage}</p>
                  )}
                  {testResult.actionResults.length > 0 && (
                    <div className="pt-1 border-t border-slate-200 dark:border-slate-700 space-y-1">
                      {testResult.actionResults.map((ar, idx) => (
                        <div key={idx} className="flex items-center justify-between text-slate-700 dark:text-slate-200">
                          <span>
                            {ACTION_LABELS[ar.actionType as AutomationAction["type"]] || ar.actionType}
                          </span>
                          <span className={ar.success ? "text-emerald-600 dark:text-emerald-400" : "text-red-600"}>
                            {ar.simulated ? "Simulated OK" : ar.success ? "Succeeded" : ar.error || "Failed"}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setTestTarget(null)}
                  className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-sm font-medium text-slate-700 dark:text-slate-300"
                >
                  Close
                </button>
                <button
                  type="button"
                  disabled={testRunning}
                  onClick={handleRunTest}
                  className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-sm font-semibold inline-flex items-center gap-2"
                >
                  {testRunning ? <Loader2 className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4" />}
                  {testDryRun ? "Run Simulation" : "Run Live Test"}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* DELETE CONFIRMATION MODAL */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 shadow-2xl space-y-4">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-red-50 dark:bg-red-950/50 text-red-600 flex items-center justify-center shrink-0">
                <Trash2 className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-white">
                  Delete Automation Workflow
                </h3>
                <p className="text-xs text-slate-500">This action cannot be undone.</p>
              </div>
            </div>
            <p className="text-sm text-slate-600 dark:text-slate-300">
              Are you sure you want to permanently delete <strong>{deleteTarget.name}</strong> and its execution logs?
            </p>
            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-sm font-medium text-slate-700 dark:text-slate-300"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={handleConfirmDelete}
                className="px-4 py-2 rounded-xl bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white text-sm font-semibold inline-flex items-center gap-2"
              >
                {deleting && <Loader2 className="w-4 h-4 animate-spin" />}
                Delete Workflow
              </button>
            </div>
          </div>
        </div>
      )}
    </AppLayout>
  );
}
