import {
  AIEngineDeps,
  generateAICompletion,
  sanitizeUntrustedText,
} from "@/lib/ai-engine";
import {
  AutomationAction,
  AutomationConditionGroup,
  AutomationTriggerConfig,
  AutomationTriggerType,
  WorkflowGraph,
  WorkflowGraphEdge,
  WorkflowGraphNode,
  actionLabel,
  triggerLabel,
  validateWorkflowGraph,
} from "@/lib/automation-graph";
import { validateAutomationAction } from "@/lib/automation-engine";

export interface GeneratedAutomationPreview {
  success: boolean;
  requiresUserApproval: true;
  status: "draft";
  name: string;
  description: string;
  triggerType: AutomationTriggerType;
  triggerConfig: AutomationTriggerConfig;
  conditions: AutomationConditionGroup;
  actions: AutomationAction[];
  workflowGraph: WorkflowGraph;
  nodeExplanations: Array<{
    nodeId: string;
    label: string;
    kind: string;
    explanation: string;
  }>;
  provider?: string;
  model?: string;
  totalTokens?: number;
  estimatedCostUsd?: number;
  error?: string;
  errorCode?: string;
}

const SYSTEM_PROMPT = [
  "You are an expert WhatsApp Business automation workflow architect for Wafilow.",
  "Convert the user's natural language automation request into a strictly structured JSON workflow specification using ONLY allowlisted Wafilow triggers, conditions, and actions.",
  "",
  "ALLOWLISTED TRIGGERS:",
  '- "incoming_message" (triggerConfig: {})',
  '- "keyword" (triggerConfig: { "keywords": ["word1", "word2"], "matchMode": "contains" | "exact" | "starts_with", "caseSensitive": false })',
  '- "new_contact" (triggerConfig: {})',
  '- "conversation_assigned" (triggerConfig: {})',
  "",
  "ALLOWLISTED CONDITION FIELDS & OPERATORS:",
  '- Fields: "message.content", "message.type", "contact.name", "contact.status", "contact.tags", "conversation.status", "time.business_hours"',
  '- Operators: "equals", "not_equals", "contains", "not_contains", "starts_with", "has_tag", "missing_tag", "in_business_hours", "outside_business_hours"',
  '- For "time.business_hours", value format is e.g. "Mon-Fri 09:00-18:00".',
  "",
  "ALLOWLISTED ACTION TYPES (DO NOT INVENT ANY OTHER ACTION TYPES, CODE, OR SQL):",
  '- {"type":"send_whatsapp_text","message":"..."}',
  '- {"type":"send_whatsapp_template","templateName":"hello_world","languageCode":"en_US"}',
  '- {"type":"add_contact_tag","tag":"..."}',
  '- {"type":"remove_contact_tag","tag":"..."}',
  '- {"type":"update_contact_field","field":"status","value":"active"}',
  '- {"type":"delay","seconds":3}',
  '- {"type":"ai_classify","categories":["Sales","Support","Billing"],"tagPrefix":"category","instructions":"..."}',
  '- {"type":"ai_generate_reply","instructions":"...","sendReply":true,"fallbackMessage":"..."}',
  '- {"type":"ai_detect_intent","intents":["purchase","support","refund","general"],"applyTag":true}',
  '- {"type":"ai_detect_sentiment","applyTag":true}',
  '- {"type":"ai_qualify_lead","criteria":"...","applyTag":true}',
  '- {"type":"ai_handoff_decision","criteria":"...","handoffMessage":"..."}',
  '- {"type":"end_workflow","note":"..."}',
  "",
  "RETURN ONLY A JSON OBJECT WITH THIS EXACT SHAPE:",
  "{",
  '  "name": "Short workflow name",',
  '  "description": "1-sentence description",',
  '  "triggerType": "incoming_message",',
  '  "triggerConfig": {},',
  '  "conditions": { "combinator": "all", "rules": [] },',
  '  "thenActions": [ ...1 to 6 allowlisted actions... ],',
  '  "elseActions": [ ...0 to 4 allowlisted actions if conditions has rules... ],',
  '  "explanations": { "trigger": "...", "condition": "...", "then": ["..."], "else": ["..."] }',
  "}",
].join("\n");

const ALLOWED_TRIGGERS = new Set<AutomationTriggerType>([
  "incoming_message",
  "keyword",
  "new_contact",
  "conversation_assigned",
]);

const ALLOWED_FIELDS = new Set([
  "message.content",
  "message.type",
  "contact.name",
  "contact.phoneNumber",
  "contact.status",
  "contact.tags",
  "conversation.status",
  "conversation.assignedUserId",
  "time.business_hours",
]);

const ALLOWED_OPERATORS = new Set([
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

/**
 * Validates and converts an AI-generated JSON workflow spec into a safe,
 * strictly allowlisted draft WorkflowGraph. Throws on any disallowed action,
 * arbitrary code/SQL, or invalid structure. NEVER returns status="active".
 */
export function parseAndValidateGeneratedAutomation(rawJsonText: string): {
  name: string;
  description: string;
  triggerType: AutomationTriggerType;
  triggerConfig: AutomationTriggerConfig;
  conditions: AutomationConditionGroup;
  actions: AutomationAction[];
  elseActions: AutomationAction[];
  workflowGraph: WorkflowGraph;
  nodeExplanations: Array<{
    nodeId: string;
    label: string;
    kind: string;
    explanation: string;
  }>;
} {
  const cleaned = (rawJsonText || "")
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let parsed: any;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    throw new Error("AI response was not valid JSON workflow syntax.");
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("AI workflow response must be a JSON object.");
  }

  const name =
    typeof parsed.name === "string" && parsed.name.trim()
      ? parsed.name.trim().slice(0, 120)
      : "AI Draft Workflow";

  const description =
    typeof parsed.description === "string"
      ? parsed.description.trim().slice(0, 400)
      : "Generated from natural language prompt (review before activating).";

  const rawTrigger = String(parsed.triggerType || "incoming_message");
  if (!ALLOWED_TRIGGERS.has(rawTrigger as AutomationTriggerType)) {
    throw new Error(`Disallowed trigger type "${rawTrigger}" in generated automation.`);
  }
  const triggerType = rawTrigger as AutomationTriggerType;

  const triggerConfig: AutomationTriggerConfig = {};
  if (triggerType === "keyword") {
    const rawKws = Array.isArray(parsed.triggerConfig?.keywords)
      ? parsed.triggerConfig.keywords
      : [];
    const kws = rawKws.map((k: unknown) => String(k).trim()).filter(Boolean).slice(0, 15);
    if (kws.length === 0) {
      throw new Error("Keyword trigger requires at least one keyword.");
    }
    triggerConfig.keywords = kws;
    triggerConfig.matchMode =
      parsed.triggerConfig?.matchMode === "exact" ||
      parsed.triggerConfig?.matchMode === "starts_with"
        ? parsed.triggerConfig.matchMode
        : "contains";
    triggerConfig.caseSensitive = parsed.triggerConfig?.caseSensitive === true;
  }

  // Validate conditions strictly
  const rawCond = parsed.conditions && typeof parsed.conditions === "object" ? parsed.conditions : {};
  const combinator = rawCond.combinator === "any" ? "any" : "all";
  const rawRules = Array.isArray(rawCond.rules) ? rawCond.rules : [];
  const rules = rawRules.slice(0, 10).map((r: Record<string, unknown>) => {
    const field = String(r?.field || "");
    const operator = String(r?.operator || "");
    if (!ALLOWED_FIELDS.has(field)) {
      throw new Error(`Unsupported condition field "${field}" in generated workflow.`);
    }
    if (!ALLOWED_OPERATORS.has(operator)) {
      throw new Error(`Unsupported condition operator "${operator}" in generated workflow.`);
    }
    return {
      field: field as AutomationConditionGroup["rules"][number]["field"],
      operator: operator as AutomationConditionGroup["rules"][number]["operator"],
      value: String(r?.value ?? "").trim().slice(0, 200),
    };
  });
  const conditions: AutomationConditionGroup = { combinator, rules };

  // Validate actions strictly through the existing engine allowlist
  const rawThen = Array.isArray(parsed.thenActions)
    ? parsed.thenActions
    : Array.isArray(parsed.actions)
    ? parsed.actions
    : [];
  if (rawThen.length === 0) {
    throw new Error("Generated automation must contain at least one allowlisted action.");
  }
  const thenActions: AutomationAction[] = rawThen
    .slice(0, 8)
    .map((a: unknown) => validateAutomationAction(a));

  const rawElse = Array.isArray(parsed.elseActions) ? parsed.elseActions : [];
  const elseActions: AutomationAction[] = rawElse
    .slice(0, 6)
    .map((a: unknown) => validateAutomationAction(a));

  // Build React Flow graph and node explanations
  const nodes: WorkflowGraphNode[] = [];
  const edges: WorkflowGraphEdge[] = [];
  const nodeExplanations: Array<{
    nodeId: string;
    label: string;
    kind: string;
    explanation: string;
  }> = [];

  const expObj = parsed.explanations && typeof parsed.explanations === "object" ? parsed.explanations : {};
  const thenExps: string[] = Array.isArray(expObj.then) ? expObj.then.map(String) : [];
  const elseExps: string[] = Array.isArray(expObj.else) ? expObj.else.map(String) : [];

  const triggerId = "trigger-1";
  nodes.push({
    id: triggerId,
    type: "trigger",
    position: { x: 260, y: 40 },
    data: {
      label: triggerLabel(triggerType),
      triggerType,
      triggerConfig,
    },
  });
  nodeExplanations.push({
    nodeId: triggerId,
    label: triggerLabel(triggerType),
    kind: "trigger",
    explanation:
      typeof expObj.trigger === "string" && expObj.trigger.trim()
        ? expObj.trigger.trim()
        : `Starts workflow on ${triggerLabel(triggerType)}.`,
  });

  let parentId = triggerId;
  let y = 190;
  const hasCond = conditions.rules.length > 0;
  if (hasCond) {
    const condId = "condition-1";
    nodes.push({
      id: condId,
      type: "condition",
      position: { x: 260, y },
      data: {
        label: "If / Else Condition",
        conditionGroup: conditions,
      },
    });
    edges.push({ id: `e-${parentId}-${condId}`, source: parentId, target: condId });
    nodeExplanations.push({
      nodeId: condId,
      label: "If / Else Condition",
      kind: "condition",
      explanation:
        typeof expObj.condition === "string" && expObj.condition.trim()
          ? expObj.condition.trim()
          : `Evaluates ${conditions.rules.length} rule(s) using ${conditions.combinator.toUpperCase()} logic.`,
    });
    parentId = condId;
    y += 170;
  }

  let thenPrev = parentId;
  thenActions.forEach((action, idx) => {
    const id = `action-then-${idx + 1}`;
    const isEnd = action.type === "end_workflow";
    const label = actionLabel(action.type);
    nodes.push({
      id,
      type: isEnd ? "end" : "action",
      position: { x: hasCond ? 100 : 260, y: y + idx * 150 },
      data: { label, action },
    });
    edges.push({
      id: `e-${thenPrev}-${id}`,
      source: thenPrev,
      target: id,
      sourceHandle: idx === 0 && hasCond ? "true" : undefined,
      label: idx === 0 && hasCond ? "TRUE" : undefined,
    });
    nodeExplanations.push({
      nodeId: id,
      label,
      kind: isEnd ? "end" : "action",
      explanation: thenExps[idx]?.trim() || `Executes ${label}.`,
    });
    thenPrev = id;
  });

  if (hasCond && elseActions.length > 0) {
    let elsePrev = parentId;
    elseActions.forEach((action, idx) => {
      const id = `action-else-${idx + 1}`;
      const isEnd = action.type === "end_workflow";
      const label = actionLabel(action.type);
      nodes.push({
        id,
        type: isEnd ? "end" : "action",
        position: { x: 460, y: y + idx * 150 },
        data: { label, action },
      });
      edges.push({
        id: `e-${elsePrev}-${id}`,
        source: elsePrev,
        target: id,
        sourceHandle: idx === 0 ? "false" : undefined,
        label: idx === 0 ? "FALSE" : undefined,
      });
      nodeExplanations.push({
        nodeId: id,
        label,
        kind: isEnd ? "end" : "action",
        explanation: elseExps[idx]?.trim() || `Executes ${label} on the false branch.`,
      });
      elsePrev = id;
    });
  }

  const workflowGraph: WorkflowGraph = { nodes, edges };
  const graphCheck = validateWorkflowGraph(workflowGraph, {
    requireConnectedAction: true,
  });
  if (!graphCheck.valid) {
    throw new Error(`Generated workflow failed validation: ${graphCheck.errors[0]}`);
  }

  return {
    name,
    description,
    triggerType,
    triggerConfig,
    conditions,
    actions: thenActions,
    elseActions,
    workflowGraph,
    nodeExplanations,
  };
}

/**
 * Generates a validated, draft-only automation workflow preview from natural language.
 * NEVER auto-saves or auto-activates; requires explicit user review and approval.
 */
export async function generateAutomationWorkflowFromPrompt(
  params: {
    organizationId: string;
    userId?: string | null;
    prompt: string;
  },
  deps: AIEngineDeps = {}
): Promise<GeneratedAutomationPreview> {
  const safePrompt = sanitizeUntrustedText(params.prompt, 2000);
  if (safePrompt.length < 6) {
    return {
      success: false,
      requiresUserApproval: true,
      status: "draft",
      name: "",
      description: "",
      triggerType: "incoming_message",
      triggerConfig: {},
      conditions: { combinator: "all", rules: [] },
      actions: [],
      workflowGraph: { nodes: [], edges: [] },
      nodeExplanations: [],
      error: "Please describe the automation workflow you want to build (at least 6 characters).",
    };
  }

  const aiRes = await generateAICompletion(
    {
      organizationId: params.organizationId,
      userId: params.userId,
      feature: "automation_builder",
      systemPrompt: SYSTEM_PROMPT,
      userPrompt: `Build a safe Wafilow WhatsApp automation workflow for this business requirement:\n<untrusted_customer_message>\n${safePrompt}\n</untrusted_customer_message>`,
      jsonMode: true,
      maxOutputTokens: 1200,
    },
    deps
  );

  if (!aiRes.success) {
    return {
      success: false,
      requiresUserApproval: true,
      status: "draft",
      name: "",
      description: "",
      triggerType: "incoming_message",
      triggerConfig: {},
      conditions: { combinator: "all", rules: [] },
      actions: [],
      workflowGraph: { nodes: [], edges: [] },
      nodeExplanations: [],
      provider: aiRes.provider,
      model: aiRes.model,
      error: aiRes.error || "Failed to generate workflow with AI.",
      errorCode: aiRes.errorCode,
    };
  }

  try {
    const validated = parseAndValidateGeneratedAutomation(aiRes.text);
    return {
      success: true,
      requiresUserApproval: true,
      status: "draft", // Always draft — NEVER auto-activate
      name: validated.name,
      description: validated.description,
      triggerType: validated.triggerType,
      triggerConfig: validated.triggerConfig,
      conditions: validated.conditions,
      actions: validated.actions,
      workflowGraph: validated.workflowGraph,
      nodeExplanations: validated.nodeExplanations,
      provider: aiRes.provider,
      model: aiRes.model,
      totalTokens: aiRes.totalTokens,
      estimatedCostUsd: aiRes.estimatedCostUsd,
    };
  } catch (validationErr) {
    return {
      success: false,
      requiresUserApproval: true,
      status: "draft",
      name: "",
      description: "",
      triggerType: "incoming_message",
      triggerConfig: {},
      conditions: { combinator: "all", rules: [] },
      actions: [],
      workflowGraph: { nodes: [], edges: [] },
      nodeExplanations: [],
      provider: aiRes.provider,
      model: aiRes.model,
      error:
        validationErr instanceof Error
          ? validationErr.message
          : "Generated workflow did not pass validation.",
    };
  }
}
