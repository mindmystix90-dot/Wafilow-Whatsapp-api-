import crypto from "crypto";
import fs from "fs/promises";
import path from "path";
import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
  HeadObjectCommand,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { Storage as GcsStorage } from "@google-cloud/storage";
import { prisma } from "@/lib/prisma";
import { isMissingTableOrColumnError } from "@/lib/db-errors";

export type MediaCategory = "image" | "audio" | "video" | "document";
export type MediaStorageProvider = "r2" | "s3" | "gcs" | "local";

export interface AllowedMediaSpec {
  mediaType: MediaCategory;
  extensions: string[];
  maxBytes: number;
  label: string;
}

export const ALLOWED_MEDIA_SPECS: Record<string, AllowedMediaSpec> = {
  // Images (WhatsApp Cloud API limit: 5 MB)
  "image/jpeg": { mediaType: "image", extensions: ["jpg", "jpeg"], maxBytes: 5 * 1024 * 1024, label: "JPEG Image" },
  "image/png": { mediaType: "image", extensions: ["png"], maxBytes: 5 * 1024 * 1024, label: "PNG Image" },
  "image/webp": { mediaType: "image", extensions: ["webp"], maxBytes: 5 * 1024 * 1024, label: "WebP Image" },

  // Audio (WhatsApp Cloud API limit: 16 MB)
  "audio/mpeg": { mediaType: "audio", extensions: ["mp3"], maxBytes: 16 * 1024 * 1024, label: "MP3 Audio" },
  "audio/aac": { mediaType: "audio", extensions: ["aac"], maxBytes: 16 * 1024 * 1024, label: "AAC Audio" },
  "audio/mp4": { mediaType: "audio", extensions: ["m4a", "mp4"], maxBytes: 16 * 1024 * 1024, label: "M4A Audio" },
  "audio/x-m4a": { mediaType: "audio", extensions: ["m4a"], maxBytes: 16 * 1024 * 1024, label: "M4A Audio" },
  "audio/ogg": { mediaType: "audio", extensions: ["ogg", "oga"], maxBytes: 16 * 1024 * 1024, label: "OGG Audio" },

  // Video (WhatsApp Cloud API limit: 16 MB)
  "video/mp4": { mediaType: "video", extensions: ["mp4"], maxBytes: 16 * 1024 * 1024, label: "MP4 Video" },

  // Documents (Safe serverless cap: 20 MB; WhatsApp supported types)
  "application/pdf": { mediaType: "document", extensions: ["pdf"], maxBytes: 20 * 1024 * 1024, label: "PDF Document" },
  "text/plain": { mediaType: "document", extensions: ["txt"], maxBytes: 10 * 1024 * 1024, label: "Text Document" },
  "application/msword": { mediaType: "document", extensions: ["doc"], maxBytes: 20 * 1024 * 1024, label: "Word Document" },
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": {
    mediaType: "document",
    extensions: ["docx"],
    maxBytes: 20 * 1024 * 1024,
    label: "Word Document",
  },
  "application/vnd.ms-excel": { mediaType: "document", extensions: ["xls"], maxBytes: 20 * 1024 * 1024, label: "Excel Spreadsheet" },
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": {
    mediaType: "document",
    extensions: ["xlsx"],
    maxBytes: 20 * 1024 * 1024,
    label: "Excel Spreadsheet",
  },
  "application/vnd.ms-powerpoint": { mediaType: "document", extensions: ["ppt"], maxBytes: 20 * 1024 * 1024, label: "PowerPoint" },
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": {
    mediaType: "document",
    extensions: ["pptx"],
    maxBytes: 20 * 1024 * 1024,
    label: "PowerPoint",
  },
};

export const STORAGE_QUOTA_BYTES_BY_PLAN: Record<string, number> = {
  trial: 100 * 1024 * 1024, // 100 MB
  free: 100 * 1024 * 1024, // 100 MB
  starter: 500 * 1024 * 1024, // 500 MB
  growth: 2 * 1024 * 1024 * 1024, // 2 GB
  pro: 10 * 1024 * 1024 * 1024, // 10 GB
  enterprise: 50 * 1024 * 1024 * 1024, // 50 GB
};

export interface MediaStorageHealth {
  provider: MediaStorageProvider;
  configured: boolean;
  isProduction: boolean;
  bucketName: string | null;
  supportsPresignedUploads: boolean;
  requiredEnvVars: string[];
  setupHint: string | null;
}

/**
 * Inspects environment variables to determine the active private media storage provider.
 * Never returns or logs secret access keys.
 */
export function getMediaStorageHealth(): MediaStorageHealth {
  const isProduction = process.env.NODE_ENV === "production";
  const explicit = (process.env.MEDIA_STORAGE_PROVIDER || "").trim().toLowerCase();

  const hasR2 = Boolean(
    process.env.R2_ACCOUNT_ID?.trim() &&
      process.env.R2_ACCESS_KEY_ID?.trim() &&
      process.env.R2_SECRET_ACCESS_KEY?.trim() &&
      process.env.R2_BUCKET_NAME?.trim()
  );

  const hasS3 = Boolean(
    process.env.S3_ACCESS_KEY_ID?.trim() &&
      process.env.S3_SECRET_ACCESS_KEY?.trim() &&
      process.env.S3_BUCKET_NAME?.trim() &&
      (process.env.S3_REGION?.trim() || process.env.S3_ENDPOINT?.trim())
  );

  const hasGcs = Boolean(process.env.GCS_BUCKET_NAME?.trim());

  if ((explicit === "r2" || !explicit) && hasR2) {
    return {
      provider: "r2",
      configured: true,
      isProduction,
      bucketName: process.env.R2_BUCKET_NAME!.trim(),
      supportsPresignedUploads: true,
      requiredEnvVars: [],
      setupHint: null,
    };
  }

  if ((explicit === "s3" || !explicit) && hasS3) {
    return {
      provider: "s3",
      configured: true,
      isProduction,
      bucketName: process.env.S3_BUCKET_NAME!.trim(),
      supportsPresignedUploads: true,
      requiredEnvVars: [],
      setupHint: null,
    };
  }

  if ((explicit === "gcs" || !explicit) && hasGcs) {
    return {
      provider: "gcs",
      configured: true,
      isProduction,
      bucketName: process.env.GCS_BUCKET_NAME!.trim(),
      supportsPresignedUploads: Boolean(process.env.GCS_CLIENT_EMAIL && process.env.GCS_PRIVATE_KEY),
      requiredEnvVars: [],
      setupHint: null,
    };
  }

  if (!isProduction) {
    return {
      provider: "local",
      configured: true,
      isProduction: false,
      bucketName: "local-dev-private",
      supportsPresignedUploads: false,
      requiredEnvVars: ["R2_ACCOUNT_ID", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "R2_BUCKET_NAME"],
      setupHint:
        "Using private local disk storage in development. Configure Cloudflare R2 or AWS S3 environment variables for production.",
    };
  }

  return {
    provider: explicit === "s3" ? "s3" : explicit === "gcs" ? "gcs" : "r2",
    configured: false,
    isProduction: true,
    bucketName: null,
    supportsPresignedUploads: false,
    requiredEnvVars:
      explicit === "s3"
        ? ["S3_REGION", "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY", "S3_BUCKET_NAME"]
        : ["R2_ACCOUNT_ID", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "R2_BUCKET_NAME"],
    setupHint:
      "Private media object storage is not configured in production. Set Cloudflare R2 (R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET_NAME) or AWS S3 environment variables to enable Media Library uploads.",
  };
}

let cachedS3Client: { key: string; client: S3Client } | null = null;

function getS3ClientForProvider(provider: "r2" | "s3"): { client: S3Client; bucket: string } {
  if (provider === "r2") {
    const accountId = process.env.R2_ACCOUNT_ID?.trim();
    const accessKeyId = process.env.R2_ACCESS_KEY_ID?.trim();
    const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY?.trim();
    const bucket = process.env.R2_BUCKET_NAME?.trim();
    if (!accountId || !accessKeyId || !secretAccessKey || !bucket) {
      throw new Error("Cloudflare R2 storage credentials are not configured.");
    }
    const cacheKey = `r2:${accountId}:${bucket}`;
    if (!cachedS3Client || cachedS3Client.key !== cacheKey) {
      cachedS3Client = {
        key: cacheKey,
        client: new S3Client({
          region: "auto",
          endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
          credentials: { accessKeyId, secretAccessKey },
        }),
      };
    }
    return { client: cachedS3Client.client, bucket };
  }

  const accessKeyId = process.env.S3_ACCESS_KEY_ID?.trim();
  const secretAccessKey = process.env.S3_SECRET_ACCESS_KEY?.trim();
  const bucket = process.env.S3_BUCKET_NAME?.trim();
  const region = process.env.S3_REGION?.trim() || "us-east-1";
  const endpoint = process.env.S3_ENDPOINT?.trim() || undefined;
  if (!accessKeyId || !secretAccessKey || !bucket) {
    throw new Error("AWS S3 storage credentials are not configured.");
  }
  const cacheKey = `s3:${region}:${endpoint || "aws"}:${bucket}`;
  if (!cachedS3Client || cachedS3Client.key !== cacheKey) {
    cachedS3Client = {
      key: cacheKey,
      client: new S3Client({
        region,
        ...(endpoint ? { endpoint, forcePathStyle: true } : {}),
        credentials: { accessKeyId, secretAccessKey },
      }),
    };
  }
  return { client: cachedS3Client.client, bucket };
}

function getGcsBucket() {
  const bucketName = process.env.GCS_BUCKET_NAME?.trim();
  if (!bucketName) {
    throw new Error("Google Cloud Storage bucket is not configured.");
  }
  const projectId = process.env.GCS_PROJECT_ID?.trim();
  const clientEmail = process.env.GCS_CLIENT_EMAIL?.trim();
  const privateKey = process.env.GCS_PRIVATE_KEY?.replace(/\\n/g, "\n");

  const storage =
    clientEmail && privateKey
      ? new GcsStorage({ projectId, credentials: { client_email: clientEmail, private_key: privateKey } })
      : new GcsStorage({ projectId });

  return storage.bucket(bucketName);
}

function getLocalPrivateDir() {
  return path.join(process.cwd(), ".wafilow-private-media");
}

/**
 * Sanitizes a user-supplied filename to remove path traversal characters and control bytes.
 */
export function sanitizeMediaFileName(raw: string): string {
  const base = path.basename(raw || "file").replace(/[\x00-\x1f<>:"/\\|?*]+/g, "_").trim();
  return base.slice(0, 140) || "file";
}

export function sanitizeFolderName(raw?: string | null): string {
  if (!raw || typeof raw !== "string") return "General";
  const cleaned = raw.replace(/[^a-zA-Z0-9 _-]/g, "").trim().slice(0, 48);
  return cleaned || "General";
}

/**
 * Normalizes MIME type aliases so WhatsApp Cloud API receives canonical MIME types.
 */
export function normalizeMediaMimeType(rawMime: string): string {
  const clean = (rawMime || "").split(";")[0].trim().toLowerCase();
  if (clean === "image/jpg") return "image/jpeg";
  if (clean === "audio/x-m4a") return "audio/mp4";
  return clean;
}

/**
 * Verifies binary magic bytes match the declared MIME type to block spoofed uploads.
 */
export function validateMagicBytes(buffer: Buffer, mimeType: string): boolean {
  if (!buffer || buffer.length < 4) return false;
  const normalized = normalizeMediaMimeType(mimeType);

  switch (normalized) {
    case "image/jpeg":
      return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
    case "image/png":
      return buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47;
    case "image/webp":
      return (
        buffer.length >= 12 &&
        buffer.toString("ascii", 0, 4) === "RIFF" &&
        buffer.toString("ascii", 8, 12) === "WEBP"
      );
    case "application/pdf":
      return buffer.toString("ascii", 0, 4) === "%PDF";
    case "audio/ogg":
      return buffer.toString("ascii", 0, 4) === "OggS";
    case "audio/mpeg":
      // ID3 tag or MPEG frame sync (0xFF 0xE0..0xFF)
      return (
        buffer.toString("ascii", 0, 3) === "ID3" ||
        (buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0)
      );
    case "audio/aac":
      return (
        (buffer[0] === 0xff && (buffer[1] & 0xf0) === 0xf0) ||
        buffer.toString("ascii", 0, 4) === "ADIF"
      );
    case "audio/mp4":
    case "video/mp4":
      return buffer.length >= 12 && buffer.toString("ascii", 4, 8) === "ftyp";
    case "application/vnd.openxmlformats-officedocument.wordprocessingml.document":
    case "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet":
    case "application/vnd.openxmlformats-officedocument.presentationml.presentation":
      // OOXML ZIP header PK\x03\x04
      return buffer[0] === 0x50 && buffer[1] === 0x4b && (buffer[2] === 0x03 || buffer[2] === 0x05);
    case "application/msword":
    case "application/vnd.ms-excel":
    case "application/vnd.ms-powerpoint":
      // OLE2 Compound Document header
      return buffer[0] === 0xd0 && buffer[1] === 0xcf && buffer[2] === 0x11 && buffer[3] === 0xe0;
    case "text/plain": {
      // Reject binary NUL bytes in text files
      const sampleLen = Math.min(buffer.length, 512);
      for (let i = 0; i < sampleLen; i++) {
        if (buffer[i] === 0x00) return false;
      }
      return true;
    }
    default:
      return false;
  }
}

export interface MediaValidationResult {
  valid: boolean;
  error?: string;
  normalizedMime?: string;
  mediaType?: MediaCategory;
  extension?: string;
  sanitizedFileName?: string;
}

/**
 * Full server-side media validation (MIME, extension, file size, and optional magic bytes).
 */
export function validateMediaUpload(input: {
  fileName: string;
  mimeType: string;
  fileSize: number;
  buffer?: Buffer;
}): MediaValidationResult {
  const sanitizedFileName = sanitizeMediaFileName(input.fileName);
  const normalizedMime = normalizeMediaMimeType(input.mimeType);
  const spec = ALLOWED_MEDIA_SPECS[normalizedMime];

  if (!spec) {
    return {
      valid: false,
      error: `Unsupported file type "${input.mimeType}". Allowed: JPG, PNG, WEBP, MP3, AAC, M4A, OGG, MP4, PDF, DOC/DOCX, XLS/XLSX, PPT/PPTX, TXT.`,
    };
  }

  if (!Number.isFinite(input.fileSize) || input.fileSize <= 0) {
    return { valid: false, error: "File cannot be empty." };
  }

  if (input.fileSize > spec.maxBytes) {
    const maxMb = Math.round(spec.maxBytes / (1024 * 1024));
    return {
      valid: false,
      error: `${spec.label} exceeds the maximum allowed size of ${maxMb} MB.`,
    };
  }

  const rawExt = path.extname(sanitizedFileName).replace(/^\./, "").toLowerCase();
  if (rawExt && !spec.extensions.includes(rawExt)) {
    return {
      valid: false,
      error: `File extension ".${rawExt}" does not match declared file type (${spec.label}).`,
    };
  }

  if (input.buffer && !validateMagicBytes(input.buffer, normalizedMime)) {
    return {
      valid: false,
      error: `File contents do not match the declared ${spec.label} format.`,
    };
  }

  return {
    valid: true,
    normalizedMime,
    mediaType: spec.mediaType,
    extension: rawExt || spec.extensions[0],
    sanitizedFileName,
  };
}

/**
 * Builds a strict tenant-scoped object storage key.
 */
export function buildTenantStorageKey(organizationId: string, extension: string): string {
  const cleanOrg = organizationId.replace(/[^a-zA-Z0-9_-]/g, "");
  const cleanExt = extension.replace(/[^a-zA-Z0-9]/g, "").toLowerCase() || "bin";
  const uid = crypto.randomUUID();
  return `org/${cleanOrg}/media/${uid}.${cleanExt}`;
}

/**
 * Asserts that a storage key strictly belongs to the requesting organizationId.
 * Prevents path traversal and cross-tenant object access.
 */
export function assertTenantStorageKeyOwnership(organizationId: string, storageKey: string): void {
  const cleanOrg = organizationId.replace(/[^a-zA-Z0-9_-]/g, "");
  const expectedPrefix = `org/${cleanOrg}/media/`;
  if (
    !storageKey ||
    !storageKey.startsWith(expectedPrefix) ||
    storageKey.includes("..") ||
    storageKey.includes("\\")
  ) {
    throw new Error("Forbidden: Media object does not belong to this workspace.");
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type DbClient = any;

export interface StorageQuotaSnapshot {
  usedBytes: number;
  limitBytes: number;
  remainingBytes: number;
  percentageUsed: number;
  assetCount: number;
  planTier: string;
}

/**
 * Computes current organization storage consumption against plan storage quota.
 */
export async function getOrganizationStorageQuota(
  organizationId: string,
  db: DbClient = prisma
): Promise<StorageQuotaSnapshot> {
  let planTier = "trial";
  try {
    const org = await db.organization.findUnique({
      where: { id: organizationId },
      select: { planTier: true },
    });
    if (org?.planTier) planTier = String(org.planTier).toLowerCase();
  } catch (err) {
    if (!isMissingTableOrColumnError(err)) {
      console.warn("[MediaStorage] Could not read planTier:", err);
    }
  }

  const limitBytes = STORAGE_QUOTA_BYTES_BY_PLAN[planTier] || STORAGE_QUOTA_BYTES_BY_PLAN.trial;

  let usedBytes = 0;
  let assetCount = 0;
  try {
    if (db?.mediaAsset?.aggregate) {
      const agg = await db.mediaAsset.aggregate({
        where: { organizationId },
        _sum: { fileSize: true },
        _count: { _all: true },
      });
      usedBytes = Number(agg?._sum?.fileSize ?? 0);
      assetCount = Number(agg?._count?._all ?? 0);
    }
  } catch (err) {
    if (!isMissingTableOrColumnError(err)) {
      console.warn("[MediaStorage] Storage quota aggregate failed:", err);
    }
  }

  return {
    usedBytes,
    limitBytes,
    remainingBytes: Math.max(0, limitBytes - usedBytes),
    percentageUsed: limitBytes > 0 ? Math.min(100, Math.round((usedBytes / limitBytes) * 100)) : 0,
    assetCount,
    planTier,
  };
}

/**
 * Uploads validated media binary directly into the tenant's private object storage bucket.
 */
export async function uploadPrivateMediaObject(input: {
  organizationId: string;
  storageKey: string;
  buffer: Buffer;
  mimeType: string;
}): Promise<{ provider: MediaStorageProvider; storageKey: string }> {
  assertTenantStorageKeyOwnership(input.organizationId, input.storageKey);
  const health = getMediaStorageHealth();
  if (!health.configured) {
    throw new Error(health.setupHint || "Private media storage is not configured.");
  }

  if (health.provider === "r2" || health.provider === "s3") {
    const { client, bucket } = getS3ClientForProvider(health.provider);
    await client.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: input.storageKey,
        Body: input.buffer,
        ContentType: input.mimeType,
        Metadata: { organizationId: input.organizationId },
      })
    );
    return { provider: health.provider, storageKey: input.storageKey };
  }

  if (health.provider === "gcs") {
    const bucket = getGcsBucket();
    const file = bucket.file(input.storageKey);
    await file.save(input.buffer, {
      contentType: input.mimeType,
      resumable: false,
      metadata: {
        cacheControl: "private, max-age=3600",
        metadata: { organizationId: input.organizationId },
      },
    });
    return { provider: "gcs", storageKey: input.storageKey };
  }

  // Development-only private local disk storage (never inside /public)
  const localPath = path.join(getLocalPrivateDir(), input.storageKey);
  await fs.mkdir(path.dirname(localPath), { recursive: true });
  await fs.writeFile(localPath, input.buffer);
  return { provider: "local", storageKey: input.storageKey };
}

/**
 * Generates a short-lived signed PUT URL for direct client-to-bucket private upload (R2 / S3 / GCS).
 */
export async function createSignedUploadUrl(input: {
  organizationId: string;
  storageKey: string;
  mimeType: string;
  fileSize: number;
  expiresInSeconds?: number;
}): Promise<{ uploadUrl: string; provider: MediaStorageProvider; expiresIn: number } | null> {
  assertTenantStorageKeyOwnership(input.organizationId, input.storageKey);
  const health = getMediaStorageHealth();
  if (!health.configured || !health.supportsPresignedUploads) {
    return null;
  }

  const expiresIn = Math.min(Math.max(60, input.expiresInSeconds ?? 300), 900);

  if (health.provider === "r2" || health.provider === "s3") {
    const { client, bucket } = getS3ClientForProvider(health.provider);
    const command = new PutObjectCommand({
      Bucket: bucket,
      Key: input.storageKey,
      ContentType: input.mimeType,
      ContentLength: input.fileSize,
    });
    const uploadUrl = await getSignedUrl(client, command, { expiresIn });
    return { uploadUrl, provider: health.provider, expiresIn };
  }

  if (health.provider === "gcs") {
    const bucket = getGcsBucket();
    const [uploadUrl] = await bucket.file(input.storageKey).getSignedUrl({
      version: "v4",
      action: "write",
      expires: Date.now() + expiresIn * 1000,
      contentType: input.mimeType,
    });
    return { uploadUrl, provider: "gcs", expiresIn };
  }

  return null;
}

/**
 * Generates a short-lived signed GET URL for private media playback/download.
 */
export async function createSignedDownloadUrl(input: {
  organizationId: string;
  storageKey: string;
  storageProvider: string;
  fileName?: string;
  expiresInSeconds?: number;
}): Promise<string | null> {
  assertTenantStorageKeyOwnership(input.organizationId, input.storageKey);
  const expiresIn = Math.min(Math.max(60, input.expiresInSeconds ?? 600), 3600);

  if (input.storageProvider === "r2" || input.storageProvider === "s3") {
    const { client, bucket } = getS3ClientForProvider(input.storageProvider);
    const command = new GetObjectCommand({
      Bucket: bucket,
      Key: input.storageKey,
      ...(input.fileName
        ? { ResponseContentDisposition: `inline; filename="${sanitizeMediaFileName(input.fileName)}"` }
        : {}),
    });
    return getSignedUrl(client, command, { expiresIn });
  }

  if (input.storageProvider === "gcs") {
    const bucket = getGcsBucket();
    const [url] = await bucket.file(input.storageKey).getSignedUrl({
      version: "v4",
      action: "read",
      expires: Date.now() + expiresIn * 1000,
    });
    return url;
  }

  return null;
}

/**
 * Reads the binary contents of a tenant's private object (used when uploading to Meta `/media`
 * or streaming via the authenticated `/api/media/[id]/content` endpoint).
 */
export async function readPrivateMediaObject(input: {
  organizationId: string;
  storageKey: string;
  storageProvider: string;
}): Promise<Buffer> {
  assertTenantStorageKeyOwnership(input.organizationId, input.storageKey);

  if (input.storageProvider === "r2" || input.storageProvider === "s3") {
    const { client, bucket } = getS3ClientForProvider(input.storageProvider);
    const res = await client.send(
      new GetObjectCommand({
        Bucket: bucket,
        Key: input.storageKey,
      })
    );
    if (!res.Body) {
      throw new Error("Media file body is empty.");
    }
    const bytes = await res.Body.transformToByteArray();
    return Buffer.from(bytes);
  }

  if (input.storageProvider === "gcs") {
    const bucket = getGcsBucket();
    const [buf] = await bucket.file(input.storageKey).download();
    return buf;
  }

  const localPath = path.join(getLocalPrivateDir(), input.storageKey);
  return fs.readFile(localPath);
}

/**
 * Verifies an object exists in S3/R2 after direct presigned PUT upload and returns its actual size.
 */
export async function verifyUploadedObjectExists(input: {
  organizationId: string;
  storageKey: string;
  storageProvider: string;
}): Promise<{ exists: boolean; contentLength?: number; contentType?: string }> {
  assertTenantStorageKeyOwnership(input.organizationId, input.storageKey);

  try {
    if (input.storageProvider === "r2" || input.storageProvider === "s3") {
      const { client, bucket } = getS3ClientForProvider(input.storageProvider);
      const head = await client.send(
        new HeadObjectCommand({
          Bucket: bucket,
          Key: input.storageKey,
        })
      );
      return {
        exists: true,
        contentLength: head.ContentLength,
        contentType: head.ContentType,
      };
    }

    if (input.storageProvider === "gcs") {
      const bucket = getGcsBucket();
      const [meta] = await bucket.file(input.storageKey).getMetadata();
      return {
        exists: true,
        contentLength: Number(meta.size || 0),
        contentType: meta.contentType,
      };
    }
  } catch {
    return { exists: false };
  }

  return { exists: false };
}

/**
 * Safely deletes a tenant-owned object from private storage.
 */
export async function deletePrivateMediaObject(input: {
  organizationId: string;
  storageKey: string;
  storageProvider: string;
}): Promise<void> {
  assertTenantStorageKeyOwnership(input.organizationId, input.storageKey);

  try {
    if (input.storageProvider === "r2" || input.storageProvider === "s3") {
      const { client, bucket } = getS3ClientForProvider(input.storageProvider);
      await client.send(
        new DeleteObjectCommand({
          Bucket: bucket,
          Key: input.storageKey,
        })
      );
      return;
    }

    if (input.storageProvider === "gcs") {
      const bucket = getGcsBucket();
      await bucket.file(input.storageKey).delete({ ignoreNotFound: true });
      return;
    }

    const localPath = path.join(getLocalPrivateDir(), input.storageKey);
    await fs.unlink(localPath).catch(() => {});
  } catch (err) {
    console.warn("[MediaStorage] Object deletion notice:", err instanceof Error ? err.message : "Handled");
  }
}
