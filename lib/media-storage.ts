import { Storage } from "@google-cloud/storage";
import { randomUUID } from "crypto";

const MAX_MEDIA_BYTES = 16 * 1024 * 1024;
const ALLOWED_MEDIA = new Map<string, string>([
  ["image/jpeg", "image"], ["image/png", "image"], ["image/webp", "image"],
  ["video/mp4", "video"], ["audio/mpeg", "audio"], ["audio/ogg", "audio"],
  ["audio/mp4", "audio"], ["application/pdf", "document"],
  ["application/msword", "document"],
  ["application/vnd.openxmlformats-officedocument.wordprocessingml.document", "document"],
]);

let client: Storage | null = null;
function getBucket() {
  const bucketName = process.env.GCS_BUCKET_NAME || process.env.STORAGE_BUCKET;
  if (!bucketName) throw new Error("Private media storage is not configured. Set GCS_BUCKET_NAME.");
  if (!client) {
    const privateKey = process.env.GCS_PRIVATE_KEY?.replace(/\\n/g, "\n");
    const email = process.env.GCS_CLIENT_EMAIL;
    client = email && privateKey
      ? new Storage({ projectId: process.env.GCS_PROJECT_ID || process.env.GOOGLE_CLOUD_PROJECT, credentials: { client_email: email, private_key: privateKey } })
      : new Storage({ projectId: process.env.GCS_PROJECT_ID || process.env.GOOGLE_CLOUD_PROJECT });
  }
  return client.bucket(bucketName);
}
export function classifyMedia(mimeType: string) { return ALLOWED_MEDIA.get(mimeType.toLowerCase()) || null; }
export function validateMediaUpload(mimeType: string, size: number) {
  if (!classifyMedia(mimeType)) throw new Error("Unsupported file type. Allowed: JPEG, PNG, WebP, MP4, MP3, OGG, PDF, DOC and DOCX.");
  if (!Number.isFinite(size) || size <= 0 || size > MAX_MEDIA_BYTES) throw new Error("File must be between 1 byte and 16 MB.");
}
export async function putTenantMedia(args: { organizationId: string; userId: string; name: string; mimeType: string; buffer: Buffer }) {
  validateMediaUpload(args.mimeType, args.buffer.length);
  const id = randomUUID();
  const safeName = args.name.replace(/[^a-zA-Z0-9._-]/g, "_").slice(-120) || "upload";
  const key = `tenants/${args.organizationId}/media/${id}/${safeName}`;
  await getBucket().file(key).save(args.buffer, {
    resumable: false,
    private: true,
    metadata: { contentType: args.mimeType, cacheControl: "private, no-store", metadata: { organizationId: args.organizationId, uploadedById: args.userId } },
  });
  return { id, storageKey: key, originalName: args.name, mimeType: args.mimeType, sizeBytes: args.buffer.length, mediaType: classifyMedia(args.mimeType)! };
}
export async function readTenantMedia(storageKey: string) {
  const [buffer] = await getBucket().file(storageKey).download();
  const [metadata] = await getBucket().file(storageKey).getMetadata();
  return { buffer, mimeType: String(metadata.contentType || "application/octet-stream") };
}
export async function removeTenantMedia(storageKey: string) {
  await getBucket().file(storageKey).delete({ ignoreNotFound: true });
}
