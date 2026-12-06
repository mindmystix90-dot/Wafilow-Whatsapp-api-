import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireActiveUserSession, handleAuthError } from "@/lib/admin-auth";
import { getWhatsAppConnection, sendWhatsAppMessage, validateEnvironment, calculateCustomerWindow, normalizePhoneNumber, WhatsAppEnvironment } from "@/lib/whatsapp";
import { readTenantMedia } from "@/lib/media-storage";
import { evaluateReleaseGate } from "@/lib/release-gate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    const user = await requireActiveUserSession();
    const organizationId = user.organizationId;
    const gate = await evaluateReleaseGate({ scope: "outbound", userRole: user.userRole, organizationId });
    if (!gate.allowed) return NextResponse.json({ success: false, error: gate.reason || "Outbound messaging is paused." }, { status: gate.statusCode });

    const body = await req.json().catch(() => ({}));
    const { assetId, contactId, to, caption, environment: rawEnvironment = "production" } = body;
    let environment: WhatsAppEnvironment;
    try { environment = validateEnvironment(rawEnvironment); }
    catch (error) { return NextResponse.json({ success: false, error: error instanceof Error ? error.message : "Invalid environment." }, { status: 400 }); }

    if (typeof assetId !== "string" || !assetId) return NextResponse.json({ success: false, error: "assetId is required." }, { status: 400 });
    let contact = contactId ? await prisma.contact.findFirst({ where: { id: contactId, organizationId } }) : null;
    if (!contact && typeof to === "string" && to.trim()) {
      const normalized = normalizePhoneNumber(to);
      if (!normalized.valid) return NextResponse.json({ success: false, error: normalized.error }, { status: 400 });
      contact = await prisma.contact.findFirst({ where: { phoneNumber: normalized.digits, organizationId } });
    }
    if (!contact) return NextResponse.json({ success: false, error: "Contact not found in this workspace." }, { status: 404 });

    const asset = await prisma.mediaAsset.findFirst({ where: { id: assetId, organizationId } });
    if (!asset) return NextResponse.json({ success: false, error: "Media not found in this workspace." }, { status: 404 });

    const lastInbound = await prisma.message.findFirst({
      where: { contactId: contact.id, organizationId, environment, direction: "inbound" },
      orderBy: { timestamp: "desc" }, select: { timestamp: true },
    });
    const windowStatus = calculateCustomerWindow(lastInbound?.timestamp);
    if (!windowStatus.isOpen) return NextResponse.json({ success: false, error: "The 24-hour customer service window has expired. Send an approved template instead.", errorType: "window_closed", windowExpiresAt: windowStatus.expiresAt }, { status: 400 });

    const config = await getWhatsAppConnection(organizationId, environment);
    if (!config.isConfigured || !config.phoneNumberId || !config.accessToken) return NextResponse.json({ success: false, error: "WhatsApp is not connected for this workspace and environment." }, { status: 400 });

    const { buffer, mimeType } = await readTenantMedia(asset.storageKey);
    const uploadForm = new FormData();
    uploadForm.append("messaging_product", "whatsapp");
    uploadForm.append("type", mimeType);
    uploadForm.append("file", new Blob([new Uint8Array(buffer)], { type: mimeType }), asset.originalName);
    const apiVersion = process.env.META_API_VERSION || "v24.0";
    const uploadResponse = await fetch(`https://graph.facebook.com/${apiVersion}/${config.phoneNumberId}/media`, {
      method: "POST",
      headers: { Authorization: `Bearer ${config.accessToken}` },
      body: uploadForm,
    });
    const uploadData = await uploadResponse.json().catch(() => ({}));
    if (!uploadResponse.ok || uploadData.error || typeof uploadData.id !== "string") {
      return NextResponse.json({ success: false, error: uploadData.error?.message || "Meta could not accept this media file.", metaErrorCode: uploadData.error?.code }, { status: 502 });
    }

    const sendResult = await sendWhatsAppMessage({
      to: contact.phoneNumber,
      type: asset.mediaType as "image" | "video" | "audio" | "document",
      mediaId: uploadData.id,
      caption: typeof caption === "string" ? caption.slice(0, 1024) : undefined,
      filename: asset.originalName,
      organizationId,
      environment,
    });
    if (!sendResult.success) return NextResponse.json({ success: false, error: sendResult.error, errorType: sendResult.errorType, errorCode: sendResult.errorCode }, { status: sendResult.errorType === "quota_exceeded" ? 429 : 400 });

    const content = typeof caption === "string" && caption.trim() ? caption.trim() : asset.originalName;
    const saved = await prisma.message.create({ data: {
      contactId: contact.id, organizationId, environment, wamId: sendResult.messageId,
      direction: "outbound", content, type: asset.mediaType, status: "sent",
    }});
    await prisma.contact.update({ where: { id: contact.id }, data: { updatedAt: new Date(), environment } });
    const conversation = await prisma.conversation.findFirst({ where: { contactId: contact.id, organizationId, environment } });
    if (conversation) await prisma.conversation.update({ where: { id: conversation.id }, data: { lastMessageAt: new Date() } });
    else await prisma.conversation.create({ data: { contactId: contact.id, organizationId, environment, lastMessageAt: new Date(), status: "open" } });

    return NextResponse.json({ success: true, message: { id: saved.id, wamId: saved.wamId, type: saved.type, text: saved.content, status: saved.status, timestamp: saved.timestamp } });
  } catch (error) { return handleAuthError(error); }
}
