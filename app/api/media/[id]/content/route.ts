import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireActiveUserSession, handleAuthError } from "@/lib/admin-auth";
import {
  createSignedDownloadUrl,
  readPrivateMediaObject,
  sanitizeMediaFileName,
} from "@/lib/media-storage";

export const dynamic = "force-dynamic";

/**
 * GET /api/media/[id]/content
 * Strictly authenticated, organization-isolated media content delivery route.
 * Redirects to a short-lived signed URL for cloud storage (R2/S3/GCS) or streams private bytes.
 */
export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const sessionUser = await requireActiveUserSession();
    const { id } = await context.params;

    const asset = await prisma.mediaAsset.findFirst({
      where: { id, organizationId: sessionUser.organizationId },
      select: {
        id: true,
        fileName: true,
        mimeType: true,
        storageKey: true,
        storageProvider: true,
      },
    });

    if (!asset) {
      return NextResponse.json({ success: false, error: "Media file not found." }, { status: 404 });
    }

    const { searchParams } = new URL(req.url);
    const forceDownload = searchParams.get("download") === "1";

    if (!forceDownload && (asset.storageProvider === "r2" || asset.storageProvider === "s3" || asset.storageProvider === "gcs")) {
      const signedUrl = await createSignedDownloadUrl({
        organizationId: sessionUser.organizationId,
        storageKey: asset.storageKey,
        storageProvider: asset.storageProvider,
        fileName: asset.fileName,
        expiresInSeconds: 300,
      });
      if (signedUrl) {
        return NextResponse.redirect(signedUrl, {
          status: 302,
          headers: { "Cache-Control": "private, no-store" },
        });
      }
    }

    const buffer = await readPrivateMediaObject({
      organizationId: sessionUser.organizationId,
      storageKey: asset.storageKey,
      storageProvider: asset.storageProvider,
    });

    const disposition = forceDownload ? "attachment" : "inline";
    const safeName = sanitizeMediaFileName(asset.fileName);

    return new NextResponse(new Uint8Array(buffer), {
      status: 200,
      headers: {
        "Content-Type": asset.mimeType,
        "Content-Length": String(buffer.length),
        "Content-Disposition": `${disposition}; filename="${safeName}"`,
        "Cache-Control": "private, max-age=300",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    return handleAuthError(error);
  }
}
