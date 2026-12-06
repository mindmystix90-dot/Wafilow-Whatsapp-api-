import { NextRequest, NextResponse } from "next/server";
import {
  normalizePhoneNumber,
  sendWhatsAppMessage,
  uploadMediaToWhatsApp,
  getWhatsAppConnection,
  validateEnvironment,
  WhatsAppEnvironment,
  calculateCustomerWindow,
} from "@/lib/whatsapp";
import { prisma } from "@/lib/prisma";
import { requireActiveUserSession, handleAuthError } from "@/lib/admin-auth";
import { evaluateReleaseGate } from "@/lib/release-gate";
import { isMissingTableOrColumnError } from "@/lib/db-errors";
import {
  readPrivateMediaObject,
  validateMediaUpload,
  getMediaStorageHealth,
  getOrganizationStorageQuota,
  buildTenantStorageKey,
  uploadPrivateMediaObject,
  sanitizeMediaFileName,
  MediaCategory,
} from "@/lib/media-storage";
import {
  buildMessageMediaPreviewUrl,
  createMessageSchemaSafe,
  listConversationMessages,
  logInboxDiagnostic,
  upsertConversationTimestampSchemaSafe,
} from "@/lib/inbox-service";

export const dynamic = "force-dynamic";

type OutboundMessageType = "text" | "template" | "image" | "audio" | "video" | "document";

function isMediaMessageType(t: string): t is MediaCategory {
  return t === "image" || t === "audio" || t === "video" || t === "document";
}

/**
 * GET /api/whatsapp/messages
 * Retrieves real messages from the database for a specific contact and environment,
 * along with the 24-hour customer service window status strictly derived from the latest inbound message.
 * Uses explicit selects and falls back cleanly if optional media columns are not yet migrated.
 */
export async function GET(req: NextRequest) {
  try {
    const sessionUser = await requireActiveUserSession();
    const orgId = sessionUser.organizationId;

    const { searchParams } = new URL(req.url);
    const contactId = searchParams.get("contactId");
    const rawEnv = searchParams.get("environment") || "production";
    const page = searchParams.get("page") ? Number(searchParams.get("page")) : undefined;
    const limit = searchParams.get("limit") ? Number(searchParams.get("limit")) : undefined;

    let environment: WhatsAppEnvironment = "production";
    try {
      environment = validateEnvironment(rawEnv);
    } catch {
      logInboxDiagnostic("warn", "messages_invalid_environment", {
        organizationId: orgId,
        contactId,
        environment: rawEnv,
        reason: "Invalid environment parameter; defaulting to production",
      });
      environment = "production";
    }

    if (!contactId) {
      return NextResponse.json(
        { success: false, error: "contactId query parameter is required" },
        { status: 400 }
      );
    }

    const result = await listConversationMessages({
      organizationId: orgId,
      contactId,
      environment,
      page,
      limit,
    });

    if (!result.ok) {
      return NextResponse.json(
        { success: false, error: result.error },
        { status: result.status }
      );
    }

    return NextResponse.json({
      success: true,
      environment: result.data.environment,
      customerWindow: result.data.customerWindow,
      messages: result.data.messages,
      pagination: result.data.pagination,
      mediaColumnsAvailable: result.data.mediaColumnsAvailable,
    });
  } catch (error: unknown) {
    return handleAuthError(error);
  }
}

/**
 * POST /api/whatsapp/messages
 * Sends a real message (text, template, image, audio, video, or document) via WhatsApp Cloud API.
 * Supports JSON payloads (including `mediaAssetId` from the tenant's Media Library)
 * as well as multipart/form-data direct media uploads from the Live Inbox.
 * Strictly marks `sent` ONLY after Meta confirms acceptance (`messages[0].id`).
 */
export async function POST(req: NextRequest) {
  try {
    const sessionUser = await requireActiveUserSession();
    const sessionOrgId = sessionUser.organizationId;

    const gateCheck = await evaluateReleaseGate({
      scope: "outbound",
      userRole: sessionUser.userRole,
      organizationId: sessionOrgId,
    });
    if (!gateCheck.allowed) {
      return NextResponse.json(
        {
          success: false,
          error:
            gateCheck.reason ||
            "Outbound messaging is temporarily paused for maintenance.",
          errorType: "maintenance",
        },
        { status: gateCheck.statusCode }
      );
    }

    const contentTypeHeader = req.headers.get("content-type") || "";
    let contactId: string | undefined;
    let text = "";
    let to: string | undefined;
    let rawType = "text";
    let template: { name: string; language?: { code: string }; components?: unknown[] } | undefined;
    let rawEnv = "production";
    let mediaAssetId: string | undefined;
    let uploadedFile: File | null = null;
    let saveToLibrary = true;

    if (contentTypeHeader.includes("multipart/form-data")) {
      const formData = await req.formData();
      contactId = String(formData.get("contactId") || "").trim() || undefined;
      to = String(formData.get("to") || "").trim() || undefined;
      text = String(formData.get("caption") || formData.get("text") || "").trim();
      rawType = String(formData.get("type") || "").trim().toLowerCase();
      rawEnv = String(formData.get("environment") || "production").trim();
      saveToLibrary = String(formData.get("saveToLibrary") ?? "true") !== "false";
      const fileField = formData.get("file");
      if (fileField instanceof File) {
        uploadedFile = fileField;
      }
    } else {
      const body = await req.json().catch(() => ({}));
      contactId = typeof body.contactId === "string" ? body.contactId.trim() : undefined;
      to = typeof body.to === "string" ? body.to.trim() : undefined;
      text = typeof body.caption === "string"
        ? body.caption
        : typeof body.text === "string"
        ? body.text
        : "";
      rawType = typeof body.type === "string" ? body.type.trim().toLowerCase() : "text";
      template = body.template;
      rawEnv = typeof body.environment === "string" ? body.environment : "production";
      mediaAssetId = typeof body.mediaAssetId === "string" ? body.mediaAssetId.trim() : undefined;
    }

    let environment: WhatsAppEnvironment;
    try {
      environment = validateEnvironment(rawEnv);
    } catch (envErr) {
      return NextResponse.json(
        { success: false, error: envErr instanceof Error ? envErr.message : "Invalid environment" },
        { status: 400 }
      );
    }

    // Resolve Contact with strict tenant ownership check
    let contact: {
      id: string;
      phoneNumber: string;
      organizationId: string | null;
      environment: string;
    } | null = null;
    const contactSelect = {
      id: true,
      phoneNumber: true,
      organizationId: true,
      environment: true,
    };

    if (contactId) {
      contact = await prisma.contact.findUnique({
        where: { id: contactId },
        select: contactSelect,
      });
    } else if (to) {
      const norm = normalizePhoneNumber(to);
      if (!norm.valid) {
        return NextResponse.json(
          { success: false, error: norm.error },
          { status: 400 }
        );
      }
      const existingByPhone = await prisma.contact.findUnique({
        where: { phoneNumber: norm.digits },
        select: contactSelect,
      });
      if (
        existingByPhone &&
        existingByPhone.organizationId &&
        existingByPhone.organizationId !== sessionOrgId
      ) {
        return NextResponse.json(
          { success: false, error: "This phone number is already registered to another workspace." },
          { status: 409 }
        );
      }

      if (existingByPhone) {
        const nextContactEnv =
          existingByPhone.environment === "production" ? "production" : environment;
        contact = await prisma.contact.update({
          where: { id: existingByPhone.id },
          data: {
            organizationId: sessionOrgId,
            environment: nextContactEnv,
          },
          select: contactSelect,
        });
      } else {
        contact = await prisma.contact.create({
          data: {
            name: norm.formatted,
            phoneNumber: norm.digits,
            waId: norm.digits,
            status: "active",
            organizationId: sessionOrgId,
            environment,
          },
          select: contactSelect,
        });
      }
    }

    if (!contact) {
      return NextResponse.json(
        { success: false, error: "Contact not found. Please provide a valid contactId or recipient phone number." },
        { status: 404 }
      );
    }

    if (!contact.organizationId || contact.organizationId !== sessionOrgId) {
      return NextResponse.json(
        { success: false, error: "Access denied to contact in another workspace" },
        { status: 403 }
      );
    }

    const config = await getWhatsAppConnection(sessionOrgId, environment);
    if (!config.isConfigured) {
      return NextResponse.json(
        {
          success: false,
          error: `Your ${environment.toUpperCase()} WhatsApp Business account is not connected yet. Please connect WhatsApp in Settings.`,
          environment,
        },
        { status: 400 }
      );
    }

    // Determine and validate message type + media inputs
    let resolvedType: OutboundMessageType = "text";
    let resolvedMediaBuffer: Buffer | null = null;
    let resolvedMediaMimeType: string | null = null;
    let resolvedMediaFileName: string | null = null;
    let resolvedMediaAssetId: string | null = null;

    if (uploadedFile) {
      const arrayBuf = await uploadedFile.arrayBuffer();
      const buffer = Buffer.from(arrayBuf);
      const validation = validateMediaUpload({
        fileName: uploadedFile.name || "attachment",
        mimeType: uploadedFile.type || "application/octet-stream",
        fileSize: buffer.length,
        buffer,
      });

      if (!validation.valid || !validation.mediaType || !validation.normalizedMime || !validation.sanitizedFileName) {
        return NextResponse.json(
          { success: false, error: validation.error || "Unsupported or invalid media file." },
          { status: 400 }
        );
      }

      resolvedType = validation.mediaType;
      resolvedMediaBuffer = buffer;
      resolvedMediaMimeType = validation.normalizedMime;
      resolvedMediaFileName = validation.sanitizedFileName;

      // Persist to tenant's private Media Library if object storage is configured and within quota
      if (saveToLibrary) {
        const storageHealth = getMediaStorageHealth();
        if (storageHealth.configured) {
          try {
            const usage = await getOrganizationStorageQuota(sessionOrgId);
            if (usage.usedBytes + buffer.length <= usage.limitBytes) {
              const storageKey = buildTenantStorageKey(
                sessionOrgId,
                validation.extension || "bin"
              );
              const stored = await uploadPrivateMediaObject({
                organizationId: sessionOrgId,
                storageKey,
                buffer,
                mimeType: validation.normalizedMime,
              });
              const createdAsset = await prisma.mediaAsset.create({
                data: {
                  organizationId: sessionOrgId,
                  uploadedByUserId: sessionUser.userId,
                  fileName: validation.sanitizedFileName,
                  mimeType: validation.normalizedMime,
                  mediaType: validation.mediaType,
                  fileSize: buffer.length,
                  folder: "Inbox Uploads",
                  storageProvider: stored.provider,
                  storageKey: stored.storageKey,
                },
                select: { id: true },
              });
              resolvedMediaAssetId = createdAsset.id;
            }
          } catch (persistErr) {
            if (!isMissingTableOrColumnError(persistErr)) {
              console.warn("[WhatsApp Media] Could not archive direct inbox upload to Media Library:", persistErr);
            }
          }
        }
      }
    } else if (mediaAssetId) {
      let asset = null;
      try {
        asset = await prisma.mediaAsset.findFirst({
          where: { id: mediaAssetId, organizationId: sessionOrgId },
        });
      } catch (err) {
        if (isMissingTableOrColumnError(err)) {
          return NextResponse.json(
            { success: false, error: "Media Library requires the latest database migration." },
            { status: 503 }
          );
        }
        throw err;
      }

      if (!asset) {
        return NextResponse.json(
          { success: false, error: "Selected media file was not found in your Media Library." },
          { status: 404 }
        );
      }

      if (!isMediaMessageType(asset.mediaType)) {
        return NextResponse.json(
          { success: false, error: `Unsupported media category: ${asset.mediaType}` },
          { status: 400 }
        );
      }

      try {
        resolvedMediaBuffer = await readPrivateMediaObject({
          organizationId: sessionOrgId,
          storageKey: asset.storageKey,
          storageProvider: asset.storageProvider,
        });
      } catch (readErr) {
        console.error("[WhatsApp Media] Private storage read failed:", readErr);
        return NextResponse.json(
          { success: false, error: "Could not read this media file from private storage. Please re-upload it." },
          { status: 502 }
        );
      }

      resolvedType = asset.mediaType;
      resolvedMediaMimeType = asset.mimeType;
      resolvedMediaFileName = sanitizeMediaFileName(asset.fileName);
      resolvedMediaAssetId = asset.id;
    } else if (rawType === "template") {
      resolvedType = "template";
    } else if (isMediaMessageType(rawType)) {
      return NextResponse.json(
        { success: false, error: `Please attach a file or choose an item from your Media Library to send a ${rawType} message.` },
        { status: 400 }
      );
    } else {
      resolvedType = "text";
      if (!text || !text.trim()) {
        return NextResponse.json(
          { success: false, error: "Message text cannot be empty." },
          { status: 400 }
        );
      }
    }

    // Strictly calculate the 24-hour customer window using the latest INBOUND customer message
    const lastInbound = await prisma.message.findFirst({
      where: {
        contactId: contact.id,
        direction: "inbound",
        environment,
      },
      orderBy: { timestamp: "desc" },
      select: { timestamp: true },
    });

    const windowStatus = calculateCustomerWindow(lastInbound?.timestamp);

    // BLOCK non-template messages when the 24-hour customer service window is closed
    if (resolvedType !== "template" && !windowStatus.isOpen) {
      return NextResponse.json(
        {
          success: false,
          environment,
          error:
            "The 24-hour customer service window has expired since the customer last replied. Send an approved Template message to re-engage this customer.",
          errorCode: 131047,
          errorType: "window_closed",
          isWindowOpen: false,
          windowExpiresAt: windowStatus.expiresAt,
          canSendTemplate: true,
        },
        { status: 400 }
      );
    }

    // Upload media binary to WhatsApp Cloud API `/media` when sending image/audio/video/document
    let uploadedWhatsAppMediaId: string | null = null;
    if (isMediaMessageType(resolvedType) && resolvedMediaBuffer && resolvedMediaMimeType) {
      const uploadRes = await uploadMediaToWhatsApp({
        organizationId: sessionOrgId,
        environment,
        buffer: resolvedMediaBuffer,
        mimeType: resolvedMediaMimeType,
        fileName: resolvedMediaFileName || `media.${resolvedType}`,
      });

      if (!uploadRes.success || !uploadRes.mediaId) {
        return NextResponse.json(
          {
            success: false,
            environment,
            error: uploadRes.error || "Failed to upload media file to WhatsApp.",
            errorCode: uploadRes.errorCode,
          },
          { status: 400 }
        );
      }
      uploadedWhatsAppMediaId = uploadRes.mediaId;
    }

    const caption = text.trim();
    const contentToPersist =
      resolvedType === "template"
        ? caption || `Template: ${template?.name || "hello_world"}`
        : isMediaMessageType(resolvedType)
        ? caption ||
          (resolvedType === "document"
            ? resolvedMediaFileName || "[Document]"
            : resolvedType === "audio"
            ? resolvedMediaFileName || "[Audio message]"
            : resolvedType === "video"
            ? resolvedMediaFileName || "[Video]"
            : resolvedMediaFileName || "[Image]")
        : caption;

    // Send via WhatsApp Cloud API (atomically enforces 7-day trial & 1,000-message quota inside sendWhatsAppMessage)
    const sendResult = await sendWhatsAppMessage({
      to: contact.phoneNumber,
      type: resolvedType,
      text: resolvedType === "text" ? caption : undefined,
      template:
        resolvedType === "template"
          ? template || { name: "hello_world", language: { code: "en_US" } }
          : undefined,
      media: isMediaMessageType(resolvedType)
        ? {
            id: uploadedWhatsAppMediaId || undefined,
            caption: resolvedType === "audio" ? undefined : caption || undefined,
            filename: resolvedType === "document" ? resolvedMediaFileName || undefined : undefined,
          }
        : undefined,
      organizationId: sessionOrgId,
      environment,
    });

    if (!sendResult.success || !sendResult.messageId) {
      // Failed sends are recorded with status: "failed" and NEVER counted toward message quota
      const failedMsg = await createMessageSchemaSafe({
        contactId: contact.id,
        organizationId: sessionOrgId,
        environment,
        direction: "outbound",
        content: contentToPersist,
        type: resolvedType,
        status: "failed",
        errorMessage: sendResult.error || "WhatsApp did not confirm message delivery.",
        mediaAssetId: resolvedMediaAssetId,
        mediaId: uploadedWhatsAppMediaId,
        mediaMimeType: resolvedMediaMimeType,
        mediaFileName: resolvedMediaFileName,
      });

      const errorStatusCode =
        sendResult.errorType === "quota_exceeded"
          ? 429
          : sendResult.errorType === "trial_expired"
          ? 402
          : sendResult.errorType === "suspended"
          ? 403
          : 400;

      return NextResponse.json(
        {
          success: false,
          environment,
          error: sendResult.error || "Message failed to send.",
          errorCode: sendResult.errorCode,
          errorType: sendResult.errorType,
          fbtraceId: sendResult.fbtraceId,
          failedMessage: {
            id: failedMsg.id,
            sender: "agent",
            text: contentToPersist,
            type: failedMsg.type,
            status: "failed",
            errorMessage: sendResult.error,
            errorCode: sendResult.errorCode,
            errorType: sendResult.errorType,
            time: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
            environment,
            mediaAssetId: resolvedMediaAssetId,
            mediaId: uploadedWhatsAppMediaId,
            mediaMimeType: resolvedMediaMimeType,
            mediaFileName: resolvedMediaFileName,
            mediaPreviewUrl: buildMessageMediaPreviewUrl({
              mediaAssetId: resolvedMediaAssetId,
              mediaId: uploadedWhatsAppMediaId,
            }),
          },
        },
        { status: errorStatusCode }
      );
    }

    // Meta confirmed acceptance (`messages[0].id`) — persist as `sent`
    const savedMsg = await createMessageSchemaSafe({
      contactId: contact.id,
      organizationId: sessionOrgId,
      environment,
      wamId: sendResult.messageId,
      direction: "outbound",
      content: contentToPersist,
      type: resolvedType,
      status: "sent",
      mediaAssetId: resolvedMediaAssetId,
      mediaId: uploadedWhatsAppMediaId,
      mediaMimeType: resolvedMediaMimeType,
      mediaFileName: resolvedMediaFileName,
    });

    const now = new Date();
    const nextContactEnv = contact.environment === "production" ? "production" : environment;
    await prisma.contact.update({
      where: { id: contact.id },
      data: { updatedAt: now, environment: nextContactEnv },
      select: { id: true },
    });

    await upsertConversationTimestampSchemaSafe({
      contactId: contact.id,
      organizationId: sessionOrgId,
      environment,
      messageTimestamp: now,
    });

    const d = new Date(savedMsg.timestamp);
    return NextResponse.json({
      success: true,
      environment,
      message: {
        id: savedMsg.id,
        wamId: savedMsg.wamId,
        sender: "agent",
        text: savedMsg.content,
        type: savedMsg.type,
        status: "sent",
        time: d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
        timestamp: savedMsg.timestamp,
        environment,
        mediaAssetId: resolvedMediaAssetId,
        mediaId: uploadedWhatsAppMediaId,
        mediaMimeType: resolvedMediaMimeType,
        mediaFileName: resolvedMediaFileName,
        mediaPreviewUrl: buildMessageMediaPreviewUrl({
          mediaAssetId: resolvedMediaAssetId,
          mediaId: uploadedWhatsAppMediaId,
        }),
      },
    });
  } catch (error: unknown) {
    return handleAuthError(error);
  }
}
