import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireActiveUserSession, handleAuthError } from "@/lib/admin-auth";

export const dynamic = "force-dynamic";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const sessionUser = await requireActiveUserSession();
    const orgId = sessionUser.organizationId;
    const { id: contactId } = await context.params;

    const contact = await prisma.contact.findFirst({
      where: { id: contactId, organizationId: orgId },
      select: { id: true },
    });
    if (!contact) {
      return NextResponse.json(
        { success: false, error: "Contact not found in your workspace." },
        { status: 404 }
      );
    }

    const body = await req.json().catch(() => ({}));
    const content = typeof body.content === "string" ? body.content.trim().slice(0, 4000) : "";
    if (!content) {
      return NextResponse.json({ success: false, error: "Note content cannot be empty." }, { status: 400 });
    }

    const author = await prisma.user
      .findUnique({
        where: { id: sessionUser.userId },
        select: { name: true },
      })
      .catch(() => null);

    const note = await prisma.contactNote.create({
      data: {
        organizationId: orgId,
        contactId: contact.id,
        authorUserId: sessionUser.userId,
        authorName: author?.name || sessionUser.userEmail || "Team Member",
        content,
      },
    });

    await prisma.contact
      .update({
        where: { id: contact.id },
        data: { lastInteractionAt: new Date(), updatedAt: new Date() },
        select: { id: true },
      })
      .catch(() => {});

    return NextResponse.json({ success: true, note });
  } catch (error: unknown) {
    return handleAuthError(error);
  }
}

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const sessionUser = await requireActiveUserSession();
    const orgId = sessionUser.organizationId;
    const { id: contactId } = await context.params;
    const { searchParams } = new URL(req.url);
    const noteId = searchParams.get("noteId");

    if (!noteId) {
      return NextResponse.json({ success: false, error: "noteId query param is required." }, { status: 400 });
    }

    const deleted = await prisma.contactNote.deleteMany({
      where: {
        id: noteId,
        contactId,
        organizationId: orgId,
      },
    });

    if (deleted.count === 0) {
      return NextResponse.json({ success: false, error: "Note not found." }, { status: 404 });
    }

    return NextResponse.json({ success: true, deletedId: noteId });
  } catch (error: unknown) {
    return handleAuthError(error);
  }
}
