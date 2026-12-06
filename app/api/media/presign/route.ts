import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireActiveUserSession, handleAuthError } from "@/lib/admin-auth";
import {
  buildTenantStorageKey,
  createSignedUploadUrl,
  getMediaStorageHealth,
  getOrganizationStorageQuota,
  sanitizeFolderName,
  validateMediaUpload,
  verifyUploadedObjectExists,
  assertTenantStorageKeyOwnership,
} from "@/lib/media-storage";

export const dynamic = "force-dynamic";

/**
 * POST /api/media/presign
 * Generates a short-lived signed PUT URL for direct private upload to R2/S3/GCS.
 */
export async function POST(req: NextRequest) {
  try {
    const sessionUser = await requireActiveUserSession();
    const orgId = sessionUser.organizationId;

    const health = getMediaStorageHealth();
    if (!health.configured) {
      return NextResponse.json(
        { success: false, error: health.setupHint || "Media object storage is not configured." },
        { status: 503 }
      );
    }

    const body = await req.json().catch(() => ({}));
    const fileName = typeof body.fileName === "string" ? body.fileName : "";
    const mimeType = typeof body.mimeType === "string" ? body.mimeType : "";
    const fileSize = Number(body.fileSize || 0);
    const folder = sanitizeFolderName(body.folder);

    const validation = validateMediaUpload({ fileName, mimeType, fileSize });
    if (!validation.valid || !validation.normalizedMime || !validation.mediaType || !validation.extension) {
      return NextResponse.json(
        { success: false, error: validation.error || "Invalid media file metadata." },
        { status: 400 }
      );
    }

    const quota = await getOrganizationStorageQuota(orgId);
    if (quota.usedBytes + fileSize > quota.limitBytes) {
      return NextResponse.json(
        { success: false, error: "Workspace storage quota exceeded. Upgrade your plan or remove unused media." },
        { status: 403 }
      );
    }

    const storageKey = buildTenantStorageKey(orgId, validation.extension);
    const signed = await createSignedUploadUrl({
      organizationId: orgId,
      storageKey,
      mimeType: validation.normalizedMime,
      fileSize,
    });

    if (!signed) {
      return NextResponse.json({
        success: true,
        mode: "direct_api",
        message: "Use multipart POST /api/media for this storage provider.",
      });
    }

    return NextResponse.json({
      success: true,
      mode: "presigned_put",
      uploadUrl: signed.uploadUrl,
      provider: signed.provider,
      expiresIn: signed.expiresIn,
      storageKey,
      fileName: validation.sanitizedFileName,
      mimeType: validation.normalizedMime,
      mediaType: validation.mediaType,
      folder,
    });
  } catch (error) {
    return handleAuthError(error);
  }
}

/**
 * PUT /api/media/presign
 * Finalizes a presigned upload after verifying the object exists in the tenant's private bucket.
 */
export async function PUT(req: NextRequest) {
  try {
    const sessionUser = await requireActiveUserSession();
    const orgId = sessionUser.organizationId;

    const body = await req.json().catch(() => ({}));
    const storageKey = typeof body.storageKey === "string" ? body.storageKey : "";
    const fileName = typeof body.fileName === "string" ? body.fileName : "";
    const mimeType = typeof body.mimeType === "string" ? body.mimeType : "";
    const fileSize = Number(body.fileSize || 0);
    const folder = sanitizeFolderName(body.folder);
    const provider = typeof body.provider === "string" ? body.provider : getMediaStorageHealth().provider;

    assertTenantStorageKeyOwnership(orgId, storageKey);

    const validation = validateMediaUpload({ fileName, mimeType, fileSize });
    if (!validation.valid || !validation.normalizedMime || !validation.mediaType) {
      return NextResponse.json(
        { success: false, error: validation.error || "Invalid media metadata." },
        { status: 400 }
      );
    }

    const head = await verifyUploadedObjectExists({
      organizationId: orgId,
      storageKey,
      storageProvider: provider,
    });
    if (!head.exists) {
      return NextResponse.json(
        { success: false, error: "Uploaded object could not be verified in private storage." },
        { status: 400 }
      );
    }

    const verifiedSize = head.contentLength || fileSize;
    const quota = await getOrganizationStorageQuota(orgId);
    if (quota.usedBytes + verifiedSize > quota.limitBytes) {
      return NextResponse.json(
        { success: false, error: "Workspace storage quota exceeded." },
        { status: 403 }
      );
    }

    const asset = await prisma.mediaAsset.create({
      data: {
        organizationId: orgId,
        uploadedByUserId: sessionUser.userId,
        folder,
        fileName: validation.sanitizedFileName || fileName,
        storageKey,
        storageProvider: provider,
        mimeType: validation.normalizedMime,
        fileSize: verifiedSize,
        mediaType: validation.mediaType,
      },
      select: {
        id: true,
        fileName: true,
        folder: true,
        mimeType: true,
        fileSize: true,
        mediaType: true,
        storageProvider: true,
        createdAt: true,
        updatedAt: true,
      },
    });

    return NextResponse.json(
      {
        success: true,
        asset: {
          ...asset,
          contentUrl: `/api/media/${asset.id}/content`,
        },
      },
      { status: 201 }
    );
  } catch (error) {
    return handleAuthError(error);
  }
}
