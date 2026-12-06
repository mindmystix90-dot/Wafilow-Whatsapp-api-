import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireActiveUserSession, handleAuthError } from "@/lib/admin-auth";
import {
  createSignedDownloadUrl,
  deletePrivateMediaObject,
  sanitizeFolderName,
  sanitizeMediaFileName,
} from "@/lib/media-storage";

export const dynamic = "force-dynamic";

/**
 * GET /api/media/[id]
 * Returns metadata and a short-lived signed download URL strictly for the owning organization.
 */
export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const sessionUser = await requireActiveUserSession();
    const { id } = await context.params;

    const asset = await prisma.mediaAsset.findFirst({
      where: { id, organizationId: sessionUser.organizationId },
    });
    if (!asset) {
      return NextResponse.json({ success: false, error: "Media file not found." }, { status: 404 });
    }

    const signedUrl = await createSignedDownloadUrl({
      organizationId: sessionUser.organizationId,
      storageKey: asset.storageKey,
      storageProvider: asset.storageProvider,
      fileName: asset.fileName,
      expiresInSeconds: 600,
    });

    return NextResponse.json({
      success: true,
      asset: {
        id: asset.id,
        fileName: asset.fileName,
        folder: asset.folder,
        mimeType: asset.mimeType,
        fileSize: asset.fileSize,
        mediaType: asset.mediaType,
        createdAt: asset.createdAt,
        updatedAt: asset.updatedAt,
        contentUrl: `/api/media/${asset.id}/content`,
        signedUrl,
      },
    });
  } catch (error) {
    return handleAuthError(error);
  }
}

/**
 * PATCH /api/media/[id]
 * Renames a media asset or moves it to a different folder/collection within the same organization.
 */
export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const sessionUser = await requireActiveUserSession();
    const { id } = await context.params;

    const existing = await prisma.mediaAsset.findFirst({
      where: { id, organizationId: sessionUser.organizationId },
      select: { id: true, fileName: true, folder: true },
    });
    if (!existing) {
      return NextResponse.json({ success: false, error: "Media file not found." }, { status: 404 });
    }

    const body = await req.json().catch(() => ({}));
    const data: { fileName?: string; folder?: string } = {};

    if (typeof body.fileName === "string" && body.fileName.trim()) {
      data.fileName = sanitizeMediaFileName(body.fileName.trim());
    }
    if (typeof body.folder === "string") {
      data.folder = sanitizeFolderName(body.folder);
    }

    if (Object.keys(data).length === 0) {
      return NextResponse.json({ success: false, error: "No valid fields provided to update." }, { status: 400 });
    }

    const updated = await prisma.mediaAsset.update({
      where: { id: existing.id },
      data,
      select: {
        id: true,
        fileName: true,
        folder: true,
        mimeType: true,
        fileSize: true,
        mediaType: true,
        createdAt: true,
        updatedAt: true,
      },
    });

    return NextResponse.json({
      success: true,
      asset: {
        ...updated,
        contentUrl: `/api/media/${updated.id}/content`,
      },
    });
  } catch (error) {
    return handleAuthError(error);
  }
}

/**
 * DELETE /api/media/[id]
 * Safely deletes the binary object from private storage and removes the tenant MediaAsset record.
 */
export async function DELETE(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const sessionUser = await requireActiveUserSession();
    const { id } = await context.params;

    const existing = await prisma.mediaAsset.findFirst({
      where: { id, organizationId: sessionUser.organizationId },
      select: { id: true, storageKey: true, storageProvider: true },
    });
    if (!existing) {
      return NextResponse.json({ success: false, error: "Media file not found." }, { status: 404 });
    }

    await deletePrivateMediaObject({
      organizationId: sessionUser.organizationId,
      storageKey: existing.storageKey,
      storageProvider: existing.storageProvider,
    });

    await prisma.mediaAsset.delete({
      where: { id: existing.id },
    });

    return NextResponse.json({
      success: true,
      message: "Media file deleted successfully.",
    });
  } catch (error) {
    return handleAuthError(error);
  }
}
