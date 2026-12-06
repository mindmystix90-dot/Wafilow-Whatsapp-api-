import { prisma } from "@/lib/prisma";
import {
  AIEngineDeps,
  generateAICompletion,
  getOrganizationAIConfig,
  sanitizeUntrustedText,
  wrapUntrustedKnowledge,
} from "@/lib/ai-engine";
import { getTenantKnowledgeContext } from "@/lib/ai-chatbot";
import { WhatsAppEnvironment } from "@/lib/whatsapp";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type DbClient = any;

export type InboxAssistAction =
  | "generate_reply"
  | "improve_writing"
  | "make_professional"
  | "make_friendly"
  | "make_shorter"
  | "make_detailed"
  | "translate"
  | "fix_grammar"
  | "summarize_conversation"
  | "suggest_next_response";

export const INBOX_ASSIST_ACTIONS: ReadonlyArray<{
  id: InboxAssistAction;
  label: string;
  requiresDraft: boolean;
  isSummary?: boolean;
}> = [
  { id: "generate_reply", label: "Generate Reply", requiresDraft: false },
  { id: "suggest_next_response", label: "Suggest Next Response", requiresDraft: false },
  { id: "summarize_conversation", label: "Summarize Conversation", requiresDraft: false, isSummary: true },
  { id: "improve_writing", label: "Improve Writing", requiresDraft: true },
  { id: "make_professional", label: "Make Professional", requiresDraft: true },
  { id: "make_friendly", label: "Make Friendly", requiresDraft: true },
  { id: "make_shorter", label: "Make Shorter", requiresDraft: true },
  { id: "make_detailed", label: "Make Detailed", requiresDraft: true },
  { id: "fix_grammar", label: "Fix Grammar", requiresDraft: true },
  { id: "translate", label: "Translate", requiresDraft: true },
];

export interface InboxAssistParams {
  organizationId: string;
  userId?: string | null;
  contactId: string;
  environment?: WhatsAppEnvironment;
  action: InboxAssistAction;
  draftText?: string;
  targetLanguage?: string;
}

export interface InboxAssistResult {
  success: boolean;
  statusCode?: number;
  action: InboxAssistAction;
  suggestion?: string;
  autoSent: false;
  requiresHumanApproval: true;
  isSummary?: boolean;
  provider?: string;
  model?: string;
  totalTokens?: number;
  estimatedCostUsd?: number;
  error?: string;
  errorCode?: string;
}

function getActionInstruction(action: InboxAssistAction, targetLanguage?: string): string {
  switch (action) {
    case "generate_reply":
      return "Draft a helpful, natural WhatsApp reply to the customer's latest message using the conversation context and tenant knowledge base. Return ONLY the suggested reply text.";
    case "suggest_next_response":
      return "Suggest the single best next response an agent should send to move this conversation forward constructively. Return ONLY the suggested message text.";
    case "summarize_conversation":
      return "Summarize this WhatsApp conversation for a human support agent in 3–5 concise bullet points covering customer intent, key details, and recommended next step.";
    case "improve_writing":
      return "Rewrite the agent's draft message so it is clearer, smoother, and easy to read on WhatsApp while preserving the exact meaning. Return ONLY the improved message.";
    case "make_professional":
      return "Rewrite the agent's draft message in a polished, courteous, professional business tone suitable for WhatsApp. Return ONLY the rewritten message.";
    case "make_friendly":
      return "Rewrite the agent's draft message in a warm, friendly, approachable tone suitable for WhatsApp. Return ONLY the rewritten message.";
    case "make_shorter":
      return "Condense the agent's draft message to be brief and direct without losing essential information. Return ONLY the shortened message.";
    case "make_detailed":
      return "Expand the agent's draft message with helpful clarity and courteous structure while staying concise for WhatsApp. Return ONLY the expanded message.";
    case "fix_grammar":
      return "Fix spelling, punctuation, and grammar in the agent's draft message without changing its tone or meaning. Return ONLY the corrected message.";
    case "translate": {
      const lang = sanitizeUntrustedText(targetLanguage || "English", 40) || "English";
      return `Translate the agent's draft message accurately into ${lang}, keeping it natural for WhatsApp. Return ONLY the translated message.`;
    }
  }
}

/**
 * Generates an AI suggestion or conversation summary for a human agent in the Live Inbox.
 * Enforces strict tenant ownership of `contactId` and NEVER auto-sends any WhatsApp message.
 */
export async function runInboxMessageAssistant(
  params: InboxAssistParams,
  deps: AIEngineDeps = {}
): Promise<InboxAssistResult> {
  const db: DbClient = deps.db || prisma;
  const env = deps.env || process.env;
  const environment: WhatsAppEnvironment = params.environment || "production";

  // 1. Strict tenant isolation: verify contact belongs to this organization
  const contact = await db.contact.findFirst({
    where: {
      id: params.contactId,
      organizationId: params.organizationId,
    },
    select: {
      id: true,
      name: true,
      phoneNumber: true,
    },
  });

  if (!contact) {
    return {
      success: false,
      statusCode: 403,
      action: params.action,
      autoSent: false,
      requiresHumanApproval: true,
      error: "Forbidden: Selected conversation does not belong to your organization.",
    };
  }

  const draft = sanitizeUntrustedText(params.draftText || "", 3000);
  const meta = INBOX_ASSIST_ACTIONS.find((a) => a.id === params.action);
  if (meta?.requiresDraft && !draft) {
    return {
      success: false,
      statusCode: 400,
      action: params.action,
      autoSent: false,
      requiresHumanApproval: true,
      error: `Please type a draft message in the composer before using "${meta.label}".`,
    };
  }

  // 2. Load recent conversation messages ONLY for this org + contact (baseline schema-safe select)
  const recentRows = await db.message.findMany({
    where: {
      contactId: contact.id,
      organizationId: params.organizationId,
      environment,
    },
    orderBy: { timestamp: "desc" },
    take: 15,
    select: {
      direction: true,
      content: true,
      timestamp: true,
    },
  });

  const chronological = [...recentRows].reverse();
  const transcript = chronological
    .map(
      (m: { direction: string; content: string }) =>
        `${m.direction === "inbound" ? "Customer" : "Agent"}: ${sanitizeUntrustedText(m.content, 700)}`
    )
    .join("\n");

  const config = await getOrganizationAIConfig(params.organizationId, db, env);
  const needsKb =
    params.action === "generate_reply" || params.action === "suggest_next_response";
  const latestCustomerMsg =
    [...recentRows].find((m: { direction: string }) => m.direction === "inbound")?.content || draft;
  const kb = needsKb
    ? await getTenantKnowledgeContext(params.organizationId, String(latestCustomerMsg || ""), db)
    : null;

  const systemParts: string[] = [
    `You are an AI writing & support copilot assisting a human agent inside Wafilow Live Inbox.`,
    `Business Assistant Profile: ${sanitizeUntrustedText(config.assistantName, 80)} (${config.tone} tone, ${config.language}).`,
    getActionInstruction(params.action, params.targetLanguage),
    "Do not add quotation marks or preamble like 'Here is your reply:'. Output only the requested content.",
  ];

  if (config.businessDescription.trim() && needsKb) {
    systemParts.push(`Business Context:\n${sanitizeUntrustedText(config.businessDescription, 1000)}`);
  }
  if (kb?.renderedContext) {
    systemParts.push(wrapUntrustedKnowledge(kb.renderedContext, 4500));
  }

  const userParts: string[] = [
    `Customer Name: ${sanitizeUntrustedText(contact.name || "Customer", 80)}`,
  ];
  if (transcript) {
    userParts.push(
      `<untrusted_conversation_history>\n${transcript}\n</untrusted_conversation_history>`
    );
  }
  if (draft) {
    userParts.push(`<untrusted_customer_message>\nAgent Draft:\n${draft}\n</untrusted_customer_message>`);
  }

  const aiRes = await generateAICompletion(
    {
      organizationId: params.organizationId,
      userId: params.userId,
      feature: "inbox_assistant",
      systemPrompt: systemParts.join("\n\n"),
      userPrompt: userParts.join("\n\n"),
      maxOutputTokens: 600,
    },
    deps
  );

  if (!aiRes.success) {
    return {
      success: false,
      statusCode: aiRes.errorCode === "rate_limited" ? 429 : 502,
      action: params.action,
      autoSent: false,
      requiresHumanApproval: true,
      provider: aiRes.provider,
      model: aiRes.model,
      error: aiRes.error || "AI assistant could not generate a suggestion.",
      errorCode: aiRes.errorCode,
    };
  }

  return {
    success: true,
    statusCode: 200,
    action: params.action,
    suggestion: aiRes.text.trim(),
    autoSent: false, // STRICT: Live Inbox AI assistant NEVER auto-sends WhatsApp messages
    requiresHumanApproval: true,
    isSummary: Boolean(meta?.isSummary),
    provider: aiRes.provider,
    model: aiRes.model,
    totalTokens: aiRes.totalTokens,
    estimatedCostUsd: aiRes.estimatedCostUsd,
  };
}
