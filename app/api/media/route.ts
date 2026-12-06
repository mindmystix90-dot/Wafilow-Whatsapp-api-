import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireActiveUserSession, handleAuthError } from "@/lib/admin-auth";
import { isMissingTableOrColumnError } from "@/lib/db-errors";
import {
  buildTenantStorageKey,
  getMediaStorageHealth,
  getOrganizationStorageQuota,
  sanitizeFolderName,
  uploadPrivateMediaObject,
  validateMediaUpload,
} from "@/lib/media-storage";

export const dynamic = "force-dynamic";

/**
 * GET /api/media
 * Lists organization-scoped private Media Library assets with search, type, and folder filters.
 */
export async function GET(req: NextRequest) {
  try {
    const sessionUser = await requireActiveUserSession();
    const orgId = sessionUser.organizationId;

    const { searchParams } = new URL(req.url);
    const search = (searchParams.get("search") || "").trim();
    const mediaType = (searchParams.get("type") || "").trim().toLowerCase();
    const folder = (searchParams.get("folder") || "").trim();

    const storageHealth = getMediaStorageHealth();
    const quota = await getOrganizationStorageQuota(orgId);

    const where: Record<string, unknown> = { organizationId: orgId };
    if (mediaType && ["image", "audio", "video", "document"].includes(mediaType)) {
      where.mediaType = mediaType;
    }
    if (folder && folder !== "all") {
      where.folder = folder;
    }
    if (search) {
      where.OR = [
        { fileName: { contains: search, mode: "insensitive" } },
        { folder: { contains: search, mode: "insensitive" } },
      ];
    }

    let assets: Array<{
      id: string;
      fileName: string;
      folder: string;
      mimeType: string;
      fileSize: number;
      mediaType: string;
      storageProvider: string;
      createdAt: Date;
      updatedAt: Date;
    }> = [];
    let folders: string[] = ["General"];

    try {
      const [rows, folderRows] = await Promise.all([
        prisma.mediaAsset.findMany({
          where,
          orderBy: { createdAt: "desc" },
          take: 200,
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
        }),
        prisma.mediaAsset.findMany({
          where: { organizationId: orgId },
          distinct: ["folder"],
          select: { folder: true },
        }),
      ]);
      assets = rows;
      const folderSet = new Set<string>(["General"]);
      for (const f of folderRows) {
        if (f.folder) folderSet.add(f.folder);
      }
      folders = Array.from(folderSet).sort((a, b) => a.localeCompare(b));
    } catch (err) {
      if (isMissingTableOrColumnError(err)) {
        return NextResponse.json({
          success: true,
          assets: [],
          folders: ["General"],
          quota,
          storage: storageHealth,
          migrationPending: true,
        });
      }
      throw err;
    }

    return NextResponse.json({
      success: true,
      assets: assets.map((a) => ({
        ...a,
        contentUrl: `/api/media/${a.id}/content`,
      })),
      folders,
      quota,
      storage: storageHealth,
    });
  } catch (error) {
    return handleAuthError(error);
  }
}

/**
 * POST /api/media
 * Validates and uploads a media file (multipart/form-data) to the organization's private bucket
 * and records metadata in PostgreSQL.
 */
export async function POST(req: NextRequest) {
  try {
    const sessionUser = await requireActiveUserSession();
    const orgId = sessionUser.organizationId;

    const storageHealth = getMediaStorageHealth();
    if (!storageHealth.configured) {
      return NextResponse.json(
        {
          success: false,
          error:
            storageHealth.setupHint ||
            "Private media storage is not yet configured. Contact your administrator to configure Cloudflare R2 or AWS S3.",
          storage: storageHealth,
        },
        { status: 503 }
      );
    }

    const contentType = req.headers.get("content-type") || "";
    if (!contentType.includes("multipart/form-data")) {
      return NextResponse.json(
        { success: false, error: "Multipart form-data with a 'file' field is required." },
        { status: 400 }
      );
    }

    const formData = await req.formData();
    const file = formData.get("file");
    const folderRaw = formData.get("folder");
    const folder = sanitizeFolderName(typeof folderRaw === "string" ? folderRaw : "General");

    if (!file || !(file instanceof File)) {
      return NextResponse.json(
        { success: false, error: "Please select a valid file to upload." },
        { status: 400 }
      );
    }

    const arrayBuffer = await file.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);

    const validation = validateMediaUpload({
      fileName: file.name,
      mimeType: file.type,
      fileSize: buffer.length,
      buffer,
    });

    if (!validation.valid || !validation.normalizedMime || !validation.mediaType || !validation.extension) {
      return NextResponse.json(
        { success: false, error: validation.error || "Invalid media file." },
        { status: 400 }
      );
    }

    // Enforce per-plan organization storage quota
    const quota = await getOrganizationStorageQuota(orgId);
    if (quota.usedBytes + buffer.length > quota.limitBytes) {
      const limitMb = Math.round(quota.limitBytes / (1024 * 1024));
      return NextResponse.json(
        {
          success: false,
          error: `Workspace storage quota of ${limitMb} MB exceeded. Delete unused media files or upgrade your plan.`,
        },
        { status: 403 }
      );
    }

    const storageKey = buildTenantStorageKey(orgId, validation.extension);
    const uploaded = await uploadPrivateMediaObject({
      organizationId: orgId,
      storageKey,
      buffer,
      mimeType: validation.normalizedMime,
    });

    const asset = await prisma.mediaAsset.create({
      data: {
        organizationId: orgId,
        uploadedByUserId: sessionUser.userId,
        folder,
        fileName: validation.sanitizedFileName || file.name,
        storageKey: uploaded.storageKey,
        storageProvider: uploaded.provider,
        mimeType: validation.normalizedMime,
        fileSize: buffer.length,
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
