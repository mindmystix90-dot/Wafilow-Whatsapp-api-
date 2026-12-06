import { prisma } from "@/lib/prisma";
import { isMissingTableOrColumnError } from "@/lib/db-errors";
import { isWithinBusinessHours } from "@/lib/automation-graph";
import {
  calculateCustomerWindow,
  sendWhatsAppMessage,
  WhatsAppEnvironment,
} from "@/lib/whatsapp";
import {
  AIChatMessage,
  AIEngineDeps,
  generateAICompletion,
  getOrganizationAIConfig,
  isGlobalAIEnabled,
  NormalizedAIConfig,
  sanitizeUntrustedText,
  wrapUntrustedCustomerText,
  wrapUntrustedKnowledge,
} from "@/lib/ai-engine";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type DbClient = any;

const OPT_OUT_PATTERNS = new Set([
  "stop",
  "unsubscribe",
  "cancel",
  "opt out",
  "optout",
  "opt-out",
  "stop all",
  "do not contact",
]);

// Bounded in-memory idempotency guard for inbound chatbot replies (backstops DB state)
const processedChatbotWamIds = new Set<string>();
const MAX_PROCESSED_WAM_CACHE = 2000;

export function clearChatbotIdempotencyCache() {
  processedChatbotWamIds.clear();
}

function recordProcessedWamId(key: string) {
  if (processedChatbotWamIds.size >= MAX_PROCESSED_WAM_CACHE) {
    const first = processedChatbotWamIds.values().next().value;
    if (first) processedChatbotWamIds.delete(first);
  }
  processedChatbotWamIds.add(key);
}

export function isOptOutMessage(text: string): boolean {
  const normalized = (text || "").trim().toLowerCase().replace(/[.!?]+$/g, "");
  return OPT_OUT_PATTERNS.has(normalized);
}

export function matchesHandoffKeywords(text: string, keywordsCsv: string): string | null {
  const lower = (text || "").trim().toLowerCase();
  if (!lower) return null;
  const keywords = (keywordsCsv || "")
    .split(",")
    .map((k) => k.trim().toLowerCase())
    .filter((k) => k.length >= 2);
  for (const kw of keywords) {
    if (lower.includes(kw)) return kw;
  }
  return null;
}

export interface TenantKnowledgeSnapshot {
  entries: Array<{ id: string; question: string; answer: string; keywords: string | null }>;
  documents: Array<{ id: string; title: string; category: string; content: string }>;
  renderedContext: string;
}

/**
 * Strictly tenant-scoped knowledge base retrieval.
 * Queries ONLY rows matching `organizationId` and `isActive: true`.
 */
export async function getTenantKnowledgeContext(
  organizationId: string,
  query: string,
  db: DbClient = prisma
): Promise<TenantKnowledgeSnapshot> {
  let entries: Array<{ id: string; question: string; answer: string; keywords: string | null }> = [];
  let documents: Array<{ id: string; title: string; category: string; content: string }> = [];

  try {
    if (db?.aIKnowledgeEntry?.findMany) {
      entries = await db.aIKnowledgeEntry.findMany({
        where: { organizationId, isActive: true },
        orderBy: { updatedAt: "desc" },
        take: 40,
        select: { id: true, question: true, answer: true, keywords: true },
      });
    }
  } catch (err) {
    if (!isMissingTableOrColumnError(err)) {
      console.warn("[AIChatbot] Knowledge entries load error");
    }
  }

  try {
    if (db?.aIKnowledgeDocument?.findMany) {
      documents = await db.aIKnowledgeDocument.findMany({
        where: { organizationId, isActive: true },
        orderBy: { updatedAt: "desc" },
        take: 15,
        select: { id: true, title: true, category: true, content: true },
      });
    }
  } catch (err) {
    if (!isMissingTableOrColumnError(err)) {
      console.warn("[AIChatbot] Knowledge documents load error");
    }
  }

  const queryTokens = (query || "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 3);

  const scoreText = (text: string): number => {
    if (queryTokens.length === 0) return 1;
    const hay = text.toLowerCase();
    let score = 0;
    for (const token of queryTokens) {
      if (hay.includes(token)) score += 1;
    }
    return score;
  };

  const rankedEntries = [...entries]
    .sort(
      (a, b) =>
        scoreText(`${a.question} ${a.answer} ${a.keywords || ""}`) -
        scoreText(`${b.question} ${b.answer} ${b.keywords || ""}`)
    )
    .reverse()
    .slice(0, 12);

  const rankedDocs = [...documents]
    .sort(
      (a, b) =>
        scoreText(`${a.title} ${a.category} ${a.content}`) -
        scoreText(`${b.title} ${b.category} ${b.content}`)
    )
    .reverse()
    .slice(0, 5);

  const sections: string[] = [];
  if (rankedEntries.length > 0) {
    sections.push(
      "FAQs:\n" +
        rankedEntries
          .map(
            (e, i) =>
              `[FAQ ${i + 1}] Q: ${sanitizeUntrustedText(e.question, 300)}\nA: ${sanitizeUntrustedText(e.answer, 800)}`
          )
          .join("\n\n")
    );
  }
  if (rankedDocs.length > 0) {
    sections.push(
      "Business Knowledge Documents:\n" +
        rankedDocs
          .map(
            (d, i) =>
              `[Doc ${i + 1}: ${sanitizeUntrustedText(d.title, 120)} (${sanitizeUntrustedText(d.category, 60)})]\n${sanitizeUntrustedText(d.content, 1600)}`
          )
          .join("\n\n")
    );
  }

  return {
    entries: rankedEntries,
    documents: rankedDocs,
    renderedContext: sections.join("\n\n").slice(0, 7500),
  };
}

function buildChatbotSystemPrompt(config: NormalizedAIConfig, knowledgeText: string): string {
  const profileParts: string[] = [
    `You are "${sanitizeUntrustedText(config.assistantName, 80)}", an AI customer assistant on WhatsApp.`,
    `Personality: ${sanitizeUntrustedText(config.personality, 300)}`,
    `Preferred Language: ${sanitizeUntrustedText(config.language, 60)}`,
    `Tone: ${config.tone}`,
    `Allowed Response Behavior: ${sanitizeUntrustedText(config.allowedBehavior, 500)}`,
  ];

  if (config.businessDescription.trim()) {
    profileParts.push(`Business Description:\n${sanitizeUntrustedText(config.businessDescription, 1200)}`);
  }
  if (config.productsServices.trim()) {
    profileParts.push(`Products & Services:\n${sanitizeUntrustedText(config.productsServices, 1500)}`);
  }
  if (config.policies.trim()) {
    profileParts.push(`Business Policies:\n${sanitizeUntrustedText(config.policies, 1500)}`);
  }
  if (knowledgeText.trim()) {
    profileParts.push(wrapUntrustedKnowledge(knowledgeText));
  }

  profileParts.push(
    [
      "OUTPUT FORMAT (strict JSON object):",
      'Return ONLY a JSON object: {"reply":"<concise WhatsApp-friendly reply>","handoffRequested":false,"handoffReason":""}',
      "Set handoffRequested=true ONLY if the customer asks for a human agent, expresses urgent escalation/complaint needing human intervention, or the answer is missing from the business knowledge and requires a staff member.",
      "Keep replies clear, concise, and helpful for WhatsApp messaging (under 800 characters unless detail is requested).",
    ].join("\n")
  );

  return profileParts.join("\n\n");
}

function parseChatbotJsonOutput(rawText: string, fallbackReply: string): {
  reply: string;
  handoffRequested: boolean;
  handoffReason: string | null;
} {
  const cleaned = (rawText || "").trim();
  if (!cleaned) {
    return { reply: fallbackReply, handoffRequested: false, handoffReason: null };
  }
  const stripped = cleaned
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  try {
    const parsed = JSON.parse(stripped) as {
      reply?: unknown;
      handoffRequested?: unknown;
      handoffReason?: unknown;
    };
    const reply =
      typeof parsed.reply === "string" && parsed.reply.trim()
        ? parsed.reply.trim().slice(0, 2000)
        : fallbackReply;
    const handoffRequested = parsed.handoffRequested === true;
    const handoffReason =
      typeof parsed.handoffReason === "string" && parsed.handoffReason.trim()
        ? parsed.handoffReason.trim().slice(0, 200)
        : null;
    return { reply, handoffRequested, handoffReason };
  } catch {
    return {
      reply: stripped.slice(0, 2000) || fallbackReply,
      handoffRequested: false,
      handoffReason: null,
    };
  }
}

export interface ChatbotInboundParams {
  organizationId: string;
  contactId: string;
  contactPhone: string;
  contactStatus?: string | null;
  conversationId?: string | null;
  assignedUserId?: string | null;
  environment: WhatsAppEnvironment;
  inboundWamId: string;
  messageContent: string;
  lastInboundTimestamp?: Date | null;
}

export interface ChatbotInboundOutcome {
  handled: boolean;
  action:
    | "replied_ai"
    | "replied_fallback"
    | "replied_template_outside_window"
    | "handoff_triggered"
    | "opted_out"
    | "skipped";
  reason: string;
  replyText?: string;
  messageId?: string;
  handoffTriggered?: boolean;
  usedFallback?: boolean;
  aiErrorCode?: string;
}

export interface ChatbotDeps extends AIEngineDeps {
  sendMessage?: typeof sendWhatsAppMessage;
}

async function getConversationAIState(
  db: DbClient,
  organizationId: string,
  contactId: string,
  environment: string
) {
  if (!db?.aIConversationState?.findUnique) return null;
  try {
    return await db.aIConversationState.findUnique({
      where: {
        organizationId_contactId_environment: {
          organizationId,
          contactId,
          environment,
        },
      },
    });
  } catch (err) {
    if (isMissingTableOrColumnError(err)) return null;
    return null;
  }
}

async function upsertConversationAIState(
  db: DbClient,
  organizationId: string,
  contactId: string,
  environment: string,
  data: Record<string, unknown>
) {
  if (!db?.aIConversationState?.upsert) return;
  try {
    await db.aIConversationState.upsert({
      where: {
        organizationId_contactId_environment: {
          organizationId,
          contactId,
          environment,
        },
      },
      create: {
        organizationId,
        contactId,
        environment,
        ...data,
      },
      update: data,
      select: { id: true },
    });
  } catch (err) {
    if (!isMissingTableOrColumnError(err)) {
      console.warn("[AIChatbot] Could not update AIConversationState");
    }
  }
}

async function sendAndPersistChatbotReply(params: {
  db: DbClient;
  sendMessage: typeof sendWhatsAppMessage;
  organizationId: string;
  contactId: string;
  contactPhone: string;
  conversationId?: string | null;
  environment: WhatsAppEnvironment;
  replyText: string;
  lastInboundTimestamp: Date | null;
  templateOutsideWindow: string;
  now: Date;
}): Promise<{
  sent: boolean;
  mode: "text" | "template" | "window_closed" | "send_failed";
  messageId?: string;
  error?: string;
}> {
  const windowStatus = calculateCustomerWindow(params.lastInboundTimestamp);

  if (!windowStatus.isOpen) {
    // WhatsApp 24-hour customer service window policy enforcement:
    // NEVER send free-form AI text outside the 24-hour window.
    if (params.templateOutsideWindow.trim()) {
      const tplRes = await params.sendMessage({
        to: params.contactPhone,
        type: "template",
        template: {
          name: params.templateOutsideWindow.trim(),
          language: { code: "en_US" },
        },
        organizationId: params.organizationId,
        environment: params.environment,
      });
      if (!tplRes.success) {
        return { sent: false, mode: "send_failed", error: tplRes.error };
      }
      if (params.db?.message?.create) {
        await params.db.message
          .create({
            data: {
              contactId: params.contactId,
              organizationId: params.organizationId,
              environment: params.environment,
              wamId: tplRes.messageId || undefined,
              direction: "outbound",
              content: `[Template: ${params.templateOutsideWindow.trim()}]`,
              type: "template",
              status: "sent",
            },
            select: { id: true },
          })
          .catch(() => {});
      }
      return { sent: true, mode: "template", messageId: tplRes.messageId };
    }
    return {
      sent: false,
      mode: "window_closed",
      error: "24-hour WhatsApp customer service window is closed and no approved template is configured.",
    };
  }

  const sendRes = await params.sendMessage({
    to: params.contactPhone,
    type: "text",
    text: params.replyText,
    organizationId: params.organizationId,
    environment: params.environment,
  });

  if (!sendRes.success) {
    return { sent: false, mode: "send_failed", error: sendRes.error };
  }

  if (params.db?.message?.create) {
    await params.db.message
      .create({
        data: {
          contactId: params.contactId,
          organizationId: params.organizationId,
          environment: params.environment,
          wamId: sendRes.messageId || undefined,
          direction: "outbound",
          content: params.replyText,
          type: "text",
          status: "sent",
        },
        select: { id: true },
      })
      .catch(() => {});
  }

  if (params.conversationId && params.db?.conversation?.update) {
    await params.db.conversation
      .update({
        where: { id: params.conversationId },
        data: { lastMessageAt: params.now },
        select: { id: true },
      })
      .catch(() => {});
  }

  return { sent: true, mode: "text", messageId: sendRes.messageId };
}

/**
 * Processes an inbound WhatsApp message through the organization's AI Customer Chatbot.
 * Guarantees idempotency (duplicate webhook events never double-answer), opt-out respect,
 * human handoff enforcement, operating-hours rules, tenant-isolated KB grounding,
 * WhatsApp 24-hour window enforcement, and graceful non-AI fallback on provider failure.
 */
export async function handleInboundChatbotMessage(
  params: ChatbotInboundParams,
  deps: ChatbotDeps = {}
): Promise<ChatbotInboundOutcome> {
  const db = deps.db || prisma;
  const env = deps.env || process.env;
  const now = (deps.now || (() => new Date()))();
  const sendMessage = deps.sendMessage || sendWhatsAppMessage;

  const text = (params.messageContent || "").trim();
  if (!text) {
    return { handled: false, action: "skipped", reason: "Empty inbound message." };
  }

  // 1. Check platform & organization AI + chatbot configuration
  const globalEnabled = await isGlobalAIEnabled(db, env);
  if (!globalEnabled) {
    return { handled: false, action: "skipped", reason: "Global AI is disabled." };
  }

  const config = await getOrganizationAIConfig(params.organizationId, db, env);
  if (!config.enabled || !config.chatbotEnabled) {
    return { handled: false, action: "skipped", reason: "Organization AI chatbot is disabled." };
  }

  // 2. Duplicate webhook / idempotency guard (both in-memory and DB state)
  const dedupeKey = `${params.organizationId}:${params.environment}:${params.inboundWamId}`;
  if (processedChatbotWamIds.has(dedupeKey)) {
    return { handled: false, action: "skipped", reason: "Duplicate inbound webhook event already answered." };
  }

  const convState = await getConversationAIState(
    db,
    params.organizationId,
    params.contactId,
    params.environment
  );

  if (convState?.lastProcessedInboundWamId === params.inboundWamId) {
    recordProcessedWamId(dedupeKey);
    return { handled: false, action: "skipped", reason: "Duplicate inbound webhook event already recorded." };
  }

  // 3. Opt-out enforcement
  if (
    params.contactStatus === "opted_out" ||
    params.contactStatus === "blocked" ||
    convState?.optedOut
  ) {
    return { handled: false, action: "skipped", reason: "Contact has opted out or is blocked." };
  }

  if (isOptOutMessage(text)) {
    recordProcessedWamId(dedupeKey);
    await upsertConversationAIState(db, params.organizationId, params.contactId, params.environment, {
      optedOut: true,
      lastProcessedInboundWamId: params.inboundWamId,
    });
    if (db?.contact?.update) {
      await db.contact
        .update({
          where: { id: params.contactId },
          data: { status: "opted_out" },
          select: { id: true },
        })
        .catch(() => {});
    }
    return { handled: true, action: "opted_out", reason: "Customer opted out of automated messages." };
  }

  // 4. Existing human handoff respect: stay silent once handed off to a human
  if (convState?.handoffActive) {
    return { handled: false, action: "skipped", reason: "Conversation is actively handed off to a human agent." };
  }

  // 5. Answer mode & operating hours gating
  if (config.answerMode === "unassigned_only" && params.assignedUserId) {
    return { handled: false, action: "skipped", reason: "Conversation is assigned to a human agent." };
  }
  if (config.answerMode === "outside_hours_only") {
    const insideHours = isWithinBusinessHours(config.operatingHours, now, config.timezone);
    if (insideHours) {
      return { handled: false, action: "skipped", reason: "Within operating hours; chatbot configured for outside hours only." };
    }
  }

  // Determine 24-hour window timestamp strictly from inbound message
  let lastInboundTimestamp: Date | null = params.lastInboundTimestamp ?? null;
  if (!lastInboundTimestamp && db?.message?.findFirst) {
    try {
      const latestInbound = await db.message.findFirst({
        where: {
          contactId: params.contactId,
          organizationId: params.organizationId,
          direction: "inbound",
          environment: params.environment,
        },
        orderBy: { timestamp: "desc" },
        select: { timestamp: true },
      });
      lastInboundTimestamp = latestInbound?.timestamp ? new Date(latestInbound.timestamp) : null;
    } catch {
      lastInboundTimestamp = null;
    }
  }

  // 6. Explicit keyword human handoff BEFORE invoking AI provider (saves tokens & guarantees handoff)
  const matchedHandoffKw = config.handoffEnabled
    ? matchesHandoffKeywords(text, config.handoffKeywords)
    : null;

  if (matchedHandoffKw) {
    recordProcessedWamId(dedupeKey);
    const handoffReply = config.handoffMessage || "I am connecting you to a human team member right away.";
    const sendResult = await sendAndPersistChatbotReply({
      db,
      sendMessage,
      organizationId: params.organizationId,
      contactId: params.contactId,
      contactPhone: params.contactPhone,
      conversationId: params.conversationId,
      environment: params.environment,
      replyText: handoffReply,
      lastInboundTimestamp,
      templateOutsideWindow: config.templateOutsideWindow,
      now,
    });

    await upsertConversationAIState(db, params.organizationId, params.contactId, params.environment, {
      handoffActive: true,
      handoffReason: `Keyword handoff: ${matchedHandoffKw}`,
      handoffAt: now,
      lastProcessedInboundWamId: params.inboundWamId,
      lastBotReplyWamId: sendResult.messageId || null,
    });

    return {
      handled: true,
      action: "handoff_triggered",
      reason: `Customer requested human assistance (${matchedHandoffKw}).`,
      replyText: handoffReply,
      messageId: sendResult.messageId,
      handoffTriggered: true,
    };
  }

  // 7. Enforce 24-hour WhatsApp window BEFORE calling AI provider if closed & no template
  const windowCheck = calculateCustomerWindow(lastInboundTimestamp);
  if (!windowCheck.isOpen) {
    recordProcessedWamId(dedupeKey);
    const outsideResult = await sendAndPersistChatbotReply({
      db,
      sendMessage,
      organizationId: params.organizationId,
      contactId: params.contactId,
      contactPhone: params.contactPhone,
      conversationId: params.conversationId,
      environment: params.environment,
      replyText: "",
      lastInboundTimestamp,
      templateOutsideWindow: config.templateOutsideWindow,
      now,
    });
    await upsertConversationAIState(db, params.organizationId, params.contactId, params.environment, {
      lastProcessedInboundWamId: params.inboundWamId,
      lastBotReplyWamId: outsideResult.messageId || null,
    });
    if (outsideResult.sent && outsideResult.mode === "template") {
      return {
        handled: true,
        action: "replied_template_outside_window",
        reason: "Sent approved WhatsApp template outside 24-hour customer window.",
        messageId: outsideResult.messageId,
      };
    }
    return {
      handled: false,
      action: "skipped",
      reason: outsideResult.error || "24-hour WhatsApp window closed.",
    };
  }

  // 8. Fetch tenant-scoped KB and recent conversation history (strictly this org & contact)
  const kb = await getTenantKnowledgeContext(params.organizationId, text, db);
  let history: AIChatMessage[] = [];
  if (db?.message?.findMany) {
    try {
      const recentMsgs = await db.message.findMany({
        where: {
          organizationId: params.organizationId,
          contactId: params.contactId,
          environment: params.environment,
        },
        orderBy: { timestamp: "desc" },
        take: 8,
        select: { direction: true, content: true, wamId: true },
      });
      history = [...recentMsgs]
        .reverse()
        .filter((m) => m.wamId !== params.inboundWamId && m.content)
        .map((m) => ({
          role: m.direction === "inbound" ? ("user" as const) : ("assistant" as const),
          content: sanitizeUntrustedText(String(m.content), 800),
        }));
    } catch {
      history = [];
    }
  }

  // Mark idempotency before calling provider so concurrent duplicate webhooks cannot race
  recordProcessedWamId(dedupeKey);

  const systemPrompt = buildChatbotSystemPrompt(config, kb.renderedContext);
  const aiResult = await generateAICompletion(
    {
      organizationId: params.organizationId,
      feature: "chatbot",
      systemPrompt,
      userPrompt: wrapUntrustedCustomerText(text),
      history,
      jsonMode: true,
      maxOutputTokens: 512,
    },
    deps
  );

  // 9. Non-AI fallback if provider failed/timed out/quota exceeded
  if (!aiResult.success) {
    const fallbackText =
      config.fallbackResponse.trim() ||
      "Thank you for your message! Our team will get back to you shortly.";
    const sendResult = await sendAndPersistChatbotReply({
      db,
      sendMessage,
      organizationId: params.organizationId,
      contactId: params.contactId,
      contactPhone: params.contactPhone,
      conversationId: params.conversationId,
      environment: params.environment,
      replyText: fallbackText,
      lastInboundTimestamp,
      templateOutsideWindow: config.templateOutsideWindow,
      now,
    });
    await upsertConversationAIState(db, params.organizationId, params.contactId, params.environment, {
      lastProcessedInboundWamId: params.inboundWamId,
      lastBotReplyWamId: sendResult.messageId || null,
    });
    return {
      handled: sendResult.sent,
      action: sendResult.sent ? "replied_fallback" : "skipped",
      reason: `AI unavailable (${aiResult.errorCode || "error"}); used non-AI fallback.`,
      replyText: fallbackText,
      messageId: sendResult.messageId,
      usedFallback: true,
      aiErrorCode: aiResult.errorCode,
    };
  }

  const parsed = parseChatbotJsonOutput(aiResult.text, config.fallbackResponse);
  const triggerHandoff = config.handoffEnabled && parsed.handoffRequested;
  const finalReply = triggerHandoff
    ? parsed.reply || config.handoffMessage
    : parsed.reply;

  const sendResult = await sendAndPersistChatbotReply({
    db,
    sendMessage,
    organizationId: params.organizationId,
    contactId: params.contactId,
    contactPhone: params.contactPhone,
    conversationId: params.conversationId,
    environment: params.environment,
    replyText: finalReply,
    lastInboundTimestamp,
    templateOutsideWindow: config.templateOutsideWindow,
    now,
  });

  await upsertConversationAIState(db, params.organizationId, params.contactId, params.environment, {
    ...(triggerHandoff
      ? {
          handoffActive: true,
          handoffReason: parsed.handoffReason || "AI requested human handoff",
          handoffAt: now,
        }
      : {}),
    lastProcessedInboundWamId: params.inboundWamId,
    lastBotReplyWamId: sendResult.messageId || null,
  });

  return {
    handled: sendResult.sent,
    action: triggerHandoff ? "handoff_triggered" : sendResult.sent ? "replied_ai" : "skipped",
    reason: triggerHandoff
      ? parsed.handoffReason || "AI escalated conversation to human agent."
      : sendResult.sent
      ? "AI chatbot replied."
      : sendResult.error || "Failed to send WhatsApp reply.",
    replyText: finalReply,
    messageId: sendResult.messageId,
    handoffTriggered: triggerHandoff,
  };
}

/**
 * Interactive Chatbot Testing Playground (never sends a real WhatsApp message).
 */
export async function testChatbotReply(
  params: {
    organizationId: string;
    userId?: string | null;
    message: string;
    history?: AIChatMessage[];
    simulateWindowClosed?: boolean;
  },
  deps: AIEngineDeps = {}
) {
  const db = deps.db || prisma;
  const env = deps.env || process.env;
  const text = (params.message || "").trim();
  const config = await getOrganizationAIConfig(params.organizationId, db, env);

  if (isOptOutMessage(text)) {
    return {
      success: true,
      reply: "[No reply sent — customer message matched opt-out keyword and chatbot would pause automatically.]",
      handoffTriggered: false,
      optedOut: true,
      usedFallback: false,
      knowledgeSourcesUsed: 0,
      provider: config.provider,
      model: config.model,
      totalTokens: 0,
      estimatedCostUsd: 0,
    };
  }

  if (params.simulateWindowClosed) {
    return {
      success: true,
      reply: config.templateOutsideWindow.trim()
        ? `[24-hour window closed — would send approved WhatsApp template: "${config.templateOutsideWindow.trim()}"]`
        : "[24-hour window closed — free-form AI reply blocked; configure an approved template to re-engage.]",
      handoffTriggered: false,
      windowBlocked: true,
      usedFallback: false,
      knowledgeSourcesUsed: 0,
      provider: config.provider,
      model: config.model,
      totalTokens: 0,
      estimatedCostUsd: 0,
    };
  }

  const matchedKw = config.handoffEnabled
    ? matchesHandoffKeywords(text, config.handoffKeywords)
    : null;
  if (matchedKw) {
    return {
      success: true,
      reply: config.handoffMessage,
      handoffTriggered: true,
      handoffReason: `Matched handoff keyword: "${matchedKw}"`,
      usedFallback: false,
      knowledgeSourcesUsed: 0,
      provider: config.provider,
      model: config.model,
      totalTokens: 0,
      estimatedCostUsd: 0,
    };
  }

  const kb = await getTenantKnowledgeContext(params.organizationId, text, db);
  const systemPrompt = buildChatbotSystemPrompt(config, kb.renderedContext);

  const aiResult = await generateAICompletion(
    {
      organizationId: params.organizationId,
      userId: params.userId,
      feature: "chatbot_test",
      systemPrompt,
      userPrompt: wrapUntrustedCustomerText(text),
      history: (params.history || []).slice(-8),
      jsonMode: true,
      maxOutputTokens: 512,
      bypassOrgEnabledCheck: true, // Allow testing before activating live chatbot
    },
    deps
  );

  if (!aiResult.success) {
    return {
      success: false,
      error: aiResult.error || "AI test request failed.",
      errorCode: aiResult.errorCode,
      fallbackPreview: config.fallbackResponse,
      provider: aiResult.provider,
      model: aiResult.model,
      knowledgeSourcesUsed: kb.entries.length + kb.documents.length,
    };
  }

  const parsed = parseChatbotJsonOutput(aiResult.text, config.fallbackResponse);
  return {
    success: true,
    reply: parsed.reply,
    handoffTriggered: config.handoffEnabled && parsed.handoffRequested,
    handoffReason: parsed.handoffReason,
    usedFallback: false,
    knowledgeSourcesUsed: kb.entries.length + kb.documents.length,
    provider: aiResult.provider,
    model: aiResult.model,
    totalTokens: aiResult.totalTokens,
    estimatedCostUsd: aiResult.estimatedCostUsd,
    latencyMs: aiResult.latencyMs,
  };
}
