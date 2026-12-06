import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireActiveUserSession, handleAuthError } from "@/lib/admin-auth";
import { downloadWhatsAppMedia } from "@/lib/whatsapp";
import {
  readPrivateMediaObject,
  sanitizeMediaFileName,
} from "@/lib/media-storage";
import { isMissingTableOrColumnError } from "@/lib/db-errors";

export const dynamic = "force-dynamic";

/**
 * GET /api/whatsapp/media/[mediaId]
 * Authenticated, tenant-isolated proxy for WhatsApp media referenced by a message
 * belonging to the signed-in user's organization.
 *
 * Prevents cross-tenant media ID probing by requiring an existing Message row
 * in the caller's organization with that mediaId.
 */
export async function GET(
  req: NextRequest,
  context: { params: Promise<{ mediaId: string }> }
) {
  try {
    const sessionUser = await requireActiveUserSession();
    const orgId = sessionUser.organizationId;
    const { mediaId: rawMediaId } = await context.params;
    const mediaId = (rawMediaId || "").trim();

    if (!mediaId || !/^[a-zA-Z0-9_-]{3,128}$/.test(mediaId)) {
      return NextResponse.json(
        { success: false, error: "Invalid media identifier." },
        { status: 400 }
      );
    }

    // Strict tenant ownership check: this mediaId must belong to a message in this workspace
    let msg: {
      id: string;
      environment: string;
      mediaAssetId: string | null;
      mediaMimeType: string | null;
      mediaFileName: string | null;
    } | null = null;

    try {
      msg = await prisma.message.findFirst({
        where: {
          organizationId: orgId,
          mediaId,
        },
        select: {
          id: true,
          environment: true,
          mediaAssetId: true,
          mediaMimeType: true,
          mediaFileName: true,
        },
      });
    } catch (err) {
      if (isMissingTableOrColumnError(err)) {
        return NextResponse.json(
          {
            success: false,
            error: "Media columns require the latest database migration.",
          },
          { status: 503 }
        );
      }
      throw err;
    }

    if (!msg) {
      return NextResponse.json(
        { success: false, error: "Media not found in your workspace." },
        { status: 404 }
      );
    }

    const download = new URL(req.url).searchParams.get("download") === "1";

    // Prefer tenant's private object storage copy if persisted as a MediaAsset
    if (msg.mediaAssetId) {
      try {
        const asset = await prisma.mediaAsset.findFirst({
          where: { id: msg.mediaAssetId, organizationId: orgId },
        });
        if (asset) {
          const buffer = await readPrivateMediaObject({
            organizationId: orgId,
            storageKey: asset.storageKey,
            storageProvider: asset.storageProvider,
          });
          const safeName = sanitizeMediaFileName(asset.fileName);
          return new NextResponse(new Uint8Array(buffer), {
            status: 200,
            headers: {
              "Content-Type": asset.mimeType || "application/octet-stream",
              "Content-Length": String(buffer.length),
              "Content-Disposition": `${download ? "attachment" : "inline"}; filename="${safeName}"`,
              "Cache-Control": "private, max-age=300",
              "X-Content-Type-Options": "nosniff",
            },
          });
        }
      } catch {
        // Fall through to Meta media download
      }
    }

    const downloaded = await downloadWhatsAppMedia({
      organizationId: orgId,
      environment: msg.environment || "production",
      mediaId,
    });

    if (!downloaded.success || !downloaded.buffer) {
      return NextResponse.json(
        {
          success: false,
          error: downloaded.error || "Unable to retrieve media from WhatsApp.",
        },
        { status: 502 }
      );
    }

    const contentType =
      downloaded.mimeType || msg.mediaMimeType || "application/octet-stream";
    const safeName = sanitizeMediaFileName(msg.mediaFileName || `whatsapp-${mediaId}`);

    return new NextResponse(new Uint8Array(downloaded.buffer), {
      status: 200,
      headers: {
        "Content-Type": contentType,
        "Content-Length": String(downloaded.buffer.length),
        "Content-Disposition": `${download ? "attachment" : "inline"}; filename="${safeName}"`,
        "Cache-Control": "private, max-age=300",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error: unknown) {
    return handleAuthError(error);
  }
}
