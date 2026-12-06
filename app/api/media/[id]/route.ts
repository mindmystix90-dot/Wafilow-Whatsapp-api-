import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireActiveUserSession, handleAuthError } from "@/lib/admin-auth";
import { removeTenantMedia } from "@/lib/media-storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireActiveUserSession();
    const { id } = await params;
    const asset = await prisma.mediaAsset.findFirst({ where: { id, organizationId: user.organizationId }, select: { id: true, storageKey: true } });
    if (!asset) return NextResponse.json({ success: false, error: "Media not found." }, { status: 404 });
    await removeTenantMedia(asset.storageKey);
    await prisma.mediaAsset.delete({ where: { id: asset.id } });
    return NextResponse.json({ success: true });
  } catch (error) { return handleAuthError(error); }
}
