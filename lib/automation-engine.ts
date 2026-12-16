import crypto from "crypto";
import { prisma } from "@/lib/prisma";
import {
  calculateCustomerWindow,
  sendWhatsAppMessage,
  uploadMediaToWhatsApp,
  SendWhatsAppResult,
  WhatsAppEnvironment,
} from "@/lib/whatsapp";
import { readPrivateMediaObject } from "@/lib/media-storage";
import { isMissingTableOrColumnError } from "@/lib/db-errors";
import {
  AIEngineDeps,
  generateAICompletion,
  sanitizeUntrustedText,
  wrapUntrustedCustomerText,
} from "@/lib/ai-engine";
import { getTenantKnowledgeContext } from "@/lib/ai-chatbot";
import {
  AutomationTriggerType,
  AutomationStatus,
  ConditionOperator,
  AutomationConditionRule,
  AutomationConditionGroup,
  AutomationAction,
  AutomationTriggerConfig,
  WorkflowGraph,
  WorkflowGraphNode,
  WorkflowGraphEdge,
  MAX_GRAPH_EXECUTION_STEPS,
  isWithinBusinessHours,
  validateWorkflowGraph,
  buildGraphFromLinearAutomation,
} from "@/lib/automation-graph";

export type {
  AutomationTriggerType,
  AutomationStatus,
  ConditionOperator,
  AutomationConditionRule,
  AutomationConditionGroup,
  AutomationAction,
  AutomationTriggerConfig,
  WorkflowGraph,
  WorkflowGraphNode,
  WorkflowGraphEdge,
};
export { validateWorkflowGraph, buildGraphFromLinearAutomation, isWithinBusinessHours };

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type DbClient = any;

export interface AutomationActionSpec {
  thenActions: AutomationAction[];
  elseActions?: AutomationAction[];
}

export interface NormalizedAutomation {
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
  workflowGraph?: WorkflowGraph | null;
  version?: number;
  timezone?: string;
  maxRetries: number;
  runCount: number;
  lastRunAt: string | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AutomationTriggerEvent {
  organizationId: string;
  environment?: WhatsAppEnvironment;
  triggerType: AutomationTriggerType;
  eventId: string;
  contactId: string;
  conversationId?: string | null;
  messageContent?: string;
  messageType?: string;
  assignedUserId?: string | null;
  addedTag?: string | null;
  leadStatus?: string | null;
  reminderType?: string | null;
  loopDepth?: number;
  isTest?: boolean;
  dryRun?: boolean;
}

export interface ActionExecutionOutcome {
  actionType: AutomationAction["type"];
  branch: "then" | "else";
  success: boolean;
  attempts: number;
  messageId?: string;
  error?: string;
  errorType?: string;
  retryable?: boolean;
  simulated?: boolean;
  aiOutput?: Record<string, unknown>;
}

export interface AutomationRunSummary {
  automationId: string;
  automationName: string;
  executionId: string | null;
  idempotencyKey: string;
  status: "succeeded" | "failed" | "skipped";
  matchedTrigger: boolean;
  matchedConditions: boolean;
  branchExecuted: "then" | "else" | "none";
  actionsExecuted: number;
  actionsSucceeded: number;
  attempts: number;
  actionResults: ActionExecutionOutcome[];
  errorMessage: string | null;
}

export interface AutomationEngineDeps {
  db?: DbClient;
  sendMessage?: typeof sendWhatsAppMessage;
  sleep?: (ms: number) => Promise<void>;
  now?: () => Date;
  maxMessagesPerContactPerMinute?: number;
  aiDeps?: AIEngineDeps;
}

const VALID_TRIGGER_TYPES = new Set<AutomationTriggerType>([
  "incoming_message",
  "keyword",
  "new_contact",
  "contact_created",
  "conversation_assigned",
  "tag_added",
  "lead_status_changed",
  "reminder_due",
  "follow_up_overdue",
  "contact_inactive",
]);

const VALID_STATUSES = new Set<AutomationStatus>(["active", "paused", "draft"]);

const VALID_CONDITION_FIELDS = new Set<AutomationConditionRule["field"]>([
  "message.content",
  "message.type",
  "contact.name",
  "contact.phoneNumber",
  "contact.status",
  "contact.leadStatus",
  "contact.company",
  "contact.source",
  "contact.tags",
  "conversation.status",
  "conversation.assignedUserId",
  "time.business_hours",
]);

const VALID_OPERATORS = new Set<ConditionOperator>([
  "equals",
  "not_equals",
  "contains",
  "not_contains",
  "starts_with",
  "has_tag",
  "missing_tag",
  "in_business_hours",
  "outside_business_hours",
]);

const PERMITTED_CONTACT_UPDATE_FIELDS = new Set(["name", "status", "leadStatus", "company"]);
const PERMITTED_CONTACT_STATUSES = new Set(["active", "archived", "blocked", "opted_out"]);
const PERMITTED_LEAD_STATUSES = new Set(["new", "contacted", "interested", "follow_up", "converted", "lost"]);
const PERMITTED_REMINDER_TYPES = new Set([
  "follow_up_lead",
  "call_customer",
  "send_whatsapp_message",
  "payment_followup",
  "appointment_reminder",
  "custom",
]);

// Per-process rate limiter for outbound automation replies (prevents spam/loops & protects Meta rate limits)
const automationSendTimestamps = new Map<string, number[]>();

export function clearAutomationRateLimits() {
  automationSendTimestamps.clear();
}

function checkAutomationRateLimit(
  organizationId: string,
  contactId: string,
  nowMs: number,
  maxPerMinute: number
): boolean {
  const key = `${organizationId}:${contactId}`;
  const cutoff = nowMs - 60_000;
  const recent = (automationSendTimestamps.get(key) || []).filter((ts) => ts > cutoff);
  if (recent.length >= maxPerMinute) {
    automationSendTimestamps.set(key, recent);
    return false;
  }
  recent.push(nowMs);
  automationSendTimestamps.set(key, recent);
  return true;
}

function parseJsonSafe<T>(raw: unknown, fallback: T): T {
  if (raw === null || raw === undefined) return fallback;
  if (typeof raw === "object") return raw as T;
  if (typeof raw !== "string") return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function validateAutomationAction(action: unknown): AutomationAction {
  if (!action || typeof action !== "object" || Array.isArray(action)) {
    throw new Error("Each automation action must be an object.");
  }
  const a = action as Record<string, unknown>;
  switch (a.type) {
    case "send_whatsapp_text": {
      const msg = typeof a.message === "string" ? a.message.trim() : "";
      if (!msg || msg.length > 4096) {
        throw new Error("WhatsApp reply message must be between 1 and 4096 characters.");
      }
      return { type: "send_whatsapp_text", message: msg };
    }
    case "send_whatsapp_template": {
      const templateName = typeof a.templateName === "string" ? a.templateName.trim().slice(0, 128) : "";
      if (!templateName) {
        throw new Error("WhatsApp template name is required.");
      }
      const languageCode =
        typeof a.languageCode === "string" && a.languageCode.trim()
          ? a.languageCode.trim().slice(0, 16)
          : "en_US";
      return { type: "send_whatsapp_template", templateName, languageCode };
    }
    case "send_image": {
      const mediaAssetId = typeof a.mediaAssetId === "string" ? a.mediaAssetId.trim() : "";
      if (!mediaAssetId) throw new Error("Media Library image selection is required.");
      const caption = typeof a.caption === "string" ? a.caption.trim().slice(0, 1024) : undefined;
      return { type: "send_image", mediaAssetId, ...(caption ? { caption } : {}) };
    }
    case "send_audio": {
      const mediaAssetId = typeof a.mediaAssetId === "string" ? a.mediaAssetId.trim() : "";
      if (!mediaAssetId) throw new Error("Media Library audio selection is required.");
      return { type: "send_audio", mediaAssetId };
    }
    case "send_document": {
      const mediaAssetId = typeof a.mediaAssetId === "string" ? a.mediaAssetId.trim() : "";
      if (!mediaAssetId) throw new Error("Media Library document selection is required.");
      const caption = typeof a.caption === "string" ? a.caption.trim().slice(0, 1024) : undefined;
      const filename = typeof a.filename === "string" ? a.filename.trim().slice(0, 240) : undefined;
      return {
        type: "send_document",
        mediaAssetId,
        ...(caption ? { caption } : {}),
        ...(filename ? { filename } : {}),
      };
    }
    case "assign_conversation": {
      const assignedUserId =
        a.assignedUserId === null || a.assignedUserId === ""
          ? null
          : typeof a.assignedUserId === "string"
          ? a.assignedUserId.trim()
          : null;
      return { type: "assign_conversation", assignedUserId };
    }
    case "assign_team_member": {
      const assignedUserId =
        a.assignedUserId === null || a.assignedUserId === ""
          ? null
          : typeof a.assignedUserId === "string"
          ? a.assignedUserId.trim()
          : null;
      return { type: "assign_team_member", assignedUserId };
    }
    case "add_contact_tag": {
      const tag = typeof a.tag === "string" ? a.tag.trim().slice(0, 64) : "";
      if (!tag) throw new Error("Contact tag cannot be empty.");
      return { type: "add_contact_tag", tag };
    }
    case "remove_contact_tag": {
      const tag = typeof a.tag === "string" ? a.tag.trim().slice(0, 64) : "";
      if (!tag) throw new Error("Contact tag to remove cannot be empty.");
      return { type: "remove_contact_tag", tag };
    }
    case "update_contact_field": {
      const field = typeof a.field === "string" ? a.field.trim() : "";
      if (!PERMITTED_CONTACT_UPDATE_FIELDS.has(field)) {
        throw new Error(
          `Updating contact field "${field}" is not permitted. Allowed fields: name, status, leadStatus, company.`
        );
      }
      const value = typeof a.value === "string" ? a.value.trim().slice(0, 120) : "";
      if (!value) throw new Error("Contact field update value cannot be empty.");
      if (field === "status" && !PERMITTED_CONTACT_STATUSES.has(value.toLowerCase())) {
        throw new Error("Contact status must be one of: active, archived, blocked, opted_out.");
      }
      if (field === "leadStatus" && !PERMITTED_LEAD_STATUSES.has(value.toLowerCase())) {
        throw new Error("Lead status must be one of: new, contacted, interested, follow_up, converted, lost.");
      }
      return {
        type: "update_contact_field",
        field: field as "name" | "status" | "leadStatus" | "company",
        value: field === "status" || field === "leadStatus" ? value.toLowerCase() : value,
      };
    }
    case "update_lead_status": {
      const leadStatus = typeof a.leadStatus === "string" ? a.leadStatus.trim().toLowerCase() : "";
      if (!PERMITTED_LEAD_STATUSES.has(leadStatus)) {
        throw new Error("Lead status must be one of: new, contacted, interested, follow_up, converted, lost.");
      }
      return {
        type: "update_lead_status",
        leadStatus: leadStatus as "new" | "contacted" | "interested" | "follow_up" | "converted" | "lost",
      };
    }
    case "create_reminder": {
      const title = typeof a.title === "string" ? a.title.trim().slice(0, 160) : "";
      if (!title) throw new Error("Reminder title is required.");
      const rawType = typeof a.reminderType === "string" ? a.reminderType.trim() : "follow_up_lead";
      const reminderType = PERMITTED_REMINDER_TYPES.has(rawType) ? rawType : "follow_up_lead";
      const delayMinutes = Number.isFinite(Number(a.delayMinutes))
        ? Math.max(0, Math.min(60 * 24 * 30, Math.round(Number(a.delayMinutes))))
        : undefined;
      const delayHours = Number.isFinite(Number(a.delayHours))
        ? Math.max(0, Math.min(24 * 90, Math.round(Number(a.delayHours))))
        : undefined;
      const delayDays = Number.isFinite(Number(a.delayDays))
        ? Math.max(0, Math.min(365, Math.round(Number(a.delayDays))))
        : undefined;
      const deliveryMethod =
        typeof a.deliveryMethod === "string" && a.deliveryMethod.trim()
          ? a.deliveryMethod.trim().slice(0, 64)
          : "in_app";
      const timezone =
        typeof a.timezone === "string" && a.timezone.trim() ? a.timezone.trim().slice(0, 64) : "UTC";
      const description =
        typeof a.description === "string" && a.description.trim()
          ? a.description.trim().slice(0, 500)
          : undefined;
      return {
        type: "create_reminder",
        title,
        reminderType: reminderType as
          | "follow_up_lead"
          | "call_customer"
          | "send_whatsapp_message"
          | "payment_followup"
          | "appointment_reminder"
          | "custom",
        ...(delayMinutes !== undefined ? { delayMinutes } : {}),
        ...(delayHours !== undefined ? { delayHours } : {}),
        ...(delayDays !== undefined ? { delayDays } : {}),
        deliveryMethod,
        timezone,
        ...(description ? { description } : {}),
      };
    }
    case "add_internal_note": {
      const content = typeof a.content === "string" ? a.content.trim().slice(0, 2000) : "";
      if (!content) throw new Error("Internal note content cannot be empty.");
      return { type: "add_internal_note", content };
    }
    case "notify_assigned_agent": {
      const title =
        typeof a.title === "string" && a.title.trim()
          ? a.title.trim().slice(0, 140)
          : "CRM Workflow Notification";
      const message = typeof a.message === "string" ? a.message.trim().slice(0, 500) : "";
      if (!message) throw new Error("Notification message cannot be empty.");
      return { type: "notify_assigned_agent", title, message };
    }
    case "delay": {
      const seconds = Math.round(Number(a.seconds));
      if (!Number.isFinite(seconds) || seconds < 1 || seconds > 30) {
        throw new Error("Delay duration must be between 1 and 30 seconds.");
      }
      return { type: "delay", seconds };
    }
    case "end_workflow": {
      const note = typeof a.note === "string" ? a.note.trim().slice(0, 160) : undefined;
      return { type: "end_workflow", ...(note ? { note } : {}) };
    }
    case "ai_classify": {
      const rawCats = Array.isArray(a.categories)
        ? a.categories
        : typeof a.categories === "string"
        ? a.categories.split(",")
        : [];
      const categories = rawCats
        .map((c) => String(c).trim().slice(0, 48))
        .filter(Boolean)
        .slice(0, 12);
      if (categories.length < 2) {
        throw new Error("AI classification action requires at least 2 categories.");
      }
      const tagPrefix =
        typeof a.tagPrefix === "string" && a.tagPrefix.trim()
          ? a.tagPrefix.trim().slice(0, 32)
          : "category";
      const instructions =
        typeof a.instructions === "string" && a.instructions.trim()
          ? a.instructions.trim().slice(0, 600)
          : undefined;
      return {
        type: "ai_classify",
        categories,
        tagPrefix,
        ...(instructions ? { instructions } : {}),
      };
    }
    case "ai_generate_reply": {
      const instructions =
        typeof a.instructions === "string" ? a.instructions.trim().slice(0, 1000) : "";
      if (!instructions) {
        throw new Error("AI reply generation action requires instructions.");
      }
      const fallbackMessage =
        typeof a.fallbackMessage === "string" && a.fallbackMessage.trim()
          ? a.fallbackMessage.trim().slice(0, 800)
          : undefined;
      return {
        type: "ai_generate_reply",
        instructions,
        sendReply: a.sendReply !== false,
        ...(fallbackMessage ? { fallbackMessage } : {}),
      };
    }
    case "ai_detect_intent": {
      const rawIntents = Array.isArray(a.intents)
        ? a.intents
        : typeof a.intents === "string"
        ? a.intents.split(",")
        : ["sales", "support", "billing", "complaint", "general"];
      const intents = rawIntents
        .map((v) => String(v).trim().slice(0, 48))
        .filter(Boolean)
        .slice(0, 12);
      return {
        type: "ai_detect_intent",
        intents: intents.length > 0 ? intents : ["sales", "support", "billing", "general"],
        applyTag: a.applyTag !== false,
      };
    }
    case "ai_detect_sentiment": {
      return {
        type: "ai_detect_sentiment",
        applyTag: a.applyTag !== false,
      };
    }
    case "ai_qualify_lead": {
      const criteria = typeof a.criteria === "string" ? a.criteria.trim().slice(0, 1000) : "";
      if (!criteria) {
        throw new Error("AI lead qualification action requires qualification criteria.");
      }
      return {
        type: "ai_qualify_lead",
        criteria,
        applyTag: a.applyTag !== false,
      };
    }
    case "ai_handoff_decision": {
      const criteria =
        typeof a.criteria === "string" && a.criteria.trim()
          ? a.criteria.trim().slice(0, 800)
          : undefined;
      const handoffMessage =
        typeof a.handoffMessage === "string" && a.handoffMessage.trim()
          ? a.handoffMessage.trim().slice(0, 800)
          : undefined;
      return {
        type: "ai_handoff_decision",
        ...(criteria ? { criteria } : {}),
        ...(handoffMessage ? { handoffMessage } : {}),
      };
    }
    default:
      throw new Error(`Unsupported automation action type: "${String(a.type)}".`);
  }
}

export function validateAutomationInput(input: {
  name?: unknown;
  description?: unknown;
  status?: unknown;
  triggerType?: unknown;
  triggerConfig?: unknown;
  conditions?: unknown;
  actions?: unknown;
  elseActions?: unknown;
  workflowGraph?: unknown;
  timezone?: unknown;
  maxRetries?: unknown;
}) {
  const name = typeof input.name === "string" ? input.name.trim().slice(0, 120) : "";
  if (!name) {
    throw new Error("Automation workflow name is required.");
  }

  const description =
    typeof input.description === "string" && input.description.trim()
      ? input.description.trim().slice(0, 400)
      : null;

  const status: AutomationStatus =
    typeof input.status === "string" && VALID_STATUSES.has(input.status as AutomationStatus)
      ? (input.status as AutomationStatus)
      : "paused";

  const timezone =
    typeof input.timezone === "string" && input.timezone.trim()
      ? input.timezone.trim().slice(0, 64)
      : "UTC";

  let parsedGraph: WorkflowGraph | null = null;
  if (input.workflowGraph !== undefined && input.workflowGraph !== null) {
    const candidate = parseJsonSafe<WorkflowGraph | null>(input.workflowGraph, null);
    const graphCheck = validateWorkflowGraph(candidate, {
      requireConnectedAction: status === "active",
    });
    if (!graphCheck.valid) {
      throw new Error(`Invalid workflow graph: ${graphCheck.errors[0]}`);
    }
    parsedGraph = candidate;
  }

  // Derive triggerType/triggerConfig from visual graph trigger node when provided
  const graphTriggerNode = parsedGraph?.nodes.find((n) => n.type === "trigger");
  const effectiveTriggerType =
    input.triggerType !== undefined
      ? input.triggerType
      : graphTriggerNode?.data?.triggerType;
  const effectiveTriggerConfig =
    input.triggerConfig !== undefined
      ? input.triggerConfig
      : graphTriggerNode?.data?.triggerConfig;

  if (
    typeof effectiveTriggerType !== "string" ||
    !VALID_TRIGGER_TYPES.has(effectiveTriggerType as AutomationTriggerType)
  ) {
    throw new Error(
      "Invalid triggerType. Supported triggers: incoming_message, keyword, new_contact, contact_created, conversation_assigned, tag_added, lead_status_changed, reminder_due, follow_up_overdue, contact_inactive."
    );
  }
  const triggerType = effectiveTriggerType as AutomationTriggerType;

  const rawTriggerConfig =
    effectiveTriggerConfig && typeof effectiveTriggerConfig === "object" && !Array.isArray(effectiveTriggerConfig)
      ? (effectiveTriggerConfig as Record<string, unknown>)
      : {};

  const triggerConfig: AutomationTriggerConfig = {};
  if (triggerType === "keyword") {
    const rawKeywords = Array.isArray(rawTriggerConfig.keywords)
      ? rawTriggerConfig.keywords
      : typeof rawTriggerConfig.keywords === "string"
      ? rawTriggerConfig.keywords.split(",")
      : [];
    const keywords = rawKeywords
      .map((k) => String(k).trim())
      .filter(Boolean)
      .slice(0, 25);
    if (keywords.length === 0) {
      throw new Error("Keyword trigger requires at least one keyword.");
    }
    triggerConfig.keywords = keywords;
    triggerConfig.matchMode =
      rawTriggerConfig.matchMode === "exact" || rawTriggerConfig.matchMode === "starts_with"
        ? rawTriggerConfig.matchMode
        : "contains";
    triggerConfig.caseSensitive = rawTriggerConfig.caseSensitive === true;
  } else if (triggerType === "conversation_assigned") {
    triggerConfig.assignedUserId =
      typeof rawTriggerConfig.assignedUserId === "string" && rawTriggerConfig.assignedUserId.trim()
        ? rawTriggerConfig.assignedUserId.trim()
        : null;
  } else if (triggerType === "tag_added") {
    if (typeof rawTriggerConfig.tag === "string" && rawTriggerConfig.tag.trim()) {
      triggerConfig.tag = rawTriggerConfig.tag.trim().slice(0, 64);
    }
  } else if (triggerType === "lead_status_changed") {
    if (
      typeof rawTriggerConfig.targetLeadStatus === "string" &&
      PERMITTED_LEAD_STATUSES.has(rawTriggerConfig.targetLeadStatus.trim().toLowerCase())
    ) {
      triggerConfig.targetLeadStatus = rawTriggerConfig.targetLeadStatus.trim().toLowerCase();
    }
  } else if (triggerType === "reminder_due" || triggerType === "follow_up_overdue") {
    if (
      typeof rawTriggerConfig.reminderType === "string" &&
      PERMITTED_REMINDER_TYPES.has(rawTriggerConfig.reminderType.trim())
    ) {
      triggerConfig.reminderType = rawTriggerConfig.reminderType.trim();
    }
  } else if (triggerType === "contact_inactive") {
    const days = Number(rawTriggerConfig.inactivityDays ?? 7);
    triggerConfig.inactivityDays = Number.isFinite(days) ? Math.max(1, Math.min(365, Math.round(days))) : 7;
  }

  // Validate condition rules
  const rawCond =
    input.conditions && typeof input.conditions === "object" && !Array.isArray(input.conditions)
      ? (input.conditions as Record<string, unknown>)
      : { combinator: "all", rules: [] };
  const combinator = rawCond.combinator === "any" ? "any" : "all";
  const rawRules = Array.isArray(rawCond.rules) ? rawCond.rules : [];
  const rules: AutomationConditionRule[] = rawRules.slice(0, 20).map((rule) => {
    if (!rule || typeof rule !== "object") {
      throw new Error("Invalid condition rule.");
    }
    const r = rule as Record<string, unknown>;
    if (!VALID_CONDITION_FIELDS.has(r.field as AutomationConditionRule["field"])) {
      throw new Error(`Unsupported condition field "${String(r.field)}".`);
    }
    if (!VALID_OPERATORS.has(r.operator as ConditionOperator)) {
      throw new Error(`Unsupported condition operator "${String(r.operator)}".`);
    }
    return {
      field: r.field as AutomationConditionRule["field"],
      operator: r.operator as ConditionOperator,
      value: typeof r.value === "string" ? r.value.trim().slice(0, 200) : String(r.value ?? ""),
    };
  });

  // Extract actions from graph if visual workflowGraph was supplied without legacy actions array
  let rawActions: unknown[] = Array.isArray(input.actions) ? input.actions : [];
  if (rawActions.length === 0 && parsedGraph) {
    rawActions = parsedGraph.nodes
      .filter((n) => n.type === "action" && n.data?.action)
      .map((n) => n.data.action);
  }

  if (rawActions.length === 0 && (!parsedGraph || status === "active")) {
    throw new Error("At least one action is required for an automation workflow.");
  }
  const thenActions = rawActions.slice(0, 15).map(validateAutomationAction);
  const elseActions = Array.isArray(input.elseActions)
    ? input.elseActions.slice(0, 15).map(validateAutomationAction)
    : [];

  const parsedRetries =
    typeof input.maxRetries === "number" && Number.isFinite(input.maxRetries)
      ? Math.floor(input.maxRetries)
      : 3;
  const maxRetries = Math.min(5, Math.max(1, parsedRetries));

  return {
    name,
    description,
    status,
    triggerType,
    triggerConfig,
    conditions: { combinator, rules } as AutomationConditionGroup,
    actions: thenActions,
    elseActions,
    workflowGraph: parsedGraph,
    timezone,
    maxRetries,
  };
}

export function serializeActionsPayload(actions: AutomationAction[], elseActions: AutomationAction[]): string {
  return JSON.stringify({
    thenActions: actions,
    elseActions,
  } satisfies AutomationActionSpec);
}

export function deserializeActionsPayload(raw: unknown): AutomationActionSpec {
  const parsed = parseJsonSafe<unknown>(raw, []);
  if (Array.isArray(parsed)) {
    return { thenActions: parsed as AutomationAction[], elseActions: [] };
  }
  if (parsed && typeof parsed === "object") {
    const obj = parsed as Record<string, unknown>;
    return {
      thenActions: Array.isArray(obj.thenActions) ? (obj.thenActions as AutomationAction[]) : [],
      elseActions: Array.isArray(obj.elseActions) ? (obj.elseActions as AutomationAction[]) : [],
    };
  }
  return { thenActions: [], elseActions: [] };
}

export function normalizeAutomationRow(row: Record<string, unknown>): NormalizedAutomation {
  const actionSpec = deserializeActionsPayload(row.actions);
  const parsedConditions = parseJsonSafe<AutomationConditionGroup>(row.conditions, {
    combinator: "all",
    rules: [],
  });
  const parsedGraph = row.workflowGraph
    ? parseJsonSafe<WorkflowGraph | null>(row.workflowGraph, null)
    : null;
  return {
    id: String(row.id),
    organizationId: String(row.organizationId),
    name: String(row.name || "Untitled Automation"),
    description: (row.description as string | null) ?? null,
    status: (row.status as AutomationStatus) || "paused",
    triggerType: (row.triggerType as AutomationTriggerType) || "incoming_message",
    triggerConfig: parseJsonSafe<AutomationTriggerConfig>(row.triggerConfig, {}),
    conditions: {
      combinator: parsedConditions?.combinator === "any" ? "any" : "all",
      rules: Array.isArray(parsedConditions?.rules) ? parsedConditions.rules : [],
    },
    actions: actionSpec.thenActions,
    elseActions: actionSpec.elseActions || [],
    workflowGraph: parsedGraph,
    version: Number(row.version ?? 1),
    timezone: typeof row.timezone === "string" && row.timezone.trim() ? row.timezone : "UTC",
    maxRetries: Number(row.maxRetries ?? 3),
    runCount: Number(row.runCount ?? 0),
    lastRunAt: row.lastRunAt ? new Date(row.lastRunAt as string | Date).toISOString() : null,
    createdBy: (row.createdBy as string | null) ?? null,
    createdAt: row.createdAt ? new Date(row.createdAt as string | Date).toISOString() : new Date().toISOString(),
    updatedAt: row.updatedAt ? new Date(row.updatedAt as string | Date).toISOString() : new Date().toISOString(),
  };
}

export function matchesTrigger(
  automation: NormalizedAutomation,
  event: AutomationTriggerEvent
): boolean {
  if (automation.triggerType === "incoming_message") {
    return event.triggerType === "incoming_message";
  }

  if (automation.triggerType === "new_contact" || automation.triggerType === "contact_created") {
    return event.triggerType === "new_contact" || event.triggerType === "contact_created";
  }

  if (automation.triggerType === "conversation_assigned") {
    if (event.triggerType !== "conversation_assigned") return false;
    if (automation.triggerConfig.assignedUserId) {
      return event.assignedUserId === automation.triggerConfig.assignedUserId;
    }
    return true;
  }

  if (automation.triggerType === "tag_added") {
    if (event.triggerType !== "tag_added") return false;
    if (automation.triggerConfig.tag?.trim()) {
      return (
        (event.addedTag || "").trim().toLowerCase() ===
        automation.triggerConfig.tag.trim().toLowerCase()
      );
    }
    return true;
  }

  if (automation.triggerType === "lead_status_changed") {
    if (event.triggerType !== "lead_status_changed") return false;
    if (automation.triggerConfig.targetLeadStatus?.trim()) {
      return (
        (event.leadStatus || "").trim().toLowerCase() ===
        automation.triggerConfig.targetLeadStatus.trim().toLowerCase()
      );
    }
    return true;
  }

  if (automation.triggerType === "reminder_due") {
    if (event.triggerType !== "reminder_due") return false;
    if (automation.triggerConfig.reminderType?.trim()) {
      return (event.reminderType || "").trim() === automation.triggerConfig.reminderType.trim();
    }
    return true;
  }

  if (automation.triggerType === "follow_up_overdue") {
    if (event.triggerType !== "follow_up_overdue") return false;
    if (automation.triggerConfig.reminderType?.trim()) {
      return (event.reminderType || "").trim() === automation.triggerConfig.reminderType.trim();
    }
    return true;
  }

  if (automation.triggerType === "contact_inactive") {
    return event.triggerType === "contact_inactive";
  }

  if (automation.triggerType === "keyword") {
    if (event.triggerType !== "incoming_message" && event.triggerType !== "keyword") {
      return false;
    }
    const keywords = automation.triggerConfig.keywords || [];
    if (keywords.length === 0) return false;
    const rawContent = (event.messageContent || "").trim();
    if (!rawContent) return false;

    const caseSensitive = automation.triggerConfig.caseSensitive === true;
    const matchMode = automation.triggerConfig.matchMode || "contains";
    const haystack = caseSensitive ? rawContent : rawContent.toLowerCase();

    return keywords.some((kw) => {
      const needle = caseSensitive ? kw.trim() : kw.trim().toLowerCase();
      if (!needle) return false;
      if (matchMode === "exact") return haystack === needle;
      if (matchMode === "starts_with") return haystack.startsWith(needle);
      return haystack.includes(needle);
    });
  }

  return false;
}

export function parseTags(tagsStr: string | null | undefined): string[] {
  if (!tagsStr) return [];
  return tagsStr
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);
}

export function evaluateConditions(
  group: AutomationConditionGroup,
  context: {
    messageContent?: string;
    messageType?: string;
    contact: {
      name?: string | null;
      phoneNumber?: string | null;
      status?: string | null;
      leadStatus?: string | null;
      company?: string | null;
      source?: string | null;
      tags?: string | null;
    };
    conversation?: {
      status?: string | null;
      assignedUserId?: string | null;
    } | null;
    now?: Date;
    timezone?: string;
  }
): boolean {
  if (!group?.rules || group.rules.length === 0) return true;

  const evalRule = (rule: AutomationConditionRule): boolean => {
    if (rule.field === "time.business_hours") {
      const within = isWithinBusinessHours(
        rule.value || "Mon-Fri 09:00-18:00",
        context.now || new Date(),
        context.timezone || "UTC"
      );
      return rule.operator === "outside_business_hours" ? !within : within;
    }

    const expected = (rule.value || "").trim().toLowerCase();
    const tags = parseTags(context.contact.tags).map((t) => t.toLowerCase());

    let actual = "";
    switch (rule.field) {
      case "message.content":
        actual = (context.messageContent || "").trim().toLowerCase();
        break;
      case "message.type":
        actual = (context.messageType || "text").trim().toLowerCase();
        break;
      case "contact.name":
        actual = (context.contact.name || "").trim().toLowerCase();
        break;
      case "contact.phoneNumber":
        actual = (context.contact.phoneNumber || "").trim().toLowerCase();
        break;
      case "contact.status":
        actual = (context.contact.status || "active").trim().toLowerCase();
        break;
      case "contact.leadStatus":
        actual = (context.contact.leadStatus || "new").trim().toLowerCase();
        break;
      case "contact.company":
        actual = (context.contact.company || "").trim().toLowerCase();
        break;
      case "contact.source":
        actual = (context.contact.source || "").trim().toLowerCase();
        break;
      case "contact.tags":
        actual = tags.join(",");
        break;
      case "conversation.status":
        actual = (context.conversation?.status || "open").trim().toLowerCase();
        break;
      case "conversation.assignedUserId":
        actual = (context.conversation?.assignedUserId || "").trim().toLowerCase();
        break;
    }

    switch (rule.operator) {
      case "equals":
        return actual === expected;
      case "not_equals":
        return actual !== expected;
      case "contains":
        return actual.includes(expected);
      case "not_contains":
        return !actual.includes(expected);
      case "starts_with":
        return actual.startsWith(expected);
      case "has_tag":
        return tags.includes(expected);
      case "missing_tag":
        return !tags.includes(expected);
      default:
        return false;
    }
  };

  if (group.combinator === "any") {
    return group.rules.some(evalRule);
  }
  return group.rules.every(evalRule);
}

function interpolateTemplate(
  template: string,
  context: {
    contactName: string;
    contactPhone: string;
    messageContent: string;
  }
): string {
  return template
    .replace(/\{\{\s*contact\.name\s*\}\}/gi, context.contactName)
    .replace(/\{\{\s*contact\.phone\s*\}\}/gi, context.contactPhone)
    .replace(/\{\{\s*message\.content\s*\}\}/gi, context.messageContent);
}

function isRetryableWhatsAppResult(res: SendWhatsAppResult): boolean {
  if (res.success) return false;
  // Never retry policy/business/auth/window/quota errors
  if (
    res.errorType === "window_closed" ||
    res.errorType === "quota_exceeded" ||
    res.errorType === "suspended" ||
    res.errorType === "trial_expired" ||
    res.errorType === "token_expired" ||
    res.errorType === "permission" ||
    res.errorType === "phone_registration_required" ||
    res.errorType === "undeliverable" ||
    res.errorType === "sandbox_recipient"
  ) {
    return false;
  }
  if (res.status === 429 || (typeof res.status === "number" && res.status >= 500)) {
    return true;
  }
  if (res.errorCode === 4 || res.errorCode === 17 || res.errorCode === 80007 || res.errorCode === 130429) {
    return true;
  }
  if (res.error && res.error.toLowerCase().includes("network error")) {
    return true;
  }
  return false;
}

export function buildExecutionIdempotencyKey(
  organizationId: string,
  automationId: string,
  triggerType: string,
  eventId: string,
  isTest = false
): string {
  if (isTest) {
    return `test:${organizationId}:${automationId}:${eventId}:${crypto.randomBytes(4).toString("hex")}`;
  }
  return `evt:${organizationId}:${automationId}:${triggerType}:${eventId}`;
}

async function executeSingleActionWithRetry(
  action: AutomationAction,
  branch: "then" | "else",
  ctx: {
    organizationId: string;
    environment: WhatsAppEnvironment;
    contact: {
      id: string;
      name: string;
      phoneNumber: string;
      status: string;
      leadStatus?: string | null;
      company?: string | null;
      source?: string | null;
      assignedUserId?: string | null;
      tags: string | null;
    };
    conversationId: string | null;
    messageContent: string;
    maxRetries: number;
    dryRun: boolean;
  },
  deps: Required<Omit<AutomationEngineDeps, "aiDeps">> & Pick<AutomationEngineDeps, "aiDeps">
): Promise<ActionExecutionOutcome> {
  const { db, sendMessage, sleep, now, maxMessagesPerContactPerMinute } = deps;

  if (ctx.dryRun) {
    return {
      actionType: action.type,
      branch,
      success: true,
      attempts: 1,
      simulated: true,
    };
  }

  let attempts = 0;
  let lastError = "Action execution failed";
  let lastErrorType: string | undefined;

  while (attempts < ctx.maxRetries) {
    attempts += 1;
    try {
      if (
        action.type === "send_whatsapp_text" ||
        action.type === "send_whatsapp_template" ||
        action.type === "send_image" ||
        action.type === "send_audio" ||
        action.type === "send_document"
      ) {
        const contactStatus = (ctx.contact.status || "active").toLowerCase();
        if (contactStatus === "opted_out" || contactStatus === "blocked") {
          return {
            actionType: action.type,
            branch,
            success: false,
            attempts,
            error: `Contact is marked as ${contactStatus}. Outbound WhatsApp messaging is blocked.`,
            errorType: "opted_out",
            retryable: false,
          };
        }
      }

      if (action.type === "send_whatsapp_text") {
        // 1. Check 24-hour WhatsApp customer service window strictly from latest inbound message
        const lastInbound = await db.message.findFirst({
          where: {
            contactId: ctx.contact.id,
            organizationId: ctx.organizationId,
            direction: "inbound",
            environment: ctx.environment,
          },
          orderBy: { timestamp: "desc" },
          select: { timestamp: true },
        });

        const windowStatus = calculateCustomerWindow(lastInbound?.timestamp);
        if (!windowStatus.isOpen) {
          return {
            actionType: action.type,
            branch,
            success: false,
            attempts,
            error:
              "24-hour WhatsApp customer service window is closed. Automated free-form text replies are paused until the customer replies again.",
            errorType: "window_closed",
            retryable: false,
          };
        }

        // 2. Per-contact rate limit protection against loops / Meta rate-limit violations
        if (
          !checkAutomationRateLimit(
            ctx.organizationId,
            ctx.contact.id,
            now().getTime(),
            maxMessagesPerContactPerMinute
          )
        ) {
          return {
            actionType: action.type,
            branch,
            success: false,
            attempts,
            error: "Rate limit exceeded for automated replies to this contact.",
            errorType: "rate_limited",
            retryable: false,
          };
        }

        const renderedBody = interpolateTemplate(action.message, {
          contactName: ctx.contact.name || `+${ctx.contact.phoneNumber}`,
          contactPhone: ctx.contact.phoneNumber,
          messageContent: ctx.messageContent,
        });

        const sendRes = await sendMessage({
          to: ctx.contact.phoneNumber,
          type: "text",
          text: renderedBody,
          organizationId: ctx.organizationId,
          environment: ctx.environment,
        });

        if (sendRes.success) {
          // Persist outbound message in the tenant's inbox (explicit select avoids P2022 on optional media columns)
          await db.message.create({
            data: {
              contactId: ctx.contact.id,
              organizationId: ctx.organizationId,
              environment: ctx.environment,
              wamId: sendRes.messageId || undefined,
              direction: "outbound",
              content: renderedBody,
              type: "text",
              status: "sent",
            },
            select: { id: true },
          });

          if (ctx.conversationId && db?.conversation?.update) {
            await db.conversation
              .update({
                where: { id: ctx.conversationId },
                data: { lastMessageAt: now() },
                select: { id: true },
              })
              .catch(() => {});
          }

          return {
            actionType: action.type,
            branch,
            success: true,
            attempts,
            messageId: sendRes.messageId,
          };
        }

        lastError = sendRes.error || "WhatsApp message dispatch failed.";
        lastErrorType = sendRes.errorType;

        if (!isRetryableWhatsAppResult(sendRes) || attempts >= ctx.maxRetries) {
          return {
            actionType: action.type,
            branch,
            success: false,
            attempts,
            error: lastError,
            errorType: lastErrorType,
            retryable: isRetryableWhatsAppResult(sendRes),
          };
        }

        await sleep(Math.min(1000 * attempts, 3000));
        continue;
      }

      if (action.type === "send_whatsapp_template") {
        // Templates are permitted outside the 24-hour customer service window; still rate-limited & quota-enforced.
        if (
          !checkAutomationRateLimit(
            ctx.organizationId,
            ctx.contact.id,
            now().getTime(),
            maxMessagesPerContactPerMinute
          )
        ) {
          return {
            actionType: action.type,
            branch,
            success: false,
            attempts,
            error: "Rate limit exceeded for automated replies to this contact.",
            errorType: "rate_limited",
            retryable: false,
          };
        }

        const sendRes = await sendMessage({
          to: ctx.contact.phoneNumber,
          type: "template",
          template: {
            name: action.templateName,
            language: { code: action.languageCode || "en_US" },
          },
          organizationId: ctx.organizationId,
          environment: ctx.environment,
        });

        if (sendRes.success) {
          await db.message.create({
            data: {
              contactId: ctx.contact.id,
              organizationId: ctx.organizationId,
              environment: ctx.environment,
              wamId: sendRes.messageId || undefined,
              direction: "outbound",
              content: `[Template: ${action.templateName}]`,
              type: "template",
              status: "sent",
            },
            select: { id: true },
          });
          if (ctx.conversationId && db?.conversation?.update) {
            await db.conversation
              .update({
                where: { id: ctx.conversationId },
                data: { lastMessageAt: now() },
                select: { id: true },
              })
              .catch(() => {});
          }
          return {
            actionType: action.type,
            branch,
            success: true,
            attempts,
            messageId: sendRes.messageId,
          };
        }

        lastError = sendRes.error || "WhatsApp template send failed.";
        lastErrorType = sendRes.errorType;
        if (!isRetryableWhatsAppResult(sendRes) || attempts >= ctx.maxRetries) {
          return {
            actionType: action.type,
            branch,
            success: false,
            attempts,
            error: lastError,
            errorType: lastErrorType,
            retryable: isRetryableWhatsAppResult(sendRes),
          };
        }
        await sleep(Math.min(1000 * attempts, 3000));
        continue;
      }

      if (
        action.type === "send_image" ||
        action.type === "send_audio" ||
        action.type === "send_document"
      ) {
        // Media replies require an open 24-hour customer service window
        const lastInbound = await db.message.findFirst({
          where: {
            contactId: ctx.contact.id,
            organizationId: ctx.organizationId,
            direction: "inbound",
            environment: ctx.environment,
          },
          orderBy: { timestamp: "desc" },
          select: { timestamp: true },
        });
        const windowStatus = calculateCustomerWindow(lastInbound?.timestamp);
        if (!windowStatus.isOpen) {
          return {
            actionType: action.type,
            branch,
            success: false,
            attempts,
            error:
              "24-hour WhatsApp customer service window is closed. Media messages require an active session window or an approved template.",
            errorType: "window_closed",
            retryable: false,
          };
        }

        if (
          !checkAutomationRateLimit(
            ctx.organizationId,
            ctx.contact.id,
            now().getTime(),
            maxMessagesPerContactPerMinute
          )
        ) {
          return {
            actionType: action.type,
            branch,
            success: false,
            attempts,
            error: "Rate limit exceeded for automated replies to this contact.",
            errorType: "rate_limited",
            retryable: false,
          };
        }

        // Strict tenant isolation: verify MediaAsset belongs to this organization
        const asset = await db.mediaAsset?.findFirst({
          where: { id: action.mediaAssetId, organizationId: ctx.organizationId },
        });
        if (!asset) {
          return {
            actionType: action.type,
            branch,
            success: false,
            attempts,
            error: "Selected Media Library file was not found in your workspace.",
            retryable: false,
          };
        }

        const expectedMediaType =
          action.type === "send_image"
            ? "image"
            : action.type === "send_audio"
            ? "audio"
            : "document";

        const fileBuffer = await readPrivateMediaObject({
          organizationId: ctx.organizationId,
          storageKey: asset.storageKey,
          storageProvider: asset.storageProvider,
        });

        const uploadRes = await uploadMediaToWhatsApp({
          organizationId: ctx.organizationId,
          environment: ctx.environment,
          buffer: fileBuffer,
          mimeType: asset.mimeType,
          fileName: asset.fileName,
        });
        if (!uploadRes.success || !uploadRes.mediaId) {
          return {
            actionType: action.type,
            branch,
            success: false,
            attempts,
            error: uploadRes.error || "Failed to upload media to WhatsApp.",
            retryable: false,
          };
        }

        const renderedCaption =
          "caption" in action && action.caption
            ? interpolateTemplate(action.caption, {
                contactName: ctx.contact.name || `+${ctx.contact.phoneNumber}`,
                contactPhone: ctx.contact.phoneNumber,
                messageContent: ctx.messageContent,
              })
            : undefined;

        const sendRes = await sendMessage({
          to: ctx.contact.phoneNumber,
          type: expectedMediaType,
          media: {
            id: uploadRes.mediaId,
            caption: renderedCaption,
            filename:
              action.type === "send_document"
                ? action.filename || asset.fileName
                : undefined,
          },
          organizationId: ctx.organizationId,
          environment: ctx.environment,
        });

        if (sendRes.success) {
          try {
            await db.message.create({
              data: {
                contactId: ctx.contact.id,
                organizationId: ctx.organizationId,
                environment: ctx.environment,
                wamId: sendRes.messageId || undefined,
                direction: "outbound",
                content: renderedCaption || `[${expectedMediaType.toUpperCase()}: ${asset.fileName}]`,
                type: expectedMediaType,
                status: "sent",
                mediaAssetId: asset.id,
                mediaId: uploadRes.mediaId,
                mediaMimeType: asset.mimeType,
                mediaFileName: asset.fileName,
              },
              select: { id: true },
            });
          } catch (mediaMsgErr) {
            if (!isMissingTableOrColumnError(mediaMsgErr)) throw mediaMsgErr;
            await db.message.create({
              data: {
                contactId: ctx.contact.id,
                organizationId: ctx.organizationId,
                environment: ctx.environment,
                wamId: sendRes.messageId || undefined,
                direction: "outbound",
                content: renderedCaption || `[${expectedMediaType.toUpperCase()}: ${asset.fileName}]`,
                type: expectedMediaType,
                status: "sent",
              },
              select: { id: true },
            });
          }
          if (ctx.conversationId && db?.conversation?.update) {
            await db.conversation
              .update({
                where: { id: ctx.conversationId },
                data: { lastMessageAt: now() },
                select: { id: true },
              })
              .catch(() => {});
          }
          return {
            actionType: action.type,
            branch,
            success: true,
            attempts,
            messageId: sendRes.messageId,
          };
        }

        lastError = sendRes.error || "WhatsApp media send failed.";
        lastErrorType = sendRes.errorType;
        if (!isRetryableWhatsAppResult(sendRes) || attempts >= ctx.maxRetries) {
          return {
            actionType: action.type,
            branch,
            success: false,
            attempts,
            error: lastError,
            errorType: lastErrorType,
            retryable: isRetryableWhatsAppResult(sendRes),
          };
        }
        await sleep(Math.min(1000 * attempts, 3000));
        continue;
      }

      if (action.type === "delay") {
        const clampedSeconds = Math.min(30, Math.max(1, Math.round(Number(action.seconds) || 1)));
        await sleep(clampedSeconds * 1000);
        return { actionType: action.type, branch, success: true, attempts };
      }

      if (action.type === "end_workflow") {
        return { actionType: action.type, branch, success: true, attempts };
      }

      if (action.type === "add_contact_tag") {
        const currentTags = parseTags(ctx.contact.tags);
        const exists = currentTags.some((t) => t.toLowerCase() === action.tag.toLowerCase());
        if (!exists) {
          const updatedTags = [...currentTags, action.tag].join(", ");
          await db.contact.update({
            where: { id: ctx.contact.id },
            data: { tags: updatedTags, updatedAt: now() },
          });
          ctx.contact.tags = updatedTags;
        }
        return { actionType: action.type, branch, success: true, attempts };
      }

      if (action.type === "remove_contact_tag") {
        const currentTags = parseTags(ctx.contact.tags);
        const filtered = currentTags.filter((t) => t.toLowerCase() !== action.tag.toLowerCase());
        const updatedTags = filtered.length > 0 ? filtered.join(", ") : null;
        await db.contact.update({
          where: { id: ctx.contact.id },
          data: { tags: updatedTags, updatedAt: now() },
        });
        ctx.contact.tags = updatedTags;
        return { actionType: action.type, branch, success: true, attempts };
      }

      if (action.type === "update_contact_field") {
        if (!PERMITTED_CONTACT_UPDATE_FIELDS.has(action.field)) {
          return {
            actionType: action.type,
            branch,
            success: false,
            attempts,
            error: `Field "${action.field}" is not permitted for automation updates.`,
            retryable: false,
          };
        }
        await db.contact.update({
          where: { id: ctx.contact.id },
          data: { [action.field]: action.value, updatedAt: now() },
        });
        if (action.field === "name") ctx.contact.name = action.value;
        if (action.field === "status") ctx.contact.status = action.value;
        if (action.field === "leadStatus") ctx.contact.leadStatus = action.value;
        if (action.field === "company") ctx.contact.company = action.value;
        return { actionType: action.type, branch, success: true, attempts };
      }

      if (action.type === "update_lead_status") {
        await db.contact.update({
          where: { id: ctx.contact.id },
          data: { leadStatus: action.leadStatus, updatedAt: now() },
        });
        ctx.contact.leadStatus = action.leadStatus;
        return { actionType: action.type, branch, success: true, attempts };
      }

      if (action.type === "add_internal_note") {
        if (!db?.contactNote?.create) {
          return {
            actionType: action.type,
            branch,
            success: false,
            attempts,
            error: "CRM notes table is not available until database migration completes.",
            retryable: false,
          };
        }
        const rendered = interpolateTemplate(action.content, {
          contactName: ctx.contact.name || `+${ctx.contact.phoneNumber}`,
          contactPhone: ctx.contact.phoneNumber,
          messageContent: ctx.messageContent,
        });
        await db.contactNote.create({
          data: {
            organizationId: ctx.organizationId,
            contactId: ctx.contact.id,
            authorName: "Automation Workflow",
            content: rendered,
          },
          select: { id: true },
        });
        await db.contact
          .update({
            where: { id: ctx.contact.id },
            data: { lastInteractionAt: now(), updatedAt: now() },
            select: { id: true },
          })
          .catch(() => {});
        return { actionType: action.type, branch, success: true, attempts };
      }

      if (action.type === "create_reminder") {
        if (!db?.reminder?.create) {
          return {
            actionType: action.type,
            branch,
            success: false,
            attempts,
            error: "Reminders table is not available until database migration completes.",
            retryable: false,
          };
        }
        const baseNow = now();
        const offsetMs =
          (Number(action.delayDays || 0) * 24 * 60 +
            Number(action.delayHours || 0) * 60 +
            Number(action.delayMinutes || 0)) *
          60 *
          1000;
        const dueAt = new Date(baseNow.getTime() + (offsetMs > 0 ? offsetMs : 60 * 60 * 1000));
        const tz = action.timezone?.trim() || "UTC";
        const isoDate = dueAt.toISOString().slice(0, 10);
        const isoTime = dueAt.toISOString().slice(11, 16);
        const renderedTitle = interpolateTemplate(action.title, {
          contactName: ctx.contact.name || `+${ctx.contact.phoneNumber}`,
          contactPhone: ctx.contact.phoneNumber,
          messageContent: ctx.messageContent,
        });
        await db.reminder.create({
          data: {
            organizationId: ctx.organizationId,
            environment: ctx.environment,
            contactId: ctx.contact.id,
            conversationId: ctx.conversationId,
            assignedUserId: ctx.contact.assignedUserId ?? null,
            title: renderedTitle,
            phoneNumber: ctx.contact.phoneNumber,
            description: action.description || null,
            scheduledDate: isoDate,
            scheduledTime: isoTime,
            timezone: tz,
            dueAt,
            reminderType: action.reminderType || "follow_up_lead",
            deliveryMethod: action.deliveryMethod || "in_app",
            status: "pending",
          },
          select: { id: true },
        });
        await db.contact
          .update({
            where: { id: ctx.contact.id },
            data: { nextFollowUpAt: dueAt, updatedAt: now() },
            select: { id: true },
          })
          .catch(() => {});
        return { actionType: action.type, branch, success: true, attempts };
      }

      if (action.type === "notify_assigned_agent") {
        if (!db?.notification?.create) {
          return {
            actionType: action.type,
            branch,
            success: false,
            attempts,
            error: "Notifications table is not available until database migration completes.",
            retryable: false,
          };
        }
        const renderedTitle = interpolateTemplate(action.title || "CRM Workflow Alert", {
          contactName: ctx.contact.name || `+${ctx.contact.phoneNumber}`,
          contactPhone: ctx.contact.phoneNumber,
          messageContent: ctx.messageContent,
        });
        const renderedMessage = interpolateTemplate(action.message, {
          contactName: ctx.contact.name || `+${ctx.contact.phoneNumber}`,
          contactPhone: ctx.contact.phoneNumber,
          messageContent: ctx.messageContent,
        });
        await db.notification.create({
          data: {
            organizationId: ctx.organizationId,
            userId: ctx.contact.assignedUserId ?? null,
            contactId: ctx.contact.id,
            type: "automation_alert",
            title: renderedTitle,
            message: renderedMessage,
            linkUrl: `/inbox?contactId=${encodeURIComponent(ctx.contact.id)}`,
          },
          select: { id: true },
        });
        return { actionType: action.type, branch, success: true, attempts };
      }

      if (action.type === "assign_conversation" || action.type === "assign_team_member") {
        // Verify target assignee belongs to the SAME organization (strict tenant isolation)
        if (action.assignedUserId) {
          let assignee: { id: string } | null = null;
          try {
            assignee = await db.user.findFirst({
              where: {
                id: action.assignedUserId,
                organizationId: ctx.organizationId,
                status: "active",
              },
              select: { id: true },
            });
          } catch (colErr) {
            if (!isMissingTableOrColumnError(colErr)) throw colErr;
            assignee = await db.user.findFirst({
              where: {
                id: action.assignedUserId,
                organizationId: ctx.organizationId,
              },
              select: { id: true },
            });
          }
          if (!assignee) {
            return {
              actionType: action.type,
              branch,
              success: false,
              attempts,
              error: "Assignee does not belong to this organization or is inactive.",
              retryable: false,
            };
          }
        }

        if (action.type === "assign_team_member") {
          await db.contact
            .update({
              where: { id: ctx.contact.id },
              data: { assignedUserId: action.assignedUserId, updatedAt: now() },
              select: { id: true },
            })
            .catch(() => {});
          ctx.contact.assignedUserId = action.assignedUserId;
        }

        let targetConversationId = ctx.conversationId;
        if (!targetConversationId) {
          const existingConv = await db.conversation.findFirst({
            where: {
              contactId: ctx.contact.id,
              organizationId: ctx.organizationId,
              environment: ctx.environment,
            },
            select: { id: true },
          });
          if (existingConv) {
            targetConversationId = existingConv.id;
          } else {
            const createdConv = await db.conversation.create({
              data: {
                contactId: ctx.contact.id,
                organizationId: ctx.organizationId,
                environment: ctx.environment,
                status: "open",
                assignedUserId: action.assignedUserId,
                lastMessageAt: now(),
              },
              select: { id: true },
            });
            targetConversationId = createdConv.id;
            return { actionType: action.type, branch, success: true, attempts };
          }
        }

        await db.conversation.update({
          where: { id: targetConversationId },
          data: { assignedUserId: action.assignedUserId },
        });
        return { actionType: action.type, branch, success: true, attempts };
      }

      if (
        action.type === "ai_classify" ||
        action.type === "ai_generate_reply" ||
        action.type === "ai_detect_intent" ||
        action.type === "ai_detect_sentiment" ||
        action.type === "ai_qualify_lead" ||
        action.type === "ai_handoff_decision"
      ) {
        const aiDeps: AIEngineDeps = {
          db,
          ...(deps.aiDeps || {}),
        };

        const addTagSafe = async (tagToAdd: string) => {
          const cleanTag = tagToAdd.trim().slice(0, 64);
          if (!cleanTag || !db?.contact?.update) return;
          const currentTags = parseTags(ctx.contact.tags);
          if (!currentTags.some((t) => t.toLowerCase() === cleanTag.toLowerCase())) {
            const updatedTags = [...currentTags, cleanTag].join(", ");
            await db.contact
              .update({
                where: { id: ctx.contact.id },
                data: { tags: updatedTags, updatedAt: now() },
              })
              .catch(() => {});
            ctx.contact.tags = updatedTags;
          }
        };

        const updateAIStateSafe = async (patch: Record<string, unknown>) => {
          if (!db?.aIConversationState?.upsert) return;
          await db.aIConversationState
            .upsert({
              where: {
                organizationId_contactId_environment: {
                  organizationId: ctx.organizationId,
                  contactId: ctx.contact.id,
                  environment: ctx.environment,
                },
              },
              create: {
                organizationId: ctx.organizationId,
                contactId: ctx.contact.id,
                environment: ctx.environment,
                ...patch,
              },
              update: patch,
              select: { id: true },
            })
            .catch(() => {});
        };

        const parseJsonLoose = (raw: string): Record<string, unknown> => {
          const stripped = (raw || "")
            .trim()
            .replace(/^```(?:json)?\s*/i, "")
            .replace(/\s*```$/i, "")
            .trim();
          try {
            const p = JSON.parse(stripped);
            return p && typeof p === "object" && !Array.isArray(p) ? p : { raw: stripped };
          } catch {
            return { raw: stripped };
          }
        };

        if (action.type === "ai_classify") {
          const aiRes = await generateAICompletion(
            {
              organizationId: ctx.organizationId,
              feature: "automation_action",
              systemPrompt: `Classify the customer WhatsApp message into exactly one of these categories: ${action.categories.join(", ")}. ${
                action.instructions ? `Additional rules: ${sanitizeUntrustedText(action.instructions, 500)}` : ""
              }\nReturn strict JSON: {"category":"<one of the categories>","confidence":"high|medium|low","reason":"<brief reason>"}`,
              userPrompt: wrapUntrustedCustomerText(ctx.messageContent),
              jsonMode: true,
              maxOutputTokens: 200,
            },
            aiDeps
          );
          if (!aiRes.success) {
            return {
              actionType: action.type,
              branch,
              success: false,
              attempts,
              error: aiRes.error || "AI classification failed.",
              errorType: aiRes.errorCode,
              retryable: false,
            };
          }
          const parsed = parseJsonLoose(aiRes.text);
          const matchedCat =
            action.categories.find(
              (c) => c.toLowerCase() === String(parsed.category || "").trim().toLowerCase()
            ) || action.categories[0];
          const tagLabel = `${action.tagPrefix || "category"}:${matchedCat}`;
          await addTagSafe(tagLabel);
          return {
            actionType: action.type,
            branch,
            success: true,
            attempts,
            aiOutput: {
              category: matchedCat,
              tagApplied: tagLabel,
              confidence: parsed.confidence || "medium",
              reason: parsed.reason || "",
            },
          };
        }

        if (action.type === "ai_detect_intent") {
          const intents = action.intents?.length
            ? action.intents
            : ["sales", "support", "billing", "complaint", "general"];
          const aiRes = await generateAICompletion(
            {
              organizationId: ctx.organizationId,
              feature: "automation_action",
              systemPrompt: `Detect the customer's primary intent from: ${intents.join(", ")}.\nReturn strict JSON: {"intent":"<intent>","confidence":"high|medium|low","summary":"<short summary>"}`,
              userPrompt: wrapUntrustedCustomerText(ctx.messageContent),
              jsonMode: true,
              maxOutputTokens: 200,
            },
            aiDeps
          );
          if (!aiRes.success) {
            return {
              actionType: action.type,
              branch,
              success: false,
              attempts,
              error: aiRes.error || "AI intent detection failed.",
              errorType: aiRes.errorCode,
              retryable: false,
            };
          }
          const parsed = parseJsonLoose(aiRes.text);
          const intent = String(parsed.intent || intents[0]).trim().slice(0, 48);
          await updateAIStateSafe({ lastIntent: intent });
          if (action.applyTag !== false) await addTagSafe(`intent:${intent}`);
          return {
            actionType: action.type,
            branch,
            success: true,
            attempts,
            aiOutput: { intent, confidence: parsed.confidence || "medium", summary: parsed.summary || "" },
          };
        }

        if (action.type === "ai_detect_sentiment") {
          const aiRes = await generateAICompletion(
            {
              organizationId: ctx.organizationId,
              feature: "automation_action",
              systemPrompt:
                'Detect customer sentiment as one of: "positive", "neutral", "negative", "urgent".\nReturn strict JSON: {"sentiment":"positive|neutral|negative|urgent","reason":"<brief reason>"}',
              userPrompt: wrapUntrustedCustomerText(ctx.messageContent),
              jsonMode: true,
              maxOutputTokens: 160,
            },
            aiDeps
          );
          if (!aiRes.success) {
            return {
              actionType: action.type,
              branch,
              success: false,
              attempts,
              error: aiRes.error || "AI sentiment detection failed.",
              errorType: aiRes.errorCode,
              retryable: false,
            };
          }
          const parsed = parseJsonLoose(aiRes.text);
          const rawSent = String(parsed.sentiment || "neutral").trim().toLowerCase();
          const sentiment = ["positive", "neutral", "negative", "urgent"].includes(rawSent)
            ? rawSent
            : "neutral";
          await updateAIStateSafe({ lastSentiment: sentiment });
          if (action.applyTag !== false) await addTagSafe(`sentiment:${sentiment}`);
          return {
            actionType: action.type,
            branch,
            success: true,
            attempts,
            aiOutput: { sentiment, reason: parsed.reason || "" },
          };
        }

        if (action.type === "ai_qualify_lead") {
          const aiRes = await generateAICompletion(
            {
              organizationId: ctx.organizationId,
              feature: "automation_action",
              systemPrompt: `Qualify this WhatsApp lead using these criteria: ${sanitizeUntrustedText(action.criteria, 800)}.\nReturn strict JSON: {"tier":"hot|warm|cold|unqualified","score":0,"reason":"<brief reason>"}`,
              userPrompt: wrapUntrustedCustomerText(ctx.messageContent),
              jsonMode: true,
              maxOutputTokens: 200,
            },
            aiDeps
          );
          if (!aiRes.success) {
            return {
              actionType: action.type,
              branch,
              success: false,
              attempts,
              error: aiRes.error || "AI lead qualification failed.",
              errorType: aiRes.errorCode,
              retryable: false,
            };
          }
          const parsed = parseJsonLoose(aiRes.text);
          const rawTier = String(parsed.tier || "warm").trim().toLowerCase();
          const tier = ["hot", "warm", "cold", "unqualified"].includes(rawTier) ? rawTier : "warm";
          await updateAIStateSafe({ leadQualification: tier });
          if (action.applyTag !== false) await addTagSafe(`lead:${tier}`);
          return {
            actionType: action.type,
            branch,
            success: true,
            attempts,
            aiOutput: { tier, score: Number(parsed.score ?? 50), reason: parsed.reason || "" },
          };
        }

        if (action.type === "ai_handoff_decision") {
          const aiRes = await generateAICompletion(
            {
              organizationId: ctx.organizationId,
              feature: "automation_action",
              systemPrompt: `Decide whether this WhatsApp conversation requires human agent handoff. ${
                action.criteria ? `Escalation criteria: ${sanitizeUntrustedText(action.criteria, 600)}` : ""
              }\nReturn strict JSON: {"handoff":true|false,"reason":"<brief reason>"}`,
              userPrompt: wrapUntrustedCustomerText(ctx.messageContent),
              jsonMode: true,
              maxOutputTokens: 160,
            },
            aiDeps
          );
          if (!aiRes.success) {
            return {
              actionType: action.type,
              branch,
              success: false,
              attempts,
              error: aiRes.error || "AI handoff evaluation failed.",
              errorType: aiRes.errorCode,
              retryable: false,
            };
          }
          const parsed = parseJsonLoose(aiRes.text);
          const handoff = parsed.handoff === true;
          let messageId: string | undefined;
          if (handoff) {
            await updateAIStateSafe({
              handoffActive: true,
              handoffReason: String(parsed.reason || "Automation AI handoff").slice(0, 200),
              handoffAt: now(),
            });
            await addTagSafe("needs_human");
            if (action.handoffMessage?.trim()) {
              const lastInbound = await db.message.findFirst({
                where: {
                  contactId: ctx.contact.id,
                  organizationId: ctx.organizationId,
                  direction: "inbound",
                  environment: ctx.environment,
                },
                orderBy: { timestamp: "desc" },
                select: { timestamp: true },
              });
              if (calculateCustomerWindow(lastInbound?.timestamp).isOpen) {
                const sendRes = await sendMessage({
                  to: ctx.contact.phoneNumber,
                  type: "text",
                  text: action.handoffMessage.trim(),
                  organizationId: ctx.organizationId,
                  environment: ctx.environment,
                });
                if (sendRes.success) {
                  messageId = sendRes.messageId;
                  await db.message
                    .create({
                      data: {
                        contactId: ctx.contact.id,
                        organizationId: ctx.organizationId,
                        environment: ctx.environment,
                        wamId: sendRes.messageId || undefined,
                        direction: "outbound",
                        content: action.handoffMessage.trim(),
                        type: "text",
                        status: "sent",
                      },
                      select: { id: true },
                    })
                    .catch(() => {});
                }
              }
            }
          }
          return {
            actionType: action.type,
            branch,
            success: true,
            attempts,
            messageId,
            aiOutput: { handoff, reason: parsed.reason || "" },
          };
        }

        if (action.type === "ai_generate_reply") {
          const kb = await getTenantKnowledgeContext(ctx.organizationId, ctx.messageContent, db);
          const aiRes = await generateAICompletion(
            {
              organizationId: ctx.organizationId,
              feature: "automation_action",
              systemPrompt: `Draft a helpful, concise WhatsApp reply following these instructions: ${sanitizeUntrustedText(
                action.instructions,
                900
              )}${kb.renderedContext ? `\n\n<tenant_knowledge_base>\n${kb.renderedContext}\n</tenant_knowledge_base>` : ""}\nReturn plain reply text only (under 900 characters).`,
              userPrompt: wrapUntrustedCustomerText(ctx.messageContent),
              maxOutputTokens: 400,
            },
            aiDeps
          );

          const generatedText = aiRes.success
            ? aiRes.text.trim()
            : action.fallbackMessage?.trim() || "";

          if (!generatedText) {
            return {
              actionType: action.type,
              branch,
              success: false,
              attempts,
              error: aiRes.error || "AI reply generation failed.",
              errorType: aiRes.errorCode,
              retryable: false,
            };
          }

          if (action.sendReply === false) {
            return {
              actionType: action.type,
              branch,
              success: true,
              attempts,
              aiOutput: { reply: generatedText, usedFallback: !aiRes.success, sent: false },
            };
          }

          // Enforce 24-hour WhatsApp window strictly before sending
          const lastInbound = await db.message.findFirst({
            where: {
              contactId: ctx.contact.id,
              organizationId: ctx.organizationId,
              direction: "inbound",
              environment: ctx.environment,
            },
            orderBy: { timestamp: "desc" },
            select: { timestamp: true },
          });
          if (!calculateCustomerWindow(lastInbound?.timestamp).isOpen) {
            return {
              actionType: action.type,
              branch,
              success: false,
              attempts,
              error:
                "24-hour WhatsApp customer service window is closed. Automated AI reply blocked.",
              errorType: "window_closed",
              retryable: false,
              aiOutput: { reply: generatedText, sent: false },
            };
          }

          if (
            !checkAutomationRateLimit(
              ctx.organizationId,
              ctx.contact.id,
              now().getTime(),
              maxMessagesPerContactPerMinute
            )
          ) {
            return {
              actionType: action.type,
              branch,
              success: false,
              attempts,
              error: "Rate limit exceeded for automated replies to this contact.",
              errorType: "rate_limited",
              retryable: false,
            };
          }

          const sendRes = await sendMessage({
            to: ctx.contact.phoneNumber,
            type: "text",
            text: generatedText,
            organizationId: ctx.organizationId,
            environment: ctx.environment,
          });
          if (!sendRes.success) {
            return {
              actionType: action.type,
              branch,
              success: false,
              attempts,
              error: sendRes.error || "WhatsApp AI reply dispatch failed.",
              errorType: sendRes.errorType,
              retryable: false,
            };
          }

          await db.message
            .create({
              data: {
                contactId: ctx.contact.id,
                organizationId: ctx.organizationId,
                environment: ctx.environment,
                wamId: sendRes.messageId || undefined,
                direction: "outbound",
                content: generatedText,
                type: "text",
                status: "sent",
              },
              select: { id: true },
            })
            .catch(() => {});

          return {
            actionType: action.type,
            branch,
            success: true,
            attempts,
            messageId: sendRes.messageId,
            aiOutput: { reply: generatedText, usedFallback: !aiRes.success, sent: true },
          };
        }
      }

      return {
        actionType: (action as { type: AutomationAction["type"] }).type,
        branch,
        success: false,
        attempts,
        error: "Unsupported automation action.",
        retryable: false,
      };
    } catch (err) {
      lastError = err instanceof Error ? err.message : "Unexpected automation action error";
      if (isMissingTableOrColumnError(err) || attempts >= ctx.maxRetries) {
        return {
          actionType: action.type,
          branch,
          success: false,
          attempts,
          error: lastError,
          retryable: false,
        };
      }
      await sleep(Math.min(500 * attempts, 2000));
    }
  }

  return {
    actionType: action.type,
    branch,
    success: false,
    attempts,
    error: lastError,
    errorType: lastErrorType,
  };
}

/**
 * Executes a single automation workflow with strict tenant ownership verification,
 * idempotency deduplication, condition/branch evaluation, bounded retries, and
 * truthful execution status persistence (never marked succeeded unless all executed actions succeed).
 */
export async function executeAutomationWorkflow(
  automation: NormalizedAutomation,
  event: AutomationTriggerEvent,
  customDeps: AutomationEngineDeps = {}
): Promise<AutomationRunSummary> {
  const deps: Required<Omit<AutomationEngineDeps, "aiDeps">> & Pick<AutomationEngineDeps, "aiDeps"> = {
    db: customDeps.db || prisma,
    sendMessage: customDeps.sendMessage || sendWhatsAppMessage,
    sleep: customDeps.sleep || ((ms) => new Promise((r) => setTimeout(r, ms))),
    now: customDeps.now || (() => new Date()),
    maxMessagesPerContactPerMinute: customDeps.maxMessagesPerContactPerMinute ?? 6,
    aiDeps: customDeps.aiDeps,
  };

  const { db } = deps;
  const environment: WhatsAppEnvironment = event.environment || "production";
  const idempotencyKey = buildExecutionIdempotencyKey(
    event.organizationId,
    automation.id,
    event.triggerType,
    event.eventId,
    Boolean(event.isTest)
  );

  // Enforce strict tenant isolation
  if (automation.organizationId !== event.organizationId) {
    return {
      automationId: automation.id,
      automationName: automation.name,
      executionId: null,
      idempotencyKey,
      status: "skipped",
      matchedTrigger: false,
      matchedConditions: false,
      branchExecuted: "none",
      actionsExecuted: 0,
      actionsSucceeded: 0,
      attempts: 0,
      actionResults: [],
      errorMessage: "Tenant isolation violation prevented.",
    };
  }

  // Live events only run ACTIVE automations (test mode may test paused/draft workflows)
  if (!event.isTest && automation.status !== "active") {
    return {
      automationId: automation.id,
      automationName: automation.name,
      executionId: null,
      idempotencyKey,
      status: "skipped",
      matchedTrigger: false,
      matchedConditions: false,
      branchExecuted: "none",
      actionsExecuted: 0,
      actionsSucceeded: 0,
      attempts: 0,
      actionResults: [],
      errorMessage: "Automation is paused.",
    };
  }

  if (!event.isTest && !matchesTrigger(automation, event)) {
    return {
      automationId: automation.id,
      automationName: automation.name,
      executionId: null,
      idempotencyKey,
      status: "skipped",
      matchedTrigger: false,
      matchedConditions: false,
      branchExecuted: "none",
      actionsExecuted: 0,
      actionsSucceeded: 0,
      attempts: 0,
      actionResults: [],
      errorMessage: null,
    };
  }

  // Idempotency guard: prevent duplicate execution for the same event/webhook ID
  if (!event.isTest && db?.automationExecution?.findUnique) {
    const duplicate = await db.automationExecution
      .findUnique({ where: { idempotencyKey }, select: { id: true } })
      .catch(() => null);
    if (duplicate) {
      return {
        automationId: automation.id,
        automationName: automation.name,
        executionId: duplicate.id,
        idempotencyKey,
        status: "skipped",
        matchedTrigger: true,
        matchedConditions: false,
        branchExecuted: "none",
        actionsExecuted: 0,
        actionsSucceeded: 0,
        attempts: 0,
        actionResults: [],
        errorMessage: "Duplicate event skipped by idempotency guard.",
      };
    }
  }

  // Prevent cascading automation loops
  if ((event.loopDepth ?? 0) >= 2 && !event.isTest) {
    return {
      automationId: automation.id,
      automationName: automation.name,
      executionId: null,
      idempotencyKey,
      status: "skipped",
      matchedTrigger: false,
      matchedConditions: false,
      branchExecuted: "none",
      actionsExecuted: 0,
      actionsSucceeded: 0,
      attempts: 0,
      actionResults: [],
      errorMessage: "Loop guard: nested CRM automation depth limit reached.",
    };
  }

  // Load contact strictly scoped to this organization (graceful fallback if CRM columns not yet migrated)
  let contact: {
    id: string;
    name: string;
    phoneNumber: string;
    status: string;
    tags: string | null;
    organizationId: string | null;
    leadStatus?: string | null;
    company?: string | null;
    source?: string | null;
    assignedUserId?: string | null;
  } | null = null;

  try {
    contact = await db.contact.findFirst({
      where: { id: event.contactId, organizationId: event.organizationId },
      select: {
        id: true,
        name: true,
        phoneNumber: true,
        status: true,
        tags: true,
        organizationId: true,
        leadStatus: true,
        company: true,
        source: true,
        assignedUserId: true,
      },
    });
  } catch (colErr) {
    if (!isMissingTableOrColumnError(colErr)) throw colErr;
    contact = await db.contact.findFirst({
      where: { id: event.contactId, organizationId: event.organizationId },
      select: {
        id: true,
        name: true,
        phoneNumber: true,
        status: true,
        tags: true,
        organizationId: true,
      },
    });
  }

  if (!contact) {
    return {
      automationId: automation.id,
      automationName: automation.name,
      executionId: null,
      idempotencyKey,
      status: "failed",
      matchedTrigger: true,
      matchedConditions: false,
      branchExecuted: "none",
      actionsExecuted: 0,
      actionsSucceeded: 0,
      attempts: 1,
      actionResults: [],
      errorMessage: "Contact not found in this organization.",
    };
  }

  const conversation = event.conversationId
    ? await db.conversation
        .findFirst({
          where: { id: event.conversationId, organizationId: event.organizationId },
          select: { id: true, status: true, assignedUserId: true },
        })
        .catch(() => null)
    : await db.conversation
        .findFirst({
          where: { contactId: contact.id, organizationId: event.organizationId, environment },
          select: { id: true, status: true, assignedUserId: true },
        })
        .catch(() => null);

  // Claim execution record atomically (unique idempotencyKey prevents race conditions)
  let executionId: string | null = null;
  if (db?.automationExecution?.create) {
    try {
      const created = await db.automationExecution.create({
        data: {
          automationId: automation.id,
          organizationId: event.organizationId,
          triggerType: event.triggerType,
          idempotencyKey,
          eventId: event.eventId,
          contactId: contact.id,
          conversationId: conversation?.id || null,
          status: "running",
          isTest: Boolean(event.isTest),
          attempts: 0,
          maxAttempts: automation.maxRetries,
          startedAt: deps.now(),
        },
        select: { id: true },
      });
      executionId = created.id;
    } catch (createErr: unknown) {
      const code = (createErr as { code?: string })?.code;
      if (code === "P2002") {
        return {
          automationId: automation.id,
          automationName: automation.name,
          executionId: null,
          idempotencyKey,
          status: "skipped",
          matchedTrigger: true,
          matchedConditions: false,
          branchExecuted: "none",
          actionsExecuted: 0,
          actionsSucceeded: 0,
          attempts: 0,
          actionResults: [],
          errorMessage: "Duplicate concurrent event skipped.",
        };
      }
      if (!isMissingTableOrColumnError(createErr)) {
        throw createErr;
      }
    }
  }

  const actionResults: ActionExecutionOutcome[] = [];
  let totalAttempts = 0;
  let matchedConditions = true;
  let branchExecuted: "then" | "else" | "none" = "none";

  const evalContext = {
    messageContent: event.messageContent,
    messageType: event.messageType,
    contact,
    conversation: conversation
      ? {
          status: conversation.status,
          assignedUserId:
            event.assignedUserId !== undefined ? event.assignedUserId : conversation.assignedUserId,
        }
      : { status: "open", assignedUserId: event.assignedUserId ?? null },
    now: deps.now(),
    timezone: automation.timezone || "UTC",
  };

  if (automation.workflowGraph && automation.workflowGraph.nodes?.length > 0) {
    // Visual Graph Traversal Engine: executes the actual connected node sequence with loop guards
    const graph = automation.workflowGraph;
    const nodeMap = new Map<string, WorkflowGraphNode>(graph.nodes.map((n) => [n.id, n]));
    const outgoingMap = new Map<string, WorkflowGraphEdge[]>();
    for (const edge of graph.edges || []) {
      const list = outgoingMap.get(edge.source) || [];
      list.push(edge);
      outgoingMap.set(edge.source, list);
    }

    const triggerNode = graph.nodes.find((n) => n.type === "trigger");
    if (triggerNode) {
      const visited = new Set<string>([triggerNode.id]);
      const queue: Array<{ nodeId: string; branch: "then" | "else" }> = [];
      for (const edge of outgoingMap.get(triggerNode.id) || []) {
        queue.push({ nodeId: edge.target, branch: "then" });
      }

      let steps = 0;
      while (queue.length > 0 && steps < MAX_GRAPH_EXECUTION_STEPS) {
        const current = queue.shift()!;
        if (visited.has(current.nodeId)) continue;
        visited.add(current.nodeId);
        steps += 1;

        const node = nodeMap.get(current.nodeId);
        if (!node) continue;

        if (node.type === "end") {
          continue;
        }

        if (node.type === "condition") {
          const condGroup: AutomationConditionGroup = node.data?.conditionGroup || {
            combinator: "all",
            rules: [],
          };
          const passed = evaluateConditions(condGroup, evalContext);
          matchedConditions = passed;
          branchExecuted = passed ? "then" : "else";
          const desiredHandle = passed ? "true" : "false";
          const edges = outgoingMap.get(node.id) || [];
          const matchedEdges = edges.filter((e) => {
            const h = (e.sourceHandle || "").toLowerCase();
            if (h) return h === desiredHandle;
            return passed; // unlabeled edges default to TRUE branch
          });
          for (const e of matchedEdges) {
            queue.push({ nodeId: e.target, branch: passed ? "then" : "else" });
          }
          continue;
        }

        if (node.type === "action" && node.data?.action) {
          if (branchExecuted === "none") branchExecuted = current.branch;
          const outcome = await executeSingleActionWithRetry(
            node.data.action,
            current.branch,
            {
              organizationId: event.organizationId,
              environment,
              contact,
              conversationId: conversation?.id || null,
              messageContent: event.messageContent || "",
              maxRetries: automation.maxRetries,
              dryRun: Boolean(event.dryRun),
            },
            deps
          );
          actionResults.push(outcome);
          totalAttempts += outcome.attempts;

          if (node.data.action.type === "end_workflow") {
            continue;
          }
          for (const e of outgoingMap.get(node.id) || []) {
            queue.push({ nodeId: e.target, branch: current.branch });
          }
        }
      }
    }
  } else {
    // Backward-compatible linear workflow execution
    matchedConditions = evaluateConditions(automation.conditions, evalContext);

    branchExecuted = matchedConditions
      ? "then"
      : automation.elseActions.length > 0
      ? "else"
      : "none";

    const actionsToRun =
      branchExecuted === "then"
        ? automation.actions
        : branchExecuted === "else"
        ? automation.elseActions
        : [];

    for (const action of actionsToRun) {
      const outcome = await executeSingleActionWithRetry(
        action,
        branchExecuted === "else" ? "else" : "then",
        {
          organizationId: event.organizationId,
          environment,
          contact,
          conversationId: conversation?.id || null,
          messageContent: event.messageContent || "",
          maxRetries: automation.maxRetries,
          dryRun: Boolean(event.dryRun),
        },
        deps
      );
      actionResults.push(outcome);
      totalAttempts += outcome.attempts;
      if (action.type === "end_workflow") break;
    }
  }

  const actionsExecuted = actionResults.length;
  const actionsSucceeded = actionResults.filter((r) => r.success).length;
  const failedOutcomes = actionResults.filter((r) => !r.success);

  // Truthful status: an automation MUST NOT be marked succeeded unless all executed actions succeeded
  const finalStatus: "succeeded" | "failed" | "skipped" =
    actionsExecuted === 0
      ? "skipped"
      : failedOutcomes.length === 0
      ? "succeeded"
      : "failed";

  const errorMessage =
    failedOutcomes.length > 0
      ? failedOutcomes.map((f) => `${f.actionType}: ${f.error || "failed"}`).join(" | ")
      : null;

  const completedAt = deps.now();

  if (executionId && db?.automationExecution?.update) {
    await db.automationExecution
      .update({
        where: { id: executionId },
        data: {
          status: finalStatus,
          attempts: totalAttempts,
          matchedConditions,
          actionsExecuted,
          actionsSucceeded,
          actionResults: JSON.stringify(actionResults),
          errorMessage,
          completedAt,
        },
      })
      .catch(() => {});
  }

  if (!event.isTest && actionsExecuted > 0 && db?.automation?.update) {
    await db.automation
      .update({
        where: { id: automation.id },
        data: {
          runCount: { increment: 1 },
          lastRunAt: completedAt,
        },
      })
      .catch(() => {});
  }

  return {
    automationId: automation.id,
    automationName: automation.name,
    executionId,
    idempotencyKey,
    status: finalStatus,
    matchedTrigger: true,
    matchedConditions,
    branchExecuted,
    actionsExecuted,
    actionsSucceeded,
    attempts: totalAttempts,
    actionResults,
    errorMessage,
  };
}

/**
 * Dispatches an event to all active automations owned by the target organization.
 * Strictly tenant-scoped; degrades safely if the Automation table has not yet been migrated.
 */
export async function dispatchAutomationEvent(
  event: AutomationTriggerEvent,
  customDeps: AutomationEngineDeps = {}
): Promise<AutomationRunSummary[]> {
  if ((event.loopDepth ?? 0) >= 2 && !event.isTest) {
    return [];
  }

  const db = customDeps.db || prisma;
  if (!db?.automation?.findMany) return [];

  const candidateTriggerTypes: AutomationTriggerType[] =
    event.triggerType === "incoming_message"
      ? ["incoming_message", "keyword"]
      : event.triggerType === "new_contact" || event.triggerType === "contact_created"
      ? ["new_contact", "contact_created"]
      : [event.triggerType];

  let rows: Array<Record<string, unknown>> = [];
  try {
    rows = await db.automation.findMany({
      where: {
        organizationId: event.organizationId,
        status: "active",
        triggerType: { in: candidateTriggerTypes },
      },
      orderBy: { createdAt: "asc" },
    });
  } catch (err) {
    if (isMissingTableOrColumnError(err)) {
      return [];
    }
    console.error("[AutomationEngine] Failed loading active automations:", err);
    return [];
  }

  const results: AutomationRunSummary[] = [];
  for (const row of rows) {
    const normalized = normalizeAutomationRow(row);
    if (!matchesTrigger(normalized, event)) continue;
    try {
      const summary = await executeAutomationWorkflow(normalized, event, customDeps);
      results.push(summary);
    } catch (runErr) {
      console.error(`[AutomationEngine] Error executing workflow ${normalized.id}:`, runErr);
    }
  }

  return results;
}

/**
 * Enrolls a contact in an organization-owned automation, preventing duplicate active enrollments.
 */
export async function enrollContactInAutomation(
  params: {
    organizationId: string;
    automationId: string;
    contactId: string;
    environment?: WhatsAppEnvironment;
    enrolledByUserId?: string;
    executeImmediately?: boolean;
  },
  customDeps: AutomationEngineDeps = {}
) {
  const db = customDeps.db || prisma;
  const nowFn = customDeps.now || (() => new Date());
  const environment: WhatsAppEnvironment = params.environment || "production";

  const [automationRow, contact] = await Promise.all([
    db.automation.findFirst({
      where: { id: params.automationId, organizationId: params.organizationId },
    }),
    db.contact.findFirst({
      where: { id: params.contactId, organizationId: params.organizationId },
      select: { id: true, status: true },
    }),
  ]);

  if (!automationRow) {
    return { ok: false as const, status: 404, error: "Automation workflow not found in your workspace." };
  }
  if (!contact) {
    return { ok: false as const, status: 404, error: "Contact not found in your workspace." };
  }

  const existing = await db.automationEnrollment
    .findUnique({
      where: {
        organizationId_automationId_contactId: {
          organizationId: params.organizationId,
          automationId: params.automationId,
          contactId: params.contactId,
        },
      },
    })
    .catch((err: unknown) => {
      if (isMissingTableOrColumnError(err)) return null;
      throw err;
    });

  if (existing && existing.status === "active") {
    return {
      ok: false as const,
      status: 409,
      error: "Contact is already actively enrolled in this automation.",
    };
  }

  const enrollment = existing
    ? await db.automationEnrollment.update({
        where: { id: existing.id },
        data: {
          status: "active",
          environment,
          enrolledByUserId: params.enrolledByUserId ?? existing.enrolledByUserId,
          lastError: null,
          updatedAt: nowFn(),
        },
      })
    : await db.automationEnrollment.create({
        data: {
          organizationId: params.organizationId,
          automationId: params.automationId,
          contactId: params.contactId,
          environment,
          status: "active",
          enrolledByUserId: params.enrolledByUserId ?? null,
        },
      });

  let runSummary: AutomationRunSummary | null = null;
  if (params.executeImmediately !== false) {
    const normalized = normalizeAutomationRow(automationRow);
    runSummary = await executeAutomationWorkflow(
      normalized,
      {
        organizationId: params.organizationId,
        environment,
        triggerType: normalized.triggerType,
        eventId: `enroll:${enrollment.id}:${Date.now()}`,
        contactId: params.contactId,
        isTest: true,
        loopDepth: 1,
      },
      customDeps
    ).catch(() => null);

    await db.automationEnrollment
      .update({
        where: { id: enrollment.id },
        data: {
          lastTriggeredAt: nowFn(),
          lastError: runSummary?.errorMessage ?? null,
        },
      })
      .catch(() => {});
  }

  return { ok: true as const, enrollment, runSummary };
}

export async function updateAutomationEnrollmentStatus(
  params: {
    organizationId: string;
    enrollmentId: string;
    status: "active" | "paused" | "cancelled" | "completed";
  },
  db: DbClient = prisma
) {
  const existing = await db.automationEnrollment.findFirst({
    where: { id: params.enrollmentId, organizationId: params.organizationId },
    select: { id: true },
  });
  if (!existing) {
    return { ok: false as const, status: 404, error: "Enrollment not found in your workspace." };
  }
  const updated = await db.automationEnrollment.update({
    where: { id: existing.id },
    data: { status: params.status },
  });
  return { ok: true as const, enrollment: updated };
}

/**
 * Evaluates time-based CRM triggers (`follow_up_overdue` and `contact_inactive`)
 * safely on cron sweeps with per-day idempotency keys.
 */
export async function evaluateCrmTimeAutomations(
  customDeps: AutomationEngineDeps = {}
): Promise<{ overdueTriggered: number; inactiveTriggered: number }> {
  const db = customDeps.db || prisma;
  const nowFn = customDeps.now || (() => new Date());
  const now = nowFn();
  const dayKey = now.toISOString().slice(0, 10);

  let overdueTriggered = 0;
  let inactiveTriggered = 0;

  if (!db?.automation?.findMany) {
    return { overdueTriggered, inactiveTriggered };
  }

  let timeAutomations: Array<Record<string, unknown>> = [];
  try {
    timeAutomations = await db.automation.findMany({
      where: {
        status: "active",
        triggerType: { in: ["follow_up_overdue", "contact_inactive"] },
      },
    });
  } catch (err) {
    if (isMissingTableOrColumnError(err)) return { overdueTriggered, inactiveTriggered };
    throw err;
  }

  for (const row of timeAutomations) {
    const auto = normalizeAutomationRow(row);
    if (auto.triggerType === "follow_up_overdue" && db?.reminder?.findMany) {
      const overdueReminders = await db.reminder
        .findMany({
          where: {
            organizationId: auto.organizationId,
            status: { in: ["pending", "due", "snoozed"] },
            dueAt: { lt: now },
            contactId: { not: null },
          },
          select: { id: true, contactId: true, environment: true, reminderType: true, conversationId: true },
          take: 50,
        })
        .catch(() => []);

      for (const rem of overdueReminders) {
        if (!rem.contactId) continue;
        const summary = await executeAutomationWorkflow(
          auto,
          {
            organizationId: auto.organizationId,
            environment: (rem.environment === "sandbox" ? "sandbox" : "production") as WhatsAppEnvironment,
            triggerType: "follow_up_overdue",
            eventId: `overdue:${rem.id}:${dayKey}`,
            contactId: rem.contactId,
            conversationId: rem.conversationId ?? null,
            reminderType: rem.reminderType,
            loopDepth: 1,
          },
          customDeps
        ).catch(() => null);
        if (summary?.status === "succeeded") overdueTriggered += 1;
      }
    }

    if (auto.triggerType === "contact_inactive" && db?.contact?.findMany) {
      const days = Math.max(1, auto.triggerConfig.inactivityDays || 7);
      const cutoff = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
      const inactiveContacts = await db.contact
        .findMany({
          where: {
            organizationId: auto.organizationId,
            status: "active",
            OR: [{ lastInteractionAt: { lt: cutoff } }, { lastInteractionAt: null, updatedAt: { lt: cutoff } }],
          },
          select: { id: true, environment: true },
          take: 50,
        })
        .catch(() => []);

      for (const c of inactiveContacts) {
        const summary = await executeAutomationWorkflow(
          auto,
          {
            organizationId: auto.organizationId,
            environment: (c.environment === "sandbox" ? "sandbox" : "production") as WhatsAppEnvironment,
            triggerType: "contact_inactive",
            eventId: `inactive:${c.id}:${dayKey}`,
            contactId: c.id,
            loopDepth: 1,
          },
          customDeps
        ).catch(() => null);
        if (summary?.status === "succeeded") inactiveTriggered += 1;
      }
    }
  }

  return { overdueTriggered, inactiveTriggered };
}

// ==========================================
// CRUD & WORKFLOW MANAGEMENT HELPERS
// ==========================================

export async function listOrganizationAutomations(organizationId: string, db: DbClient = prisma) {
  try {
    const rows = await db.automation.findMany({
      where: { organizationId },
      orderBy: { updatedAt: "desc" },
    });
    return {
      automations: rows.map((r: Record<string, unknown>) => normalizeAutomationRow(r)),
      schemaReady: true,
    };
  } catch (err) {
    if (isMissingTableOrColumnError(err)) {
      return { automations: [], schemaReady: false };
    }
    throw err;
  }
}

export async function createOrganizationAutomation(
  organizationId: string,
  userEmail: string,
  rawInput: Record<string, unknown>,
  db: DbClient = prisma
) {
  const validated = validateAutomationInput(rawInput);
  const graphJson = validated.workflowGraph
    ? JSON.stringify(validated.workflowGraph)
    : JSON.stringify(
        buildGraphFromLinearAutomation({
          triggerType: validated.triggerType,
          triggerConfig: validated.triggerConfig,
          conditions: validated.conditions,
          actions: validated.actions,
          elseActions: validated.elseActions,
        })
      );

  const baseData = {
    organizationId,
    name: validated.name,
    description: validated.description,
    status: validated.status,
    triggerType: validated.triggerType,
    triggerConfig: JSON.stringify(validated.triggerConfig),
    conditions: JSON.stringify(validated.conditions),
    actions: serializeActionsPayload(validated.actions, validated.elseActions),
    maxRetries: validated.maxRetries,
    createdBy: userEmail,
  };

  let created;
  try {
    created = await db.automation.create({
      data: {
        ...baseData,
        workflowGraph: graphJson,
        version: 1,
        timezone: validated.timezone,
      },
    });
  } catch (err) {
    if (isMissingTableOrColumnError(err)) {
      created = await db.automation.create({ data: baseData });
    } else {
      throw err;
    }
  }
  return normalizeAutomationRow(created);
}

export async function updateOrganizationAutomation(
  organizationId: string,
  automationId: string,
  rawInput: Record<string, unknown>,
  db: DbClient = prisma
) {
  const existing = await db.automation.findFirst({
    where: { id: automationId, organizationId },
  });
  if (!existing) {
    throw new Error("Automation workflow not found.");
  }

  const normalizedExisting = normalizeAutomationRow(existing);

  // Support fast status-only toggle (activate / pause) with pre-activation graph validation
  if (
    Object.keys(rawInput).length === 1 &&
    typeof rawInput.status === "string" &&
    VALID_STATUSES.has(rawInput.status as AutomationStatus)
  ) {
    if (rawInput.status === "active" && normalizedExisting.workflowGraph) {
      const check = validateWorkflowGraph(normalizedExisting.workflowGraph, {
        requireConnectedAction: true,
      });
      if (!check.valid) {
        throw new Error(`Invalid workflow graph: ${check.errors[0]}`);
      }
    }
    const updated = await db.automation.update({
      where: { id: automationId },
      data: { status: rawInput.status },
    });
    return normalizeAutomationRow(updated);
  }

  const merged = validateAutomationInput({
    name: rawInput.name !== undefined ? rawInput.name : normalizedExisting.name,
    description:
      rawInput.description !== undefined ? rawInput.description : normalizedExisting.description,
    status: rawInput.status !== undefined ? rawInput.status : normalizedExisting.status,
    triggerType:
      rawInput.triggerType !== undefined ? rawInput.triggerType : normalizedExisting.triggerType,
    triggerConfig:
      rawInput.triggerConfig !== undefined ? rawInput.triggerConfig : normalizedExisting.triggerConfig,
    conditions:
      rawInput.conditions !== undefined ? rawInput.conditions : normalizedExisting.conditions,
    actions: rawInput.actions !== undefined ? rawInput.actions : normalizedExisting.actions,
    elseActions:
      rawInput.elseActions !== undefined ? rawInput.elseActions : normalizedExisting.elseActions,
    workflowGraph:
      rawInput.workflowGraph !== undefined ? rawInput.workflowGraph : normalizedExisting.workflowGraph,
    timezone:
      rawInput.timezone !== undefined ? rawInput.timezone : normalizedExisting.timezone,
    maxRetries:
      rawInput.maxRetries !== undefined ? rawInput.maxRetries : normalizedExisting.maxRetries,
  });

  const baseUpdate = {
    name: merged.name,
    description: merged.description,
    status: merged.status,
    triggerType: merged.triggerType,
    triggerConfig: JSON.stringify(merged.triggerConfig),
    conditions: JSON.stringify(merged.conditions),
    actions: serializeActionsPayload(merged.actions, merged.elseActions),
    maxRetries: merged.maxRetries,
  };

  let updated;
  try {
    updated = await db.automation.update({
      where: { id: automationId },
      data: {
        ...baseUpdate,
        workflowGraph: merged.workflowGraph ? JSON.stringify(merged.workflowGraph) : null,
        version: { increment: 1 },
        timezone: merged.timezone,
      },
    });
  } catch (err) {
    if (isMissingTableOrColumnError(err)) {
      updated = await db.automation.update({
        where: { id: automationId },
        data: baseUpdate,
      });
    } else {
      throw err;
    }
  }

  return normalizeAutomationRow(updated);
}

export async function duplicateOrganizationAutomation(
  organizationId: string,
  automationId: string,
  userEmail: string,
  db: DbClient = prisma
) {
  const existing = await db.automation.findFirst({
    where: { id: automationId, organizationId },
  });
  if (!existing) {
    throw new Error("Automation workflow not found.");
  }

  const baseCopy = {
    organizationId,
    name: `${existing.name} (Copy)`.slice(0, 120),
    description: existing.description,
    status: "paused", // Duplicates always start paused for safety
    triggerType: existing.triggerType,
    triggerConfig: existing.triggerConfig,
    conditions: existing.conditions,
    actions: existing.actions,
    maxRetries: existing.maxRetries,
    createdBy: userEmail,
  };

  let copy;
  try {
    copy = await db.automation.create({
      data: {
        ...baseCopy,
        workflowGraph: existing.workflowGraph ?? null,
        version: 1,
        timezone: existing.timezone || "UTC",
      },
    });
  } catch (err) {
    if (isMissingTableOrColumnError(err)) {
      copy = await db.automation.create({ data: baseCopy });
    } else {
      throw err;
    }
  }

  return normalizeAutomationRow(copy);
}

export async function deleteOrganizationAutomation(
  organizationId: string,
  automationId: string,
  db: DbClient = prisma
) {
  const existing = await db.automation.findFirst({
    where: { id: automationId, organizationId },
    select: { id: true },
  });
  if (!existing) {
    throw new Error("Automation workflow not found.");
  }
  await db.automation.delete({ where: { id: automationId } });
  return { deletedId: automationId };
}

export async function listAutomationExecutions(
  organizationId: string,
  params: { automationId?: string; status?: string; limit?: number } = {},
  db: DbClient = prisma
) {
  const limit = Math.min(100, Math.max(1, Math.floor(params.limit || 30)));
  const where: Record<string, unknown> = { organizationId };
  if (params.automationId) where.automationId = params.automationId;
  if (params.status && params.status !== "all") where.status = params.status;

  try {
    const rows = await db.automationExecution.findMany({
      where,
      include: {
        automation: {
          select: { id: true, name: true, triggerType: true },
        },
      },
      orderBy: { createdAt: "desc" },
      take: limit,
    });

    return rows.map((r: Record<string, unknown>) => ({
      id: String(r.id),
      automationId: String(r.automationId),
      automationName: (r.automation as { name?: string } | null)?.name || "Automation",
      triggerType: String(r.triggerType),
      eventId: (r.eventId as string | null) ?? null,
      contactId: (r.contactId as string | null) ?? null,
      conversationId: (r.conversationId as string | null) ?? null,
      status: String(r.status),
      isTest: Boolean(r.isTest),
      attempts: Number(r.attempts ?? 0),
      maxAttempts: Number(r.maxAttempts ?? 3),
      matchedConditions: Boolean(r.matchedConditions),
      actionsExecuted: Number(r.actionsExecuted ?? 0),
      actionsSucceeded: Number(r.actionsSucceeded ?? 0),
      actionResults: parseJsonSafe<ActionExecutionOutcome[]>(r.actionResults, []),
      errorMessage: (r.errorMessage as string | null) ?? null,
      startedAt: r.startedAt ? new Date(r.startedAt as string | Date).toISOString() : null,
      completedAt: r.completedAt ? new Date(r.completedAt as string | Date).toISOString() : null,
      createdAt: r.createdAt ? new Date(r.createdAt as string | Date).toISOString() : null,
    }));
  } catch (err) {
    if (isMissingTableOrColumnError(err)) {
      return [];
    }
    throw err;
  }
}
