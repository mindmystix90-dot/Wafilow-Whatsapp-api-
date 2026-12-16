/**
 * Client- & server-safe visual workflow graph types, validation, cycle detection,
 * business-hours evaluation, and linear-to-graph synthesis for Wafilow Automations.
 */

export type AutomationTriggerType =
  | "incoming_message"
  | "keyword"
  | "new_contact"
  | "contact_created"
  | "conversation_assigned"
  | "tag_added"
  | "lead_status_changed"
  | "reminder_due"
  | "follow_up_overdue"
  | "contact_inactive";

export const VALID_AUTOMATION_TRIGGER_TYPES = new Set<string>([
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

export type AutomationStatus = "active" | "paused" | "draft";

export type ConditionOperator =
  | "equals"
  | "not_equals"
  | "contains"
  | "not_contains"
  | "starts_with"
  | "has_tag"
  | "missing_tag"
  | "in_business_hours"
  | "outside_business_hours";

export interface AutomationConditionRule {
  field:
    | "message.content"
    | "message.type"
    | "contact.name"
    | "contact.phoneNumber"
    | "contact.status"
    | "contact.leadStatus"
    | "contact.company"
    | "contact.source"
    | "contact.tags"
    | "conversation.status"
    | "conversation.assignedUserId"
    | "time.business_hours";
  operator: ConditionOperator;
  value: string;
}

export interface AutomationConditionGroup {
  combinator: "all" | "any";
  rules: AutomationConditionRule[];
}

export type AutomationAction =
  | {
      type: "send_whatsapp_text";
      message: string;
    }
  | {
      type: "send_whatsapp_template";
      templateName: string;
      languageCode?: string;
    }
  | {
      type: "send_image";
      mediaAssetId: string;
      caption?: string;
    }
  | {
      type: "send_audio";
      mediaAssetId: string;
    }
  | {
      type: "send_document";
      mediaAssetId: string;
      caption?: string;
      filename?: string;
    }
  | {
      type: "assign_conversation";
      assignedUserId: string | null;
    }
  | {
      type: "add_contact_tag";
      tag: string;
    }
  | {
      type: "remove_contact_tag";
      tag: string;
    }
  | {
      type: "update_contact_field";
      field: "name" | "status" | "leadStatus" | "company";
      value: string;
    }
  | {
      type: "update_lead_status";
      leadStatus: "new" | "contacted" | "interested" | "follow_up" | "converted" | "lost";
    }
  | {
      type: "assign_team_member";
      assignedUserId: string | null;
    }
  | {
      type: "create_reminder";
      title: string;
      reminderType?:
        | "follow_up_lead"
        | "call_customer"
        | "send_whatsapp_message"
        | "payment_followup"
        | "appointment_reminder"
        | "custom";
      delayMinutes?: number;
      delayHours?: number;
      delayDays?: number;
      deliveryMethod?: string;
      timezone?: string;
      description?: string;
    }
  | {
      type: "add_internal_note";
      content: string;
    }
  | {
      type: "notify_assigned_agent";
      title: string;
      message: string;
    }
  | {
      type: "delay";
      seconds: number;
    }
  | {
      type: "end_workflow";
      note?: string;
    }
  | {
      type: "ai_classify";
      categories: string[];
      tagPrefix?: string;
      instructions?: string;
    }
  | {
      type: "ai_generate_reply";
      instructions: string;
      sendReply?: boolean;
      fallbackMessage?: string;
    }
  | {
      type: "ai_detect_intent";
      intents?: string[];
      applyTag?: boolean;
    }
  | {
      type: "ai_detect_sentiment";
      applyTag?: boolean;
    }
  | {
      type: "ai_qualify_lead";
      criteria: string;
      applyTag?: boolean;
    }
  | {
      type: "ai_handoff_decision";
      criteria?: string;
      handoffMessage?: string;
    };

export const ALLOWLISTED_AUTOMATION_ACTION_TYPES = new Set<string>([
  "send_whatsapp_text",
  "send_whatsapp_template",
  "send_image",
  "send_audio",
  "send_document",
  "assign_conversation",
  "assign_team_member",
  "add_contact_tag",
  "remove_contact_tag",
  "update_contact_field",
  "update_lead_status",
  "create_reminder",
  "add_internal_note",
  "notify_assigned_agent",
  "delay",
  "end_workflow",
  "ai_classify",
  "ai_generate_reply",
  "ai_detect_intent",
  "ai_detect_sentiment",
  "ai_qualify_lead",
  "ai_handoff_decision",
]);

export interface AutomationTriggerConfig {
  keywords?: string[];
  matchMode?: "contains" | "exact" | "starts_with";
  caseSensitive?: boolean;
  assignedUserId?: string | null;
  tag?: string;
  targetLeadStatus?: string;
  reminderType?: string;
  inactivityDays?: number;
}

export type WorkflowNodeKind = "trigger" | "condition" | "action" | "end";

export interface WorkflowGraphNode {
  id: string;
  type: WorkflowNodeKind;
  position: { x: number; y: number };
  data: {
    label?: string;
    triggerType?: AutomationTriggerType;
    triggerConfig?: AutomationTriggerConfig;
    conditionGroup?: AutomationConditionGroup;
    action?: AutomationAction;
    note?: string;
  };
}

export interface WorkflowGraphEdge {
  id: string;
  source: string;
  target: string;
  sourceHandle?: string | null;
  targetHandle?: string | null;
  label?: string;
}

export interface WorkflowGraph {
  nodes: WorkflowGraphNode[];
  edges: WorkflowGraphEdge[];
  viewport?: { x: number; y: number; zoom: number };
}

export interface GraphValidationResult {
  valid: boolean;
  errors: string[];
  triggerNodeId: string | null;
}

export const MAX_WORKFLOW_NODES = 40;
export const MAX_GRAPH_EXECUTION_STEPS = 25;

/**
 * Evaluates whether a timestamp falls within configured business hours.
 * Supported value format: "Mon-Fri 09:00-18:00" or "09:00-18:00" or JSON
 * `{"days":[1,2,3,4,5],"start":"09:00","end":"18:00"}`.
 */
export function isWithinBusinessHours(
  scheduleValue: string,
  now: Date = new Date(),
  timezone = "UTC"
): boolean {
  const dayNames: Record<string, number> = {
    sun: 0,
    mon: 1,
    tue: 2,
    wed: 3,
    thu: 4,
    fri: 5,
    sat: 6,
  };

  let allowedDays = [1, 2, 3, 4, 5]; // Default Mon-Fri
  let startMinutes = 9 * 60;
  let endMinutes = 18 * 60;

  const trimmed = (scheduleValue || "").trim();
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as {
        days?: number[];
        start?: string;
        end?: string;
      };
      if (Array.isArray(parsed.days) && parsed.days.length > 0) {
        allowedDays = parsed.days.filter((d) => Number.isInteger(d) && d >= 0 && d <= 6);
      }
      if (typeof parsed.start === "string") {
        const [h, m] = parsed.start.split(":").map(Number);
        if (Number.isFinite(h) && Number.isFinite(m)) startMinutes = h * 60 + m;
      }
      if (typeof parsed.end === "string") {
        const [h, m] = parsed.end.split(":").map(Number);
        if (Number.isFinite(h) && Number.isFinite(m)) endMinutes = h * 60 + m;
      }
    } catch {
      // Fall back to default business hours
    }
  } else if (trimmed) {
    const timeMatch = trimmed.match(/(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})/);
    if (timeMatch) {
      startMinutes = Number(timeMatch[1]) * 60 + Number(timeMatch[2]);
      endMinutes = Number(timeMatch[3]) * 60 + Number(timeMatch[4]);
    }
    const dayRangeMatch = trimmed.toLowerCase().match(/(sun|mon|tue|wed|thu|fri|sat)\s*-\s*(sun|mon|tue|wed|thu|fri|sat)/);
    if (dayRangeMatch) {
      const startDay = dayNames[dayRangeMatch[1]];
      const endDay = dayNames[dayRangeMatch[2]];
      allowedDays = [];
      let d = startDay;
      for (let i = 0; i < 7; i++) {
        allowedDays.push(d);
        if (d === endDay) break;
        d = (d + 1) % 7;
      }
    }
  }

  // Extract local weekday, hour, minute in the configured IANA timezone
  let weekday = now.getUTCDay();
  let hour = now.getUTCHours();
  let minute = now.getUTCMinutes();

  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone || "UTC",
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).formatToParts(now);

    const wdStr = parts.find((p) => p.type === "weekday")?.value?.toLowerCase().slice(0, 3);
    const hrStr = parts.find((p) => p.type === "hour")?.value;
    const minStr = parts.find((p) => p.type === "minute")?.value;

    if (wdStr && wdStr in dayNames) weekday = dayNames[wdStr];
    if (hrStr !== undefined && Number.isFinite(Number(hrStr))) hour = Number(hrStr) % 24;
    if (minStr !== undefined && Number.isFinite(Number(minStr))) minute = Number(minStr);
  } catch {
    // Fallback to UTC if invalid timezone string
  }

  if (!allowedDays.includes(weekday)) return false;
  const currentMinutes = hour * 60 + minute;
  return currentMinutes >= startMinutes && currentMinutes < endMinutes;
}

/**
 * Validates a visual workflow graph for structural integrity, single trigger,
 * cycle/loop prevention, reachability, and node configuration completeness.
 */
export function validateWorkflowGraph(
  graph: WorkflowGraph | null | undefined,
  options: { requireConnectedAction?: boolean } = {}
): GraphValidationResult {
  const errors: string[] = [];

  if (!graph || !Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) {
    return { valid: false, errors: ["Workflow graph must contain nodes and edges arrays."], triggerNodeId: null };
  }

  if (graph.nodes.length === 0) {
    return { valid: false, errors: ["Workflow graph must contain at least a Trigger node."], triggerNodeId: null };
  }

  if (graph.nodes.length > MAX_WORKFLOW_NODES) {
    errors.push(`Workflow exceeds maximum allowed ${MAX_WORKFLOW_NODES} nodes.`);
  }

  const nodeMap = new Map<string, WorkflowGraphNode>();
  const triggers: WorkflowGraphNode[] = [];

  for (const node of graph.nodes) {
    if (!node || typeof node.id !== "string" || !node.id.trim()) {
      errors.push("Every node must have a valid ID.");
      continue;
    }
    if (nodeMap.has(node.id)) {
      errors.push(`Duplicate node ID "${node.id}".`);
      continue;
    }
    nodeMap.set(node.id, node);
    if (node.type === "trigger") {
      triggers.push(node);
    }
  }

  if (triggers.length === 0) {
    errors.push("Workflow must include exactly one Trigger node.");
  } else if (triggers.length > 1) {
    errors.push("Workflow can only have one Trigger node.");
  }

  const triggerNode = triggers[0] || null;
  if (triggerNode) {
    const tType = triggerNode.data?.triggerType;
    if (!tType || !VALID_AUTOMATION_TRIGGER_TYPES.has(tType)) {
      errors.push("Trigger node must specify a valid trigger type.");
    }
    if (tType === "keyword") {
      const kws = triggerNode.data?.triggerConfig?.keywords || [];
      if (!Array.isArray(kws) || kws.filter((k) => String(k).trim()).length === 0) {
        errors.push("Keyword Trigger node requires at least one keyword.");
      }
    }
  }

  // Validate action and condition node configs
  for (const node of graph.nodes) {
    if (node.type === "action") {
      const action = node.data?.action;
      if (!action || typeof action !== "object") {
        errors.push(`Action node "${node.data?.label || node.id}" is missing action configuration.`);
        continue;
      }
      if (!ALLOWLISTED_AUTOMATION_ACTION_TYPES.has(String((action as { type?: unknown }).type))) {
        errors.push(
          `Action node "${node.data?.label || node.id}" uses an unsupported action type "${String((action as { type?: unknown }).type)}".`
        );
        continue;
      }
      if (action.type === "send_whatsapp_text" && !action.message?.trim()) {
        errors.push(`Action node "${node.data?.label || node.id}" requires reply message text.`);
      }
      if (action.type === "send_whatsapp_template" && !action.templateName?.trim()) {
        errors.push(`Template action node "${node.data?.label || node.id}" requires an approved template name.`);
      }
      if (
        (action.type === "send_image" || action.type === "send_audio" || action.type === "send_document") &&
        !action.mediaAssetId?.trim()
      ) {
        errors.push(`Media action node "${node.data?.label || node.id}" requires a selected Media Library asset.`);
      }
      if ((action.type === "add_contact_tag" || action.type === "remove_contact_tag") && !action.tag?.trim()) {
        errors.push(`Tag action node "${node.data?.label || node.id}" requires a tag name.`);
      }
      if (action.type === "update_contact_field" && !action.value?.trim()) {
        errors.push(`Update contact node "${node.data?.label || node.id}" requires a field value.`);
      }
      if (action.type === "update_lead_status" && !action.leadStatus?.trim()) {
        errors.push(`Lead Status node "${node.data?.label || node.id}" requires a target lead status.`);
      }
      if (action.type === "create_reminder" && !action.title?.trim()) {
        errors.push(`Create Reminder node "${node.data?.label || node.id}" requires a reminder title.`);
      }
      if (action.type === "add_internal_note" && !action.content?.trim()) {
        errors.push(`Internal Note node "${node.data?.label || node.id}" requires note content.`);
      }
      if (action.type === "notify_assigned_agent" && !action.message?.trim()) {
        errors.push(`Notify Agent node "${node.data?.label || node.id}" requires a notification message.`);
      }
      if (action.type === "delay") {
        const secs = Number(action.seconds);
        if (!Number.isFinite(secs) || secs < 1 || secs > 30) {
          errors.push(`Delay node "${node.data?.label || node.id}" must be between 1 and 30 seconds.`);
        }
      }
      if (action.type === "ai_classify") {
        const cats = Array.isArray(action.categories)
          ? action.categories.map((c) => String(c).trim()).filter(Boolean)
          : [];
        if (cats.length < 2) {
          errors.push(`AI Classification node "${node.data?.label || node.id}" requires at least 2 categories.`);
        }
      }
      if (action.type === "ai_generate_reply" && !action.instructions?.trim()) {
        errors.push(`AI Response node "${node.data?.label || node.id}" requires response instructions.`);
      }
      if (action.type === "ai_qualify_lead" && !action.criteria?.trim()) {
        errors.push(`AI Lead Qualification node "${node.data?.label || node.id}" requires qualification criteria.`);
      }
    }
  }

  // Build adjacency list and verify edges point to existing nodes
  const adjacency = new Map<string, WorkflowGraphEdge[]>();
  for (const edge of graph.edges) {
    if (!nodeMap.has(edge.source) || !nodeMap.has(edge.target)) {
      errors.push(`Edge "${edge.id}" references a missing source or target node.`);
      continue;
    }
    if (edge.source === edge.target) {
      errors.push(`Self-loop detected on node "${edge.source}". Cycles are not allowed.`);
      continue;
    }
    const list = adjacency.get(edge.source) || [];
    list.push(edge);
    adjacency.set(edge.source, list);
  }

  // 3-color DFS cycle detection (0 = unvisited, 1 = visiting, 2 = visited)
  const color = new Map<string, number>();
  let cycleFound = false;

  const dfs = (nodeId: string) => {
    color.set(nodeId, 1);
    const outgoing = adjacency.get(nodeId) || [];
    for (const e of outgoing) {
      const state = color.get(e.target) ?? 0;
      if (state === 1) {
        cycleFound = true;
        return;
      }
      if (state === 0) {
        dfs(e.target);
        if (cycleFound) return;
      }
    }
    color.set(nodeId, 2);
  };

  for (const node of graph.nodes) {
    if ((color.get(node.id) ?? 0) === 0) {
      dfs(node.id);
      if (cycleFound) break;
    }
  }

  if (cycleFound) {
    errors.push("Cycle detected in workflow connections. Remove circular edges to prevent infinite loops.");
  }

  // Reachability check from trigger node
  if (triggerNode) {
    const reachable = new Set<string>();
    const queue = [triggerNode.id];
    reachable.add(triggerNode.id);
    while (queue.length > 0) {
      const curr = queue.shift()!;
      for (const edge of adjacency.get(curr) || []) {
        if (!reachable.has(edge.target)) {
          reachable.add(edge.target);
          queue.push(edge.target);
        }
      }
    }

    const reachableActions = graph.nodes.filter(
      (n) => reachable.has(n.id) && n.type === "action"
    );

    if (options.requireConnectedAction && reachableActions.length === 0) {
      errors.push("Connect at least one Action node to the Trigger before activating this workflow.");
    }

    if (options.requireConnectedAction) {
      const disconnected = graph.nodes.filter((n) => !reachable.has(n.id));
      if (disconnected.length > 0) {
        errors.push(
          `${disconnected.length} disconnected node${disconnected.length === 1 ? " is" : "s are"} not reachable from the Trigger.`
        );
      }
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    triggerNodeId: triggerNode?.id || null,
  };
}

/**
 * Synthesizes a clean visual React Flow graph for legacy linear automations that
 * do not yet have a saved `workflowGraph` JSON column.
 */
export function buildGraphFromLinearAutomation(input: {
  triggerType: AutomationTriggerType;
  triggerConfig: AutomationTriggerConfig;
  conditions: AutomationConditionGroup;
  actions: AutomationAction[];
  elseActions?: AutomationAction[];
}): WorkflowGraph {
  const nodes: WorkflowGraphNode[] = [];
  const edges: WorkflowGraphEdge[] = [];

  const triggerId = "trigger-1";
  nodes.push({
    id: triggerId,
    type: "trigger",
    position: { x: 260, y: 40 },
    data: {
      label: triggerLabel(input.triggerType),
      triggerType: input.triggerType,
      triggerConfig: input.triggerConfig || {},
    },
  });

  let prevId = triggerId;
  let nextY = 190;
  let hasCondition = false;

  if (input.conditions?.rules && input.conditions.rules.length > 0) {
    hasCondition = true;
    const condId = "condition-1";
    nodes.push({
      id: condId,
      type: "condition",
      position: { x: 260, y: nextY },
      data: {
        label: "If / Else Condition",
        conditionGroup: input.conditions,
      },
    });
    edges.push({ id: `e-${prevId}-${condId}`, source: prevId, target: condId });
    prevId = condId;
    nextY += 170;
  }

  let thenPrev = prevId;
  input.actions.forEach((action, idx) => {
    const id = `action-then-${idx + 1}`;
    nodes.push({
      id,
      type: action.type === "end_workflow" ? "end" : "action",
      position: { x: hasCondition ? 110 : 260, y: nextY + idx * 145 },
      data: {
        label: actionLabel(action.type),
        action,
      },
    });
    edges.push({
      id: `e-${thenPrev}-${id}`,
      source: thenPrev,
      target: id,
      sourceHandle: idx === 0 && hasCondition ? "true" : undefined,
      label: idx === 0 && hasCondition ? "TRUE" : undefined,
    });
    thenPrev = id;
  });

  if (hasCondition && input.elseActions && input.elseActions.length > 0) {
    let elsePrev = prevId;
    input.elseActions.forEach((action, idx) => {
      const id = `action-else-${idx + 1}`;
      nodes.push({
        id,
        type: action.type === "end_workflow" ? "end" : "action",
        position: { x: 450, y: nextY + idx * 145 },
        data: {
          label: actionLabel(action.type),
          action,
        },
      });
      edges.push({
        id: `e-${elsePrev}-${id}`,
        source: elsePrev,
        target: id,
        sourceHandle: idx === 0 ? "false" : undefined,
        label: idx === 0 ? "FALSE" : undefined,
      });
      elsePrev = id;
    });
  }

  return { nodes, edges };
}

export function triggerLabel(triggerType: AutomationTriggerType): string {
  switch (triggerType) {
    case "incoming_message":
      return "Incoming Message";
    case "keyword":
      return "Keyword Match";
    case "new_contact":
    case "contact_created":
      return "Contact Created";
    case "conversation_assigned":
      return "Conversation Assigned";
    case "tag_added":
      return "Tag Added";
    case "lead_status_changed":
      return "Lead Status Changed";
    case "reminder_due":
      return "Reminder Due";
    case "follow_up_overdue":
      return "Follow-up Overdue";
    case "contact_inactive":
      return "Contact Inactive";
  }
}

export function actionLabel(actionType: AutomationAction["type"]): string {
  switch (actionType) {
    case "send_whatsapp_text":
      return "Send WhatsApp Text";
    case "send_whatsapp_template":
      return "Send Template";
    case "send_image":
      return "Send Image";
    case "send_audio":
      return "Send Audio";
    case "send_document":
      return "Send Document";
    case "assign_conversation":
      return "Assign Agent";
    case "assign_team_member":
      return "Assign Team Member";
    case "add_contact_tag":
      return "Add Contact Tag";
    case "remove_contact_tag":
      return "Remove Contact Tag";
    case "update_contact_field":
      return "Update Contact";
    case "update_lead_status":
      return "Update Lead Status";
    case "create_reminder":
      return "Create Reminder";
    case "add_internal_note":
      return "Add Internal Note";
    case "notify_assigned_agent":
      return "Notify Assigned Agent";
    case "delay":
      return "Delay / Wait";
    case "end_workflow":
      return "End Workflow";
    case "ai_classify":
      return "AI Classify Message";
    case "ai_generate_reply":
      return "AI Generate Reply";
    case "ai_detect_intent":
      return "AI Detect Intent";
    case "ai_detect_sentiment":
      return "AI Detect Sentiment";
    case "ai_qualify_lead":
      return "AI Qualify Lead";
    case "ai_handoff_decision":
      return "AI Human Handoff";
  }
}
