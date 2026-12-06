import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import {
  resolveOrganizationAndConnectionForWebhook,
  downloadWhatsAppMedia,
  WhatsAppEnvironment,
} from "@/lib/whatsapp";
import { dispatchAutomationEvent } from "@/lib/automation-engine";
import { handleInboundChatbotMessage } from "@/lib/ai-chatbot";
import { isMissingTableOrColumnError } from "@/lib/db-errors";
import {
  ALLOWED_MEDIA_SPECS,
  buildTenantStorageKey,
  getMediaStorageHealth,
  getOrganizationStorageQuota,
  sanitizeMediaFileName,
  uploadPrivateMediaObject,
} from "@/lib/media-storage";
import {
  extractPrismaErrorCode,
  logInboxDiagnostic,
  persistIncomingWebhookMessage,
  processWebhookStatusUpdate,
} from "@/lib/inbox-service";
import crypto from "crypto";

export function verifyMetaSignature(
  rawBody: string,
  signatureHeader: string | null,
  appSecret?: string,
  nodeEnv: string | undefined = process.env.NODE_ENV
): boolean {
  if (!appSecret || appSecret.trim() === "") {
    if (nodeEnv === "production") {
      console.error(
        "[Meta Webhook] FATAL: META_APP_SECRET is missing in production. Rejecting webhook request (fail-closed)."
      );
      return false;
    }
    return true; // Pass through if app secret not configured in local/dev environment
  }
  if (!signatureHeader || !signatureHeader.startsWith("sha256=")) {
    return false;
  }
  const signature = signatureHeader.substring(7);
  const expectedSignature = crypto
    .createHmac("sha256", appSecret.trim())
    .update(rawBody)
    .digest("hex");
  try {
    const sigBuf = Buffer.from(signature, "hex");
    const expBuf = Buffer.from(expectedSignature, "hex");
    if (sigBuf.length !== expBuf.length) return false;
    return crypto.timingSafeEqual(sigBuf, expBuf);
  } catch {
    return false;
  }
}

/**
 * Meta WhatsApp Webhook Verification (GET)
 * Meta calls this with hub.mode, hub.verify_token, and hub.challenge
 */
export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const mode = searchParams.get("hub.mode");
  const token = searchParams.get("hub.verify_token");
  const challenge = searchParams.get("hub.challenge");

  const envVerifyToken =
    process.env.META_WEBHOOK_VERIFY_TOKEN ||
    process.env.META_VERIFY_TOKEN ||
    "wafilow_webhook_token_secure_9921";

  let tokenValid = token === envVerifyToken;
  if (!tokenValid && token) {
    const org = await prisma.organization.findFirst({
      where: { webhookVerifyToken: token },
      select: { id: true },
    });
    if (org) tokenValid = true;
  }

  if (mode === "subscribe" && token && tokenValid) {
    console.log("[Meta Webhook] Successfully verified webhook subscription challenge.");
    return new NextResponse(challenge, {
      status: 200,
      headers: { "Content-Type": "text/plain" },
    });
  }

  console.warn("[Meta Webhook] Verification token mismatch.");
  return new NextResponse("Forbidden", { status: 403 });
}

interface MetaWebhookMessage {
  from?: string;
  id: string;
  timestamp?: string;
  type?: string;
  recipient_id?: string;
  to?: string;
  text?: { body: string };
  button?: { text: string; payload?: string };
  interactive?: {
    button_reply?: { title: string; id: string };
    list_reply?: { title: string; id: string };
  };
  image?: { id?: string; mime_type?: string; sha256?: string; caption?: string };
  audio?: { id?: string; mime_type?: string };
  video?: { id?: string; mime_type?: string; caption?: string };
  document?: { id?: string; filename?: string; mime_type?: string; caption?: string };
  history_context?: { status?: string };
}

interface MetaWebhookContact {
  profile?: { name?: string };
  wa_id: string;
}

interface MetaWebhookStatus {
  id: string; // wamId
  status: "sent" | "delivered" | "read" | "failed";
  timestamp: string;
  recipient_id: string;
  errors?: Array<{ code: number; title: string; message?: string }>;
}

interface MetaHistoryThread {
  id?: string;
  messages?: MetaWebhookMessage[];
}

interface MetaHistoryChunk {
  metadata?: { phase?: number; chunk_order?: number; progress?: number };
  threads?: MetaHistoryThread[];
  errors?: Array<{ code?: number; title?: string; message?: string }>;
}

interface MetaAppStateSyncEntry {
  type?: string;
  contact?: {
    full_name?: string;
    first_name?: string;
    phone_number?: string;
    wa_id?: string;
  };
  action?: "add" | "remove" | "edit" | string;
  metadata?: { timestamp?: string };
}

interface MetaWebhookChangeValue {
  messaging_product?: string;
  metadata?: {
    display_phone_number?: string;
    phone_number_id?: string;
  };
  contacts?: MetaWebhookContact[];
  messages?: MetaWebhookMessage[];
  message_echoes?: MetaWebhookMessage[];
  statuses?: MetaWebhookStatus[];
  history?: MetaHistoryChunk[];
  state_sync?: MetaAppStateSyncEntry[];
}

const SUPPORTED_WEBHOOK_FIELDS = new Set([
  "messages",
  "smb_message_echoes",
  "history",
  "smb_app_state_sync",
]);

function extractMessageContent(msg: MetaWebhookMessage): string {
  if (msg.type === "text") {
    return msg.text?.body || "";
  }
  if (msg.type === "button") {
    return msg.button?.text || "[Button reply]";
  }
  if (msg.type === "interactive") {
    return (
      msg.interactive?.button_reply?.title ||
      msg.interactive?.list_reply?.title ||
      "[Interactive reply]"
    );
  }
  if (msg.type === "image") {
    return msg.image?.caption || "[Image]";
  }
  if (msg.type === "video") {
    return msg.video?.caption || "[Video]";
  }
  if (msg.type === "audio") {
    return "[Voice / Audio message]";
  }
  if (msg.type === "document") {
    return msg.document?.filename || "[Document]";
  }
  return `[${msg.type || "WhatsApp message"}]`;
}

function extractMessageMediaMetadata(msg: MetaWebhookMessage): {
  mediaId?: string;
  mediaMimeType?: string;
  mediaFileName?: string;
} {
  if (msg.type === "image" && msg.image?.id) {
    return {
      mediaId: msg.image.id,
      mediaMimeType: msg.image.mime_type,
      mediaFileName: `image-${msg.image.id.slice(-8)}.jpg`,
    };
  }
  if (msg.type === "audio" && msg.audio?.id) {
    return {
      mediaId: msg.audio.id,
      mediaMimeType: msg.audio.mime_type,
      mediaFileName: `audio-${msg.audio.id.slice(-8)}.ogg`,
    };
  }
  if (msg.type === "video" && msg.video?.id) {
    return {
      mediaId: msg.video.id,
      mediaMimeType: msg.video.mime_type,
      mediaFileName: `video-${msg.video.id.slice(-8)}.mp4`,
    };
  }
  if (msg.type === "document" && msg.document?.id) {
    return {
      mediaId: msg.document.id,
      mediaMimeType: msg.document.mime_type,
      mediaFileName: msg.document.filename || `document-${msg.document.id.slice(-8)}`,
    };
  }
  return {};
}

async function archiveInboundMediaToPrivateLibrary(params: {
  orgId: string;
  environment: string;
  mediaId: string;
  declaredMimeType?: string;
  declaredFileName?: string;
}): Promise<{ mediaAssetId: string; mimeType: string; fileName: string } | null> {
  const health = getMediaStorageHealth();
  if (!health.configured) return null;

  try {
    const downloaded = await downloadWhatsAppMedia({
      organizationId: params.orgId,
      environment: params.environment,
      mediaId: params.mediaId,
    });
    if (!downloaded.success || !downloaded.buffer) return null;

    const mimeType = (downloaded.mimeType || params.declaredMimeType || "")
      .split(";")[0]
      .trim()
      .toLowerCase();
    const spec = ALLOWED_MEDIA_SPECS[mimeType];
    if (!spec || downloaded.buffer.length > spec.maxBytes) {
      return null;
    }

    const usage = await getOrganizationStorageQuota(params.orgId);
    if (usage.usedBytes + downloaded.buffer.length > usage.limitBytes) {
      return null;
    }

    const fallbackExt = spec.extensions[0] || "bin";
    const baseName = params.declaredFileName || `${spec.mediaType}-${params.mediaId.slice(-8)}.${fallbackExt}`;
    const safeFileName = sanitizeMediaFileName(
      baseName.includes(".") ? baseName : `${baseName}.${fallbackExt}`
    );

    const storageKey = buildTenantStorageKey(params.orgId, fallbackExt);
    const stored = await uploadPrivateMediaObject({
      organizationId: params.orgId,
      storageKey,
      buffer: downloaded.buffer,
      mimeType,
    });

    const created = await prisma.mediaAsset.create({
      data: {
        organizationId: params.orgId,
        fileName: safeFileName,
        mimeType,
        mediaType: spec.mediaType,
        fileSize: downloaded.buffer.length,
        folder: "Inbound WhatsApp",
        storageProvider: stored.provider,
        storageKey: stored.storageKey,
      },
      select: { id: true },
    });

    return {
      mediaAssetId: created.id,
      mimeType,
      fileName: safeFileName,
    };
  } catch (err) {
    if (!isMissingTableOrColumnError(err)) {
      console.warn("[Meta Webhook] Best-effort inbound media archive skipped:", err);
    }
    return null;
  }
}

function normalizeWaDigits(raw?: string): string {
  if (!raw) return "";
  return raw.replace(/\D/g, "").trim();
}

/**
 * Persists a single normalized message with optional private media archival,
 * deduplication, schema-safe selects, and strict tenant/environment isolation.
 */
async function persistWebhookMessage(params: {
  wamId: string;
  orgId: string;
  environment: string;
  targetCustomerPhone: string;
  contactName: string;
  direction: "inbound" | "outbound";
  contentText: string;
  msgType: string;
  status: string;
  msgTimestamp: Date;
  contactTag: string;
  mediaId?: string;
  mediaMimeType?: string;
  mediaFileName?: string;
  archiveInboundMedia?: boolean;
}) {
  let archivedMediaAssetId: string | undefined;
  let resolvedMediaMimeType = params.mediaMimeType;
  let resolvedMediaFileName = params.mediaFileName;

  if (params.archiveInboundMedia && params.direction === "inbound" && params.mediaId) {
    const archived = await archiveInboundMediaToPrivateLibrary({
      orgId: params.orgId,
      environment: params.environment,
      mediaId: params.mediaId,
      declaredMimeType: params.mediaMimeType,
      declaredFileName: params.mediaFileName,
    });
    if (archived) {
      archivedMediaAssetId = archived.mediaAssetId;
      resolvedMediaMimeType = archived.mimeType;
      resolvedMediaFileName = archived.fileName;
    }
  }

  return persistIncomingWebhookMessage({
    wamId: params.wamId,
    orgId: params.orgId,
    environment: params.environment,
    targetCustomerPhone: params.targetCustomerPhone,
    contactName: params.contactName,
    direction: params.direction,
    contentText: params.contentText,
    msgType: params.msgType,
    status: params.status,
    msgTimestamp: params.msgTimestamp,
    contactTag: params.contactTag,
    mediaAssetId: archivedMediaAssetId,
    mediaId: params.mediaId,
    mediaMimeType: resolvedMediaMimeType,
    mediaFileName: resolvedMediaFileName,
  });
}

/**
 * Meta WhatsApp Webhook Event Ingestion (POST)
 * Handles:
 * - `messages` (inbound customer messages + delivery/read/failed statuses)
 * - `smb_message_echoes` (Coexistence outbound echoes sent from WhatsApp Business App)
 * - `history` (Coexistence chat history sync chunks after onboarding)
 * - `smb_app_state_sync` (Coexistence contact/app state synchronization)
 *
 * Strictly enforces HMAC SHA-256 verification, deduplication, and multi-tenant isolation.
 */
export async function POST(req: NextRequest) {
  try {
    const rawBody = await req.text();
    if (!rawBody) {
      return NextResponse.json({ status: "empty_payload" }, { status: 200 });
    }

    const appSecret = process.env.META_APP_SECRET || process.env.FACEBOOK_APP_SECRET;
    const signature = req.headers.get("x-hub-signature-256");
    if (!verifyMetaSignature(rawBody, signature, appSecret)) {
      console.warn("[Meta Webhook] Invalid or missing X-Hub-Signature-256 header. Rejecting.");
      return new NextResponse("Unauthorized: Invalid Webhook Signature", { status: 401 });
    }

    const body = JSON.parse(rawBody);

    if (body.object !== "whatsapp_business_account") {
      return NextResponse.json({ status: "ignored_non_waba_event" }, { status: 200 });
    }

    const entries = body.entry || [];
    let persistenceErrors = 0;

    for (const entry of entries) {
      const wabaId: string | undefined = entry.id;
      const changes = entry.changes || [];

      for (const change of changes) {
        if (!SUPPORTED_WEBHOOK_FIELDS.has(change.field)) continue;

        const val: MetaWebhookChangeValue = change.value || {};
        const phoneNumberId = val.metadata?.phone_number_id;
        const businessDisplayDigits = normalizeWaDigits(val.metadata?.display_phone_number);

        // 1. Resolve Organization & Environment strictly: NEVER attach to arbitrary first organization
        const resolved = await resolveOrganizationAndConnectionForWebhook(phoneNumberId, wabaId);
        if (!resolved) {
          logInboxDiagnostic("warn", "webhook_connection_unmapped", {
            field: change.field,
            phoneNumberId: phoneNumberId ?? null,
            wabaId: wabaId ?? null,
            reason: "No WhatsApp connection or organization matched incoming webhook metadata",
          });
          continue;
        }

        const orgId = resolved.id;
        const environment = resolved.environment;

        // 2. Process Status Updates (sent, delivered, read, failed)
        if (val.statuses && Array.isArray(val.statuses)) {
          for (const statusObj of val.statuses) {
            const wamId = statusObj.id;
            const newStatus = statusObj.status;
            const errorMessage = statusObj.errors?.[0]?.message || statusObj.errors?.[0]?.title;

            try {
              await processWebhookStatusUpdate({
                wamId,
                orgId,
                environment,
                newStatus,
                errorMessage,
              });
            } catch (statusErr) {
              persistenceErrors += 1;
              logInboxDiagnostic("error", "webhook_status_update_failed", {
                organizationId: orgId,
                environment,
                wamId,
                field: change.field,
                errorCode: extractPrismaErrorCode(statusErr),
                reason: "Failed to persist outbound message status update",
              });
            }
          }
        }

        // 3. Process `messages` & `smb_message_echoes`
        if (change.field === "messages" || change.field === "smb_message_echoes") {
          const incomingMessages = val.messages || val.message_echoes || [];
          if (Array.isArray(incomingMessages) && incomingMessages.length > 0) {
            for (const msg of incomingMessages) {
              if (!msg?.id) continue;

              const isEcho = change.field === "smb_message_echoes" || Boolean(msg.recipient_id);
              const rawTargetPhone = isEcho
                ? msg.recipient_id || msg.to || msg.from
                : msg.from;
              const targetCustomerPhone = normalizeWaDigits(rawTargetPhone);
              if (!targetCustomerPhone) continue;

              const contactProfile = val.contacts?.find(
                (c) => normalizeWaDigits(c.wa_id) === targetCustomerPhone
              );
              const contactName = contactProfile?.profile?.name || `+${targetCustomerPhone}`;
              const msgTimestamp = msg.timestamp
                ? new Date(Number(msg.timestamp) * 1000)
                : new Date();

              try {
                const contentText = extractMessageContent(msg);
                const mediaMeta = extractMessageMediaMetadata(msg);
                const persisted = await persistWebhookMessage({
                  wamId: msg.id,
                  orgId,
                  environment,
                  targetCustomerPhone,
                  contactName,
                  direction: isEcho ? "outbound" : "inbound",
                  contentText,
                  msgType: msg.type || "text",
                  status: "delivered",
                  msgTimestamp,
                  contactTag:
                    environment === "sandbox"
                      ? "Sandbox Inbound"
                      : isEcho
                      ? "WhatsApp Coexistence Echo"
                      : "WhatsApp Inbound",
                  mediaId: mediaMeta.mediaId,
                  mediaMimeType: mediaMeta.mediaMimeType,
                  mediaFileName: mediaMeta.mediaFileName,
                  archiveInboundMedia: !isEcho,
                });

                // Dispatch tenant-scoped automations ONLY for fresh, non-duplicate inbound messages
                if (!persisted.skipped && !isEcho && persisted.contactId) {
                  const envTyped: WhatsAppEnvironment =
                    environment === "sandbox" ? "sandbox" : "production";

                  if (persisted.isNewContact) {
                    await dispatchAutomationEvent({
                      organizationId: orgId,
                      environment: envTyped,
                      triggerType: "new_contact",
                      eventId: `contact:${persisted.contactId}`,
                      contactId: persisted.contactId,
                      conversationId: persisted.conversationId,
                      messageContent: contentText,
                      messageType: msg.type || "text",
                    }).catch((autoErr) => {
                      logInboxDiagnostic("error", "webhook_automation_dispatch_failed", {
                        organizationId: orgId,
                        environment,
                        contactId: persisted.contactId,
                        wamId: msg.id,
                        errorCode: extractPrismaErrorCode(autoErr),
                        reason: "new_contact automation dispatch failed",
                      });
                    });
                  }

                  await dispatchAutomationEvent({
                    organizationId: orgId,
                    environment: envTyped,
                    triggerType: "incoming_message",
                    eventId: msg.id,
                    contactId: persisted.contactId,
                    conversationId: persisted.conversationId,
                    messageContent: contentText,
                    messageType: msg.type || "text",
                  }).catch((autoErr) => {
                    logInboxDiagnostic("error", "webhook_automation_dispatch_failed", {
                      organizationId: orgId,
                      environment,
                      contactId: persisted.contactId,
                      wamId: msg.id,
                      errorCode: extractPrismaErrorCode(autoErr),
                      reason: "incoming_message automation dispatch failed",
                    });
                  });

                  // Invoke tenant-scoped AI Customer Chatbot (idempotent, handoff- & 24h-window-aware)
                  await handleInboundChatbotMessage({
                    organizationId: orgId,
                    contactId: persisted.contactId,
                    contactPhone: targetCustomerPhone,
                    conversationId: persisted.conversationId,
                    environment: envTyped,
                    inboundWamId: msg.id,
                    messageContent: contentText,
                    lastInboundTimestamp: msgTimestamp,
                  }).catch((aiErr) => {
                    logInboxDiagnostic("error", "webhook_ai_chatbot_failed", {
                      organizationId: orgId,
                      environment,
                      contactId: persisted.contactId,
                      wamId: msg.id,
                      errorCode: extractPrismaErrorCode(aiErr),
                      reason: "AI chatbot inbound handling failed safely",
                    });
                  });
                }
              } catch (saveErr) {
                persistenceErrors += 1;
                logInboxDiagnostic("error", "webhook_persistence_failed", {
                  organizationId: orgId,
                  environment,
                  wamId: msg.id,
                  field: change.field,
                  errorCode: extractPrismaErrorCode(saveErr),
                  reason: "Failed to persist incoming WhatsApp message",
                });
              }
            }
          }
        }

        // 4. Process Coexistence `history` synchronization events
        if (change.field === "history" && Array.isArray(val.history)) {
          for (const chunk of val.history) {
            if (!chunk?.threads || !Array.isArray(chunk.threads)) continue;

            for (const thread of chunk.threads) {
              const threadContactDigits = normalizeWaDigits(thread.id);
              const threadMessages = Array.isArray(thread.messages) ? thread.messages : [];

              for (const msg of threadMessages) {
                if (!msg?.id) continue;

                const fromDigits = normalizeWaDigits(msg.from);
                const toDigits = normalizeWaDigits(msg.to || msg.recipient_id);
                const isOutbound =
                  (Boolean(businessDisplayDigits) && fromDigits === businessDisplayDigits) ||
                  (Boolean(threadContactDigits) &&
                    Boolean(fromDigits) &&
                    fromDigits !== threadContactDigits);

                const targetCustomerPhone =
                  threadContactDigits || (isOutbound ? toDigits : fromDigits);
                if (!targetCustomerPhone) continue;

                const rawStatus = msg.history_context?.status?.toLowerCase();
                const normalizedStatus =
                  rawStatus === "read" || rawStatus === "played"
                    ? "read"
                    : rawStatus === "sent"
                    ? "sent"
                    : rawStatus === "error" || rawStatus === "failed"
                    ? "failed"
                    : "delivered";

                const msgTimestamp = msg.timestamp
                  ? new Date(Number(msg.timestamp) * 1000)
                  : new Date();

                try {
                  await persistWebhookMessage({
                    wamId: msg.id,
                    orgId,
                    environment,
                    targetCustomerPhone,
                    contactName: `+${targetCustomerPhone}`,
                    direction: isOutbound ? "outbound" : "inbound",
                    contentText: extractMessageContent(msg),
                    msgType: msg.type || "text",
                    status: normalizedStatus,
                    msgTimestamp,
                    contactTag: "WhatsApp History Sync",
                  });
                } catch (historyErr) {
                  persistenceErrors += 1;
                  logInboxDiagnostic("error", "webhook_history_persistence_failed", {
                    organizationId: orgId,
                    environment,
                    wamId: msg.id,
                    field: change.field,
                    errorCode: extractPrismaErrorCode(historyErr),
                    reason: "Failed to persist history sync message",
                  });
                }
              }
            }
          }
        }

        // 5. Process Coexistence `smb_app_state_sync` contact state events
        if (change.field === "smb_app_state_sync" && Array.isArray(val.state_sync)) {
          for (const syncItem of val.state_sync) {
            if (!syncItem?.contact) continue;
            const phoneDigits = normalizeWaDigits(
              syncItem.contact.phone_number || syncItem.contact.wa_id
            );
            if (!phoneDigits) continue;

            const action = (syncItem.action || "add").toLowerCase();
            const syncedName =
              syncItem.contact.full_name?.trim() ||
              syncItem.contact.first_name?.trim() ||
              `+${phoneDigits}`;

            try {
              const existingContact = await prisma.contact.findUnique({
                where: { phoneNumber: phoneDigits },
                select: { id: true, organizationId: true, name: true, environment: true },
              });

              if (existingContact?.organizationId && existingContact.organizationId !== orgId) {
                logInboxDiagnostic("warn", "webhook_org_mismatch", {
                  organizationId: orgId,
                  environment,
                  contactId: existingContact.id,
                  field: change.field,
                  reason: "Skipping smb_app_state_sync for contact belonging to another organization",
                });
                continue;
              }

              if (action === "remove") {
                if (existingContact) {
                  await prisma.contact.update({
                    where: { id: existingContact.id },
                    data: { status: "archived", updatedAt: new Date() },
                    select: { id: true },
                  });
                }
              } else if (existingContact) {
                const nextContactEnv =
                  existingContact.environment === "production" ? "production" : environment;
                await prisma.contact.update({
                  where: { id: existingContact.id },
                  data: {
                    name: syncedName,
                    waId: phoneDigits,
                    status: "active",
                    organizationId: orgId,
                    environment: nextContactEnv,
                    updatedAt: new Date(),
                  },
                  select: { id: true },
                });
              } else {
                await prisma.contact.create({
                  data: {
                    name: syncedName,
                    phoneNumber: phoneDigits,
                    waId: phoneDigits,
                    status: "active",
                    organizationId: orgId,
                    environment,
                    tags: "WhatsApp Business App Sync",
                  },
                  select: { id: true },
                });
              }
            } catch (syncErr) {
              persistenceErrors += 1;
              logInboxDiagnostic("error", "webhook_state_sync_persistence_failed", {
                organizationId: orgId,
                environment,
                field: change.field,
                errorCode: extractPrismaErrorCode(syncErr),
                reason: "Failed to persist smb_app_state_sync contact update",
              });
            }
          }
        }
      }
    }

    if (persistenceErrors > 0) {
      return NextResponse.json(
        { status: "PERSISTENCE_ERROR", failedCount: persistenceErrors },
        { status: 500 }
      );
    }

    return NextResponse.json({ status: "EVENT_RECEIVED" }, { status: 200 });
  } catch (error) {
    logInboxDiagnostic("error", "webhook_processing_error", {
      errorCode: extractPrismaErrorCode(error),
      reason: "Unhandled webhook processing error",
    });
    return NextResponse.json({ status: "ERROR_LOGGED" }, { status: 500 });
  }
}
