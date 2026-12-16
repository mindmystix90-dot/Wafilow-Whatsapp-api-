"use client";

import React, { useCallback, useMemo, useRef, useState } from "react";
import {
  ReactFlow,
  Background,
  Controls,
  MiniMap,
  Handle,
  Position,
  addEdge,
  useNodesState,
  useEdgesState,
  Connection,
  Edge,
  Node,
  NodeProps,
  ReactFlowInstance,
  MarkerType,
  BackgroundVariant,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import {
  Zap,
  GitBranch,
  MessageSquare,
  FileText,
  Image as ImageIcon,
  Music,
  UserCheck,
  Tag,
  UserCog,
  OctagonX,
  Plus,
  Trash2,
  Save,
  AlertTriangle,
  CheckCircle2,
  Play,
  Pause,
  Clock,
  X,
  Sparkles,
  CalendarClock,
  StickyNote,
  Bell,
} from "lucide-react";
import {
  AutomationAction,
  AutomationConditionGroup,
  AutomationConditionRule,
  AutomationStatus,
  AutomationTriggerConfig,
  AutomationTriggerType,
  ConditionOperator,
  WorkflowGraph,
  WorkflowGraphNode,
  WorkflowNodeKind,
  actionLabel,
  triggerLabel,
  validateWorkflowGraph,
} from "@/lib/automation-graph";

export interface BuilderTeamMember {
  id: string;
  name: string | null;
  email: string | null;
  role: string;
}

export interface BuilderMediaAsset {
  id: string;
  fileName: string;
  mediaType: "image" | "audio" | "video" | "document";
  mimeType: string;
  folder: string;
  fileSize: number;
}

export interface BuilderSavePayload {
  name: string;
  description: string;
  status: AutomationStatus;
  triggerType: AutomationTriggerType;
  triggerConfig: AutomationTriggerConfig;
  conditions: AutomationConditionGroup;
  actions: AutomationAction[];
  elseActions: AutomationAction[];
  workflowGraph: WorkflowGraph;
  timezone: string;
  maxRetries: number;
}

interface AutomationCanvasBuilderProps {
  initialName: string;
  initialDescription: string;
  initialStatus: AutomationStatus;
  initialTimezone: string;
  initialMaxRetries: number;
  initialGraph: WorkflowGraph;
  version?: number;
  teamMembers: BuilderTeamMember[];
  mediaAssets: BuilderMediaAsset[];
  saving: boolean;
  onSave: (payload: BuilderSavePayload) => Promise<void>;
  onCancel: () => void;
}

type FlowNodeData = WorkflowGraphNode["data"] & {
  [key: string]: unknown;
};

// Custom Visual Nodes
function TriggerNode({ data, selected }: NodeProps<Node<FlowNodeData>>) {
  const tType = (data.triggerType || "incoming_message") as AutomationTriggerType;
  const keywords = data.triggerConfig?.keywords || [];
  return (
    <div
      className={`min-w-[230px] max-w-[270px] rounded-xl bg-white border-2 shadow-sm transition-all ${
        selected ? "border-emerald-600 ring-4 ring-emerald-500/15" : "border-emerald-200 hover:border-emerald-400"
      }`}
    >
      <div className="px-3.5 py-2 bg-emerald-50 border-b border-emerald-100 rounded-t-[10px] flex items-center gap-2">
        <Zap className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
        <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-700">Trigger</span>
      </div>
      <div className="p-3.5">
        <p className="text-sm font-semibold text-slate-900">{data.label || triggerLabel(tType)}</p>
        {tType === "keyword" && keywords.length > 0 && (
          <p className="text-xs text-slate-500 mt-1 truncate">
            Keywords: {keywords.join(", ")}
          </p>
        )}
        {tType === "incoming_message" && (
          <p className="text-xs text-slate-500 mt-1">Runs when a customer sends a WhatsApp message</p>
        )}
        {tType === "new_contact" && (
          <p className="text-xs text-slate-500 mt-1">Runs when a new contact is added or messages first</p>
        )}
        {tType === "contact_created" && (
          <p className="text-xs text-slate-500 mt-1">Runs when a CRM contact is created</p>
        )}
        {tType === "conversation_assigned" && (
          <p className="text-xs text-slate-500 mt-1">Runs when an inbox conversation is assigned</p>
        )}
        {tType === "tag_added" && (
          <p className="text-xs text-slate-500 mt-1 truncate">
            {data.triggerConfig?.tag ? `When tag "${data.triggerConfig.tag}" is added` : "Runs when a contact tag is added"}
          </p>
        )}
        {tType === "lead_status_changed" && (
          <p className="text-xs text-slate-500 mt-1 truncate">
            {data.triggerConfig?.targetLeadStatus
              ? `Lead status → ${data.triggerConfig.targetLeadStatus}`
              : "Runs when lead status changes"}
          </p>
        )}
        {tType === "reminder_due" && (
          <p className="text-xs text-slate-500 mt-1">Runs when a scheduled reminder becomes due</p>
        )}
        {tType === "follow_up_overdue" && (
          <p className="text-xs text-slate-500 mt-1">Runs when a customer follow-up becomes overdue</p>
        )}
        {tType === "contact_inactive" && (
          <p className="text-xs text-slate-500 mt-1">
            Inactive for {data.triggerConfig?.inactivityDays || 7}+ days
          </p>
        )}
      </div>
      <Handle
        type="source"
        position={Position.Bottom}
        className="!w-3 !h-3 !bg-emerald-600 !border-2 !border-white"
      />
    </div>
  );
}

function ConditionNode({ data, selected }: NodeProps<Node<FlowNodeData>>) {
  const group = data.conditionGroup || { combinator: "all", rules: [] };
  const rulesCount = group.rules?.length || 0;
  return (
    <div
      className={`min-w-[240px] max-w-[280px] rounded-xl bg-white border-2 shadow-sm transition-all ${
        selected ? "border-amber-500 ring-4 ring-amber-500/15" : "border-amber-200 hover:border-amber-400"
      }`}
    >
      <Handle
        type="target"
        position={Position.Top}
        className="!w-3 !h-3 !bg-slate-500 !border-2 !border-white"
      />
      <div className="px-3.5 py-2 bg-amber-50 border-b border-amber-100 rounded-t-[10px] flex items-center justify-between">
        <div className="flex items-center gap-2">
          <GitBranch className="w-3.5 h-3.5 text-amber-600 shrink-0" />
          <span className="text-[11px] font-bold uppercase tracking-wider text-amber-700">Condition</span>
        </div>
        <span className="text-[10px] font-semibold uppercase text-amber-700">
          {group.combinator === "any" ? "ANY (OR)" : "ALL (AND)"}
        </span>
      </div>
      <div className="p-3.5 pb-5">
        <p className="text-sm font-semibold text-slate-900">{data.label || "If / Else Branch"}</p>
        <p className="text-xs text-slate-500 mt-1">
          {rulesCount === 0
            ? "Click to configure condition rules"
            : `${rulesCount} rule${rulesCount === 1 ? "" : "s"} configured`}
        </p>
      </div>
      <div className="flex items-center justify-between px-4 pb-2 text-[10px] font-bold uppercase tracking-wide">
        <span className="text-emerald-700">True</span>
        <span className="text-rose-600">False</span>
      </div>
      <Handle
        type="source"
        id="true"
        position={Position.Bottom}
        style={{ left: "26%" }}
        className="!w-3 !h-3 !bg-emerald-600 !border-2 !border-white"
      />
      <Handle
        type="source"
        id="false"
        position={Position.Bottom}
        style={{ left: "74%" }}
        className="!w-3 !h-3 !bg-rose-500 !border-2 !border-white"
      />
    </div>
  );
}

function ActionNode({ data, selected }: NodeProps<Node<FlowNodeData>>) {
  const action = data.action;
  const type = action?.type || "send_whatsapp_text";
  const isAIAction = type.startsWith("ai_");
  let summary = "Click to configure";
  if (action?.type === "send_whatsapp_text") summary = action.message || "Enter reply text...";
  else if (action?.type === "send_whatsapp_template") summary = action.templateName || "Select template name...";
  else if (action?.type === "send_image") summary = action.caption || (action.mediaAssetId ? "Image selected" : "Pick image from Media Library");
  else if (action?.type === "send_audio") summary = action.mediaAssetId ? "Audio selected" : "Pick audio from Media Library";
  else if (action?.type === "send_document") summary = action.filename || (action.mediaAssetId ? "Document selected" : "Pick document from Media Library");
  else if (action?.type === "add_contact_tag") summary = action.tag ? `+ Tag: ${action.tag}` : "Set tag...";
  else if (action?.type === "remove_contact_tag") summary = action.tag ? `- Tag: ${action.tag}` : "Set tag...";
  else if (action?.type === "assign_conversation") summary = action.assignedUserId ? "Assign conversation to agent" : "Unassign conversation";
  else if (action?.type === "assign_team_member") summary = action.assignedUserId ? "Assign contact & chat to member" : "Unassign team member";
  else if (action?.type === "update_contact_field") summary = `${action.field}: ${action.value || "..."}`;
  else if (action?.type === "update_lead_status") summary = `Lead stage → ${action.leadStatus || "interested"}`;
  else if (action?.type === "create_reminder") summary = action.title || "Schedule follow-up reminder...";
  else if (action?.type === "add_internal_note") summary = action.content || "Add internal CRM note...";
  else if (action?.type === "notify_assigned_agent") summary = action.title || action.message || "Alert assigned agent...";
  else if (action?.type === "delay") summary = `Wait ${action.seconds || 1} second${(action.seconds || 1) === 1 ? "" : "s"}`;
  else if (action?.type === "ai_classify") summary = `Categories: ${(action.categories || []).join(", ") || "Configure..."}`;
  else if (action?.type === "ai_generate_reply") summary = action.instructions || "Enter AI reply instructions...";
  else if (action?.type === "ai_detect_intent") summary = `Intents: ${(action.intents || []).join(", ") || "Auto"}`;
  else if (action?.type === "ai_detect_sentiment") summary = "Detect positive, neutral, negative, or urgent";
  else if (action?.type === "ai_qualify_lead") summary = action.criteria || "Define lead criteria...";
  else if (action?.type === "ai_handoff_decision") summary = action.criteria || "Decide when to escalate to human agent";

  return (
    <div
      className={`min-w-[230px] max-w-[270px] rounded-xl bg-white border-2 shadow-sm transition-all ${
        isAIAction
          ? selected
            ? "border-violet-600 ring-4 ring-violet-500/15"
            : "border-violet-200 hover:border-violet-400"
          : selected
          ? "border-blue-600 ring-4 ring-blue-500/15"
          : "border-slate-200 hover:border-blue-400"
      }`}
    >
      <Handle
        type="target"
        position={Position.Top}
        className="!w-3 !h-3 !bg-slate-500 !border-2 !border-white"
      />
      <div
        className={`px-3.5 py-2 border-b rounded-t-[10px] flex items-center gap-2 ${
          isAIAction
            ? "bg-violet-50 border-violet-100"
            : "bg-blue-50 border-blue-100"
        }`}
      >
        {isAIAction ? (
          <Sparkles className="w-3.5 h-3.5 text-violet-600 shrink-0" />
        ) : (
          <MessageSquare className="w-3.5 h-3.5 text-blue-600 shrink-0" />
        )}
        <span
          className={`text-[11px] font-bold uppercase tracking-wider ${
            isAIAction ? "text-violet-700" : "text-blue-700"
          }`}
        >
          {isAIAction ? "AI Action" : "Action"}
        </span>
      </div>
      <div className="p-3.5">
        <p className="text-sm font-semibold text-slate-900">{data.label || actionLabel(type)}</p>
        <p className="text-xs text-slate-500 mt-1 line-clamp-2">{summary}</p>
      </div>
      <Handle
        type="source"
        position={Position.Bottom}
        className={`!w-3 !h-3 !border-2 !border-white ${isAIAction ? "!bg-violet-600" : "!bg-blue-600"}`}
      />
    </div>
  );
}

function EndNode({ data, selected }: NodeProps<Node<FlowNodeData>>) {
  return (
    <div
      className={`min-w-[180px] rounded-xl bg-white border-2 shadow-sm transition-all ${
        selected ? "border-slate-800 ring-4 ring-slate-500/15" : "border-slate-200 hover:border-slate-400"
      }`}
    >
      <Handle
        type="target"
        position={Position.Top}
        className="!w-3 !h-3 !bg-slate-500 !border-2 !border-white"
      />
      <div className="px-3.5 py-2.5 flex items-center gap-2 text-slate-700">
        <OctagonX className="w-4 h-4 text-slate-500 shrink-0" />
        <div>
          <p className="text-xs font-bold uppercase tracking-wider">{data.label || "End Workflow"}</p>
          {data.note && <p className="text-[11px] text-slate-500 mt-0.5">{data.note}</p>}
        </div>
      </div>
    </div>
  );
}

const NODE_TYPES = {
  trigger: TriggerNode,
  condition: ConditionNode,
  action: ActionNode,
  end: EndNode,
};

interface PaletteItem {
  kind: WorkflowNodeKind;
  label: string;
  description: string;
  icon: React.ComponentType<{ className?: string }>;
  defaultData: () => FlowNodeData;
}

const PALETTE_GROUPS: Array<{ title: string; items: PaletteItem[] }> = [
  {
    title: "Conditions",
    items: [
      {
        kind: "condition",
        label: "If / Else Condition",
        description: "Branch on keyword, contact, or tag",
        icon: GitBranch,
        defaultData: () => ({
          label: "If / Else Condition",
          conditionGroup: {
            combinator: "all",
            rules: [{ field: "message.content", operator: "contains", value: "" }],
          },
        }),
      },
      {
        kind: "condition",
        label: "Business Hours",
        description: "Check active working schedule",
        icon: Clock,
        defaultData: () => ({
          label: "Business Hours Check",
          conditionGroup: {
            combinator: "all",
            rules: [{ field: "time.business_hours", operator: "in_business_hours", value: "Mon-Fri 09:00-18:00" }],
          },
        }),
      },
    ],
  },
  {
    title: "WhatsApp Actions",
    items: [
      {
        kind: "action",
        label: "Send WhatsApp Text",
        description: "Reply with text & variables",
        icon: MessageSquare,
        defaultData: () => ({
          label: "Send WhatsApp Text",
          action: { type: "send_whatsapp_text", message: "Hi {{contact.name}}, thanks for messaging us!" },
        }),
      },
      {
        kind: "action",
        label: "Send Template",
        description: "Approved WhatsApp template",
        icon: FileText,
        defaultData: () => ({
          label: "Send Template",
          action: { type: "send_whatsapp_template", templateName: "hello_world", languageCode: "en_US" },
        }),
      },
      {
        kind: "action",
        label: "Send Image",
        description: "Send image from Media Library",
        icon: ImageIcon,
        defaultData: () => ({
          label: "Send Image",
          action: { type: "send_image", mediaAssetId: "", caption: "" },
        }),
      },
      {
        kind: "action",
        label: "Send Audio",
        description: "Send audio clip from Media Library",
        icon: Music,
        defaultData: () => ({
          label: "Send Audio",
          action: { type: "send_audio", mediaAssetId: "" },
        }),
      },
      {
        kind: "action",
        label: "Send Document",
        description: "Send PDF or doc from Media Library",
        icon: FileText,
        defaultData: () => ({
          label: "Send Document",
          action: { type: "send_document", mediaAssetId: "", caption: "", filename: "" },
        }),
      },
    ],
  },
  {
    title: "CRM & Flow Control",
    items: [
      {
        kind: "action",
        label: "Assign Agent",
        description: "Route chat to a team member",
        icon: UserCheck,
        defaultData: () => ({
          label: "Assign Agent",
          action: { type: "assign_conversation", assignedUserId: null },
        }),
      },
      {
        kind: "action",
        label: "Assign Team Member",
        description: "Set CRM owner & conversation assignee",
        icon: UserCheck,
        defaultData: () => ({
          label: "Assign Team Member",
          action: { type: "assign_team_member", assignedUserId: null },
        }),
      },
      {
        kind: "action",
        label: "Update Lead Status",
        description: "Move contact along pipeline stage",
        icon: UserCog,
        defaultData: () => ({
          label: "Update Lead Status",
          action: { type: "update_lead_status", leadStatus: "follow_up" },
        }),
      },
      {
        kind: "action",
        label: "Create Reminder",
        description: "Schedule team follow-up reminder",
        icon: CalendarClock,
        defaultData: () => ({
          label: "Create Reminder",
          action: {
            type: "create_reminder",
            title: "Follow up with {{contact.name}}",
            reminderType: "follow_up_lead",
            delayHours: 24,
            deliveryMethod: "in_app",
          },
        }),
      },
      {
        kind: "action",
        label: "Add Internal Note",
        description: "Log private note on contact CRM profile",
        icon: StickyNote,
        defaultData: () => ({
          label: "Add Internal Note",
          action: {
            type: "add_internal_note",
            content: "Automated follow-up note for {{contact.name}}.",
          },
        }),
      },
      {
        kind: "action",
        label: "Notify Assigned Agent",
        description: "Send in-app alert to contact owner",
        icon: Bell,
        defaultData: () => ({
          label: "Notify Assigned Agent",
          action: {
            type: "notify_assigned_agent",
            title: "Contact follow-up alert",
            message: "{{contact.name}} requires attention.",
          },
        }),
      },
      {
        kind: "action",
        label: "Add Contact Tag",
        description: "Label contact for segmentation",
        icon: Tag,
        defaultData: () => ({
          label: "Add Contact Tag",
          action: { type: "add_contact_tag", tag: "VIP" },
        }),
      },
      {
        kind: "action",
        label: "Remove Tag",
        description: "Remove a contact label",
        icon: Tag,
        defaultData: () => ({
          label: "Remove Contact Tag",
          action: { type: "remove_contact_tag", tag: "" },
        }),
      },
      {
        kind: "action",
        label: "Update Contact",
        description: "Update name, status, or company",
        icon: UserCog,
        defaultData: () => ({
          label: "Update Contact",
          action: { type: "update_contact_field", field: "status", value: "active" },
        }),
      },
      {
        kind: "action",
        label: "Delay / Wait",
        description: "Pause 1–30 seconds before next step",
        icon: Clock,
        defaultData: () => ({
          label: "Delay / Wait",
          action: { type: "delay", seconds: 3 },
        }),
      },
      {
        kind: "end",
        label: "End Workflow",
        description: "Terminate current branch",
        icon: OctagonX,
        defaultData: () => ({
          label: "End Workflow",
          note: "Stop branch",
        }),
      },
    ],
  },
  {
    title: "AI Actions",
    items: [
      {
        kind: "action",
        label: "AI Classify Message",
        description: "Classify message & auto-tag contact",
        icon: Sparkles,
        defaultData: () => ({
          label: "AI Classify Message",
          action: {
            type: "ai_classify",
            categories: ["Sales", "Support", "Billing"],
            tagPrefix: "category",
            instructions: "",
          },
        }),
      },
      {
        kind: "action",
        label: "AI Generate Reply",
        description: "Draft & send KB-grounded AI reply",
        icon: Sparkles,
        defaultData: () => ({
          label: "AI Generate Reply",
          action: {
            type: "ai_generate_reply",
            instructions: "Answer the customer's question politely using our business knowledge base.",
            sendReply: true,
            fallbackMessage: "Thanks for reaching out! Our team will reply shortly.",
          },
        }),
      },
      {
        kind: "action",
        label: "AI Detect Intent",
        description: "Identify customer intent & tag",
        icon: Sparkles,
        defaultData: () => ({
          label: "AI Detect Intent",
          action: {
            type: "ai_detect_intent",
            intents: ["sales", "support", "billing", "complaint", "general"],
            applyTag: true,
          },
        }),
      },
      {
        kind: "action",
        label: "AI Detect Sentiment",
        description: "Detect positive, negative, or urgent tone",
        icon: Sparkles,
        defaultData: () => ({
          label: "AI Detect Sentiment",
          action: { type: "ai_detect_sentiment", applyTag: true },
        }),
      },
      {
        kind: "action",
        label: "AI Qualify Lead",
        description: "Score lead as hot, warm, or cold",
        icon: Sparkles,
        defaultData: () => ({
          label: "AI Qualify Lead",
          action: {
            type: "ai_qualify_lead",
            criteria: "Hot if asking for pricing, bulk order, or immediate purchase; warm if exploring.",
            applyTag: true,
          },
        }),
      },
      {
        kind: "action",
        label: "AI Human Handoff",
        description: "Escalate complex chats to a human agent",
        icon: Sparkles,
        defaultData: () => ({
          label: "AI Human Handoff",
          action: {
            type: "ai_handoff_decision",
            criteria: "Escalate if customer is angry, requests a refund, or asks for a human.",
            handoffMessage: "I'm connecting you with a specialist on our team right away.",
          },
        }),
      },
    ],
  },
];

export default function AutomationCanvasBuilder({
  initialName,
  initialDescription,
  initialStatus,
  initialTimezone,
  initialMaxRetries,
  initialGraph,
  version,
  teamMembers,
  mediaAssets,
  saving,
  onSave,
  onCancel,
}: AutomationCanvasBuilderProps) {
  const [name, setName] = useState(initialName);
  const [description, setDescription] = useState(initialDescription);
  const [status, setStatus] = useState<AutomationStatus>(initialStatus);
  const [timezone, setTimezone] = useState(initialTimezone || "UTC");
  const [maxRetries, setMaxRetries] = useState(initialMaxRetries || 3);

  const [nodes, setNodes, onNodesChange] = useNodesState<Node<FlowNodeData>>(
    initialGraph.nodes.map((n) => ({
      id: n.id,
      type: n.type,
      position: n.position,
      data: n.data as FlowNodeData,
    }))
  );

  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>(
    initialGraph.edges.map((e) => ({
      id: e.id,
      source: e.source,
      target: e.target,
      sourceHandle: e.sourceHandle ?? undefined,
      targetHandle: e.targetHandle ?? undefined,
      label: e.label,
      animated: true,
      markerEnd: { type: MarkerType.ArrowClosed, width: 16, height: 16 },
      style: {
        strokeWidth: 2,
        stroke: e.sourceHandle === "false" ? "#e11d48" : e.sourceHandle === "true" ? "#059669" : "#64748b",
      },
    }))
  );

  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(
    initialGraph.nodes[0]?.id || null
  );
  const [saveError, setSaveError] = useState<string | null>(null);
  const reactFlowRef = useRef<ReactFlowInstance<Node<FlowNodeData>, Edge> | null>(null);
  const canvasWrapperRef = useRef<HTMLDivElement>(null);

  const selectedNode = useMemo(
    () => nodes.find((n) => n.id === selectedNodeId) || null,
    [nodes, selectedNodeId]
  );

  const currentGraph: WorkflowGraph = useMemo(
    () => ({
      nodes: nodes.map((n) => ({
        id: n.id,
        type: (n.type || "action") as WorkflowNodeKind,
        position: n.position,
        data: n.data,
      })),
      edges: edges.map((e) => ({
        id: e.id,
        source: e.source,
        target: e.target,
        sourceHandle: e.sourceHandle ?? null,
        targetHandle: e.targetHandle ?? null,
        label: typeof e.label === "string" ? e.label : undefined,
      })),
    }),
    [nodes, edges]
  );

  const validation = useMemo(
    () => validateWorkflowGraph(currentGraph, { requireConnectedAction: status === "active" }),
    [currentGraph, status]
  );

  const onConnect = useCallback(
    (connection: Connection) => {
      const label =
        connection.sourceHandle === "true"
          ? "TRUE"
          : connection.sourceHandle === "false"
          ? "FALSE"
          : undefined;
      const stroke =
        connection.sourceHandle === "false"
          ? "#e11d48"
          : connection.sourceHandle === "true"
          ? "#059669"
          : "#64748b";
      setEdges((eds) =>
        addEdge(
          {
            ...connection,
            label,
            animated: true,
            markerEnd: { type: MarkerType.ArrowClosed, width: 16, height: 16 },
            style: { strokeWidth: 2, stroke },
          },
          eds
        )
      );
    },
    [setEdges]
  );

  const addPaletteNode = useCallback(
    (item: PaletteItem, position?: { x: number; y: number }) => {
      const id = `${item.kind}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`;
      const fallbackPos = {
        x: 240 + (nodes.length % 3) * 80,
        y: 120 + nodes.length * 110,
      };
      const newNode: Node<FlowNodeData> = {
        id,
        type: item.kind,
        position: position || fallbackPos,
        data: item.defaultData(),
      };
      setNodes((nds) => [...nds, newNode]);
      setSelectedNodeId(id);
    },
    [nodes.length, setNodes]
  );

  const onDragStart = (event: React.DragEvent, paletteIdx: string) => {
    event.dataTransfer.setData("application/wafilow-node", paletteIdx);
    event.dataTransfer.effectAllowed = "move";
  };

  const onDragOver = useCallback((event: React.DragEvent) => {
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
  }, []);

  const onDrop = useCallback(
    (event: React.DragEvent) => {
      event.preventDefault();
      const key = event.dataTransfer.getData("application/wafilow-node");
      if (!key) return;
      const [gIdx, iIdx] = key.split(":").map(Number);
      const item = PALETTE_GROUPS[gIdx]?.items[iIdx];
      if (!item) return;

      const pos = reactFlowRef.current
        ? reactFlowRef.current.screenToFlowPosition({ x: event.clientX, y: event.clientY })
        : { x: 260, y: 200 };
      addPaletteNode(item, pos);
    },
    [addPaletteNode]
  );

  const updateSelectedNodeData = (updater: (prev: FlowNodeData) => FlowNodeData) => {
    if (!selectedNodeId) return;
    setNodes((nds) =>
      nds.map((n) => (n.id === selectedNodeId ? { ...n, data: updater(n.data) } : n))
    );
  };

  const deleteSelectedNode = () => {
    if (!selectedNode || selectedNode.type === "trigger") return;
    setNodes((nds) => nds.filter((n) => n.id !== selectedNode.id));
    setEdges((eds) => eds.filter((e) => e.source !== selectedNode.id && e.target !== selectedNode.id));
    setSelectedNodeId(null);
  };

  const handleSave = async (overrideStatus?: AutomationStatus) => {
    setSaveError(null);
    const targetStatus = overrideStatus || status;
    if (!name.trim()) {
      setSaveError("Workflow name is required.");
      return;
    }

    const check = validateWorkflowGraph(currentGraph, {
      requireConnectedAction: targetStatus === "active",
    });
    if (!check.valid) {
      setSaveError(check.errors.join(" "));
      return;
    }

    const triggerNode = currentGraph.nodes.find((n) => n.type === "trigger");
    const triggerType = (triggerNode?.data?.triggerType || "incoming_message") as AutomationTriggerType;
    const triggerConfig = triggerNode?.data?.triggerConfig || {};
    const firstCondition = currentGraph.nodes.find((n) => n.type === "condition");
    const conditions: AutomationConditionGroup = firstCondition?.data?.conditionGroup || {
      combinator: "all",
      rules: [],
    };
    const actions: AutomationAction[] = currentGraph.nodes
      .filter((n) => n.type === "action" && n.data?.action)
      .map((n) => n.data.action!);

    try {
      await onSave({
        name: name.trim(),
        description: description.trim(),
        status: targetStatus,
        triggerType,
        triggerConfig,
        conditions,
        actions,
        elseActions: [],
        workflowGraph: currentGraph,
        timezone,
        maxRetries,
      });
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : "Failed to save workflow.");
    }
  };

  const filteredMediaForAction = (actionType: string) => {
    if (actionType === "send_image") return mediaAssets.filter((m) => m.mediaType === "image");
    if (actionType === "send_audio") return mediaAssets.filter((m) => m.mediaType === "audio");
    if (actionType === "send_document") return mediaAssets.filter((m) => m.mediaType === "document");
    return mediaAssets;
  };

  return (
    <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden flex flex-col shadow-sm">
      {/* Top Builder Toolbar */}
      <div className="px-4 py-3 border-b border-slate-200 bg-slate-50/70 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 flex-1 min-w-[260px]">
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Workflow name (e.g. Support Auto-Router)"
            className="text-sm font-semibold text-slate-900 bg-white border border-slate-200 rounded-lg px-3 py-1.5 flex-1 max-w-xs focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500"
          />
          <input
            type="text"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Short description..."
            className="hidden md:block text-xs text-slate-700 bg-white border border-slate-200 rounded-lg px-3 py-1.5 flex-1 max-w-sm focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
          />
          {version !== undefined && (
            <span className="text-xs font-medium text-slate-500 tabular-nums">v{version}</span>
          )}
        </div>

        <div className="flex items-center gap-2">
          <select
            value={timezone}
            onChange={(e) => setTimezone(e.target.value)}
            title="Workflow timezone for business hours"
            className="text-xs text-slate-700 bg-white border border-slate-200 rounded-lg px-2.5 py-1.5"
          >
            <option value="UTC">UTC</option>
            <option value="Asia/Kolkata">Asia/Kolkata (IST)</option>
            <option value="America/New_York">America/New_York</option>
            <option value="Europe/London">Europe/London</option>
            <option value="Asia/Dubai">Asia/Dubai</option>
          </select>

          <button
            onClick={() => handleSave("paused")}
            disabled={saving}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-100 disabled:opacity-50"
          >
            <Save className="w-3.5 h-3.5" /> Save Draft
          </button>

          {status === "active" ? (
            <button
              onClick={() => {
                setStatus("paused");
                handleSave("paused");
              }}
              disabled={saving}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-amber-800 bg-amber-100 rounded-lg hover:bg-amber-200 disabled:opacity-50"
            >
              <Pause className="w-3.5 h-3.5" /> Pause
            </button>
          ) : (
            <button
              onClick={() => {
                setStatus("active");
                handleSave("active");
              }}
              disabled={saving}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-white bg-emerald-600 rounded-lg hover:bg-emerald-700 disabled:opacity-50 shadow-sm"
            >
              <Play className="w-3.5 h-3.5" /> Save & Activate
            </button>
          )}

          <button
            onClick={onCancel}
            className="p-1.5 text-slate-500 hover:text-slate-800 hover:bg-slate-200/70 rounded-lg"
            title="Close builder"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Validation Status Strip */}
      {(saveError || !validation.valid) ? (
        <div className="px-4 py-2 bg-amber-50 border-b border-amber-200 text-xs text-amber-900 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
          <span>{saveError || validation.errors[0]}</span>
        </div>
      ) : (
        <div className="px-4 py-1.5 bg-emerald-50/60 border-b border-emerald-100 text-xs text-emerald-800 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
            <span>Workflow structure valid · Drag nodes onto canvas and connect handles to build branching flows.</span>
          </div>
          <span className="text-[11px] text-emerald-700 tabular-nums">
            {nodes.length} nodes · {edges.length} connections
          </span>
        </div>
      )}

      {/* 3-Column Builder Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-12 min-h-[600px]">
        {/* Left Node Palette */}
        <div className="lg:col-span-3 xl:col-span-2 border-b lg:border-b-0 lg:border-r border-slate-200 bg-slate-50/50 p-3 overflow-y-auto max-h-[640px] space-y-4">
          {PALETTE_GROUPS.map((group, gIdx) => (
            <div key={group.title}>
              <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400 px-1 mb-2">
                {group.title}
              </p>
              <div className="space-y-1.5">
                {group.items.map((item, iIdx) => {
                  const Icon = item.icon;
                  return (
                    <div
                      key={item.label}
                      draggable
                      onDragStart={(e) => onDragStart(e, `${gIdx}:${iIdx}`)}
                      onClick={() => addPaletteNode(item)}
                      className="group p-2 rounded-xl bg-white border border-slate-200 hover:border-emerald-400 hover:shadow-xs cursor-grab active:cursor-grabbing transition-all flex items-start gap-2.5"
                    >
                      <div className="w-7 h-7 rounded-lg bg-slate-100 group-hover:bg-emerald-50 text-slate-600 group-hover:text-emerald-600 flex items-center justify-center shrink-0 mt-0.5">
                        <Icon className="w-3.5 h-3.5" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="text-xs font-semibold text-slate-800 truncate">{item.label}</p>
                        <p className="text-[10px] text-slate-500 leading-tight mt-0.5">{item.description}</p>
                      </div>
                      <Plus className="w-3.5 h-3.5 text-slate-300 group-hover:text-emerald-600 shrink-0 mt-1" />
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>

        {/* Center Visual Canvas */}
        <div ref={canvasWrapperRef} className="lg:col-span-6 xl:col-span-7 h-[580px] lg:h-[640px] bg-slate-50 relative">
          <ReactFlow
            nodes={nodes}
            edges={edges}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onConnect={onConnect}
            onInit={(instance) => {
              reactFlowRef.current = instance;
            }}
            onDrop={onDrop}
            onDragOver={onDragOver}
            onNodeClick={(_, node) => setSelectedNodeId(node.id)}
            onPaneClick={() => setSelectedNodeId(null)}
            nodeTypes={NODE_TYPES}
            fitView
            deleteKeyCode={["Backspace", "Delete"]}
          >
            <Background variant={BackgroundVariant.Dots} gap={18} size={1} color="#cbd5e1" />
            <Controls showInteractive={false} />
            <MiniMap
              nodeStrokeWidth={2}
              pannable
              zoomable
              className="!bg-white !border !border-slate-200 !rounded-lg"
            />
          </ReactFlow>
        </div>

        {/* Right Node Inspector */}
        <div className="lg:col-span-3 border-t lg:border-t-0 lg:border-l border-slate-200 bg-white p-4 overflow-y-auto max-h-[640px]">
          {!selectedNode ? (
            <div className="h-full flex flex-col items-center justify-center text-center text-slate-500 py-12">
              <Zap className="w-8 h-8 text-slate-300 mb-2" />
              <p className="text-sm font-semibold text-slate-700">Select a node to configure</p>
              <p className="text-xs text-slate-500 mt-1">
                Click any Trigger, Condition, or Action node on the canvas to edit its properties.
              </p>
              <div className="mt-6 w-full text-left border-t border-slate-100 pt-4 space-y-2">
                <label className="block text-xs font-semibold text-slate-700">Max Retries on Transient Errors</label>
                <input
                  type="number"
                  min={1}
                  max={5}
                  value={maxRetries}
                  onChange={(e) => setMaxRetries(Math.min(5, Math.max(1, Number(e.target.value) || 3)))}
                  className="w-full px-3 py-1.5 text-xs border border-slate-200 rounded-lg"
                />
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="flex items-center justify-between pb-3 border-b border-slate-100">
                <div>
                  <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                    {selectedNode.type} node
                  </span>
                  <h3 className="text-sm font-bold text-slate-900">Node Settings</h3>
                </div>
                {selectedNode.type !== "trigger" && (
                  <button
                    onClick={deleteSelectedNode}
                    className="p-1.5 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-lg"
                    title="Delete node"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                )}
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Display Label</label>
                <input
                  type="text"
                  value={selectedNode.data.label || ""}
                  onChange={(e) =>
                    updateSelectedNodeData((prev) => ({ ...prev, label: e.target.value }))
                  }
                  className="w-full px-3 py-1.5 text-xs border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
                />
              </div>

              {/* TRIGGER INSPECTOR */}
              {selectedNode.type === "trigger" && (
                <div className="space-y-3">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Trigger Event</label>
                    <select
                      value={selectedNode.data.triggerType || "incoming_message"}
                      onChange={(e) => {
                        const nextType = e.target.value as AutomationTriggerType;
                        updateSelectedNodeData((prev) => ({
                          ...prev,
                          label: triggerLabel(nextType),
                          triggerType: nextType,
                          triggerConfig:
                            nextType === "keyword"
                              ? { keywords: prev.triggerConfig?.keywords?.length ? prev.triggerConfig.keywords : ["pricing"], matchMode: "contains" }
                              : {},
                        }));
                      }}
                      className="w-full px-3 py-1.5 text-xs border border-slate-200 rounded-lg bg-white"
                    >
                      <option value="incoming_message">Incoming WhatsApp Message</option>
                      <option value="keyword">Keyword Match</option>
                      <option value="new_contact">New Contact / First Message</option>
                      <option value="contact_created">CRM Contact Created</option>
                      <option value="conversation_assigned">Conversation Assigned</option>
                      <option value="tag_added">Contact Tag Added</option>
                      <option value="lead_status_changed">Lead Status Changed</option>
                      <option value="reminder_due">Reminder Due</option>
                      <option value="follow_up_overdue">Follow-up Overdue</option>
                      <option value="contact_inactive">Contact Inactive</option>
                    </select>
                  </div>

                  {selectedNode.data.triggerType === "keyword" && (
                    <>
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">
                          Keywords (comma-separated)
                        </label>
                        <input
                          type="text"
                          value={(selectedNode.data.triggerConfig?.keywords || []).join(", ")}
                          onChange={(e) =>
                            updateSelectedNodeData((prev) => ({
                              ...prev,
                              triggerConfig: {
                                ...prev.triggerConfig,
                                keywords: e.target.value.split(",").map((k) => k.trim()).filter(Boolean),
                              },
                            }))
                          }
                          placeholder="price, demo, support"
                          className="w-full px-3 py-1.5 text-xs border border-slate-200 rounded-lg"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">Match Mode</label>
                        <select
                          value={selectedNode.data.triggerConfig?.matchMode || "contains"}
                          onChange={(e) =>
                            updateSelectedNodeData((prev) => ({
                              ...prev,
                              triggerConfig: {
                                ...prev.triggerConfig,
                                matchMode: e.target.value as "contains" | "exact" | "starts_with",
                              },
                            }))
                          }
                          className="w-full px-3 py-1.5 text-xs border border-slate-200 rounded-lg bg-white"
                        >
                          <option value="contains">Contains keyword</option>
                          <option value="exact">Exact match</option>
                          <option value="starts_with">Starts with</option>
                        </select>
                      </div>
                    </>
                  )}

                  {selectedNode.data.triggerType === "conversation_assigned" && (
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Filter by Agent (optional)
                      </label>
                      <select
                        value={selectedNode.data.triggerConfig?.assignedUserId || ""}
                        onChange={(e) =>
                          updateSelectedNodeData((prev) => ({
                            ...prev,
                            triggerConfig: {
                              ...prev.triggerConfig,
                              assignedUserId: e.target.value || null,
                            },
                          }))
                        }
                        className="w-full px-3 py-1.5 text-xs border border-slate-200 rounded-lg bg-white"
                      >
                        <option value="">Any team member</option>
                        {teamMembers.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.name || m.email}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  {selectedNode.data.triggerType === "tag_added" && (
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Match Specific Tag (optional)
                      </label>
                      <input
                        type="text"
                        value={selectedNode.data.triggerConfig?.tag || ""}
                        onChange={(e) =>
                          updateSelectedNodeData((prev) => ({
                            ...prev,
                            triggerConfig: {
                              ...prev.triggerConfig,
                              tag: e.target.value,
                            },
                          }))
                        }
                        placeholder="e.g. VIP (leave blank for any tag)"
                        className="w-full px-3 py-1.5 text-xs border border-slate-200 rounded-lg"
                      />
                    </div>
                  )}

                  {selectedNode.data.triggerType === "lead_status_changed" && (
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Target Lead Status (optional)
                      </label>
                      <select
                        value={selectedNode.data.triggerConfig?.targetLeadStatus || ""}
                        onChange={(e) =>
                          updateSelectedNodeData((prev) => ({
                            ...prev,
                            triggerConfig: {
                              ...prev.triggerConfig,
                              targetLeadStatus: e.target.value || undefined,
                            },
                          }))
                        }
                        className="w-full px-3 py-1.5 text-xs border border-slate-200 rounded-lg bg-white"
                      >
                        <option value="">Any lead status change</option>
                        <option value="new">New</option>
                        <option value="contacted">Contacted</option>
                        <option value="interested">Interested</option>
                        <option value="follow_up">Follow-up Needed</option>
                        <option value="converted">Converted</option>
                        <option value="lost">Lost</option>
                      </select>
                    </div>
                  )}

                  {(selectedNode.data.triggerType === "reminder_due" ||
                    selectedNode.data.triggerType === "follow_up_overdue") && (
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Reminder Type Filter (optional)
                      </label>
                      <select
                        value={selectedNode.data.triggerConfig?.reminderType || ""}
                        onChange={(e) =>
                          updateSelectedNodeData((prev) => ({
                            ...prev,
                            triggerConfig: {
                              ...prev.triggerConfig,
                              reminderType: e.target.value || undefined,
                            },
                          }))
                        }
                        className="w-full px-3 py-1.5 text-xs border border-slate-200 rounded-lg bg-white"
                      >
                        <option value="">All reminder types</option>
                        <option value="follow_up_lead">Follow up Lead</option>
                        <option value="call_customer">Call Customer</option>
                        <option value="send_whatsapp_message">Send WhatsApp Message</option>
                        <option value="payment_followup">Payment Follow-up</option>
                        <option value="appointment_reminder">Appointment Reminder</option>
                        <option value="custom">Custom</option>
                      </select>
                    </div>
                  )}

                  {selectedNode.data.triggerType === "contact_inactive" && (
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Inactivity Threshold (days)
                      </label>
                      <input
                        type="number"
                        min={1}
                        max={365}
                        value={selectedNode.data.triggerConfig?.inactivityDays ?? 7}
                        onChange={(e) =>
                          updateSelectedNodeData((prev) => ({
                            ...prev,
                            triggerConfig: {
                              ...prev.triggerConfig,
                              inactivityDays: Math.min(365, Math.max(1, Number(e.target.value) || 7)),
                            },
                          }))
                        }
                        className="w-full px-3 py-1.5 text-xs border border-slate-200 rounded-lg"
                      />
                    </div>
                  )}
                </div>
              )}

              {/* CONDITION INSPECTOR */}
              {selectedNode.type === "condition" && (
                <div className="space-y-3">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Rule Logic</label>
                    <select
                      value={selectedNode.data.conditionGroup?.combinator || "all"}
                      onChange={(e) =>
                        updateSelectedNodeData((prev) => ({
                          ...prev,
                          conditionGroup: {
                            combinator: e.target.value === "any" ? "any" : "all",
                            rules: prev.conditionGroup?.rules || [],
                          },
                        }))
                      }
                      className="w-full px-3 py-1.5 text-xs border border-slate-200 rounded-lg bg-white"
                    >
                      <option value="all">Match ALL rules (AND)</option>
                      <option value="any">Match ANY rule (OR)</option>
                    </select>
                  </div>

                  <div className="space-y-2">
                    {(selectedNode.data.conditionGroup?.rules || []).map((rule, rIdx) => (
                      <div key={rIdx} className="p-2.5 rounded-xl bg-slate-50 border border-slate-200 space-y-2">
                        <div className="flex items-center justify-between">
                          <span className="text-[11px] font-semibold text-slate-500">Rule {rIdx + 1}</span>
                          <button
                            onClick={() =>
                              updateSelectedNodeData((prev) => ({
                                ...prev,
                                conditionGroup: {
                                  combinator: prev.conditionGroup?.combinator || "all",
                                  rules: (prev.conditionGroup?.rules || []).filter((_, i) => i !== rIdx),
                                },
                              }))
                            }
                            className="text-slate-400 hover:text-red-600"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                        <select
                          value={rule.field}
                          onChange={(e) => {
                            const nextField = e.target.value as AutomationConditionRule["field"];
                            updateSelectedNodeData((prev) => {
                              const nextRules = [...(prev.conditionGroup?.rules || [])];
                              nextRules[rIdx] = {
                                field: nextField,
                                operator:
                                  nextField === "time.business_hours"
                                    ? "in_business_hours"
                                    : nextField === "contact.tags"
                                    ? "has_tag"
                                    : "contains",
                                value:
                                  nextField === "time.business_hours"
                                    ? "Mon-Fri 09:00-18:00"
                                    : nextRules[rIdx].value,
                              };
                              return {
                                ...prev,
                                conditionGroup: {
                                  combinator: prev.conditionGroup?.combinator || "all",
                                  rules: nextRules,
                                },
                              };
                            });
                          }}
                          className="w-full px-2 py-1 text-xs border border-slate-200 rounded-md bg-white"
                        >
                          <option value="message.content">Message Content</option>
                          <option value="message.type">Message Type</option>
                          <option value="contact.name">Contact Name</option>
                          <option value="contact.phoneNumber">Contact Phone</option>
                          <option value="contact.tags">Contact Tags</option>
                          <option value="contact.status">Contact Status</option>
                          <option value="contact.leadStatus">Contact Lead Status</option>
                          <option value="contact.company">Contact Company</option>
                          <option value="contact.source">Contact Source</option>
                          <option value="time.business_hours">Business Hours</option>
                        </select>

                        <select
                          value={rule.operator}
                          onChange={(e) =>
                            updateSelectedNodeData((prev) => {
                              const nextRules = [...(prev.conditionGroup?.rules || [])];
                              nextRules[rIdx] = { ...nextRules[rIdx], operator: e.target.value as ConditionOperator };
                              return {
                                ...prev,
                                conditionGroup: {
                                  combinator: prev.conditionGroup?.combinator || "all",
                                  rules: nextRules,
                                },
                              };
                            })
                          }
                          className="w-full px-2 py-1 text-xs border border-slate-200 rounded-md bg-white"
                        >
                          {rule.field === "time.business_hours" ? (
                            <>
                              <option value="in_business_hours">Within Business Hours</option>
                              <option value="outside_business_hours">Outside Business Hours</option>
                            </>
                          ) : (
                            <>
                              <option value="contains">Contains</option>
                              <option value="not_contains">Does not contain</option>
                              <option value="equals">Exact match</option>
                              <option value="not_equals">Not equal</option>
                              <option value="starts_with">Starts with</option>
                              <option value="has_tag">Has tag</option>
                              <option value="missing_tag">Missing tag</option>
                            </>
                          )}
                        </select>

                        <input
                          type="text"
                          value={rule.value}
                          onChange={(e) =>
                            updateSelectedNodeData((prev) => {
                              const nextRules = [...(prev.conditionGroup?.rules || [])];
                              nextRules[rIdx] = { ...nextRules[rIdx], value: e.target.value };
                              return {
                                ...prev,
                                conditionGroup: {
                                  combinator: prev.conditionGroup?.combinator || "all",
                                  rules: nextRules,
                                },
                              };
                            })
                          }
                          placeholder={
                            rule.field === "time.business_hours" ? "Mon-Fri 09:00-18:00" : "Comparison value"
                          }
                          className="w-full px-2 py-1 text-xs border border-slate-200 rounded-md bg-white"
                        />
                      </div>
                    ))}

                    <button
                      onClick={() =>
                        updateSelectedNodeData((prev) => ({
                          ...prev,
                          conditionGroup: {
                            combinator: prev.conditionGroup?.combinator || "all",
                            rules: [
                              ...(prev.conditionGroup?.rules || []),
                              { field: "message.content", operator: "contains", value: "" },
                            ],
                          },
                        }))
                      }
                      className="w-full py-1.5 text-xs font-medium text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg hover:bg-emerald-100"
                    >
                      + Add Condition Rule
                    </button>
                  </div>
                </div>
              )}

              {/* ACTION INSPECTOR */}
              {selectedNode.type === "action" && selectedNode.data.action && (
                <div className="space-y-3">
                  {selectedNode.data.action.type === "send_whatsapp_text" && (
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        WhatsApp Reply Message
                      </label>
                      <textarea
                        rows={4}
                        value={selectedNode.data.action.message}
                        onChange={(e) =>
                          updateSelectedNodeData((prev) => ({
                            ...prev,
                            action: { type: "send_whatsapp_text", message: e.target.value },
                          }))
                        }
                        placeholder="Hi {{contact.name}}, how can we help?"
                        className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
                      />
                      <p className="text-[11px] text-slate-400 mt-1">
                        Variables: {"{{contact.name}}"}, {"{{contact.phone}}"}, {"{{message.content}}"}
                      </p>
                    </div>
                  )}

                  {selectedNode.data.action.type === "send_whatsapp_template" && (
                    <>
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">
                          Approved Template Name
                        </label>
                        <input
                          type="text"
                          value={selectedNode.data.action.templateName}
                          onChange={(e) =>
                            updateSelectedNodeData((prev) => ({
                              ...prev,
                              action: {
                                type: "send_whatsapp_template",
                                templateName: e.target.value,
                                languageCode:
                                  prev.action?.type === "send_whatsapp_template"
                                    ? prev.action.languageCode
                                    : "en_US",
                              },
                            }))
                          }
                          placeholder="hello_world"
                          className="w-full px-3 py-1.5 text-xs border border-slate-200 rounded-lg"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">Language Code</label>
                        <input
                          type="text"
                          value={selectedNode.data.action.languageCode || "en_US"}
                          onChange={(e) =>
                            updateSelectedNodeData((prev) => ({
                              ...prev,
                              action: {
                                type: "send_whatsapp_template",
                                templateName:
                                  prev.action?.type === "send_whatsapp_template"
                                    ? prev.action.templateName
                                    : "",
                                languageCode: e.target.value,
                              },
                            }))
                          }
                          placeholder="en_US"
                          className="w-full px-3 py-1.5 text-xs border border-slate-200 rounded-lg"
                        />
                      </div>
                    </>
                  )}

                  {(selectedNode.data.action.type === "send_image" ||
                    selectedNode.data.action.type === "send_audio" ||
                    selectedNode.data.action.type === "send_document") && (
                    <>
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">
                          Select Media Library File
                        </label>
                        <select
                          value={selectedNode.data.action.mediaAssetId}
                          onChange={(e) => {
                            const assetId = e.target.value;
                            const chosen = mediaAssets.find((m) => m.id === assetId);
                            updateSelectedNodeData((prev) => {
                              const act = prev.action!;
                              if (act.type === "send_image") {
                                return { ...prev, action: { ...act, mediaAssetId: assetId } };
                              }
                              if (act.type === "send_audio") {
                                return { ...prev, action: { type: "send_audio", mediaAssetId: assetId } };
                              }
                              if (act.type === "send_document") {
                                return {
                                  ...prev,
                                  action: {
                                    ...act,
                                    mediaAssetId: assetId,
                                    filename: act.filename || chosen?.fileName || "",
                                  },
                                };
                              }
                              return prev;
                            });
                          }}
                          className="w-full px-3 py-1.5 text-xs border border-slate-200 rounded-lg bg-white"
                        >
                          <option value="">-- Choose from Media Library --</option>
                          {filteredMediaForAction(selectedNode.data.action.type).map((m) => (
                            <option key={m.id} value={m.id}>
                              {m.fileName} ({m.folder})
                            </option>
                          ))}
                        </select>
                        {filteredMediaForAction(selectedNode.data.action.type).length === 0 && (
                          <p className="text-[11px] text-amber-700 mt-1">
                            No matching files yet. Upload files in Media Library first.
                          </p>
                        )}
                      </div>

                      {(selectedNode.data.action.type === "send_image" ||
                        selectedNode.data.action.type === "send_document") && (
                        <div>
                          <label className="block text-xs font-semibold text-slate-700 mb-1">
                            Caption (optional)
                          </label>
                          <input
                            type="text"
                            value={selectedNode.data.action.caption || ""}
                            onChange={(e) =>
                              updateSelectedNodeData((prev) => {
                                const act = prev.action!;
                                if (act.type === "send_image" || act.type === "send_document") {
                                  return { ...prev, action: { ...act, caption: e.target.value } };
                                }
                                return prev;
                              })
                            }
                            placeholder="Optional message caption..."
                            className="w-full px-3 py-1.5 text-xs border border-slate-200 rounded-lg"
                          />
                        </div>
                      )}
                    </>
                  )}

                  {selectedNode.data.action.type === "assign_conversation" && (
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Assign to Team Member
                      </label>
                      <select
                        value={selectedNode.data.action.assignedUserId || ""}
                        onChange={(e) =>
                          updateSelectedNodeData((prev) => ({
                            ...prev,
                            action: {
                              type: "assign_conversation",
                              assignedUserId: e.target.value || null,
                            },
                          }))
                        }
                        className="w-full px-3 py-1.5 text-xs border border-slate-200 rounded-lg bg-white"
                      >
                        <option value="">Unassign conversation</option>
                        {teamMembers.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.name || m.email}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  {(selectedNode.data.action.type === "add_contact_tag" ||
                    selectedNode.data.action.type === "remove_contact_tag") && (
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">Tag Name</label>
                      <input
                        type="text"
                        value={selectedNode.data.action.tag}
                        onChange={(e) =>
                          updateSelectedNodeData((prev) => ({
                            ...prev,
                            action: {
                              type:
                                prev.action?.type === "remove_contact_tag"
                                  ? "remove_contact_tag"
                                  : "add_contact_tag",
                              tag: e.target.value,
                            },
                          }))
                        }
                        placeholder="e.g. Support, Hot Lead"
                        className="w-full px-3 py-1.5 text-xs border border-slate-200 rounded-lg"
                      />
                    </div>
                  )}

                  {selectedNode.data.action.type === "update_contact_field" && (
                    <>
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">Contact Field</label>
                        <select
                          value={selectedNode.data.action.field}
                          onChange={(e) => {
                            const val = e.target.value as "name" | "status" | "leadStatus" | "company";
                            updateSelectedNodeData((prev) => ({
                              ...prev,
                              action: {
                                type: "update_contact_field",
                                field: val,
                                value:
                                  val === "status"
                                    ? "active"
                                    : val === "leadStatus"
                                    ? "contacted"
                                    : prev.action?.type === "update_contact_field"
                                    ? prev.action.value
                                    : "",
                              },
                            }));
                          }}
                          className="w-full px-3 py-1.5 text-xs border border-slate-200 rounded-lg bg-white"
                        >
                          <option value="status">Customer Status</option>
                          <option value="leadStatus">Lead Status</option>
                          <option value="name">Name</option>
                          <option value="company">Company</option>
                        </select>
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">New Value</label>
                        {selectedNode.data.action.field === "status" ? (
                          <select
                            value={selectedNode.data.action.value}
                            onChange={(e) =>
                              updateSelectedNodeData((prev) => ({
                                ...prev,
                                action: {
                                  type: "update_contact_field",
                                  field: "status",
                                  value: e.target.value,
                                },
                              }))
                            }
                            className="w-full px-3 py-1.5 text-xs border border-slate-200 rounded-lg bg-white"
                          >
                            <option value="active">Active</option>
                            <option value="archived">Archived</option>
                            <option value="blocked">Blocked</option>
                            <option value="opted_out">Opted Out</option>
                          </select>
                        ) : selectedNode.data.action.field === "leadStatus" ? (
                          <select
                            value={selectedNode.data.action.value}
                            onChange={(e) =>
                              updateSelectedNodeData((prev) => ({
                                ...prev,
                                action: {
                                  type: "update_contact_field",
                                  field: "leadStatus",
                                  value: e.target.value,
                                },
                              }))
                            }
                            className="w-full px-3 py-1.5 text-xs border border-slate-200 rounded-lg bg-white"
                          >
                            <option value="new">New</option>
                            <option value="contacted">Contacted</option>
                            <option value="interested">Interested</option>
                            <option value="follow_up">Follow-up</option>
                            <option value="converted">Converted</option>
                            <option value="lost">Lost</option>
                          </select>
                        ) : (
                          <input
                            type="text"
                            value={selectedNode.data.action.value}
                            onChange={(e) =>
                              updateSelectedNodeData((prev) => ({
                                ...prev,
                                action: {
                                  type: "update_contact_field",
                                  field:
                                    prev.action?.type === "update_contact_field"
                                      ? prev.action.field
                                      : "name",
                                  value: e.target.value,
                                },
                              }))
                            }
                            className="w-full px-3 py-1.5 text-xs border border-slate-200 rounded-lg"
                          />
                        )}
                      </div>
                    </>
                  )}

                  {selectedNode.data.action.type === "update_lead_status" && (
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        New Lead Pipeline Stage
                      </label>
                      <select
                        value={selectedNode.data.action.leadStatus}
                        onChange={(e) =>
                          updateSelectedNodeData((prev) => ({
                            ...prev,
                            action: {
                              type: "update_lead_status",
                              leadStatus: e.target.value as
                                | "new"
                                | "contacted"
                                | "interested"
                                | "follow_up"
                                | "converted"
                                | "lost",
                            },
                          }))
                        }
                        className="w-full px-3 py-1.5 text-xs border border-slate-200 rounded-lg bg-white"
                      >
                        <option value="new">New</option>
                        <option value="contacted">Contacted</option>
                        <option value="interested">Interested</option>
                        <option value="follow_up">Follow-up</option>
                        <option value="converted">Converted</option>
                        <option value="lost">Lost</option>
                      </select>
                    </div>
                  )}

                  {selectedNode.data.action.type === "assign_team_member" && (
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Assign Contact &amp; Chat to Member
                      </label>
                      <select
                        value={selectedNode.data.action.assignedUserId || ""}
                        onChange={(e) =>
                          updateSelectedNodeData((prev) => ({
                            ...prev,
                            action: {
                              type: "assign_team_member",
                              assignedUserId: e.target.value || null,
                            },
                          }))
                        }
                        className="w-full px-3 py-1.5 text-xs border border-slate-200 rounded-lg bg-white"
                      >
                        <option value="">Unassign</option>
                        {teamMembers.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.name || m.email}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  {selectedNode.data.action.type === "create_reminder" && (
                    <div className="space-y-3">
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">
                          Reminder Title
                        </label>
                        <input
                          type="text"
                          value={selectedNode.data.action.title}
                          onChange={(e) =>
                            updateSelectedNodeData((prev) => ({
                              ...prev,
                              action: {
                                ...(prev.action?.type === "create_reminder"
                                  ? prev.action
                                  : { type: "create_reminder" as const, title: "" }),
                                title: e.target.value,
                              },
                            }))
                          }
                          placeholder="Follow up with {{contact.name}}"
                          className="w-full px-3 py-1.5 text-xs border border-slate-200 rounded-lg"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">
                          Reminder Type
                        </label>
                        <select
                          value={selectedNode.data.action.reminderType || "follow_up_lead"}
                          onChange={(e) =>
                            updateSelectedNodeData((prev) => ({
                              ...prev,
                              action: {
                                ...(prev.action?.type === "create_reminder"
                                  ? prev.action
                                  : { type: "create_reminder" as const, title: "" }),
                                reminderType: e.target.value as
                                  | "follow_up_lead"
                                  | "call_customer"
                                  | "send_whatsapp_message"
                                  | "payment_followup"
                                  | "appointment_reminder"
                                  | "custom",
                              },
                            }))
                          }
                          className="w-full px-3 py-1.5 text-xs border border-slate-200 rounded-lg bg-white"
                        >
                          <option value="follow_up_lead">Follow up Lead</option>
                          <option value="call_customer">Call Customer</option>
                          <option value="send_whatsapp_message">Send WhatsApp Message</option>
                          <option value="payment_followup">Payment Follow-up</option>
                          <option value="appointment_reminder">Appointment Reminder</option>
                          <option value="custom">Custom</option>
                        </select>
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <label className="block text-xs font-semibold text-slate-700 mb-1">
                            Delay Days
                          </label>
                          <input
                            type="number"
                            min={0}
                            max={90}
                            value={selectedNode.data.action.delayDays ?? 0}
                            onChange={(e) =>
                              updateSelectedNodeData((prev) => ({
                                ...prev,
                                action: {
                                  ...(prev.action?.type === "create_reminder"
                                    ? prev.action
                                    : { type: "create_reminder" as const, title: "" }),
                                  delayDays: Math.max(0, Number(e.target.value) || 0),
                                },
                              }))
                            }
                            className="w-full px-2.5 py-1.5 text-xs border border-slate-200 rounded-lg"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-semibold text-slate-700 mb-1">
                            Delay Hours
                          </label>
                          <input
                            type="number"
                            min={0}
                            max={720}
                            value={selectedNode.data.action.delayHours ?? 24}
                            onChange={(e) =>
                              updateSelectedNodeData((prev) => ({
                                ...prev,
                                action: {
                                  ...(prev.action?.type === "create_reminder"
                                    ? prev.action
                                    : { type: "create_reminder" as const, title: "" }),
                                  delayHours: Math.max(0, Number(e.target.value) || 0),
                                },
                              }))
                            }
                            className="w-full px-2.5 py-1.5 text-xs border border-slate-200 rounded-lg"
                          />
                        </div>
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">
                          Delivery Method
                        </label>
                        <select
                          value={selectedNode.data.action.deliveryMethod || "in_app"}
                          onChange={(e) =>
                            updateSelectedNodeData((prev) => ({
                              ...prev,
                              action: {
                                ...(prev.action?.type === "create_reminder"
                                  ? prev.action
                                  : { type: "create_reminder" as const, title: "" }),
                                deliveryMethod: e.target.value,
                              },
                            }))
                          }
                          className="w-full px-3 py-1.5 text-xs border border-slate-200 rounded-lg bg-white"
                        >
                          <option value="in_app">In-App Notification</option>
                          <option value="in_app,email">In-App + Email (when configured)</option>
                        </select>
                      </div>
                    </div>
                  )}

                  {selectedNode.data.action.type === "add_internal_note" && (
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Internal CRM Note
                      </label>
                      <textarea
                        rows={3}
                        value={selectedNode.data.action.content}
                        onChange={(e) =>
                          updateSelectedNodeData((prev) => ({
                            ...prev,
                            action: { type: "add_internal_note", content: e.target.value },
                          }))
                        }
                        placeholder="Note content... Supports {{contact.name}}"
                        className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg"
                      />
                    </div>
                  )}

                  {selectedNode.data.action.type === "notify_assigned_agent" && (
                    <div className="space-y-2.5">
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">
                          Notification Title
                        </label>
                        <input
                          type="text"
                          value={selectedNode.data.action.title}
                          onChange={(e) =>
                            updateSelectedNodeData((prev) => ({
                              ...prev,
                              action: {
                                ...(prev.action?.type === "notify_assigned_agent"
                                  ? prev.action
                                  : { type: "notify_assigned_agent" as const, title: "", message: "" }),
                                title: e.target.value,
                              },
                            }))
                          }
                          className="w-full px-3 py-1.5 text-xs border border-slate-200 rounded-lg"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">
                          Notification Message
                        </label>
                        <textarea
                          rows={3}
                          value={selectedNode.data.action.message}
                          onChange={(e) =>
                            updateSelectedNodeData((prev) => ({
                              ...prev,
                              action: {
                                ...(prev.action?.type === "notify_assigned_agent"
                                  ? prev.action
                                  : { type: "notify_assigned_agent" as const, title: "", message: "" }),
                                message: e.target.value,
                              },
                            }))
                          }
                          className="w-full px-3 py-1.5 text-xs border border-slate-200 rounded-lg"
                        />
                      </div>
                    </div>
                  )}
                  {selectedNode.data.action.type === "delay" && (
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Wait Duration (seconds, 1–30)
                      </label>
                      <input
                        type="number"
                        min={1}
                        max={30}
                        value={selectedNode.data.action.seconds}
                        onChange={(e) => {
                          const parsed = Number.parseInt(e.target.value, 10);
                          const clamped = Number.isFinite(parsed)
                            ? Math.min(30, Math.max(1, parsed))
                            : 1;
                          updateSelectedNodeData((prev) => ({
                            ...prev,
                            action: { type: "delay", seconds: clamped },
                          }));
                        }}
                        className="w-full px-3 py-1.5 text-xs border border-slate-200 rounded-lg"
                      />
                      <p className="text-[11px] text-slate-500 mt-1">
                        Pauses workflow execution safely before continuing to the next connected block.
                      </p>
                    </div>
                  )}

                  {selectedNode.data.action.type === "ai_classify" && (
                    <div className="space-y-3">
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">
                          Categories (comma-separated, min 2)
                        </label>
                        <input
                          type="text"
                          value={(selectedNode.data.action.categories || []).join(", ")}
                          onChange={(e) => {
                            const cats = e.target.value
                              .split(",")
                              .map((c) => c.trim())
                              .filter(Boolean);
                            updateSelectedNodeData((prev) => ({
                              ...prev,
                              action: {
                                type: "ai_classify",
                                categories: cats,
                                tagPrefix:
                                  prev.action?.type === "ai_classify" ? prev.action.tagPrefix : "category",
                                instructions:
                                  prev.action?.type === "ai_classify" ? prev.action.instructions : "",
                              },
                            }));
                          }}
                          placeholder="Sales, Support, Billing"
                          className="w-full px-3 py-1.5 text-xs border border-slate-200 rounded-lg"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">Tag Prefix</label>
                        <input
                          type="text"
                          value={selectedNode.data.action.tagPrefix || "category"}
                          onChange={(e) =>
                            updateSelectedNodeData((prev) => ({
                              ...prev,
                              action: {
                                ...(prev.action?.type === "ai_classify"
                                  ? prev.action
                                  : { type: "ai_classify" as const, categories: ["Sales", "Support"] }),
                                tagPrefix: e.target.value,
                              },
                            }))
                          }
                          className="w-full px-3 py-1.5 text-xs border border-slate-200 rounded-lg"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">
                          Classification Rules (optional)
                        </label>
                        <textarea
                          rows={3}
                          value={selectedNode.data.action.instructions || ""}
                          onChange={(e) =>
                            updateSelectedNodeData((prev) => ({
                              ...prev,
                              action: {
                                ...(prev.action?.type === "ai_classify"
                                  ? prev.action
                                  : { type: "ai_classify" as const, categories: ["Sales", "Support"] }),
                                instructions: e.target.value,
                              },
                            }))
                          }
                          className="w-full px-3 py-1.5 text-xs border border-slate-200 rounded-lg"
                        />
                      </div>
                    </div>
                  )}

                  {selectedNode.data.action.type === "ai_generate_reply" && (
                    <div className="space-y-3">
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">
                          AI Reply Instructions
                        </label>
                        <textarea
                          rows={4}
                          value={selectedNode.data.action.instructions}
                          onChange={(e) =>
                            updateSelectedNodeData((prev) => ({
                              ...prev,
                              action: {
                                ...(prev.action?.type === "ai_generate_reply"
                                  ? prev.action
                                  : { type: "ai_generate_reply" as const, instructions: "" }),
                                instructions: e.target.value,
                              },
                            }))
                          }
                          placeholder="Describe how AI should answer this customer message..."
                          className="w-full px-3 py-1.5 text-xs border border-slate-200 rounded-lg"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">
                          Non-AI Fallback Message
                        </label>
                        <input
                          type="text"
                          value={selectedNode.data.action.fallbackMessage || ""}
                          onChange={(e) =>
                            updateSelectedNodeData((prev) => ({
                              ...prev,
                              action: {
                                ...(prev.action?.type === "ai_generate_reply"
                                  ? prev.action
                                  : { type: "ai_generate_reply" as const, instructions: "" }),
                                fallbackMessage: e.target.value,
                              },
                            }))
                          }
                          placeholder="Fallback reply if AI provider is unavailable"
                          className="w-full px-3 py-1.5 text-xs border border-slate-200 rounded-lg"
                        />
                      </div>
                      <label className="flex items-center gap-2 text-xs text-slate-700">
                        <input
                          type="checkbox"
                          checked={selectedNode.data.action.sendReply !== false}
                          onChange={(e) =>
                            updateSelectedNodeData((prev) => ({
                              ...prev,
                              action: {
                                ...(prev.action?.type === "ai_generate_reply"
                                  ? prev.action
                                  : { type: "ai_generate_reply" as const, instructions: "" }),
                                sendReply: e.target.checked,
                              },
                            }))
                          }
                        />
                        Send reply on WhatsApp (enforces 24h window)
                      </label>
                    </div>
                  )}

                  {selectedNode.data.action.type === "ai_detect_intent" && (
                    <div className="space-y-3">
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">
                          Intents (comma-separated)
                        </label>
                        <input
                          type="text"
                          value={(selectedNode.data.action.intents || []).join(", ")}
                          onChange={(e) =>
                            updateSelectedNodeData((prev) => ({
                              ...prev,
                              action: {
                                type: "ai_detect_intent",
                                intents: e.target.value
                                  .split(",")
                                  .map((v) => v.trim())
                                  .filter(Boolean),
                                applyTag:
                                  prev.action?.type === "ai_detect_intent"
                                    ? prev.action.applyTag !== false
                                    : true,
                              },
                            }))
                          }
                          className="w-full px-3 py-1.5 text-xs border border-slate-200 rounded-lg"
                        />
                      </div>
                      <label className="flex items-center gap-2 text-xs text-slate-700">
                        <input
                          type="checkbox"
                          checked={selectedNode.data.action.applyTag !== false}
                          onChange={(e) =>
                            updateSelectedNodeData((prev) => ({
                              ...prev,
                              action: {
                                ...(prev.action?.type === "ai_detect_intent"
                                  ? prev.action
                                  : { type: "ai_detect_intent" as const }),
                                applyTag: e.target.checked,
                              },
                            }))
                          }
                        />
                        Tag contact with detected intent
                      </label>
                    </div>
                  )}

                  {selectedNode.data.action.type === "ai_detect_sentiment" && (
                    <label className="flex items-center gap-2 text-xs text-slate-700">
                      <input
                        type="checkbox"
                        checked={selectedNode.data.action.applyTag !== false}
                        onChange={(e) =>
                          updateSelectedNodeData((prev) => ({
                            ...prev,
                            action: { type: "ai_detect_sentiment", applyTag: e.target.checked },
                          }))
                        }
                      />
                      Tag contact with detected sentiment (positive/neutral/negative/urgent)
                    </label>
                  )}

                  {selectedNode.data.action.type === "ai_qualify_lead" && (
                    <div className="space-y-3">
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">
                          Qualification Criteria
                        </label>
                        <textarea
                          rows={4}
                          value={selectedNode.data.action.criteria}
                          onChange={(e) =>
                            updateSelectedNodeData((prev) => ({
                              ...prev,
                              action: {
                                type: "ai_qualify_lead",
                                criteria: e.target.value,
                                applyTag:
                                  prev.action?.type === "ai_qualify_lead"
                                    ? prev.action.applyTag !== false
                                    : true,
                              },
                            }))
                          }
                          className="w-full px-3 py-1.5 text-xs border border-slate-200 rounded-lg"
                        />
                      </div>
                      <label className="flex items-center gap-2 text-xs text-slate-700">
                        <input
                          type="checkbox"
                          checked={selectedNode.data.action.applyTag !== false}
                          onChange={(e) =>
                            updateSelectedNodeData((prev) => ({
                              ...prev,
                              action: {
                                ...(prev.action?.type === "ai_qualify_lead"
                                  ? prev.action
                                  : { type: "ai_qualify_lead" as const, criteria: "" }),
                                applyTag: e.target.checked,
                              },
                            }))
                          }
                        />
                        Tag contact with lead tier (hot/warm/cold)
                      </label>
                    </div>
                  )}

                  {selectedNode.data.action.type === "ai_handoff_decision" && (
                    <div className="space-y-3">
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">
                          Escalation Criteria
                        </label>
                        <textarea
                          rows={3}
                          value={selectedNode.data.action.criteria || ""}
                          onChange={(e) =>
                            updateSelectedNodeData((prev) => ({
                              ...prev,
                              action: {
                                ...(prev.action?.type === "ai_handoff_decision"
                                  ? prev.action
                                  : { type: "ai_handoff_decision" as const }),
                                criteria: e.target.value,
                              },
                            }))
                          }
                          className="w-full px-3 py-1.5 text-xs border border-slate-200 rounded-lg"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">
                          Handoff Notification Message (optional)
                        </label>
                        <input
                          type="text"
                          value={selectedNode.data.action.handoffMessage || ""}
                          onChange={(e) =>
                            updateSelectedNodeData((prev) => ({
                              ...prev,
                              action: {
                                ...(prev.action?.type === "ai_handoff_decision"
                                  ? prev.action
                                  : { type: "ai_handoff_decision" as const }),
                                handoffMessage: e.target.value,
                              },
                            }))
                          }
                          placeholder="Connecting you to a human agent..."
                          className="w-full px-3 py-1.5 text-xs border border-slate-200 rounded-lg"
                        />
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* END NODE INSPECTOR */}
              {selectedNode.type === "end" && (
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Branch Note (optional)</label>
                  <input
                    type="text"
                    value={selectedNode.data.note || ""}
                    onChange={(e) =>
                      updateSelectedNodeData((prev) => ({ ...prev, note: e.target.value }))
                    }
                    placeholder="e.g. Closed after business hours reply"
                    className="w-full px-3 py-1.5 text-xs border border-slate-200 rounded-lg"
                  />
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
