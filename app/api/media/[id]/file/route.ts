import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireActiveUserSession, handleAuthError } from "@/lib/admin-auth";
import { readTenantMedia } from "@/lib/media-storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireActiveUserSession();
    const { id } = await params;
    const asset = await prisma.mediaAsset.findFirst({ where: { id, organizationId: user.organizationId }, select: { storageKey: true, originalName: true, mimeType: true } });
    if (!asset) return NextResponse.json({ success: false, error: "Media not found." }, { status: 404 });
    const { buffer, mimeType } = await readTenantMedia(asset.storageKey);
    return new NextResponse(new Uint8Array(buffer), { headers: {
      "Content-Type": mimeType || asset.mimeType,
      "Content-Disposition": `inline; filename*=UTF-8''${encodeURIComponent(asset.originalName)}`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    }});
  } catch (error) { return handleAuthError(error); }
}
