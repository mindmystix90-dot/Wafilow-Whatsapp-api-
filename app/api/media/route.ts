import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireActiveUserSession, handleAuthError } from "@/lib/admin-auth";
import { putTenantMedia, removeTenantMedia, validateMediaUpload } from "@/lib/media-storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const user = await requireActiveUserSession();
    const assets = await prisma.mediaAsset.findMany({
      where: { organizationId: user.organizationId },
      orderBy: { createdAt: "desc" },
      select: { id: true, originalName: true, mimeType: true, sizeBytes: true, mediaType: true, createdAt: true },
    });
    return NextResponse.json({ success: true, assets: assets.map(a => ({ ...a, fileUrl: `/api/media/${a.id}/file` })) });
  } catch (error) { return handleAuthError(error); }
}

export async function POST(req: NextRequest) {
  let uploadedKey: string | null = null;
  try {
    const user = await requireActiveUserSession();
    const form = await req.formData();
    const file = form.get("file");
    if (!(file instanceof Blob)) return NextResponse.json({ success: false, error: "Choose a file to upload." }, { status: 400 });
    const name = typeof (file as File).name === "string" ? (file as File).name : "upload";
    const mimeType = file.type.toLowerCase();
    validateMediaUpload(mimeType, file.size);
    const buffer = Buffer.from(await file.arrayBuffer());
    const uploaded = await putTenantMedia({ organizationId: user.organizationId, userId: user.userId, name, mimeType, buffer });
    uploadedKey = uploaded.storageKey;
    const asset = await prisma.mediaAsset.create({ data: { ...uploaded, organizationId: user.organizationId, uploadedById: user.userId } });
    uploadedKey = null;
    return NextResponse.json({ success: true, asset: { id: asset.id, originalName: asset.originalName, mimeType: asset.mimeType, sizeBytes: asset.sizeBytes, mediaType: asset.mediaType, createdAt: asset.createdAt, fileUrl: `/api/media/${asset.id}/file` } }, { status: 201 });
  } catch (error) {
    if (uploadedKey) await removeTenantMedia(uploadedKey).catch(() => {});
    if (error instanceof Error && /Unsupported file|File must be|storage is not configured/.test(error.message)) return NextResponse.json({ success: false, error: error.message }, { status: 400 });
    return handleAuthError(error);
  }
}
