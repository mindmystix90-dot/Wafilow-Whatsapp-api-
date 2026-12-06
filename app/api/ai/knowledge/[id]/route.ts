import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { handleAuthError, requireActiveUserSession } from "@/lib/admin-auth";

const patchSchema = z.object({
  kind: z.enum(["entry", "document"]),
  isActive: z.boolean().optional(),
  question: z.string().trim().min(2).max(500).optional(),
  answer: z.string().trim().min(2).max(4000).optional(),
  keywords: z.string().max(400).optional(),
  title: z.string().trim().min(2).max(160).optional(),
  category: z.string().trim().min(1).max(60).optional(),
  content: z.string().trim().min(5).max(15000).optional(),
});

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const session = await requireActiveUserSession();
    const { id } = await context.params;
    const body = await req.json().catch(() => null);
    const parsed = patchSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: parsed.error.issues[0]?.message || "Invalid update payload." },
        { status: 400 }
      );
    }

    if (parsed.data.kind === "entry") {
      const existing = await prisma.aIKnowledgeEntry.findFirst({
        where: { id, organizationId: session.organizationId },
        select: { id: true },
      });
      if (!existing) {
        return NextResponse.json({ success: false, error: "FAQ entry not found." }, { status: 404 });
      }
      const entry = await prisma.aIKnowledgeEntry.update({
        where: { id },
        data: {
          ...(parsed.data.isActive !== undefined ? { isActive: parsed.data.isActive } : {}),
          ...(parsed.data.question !== undefined ? { question: parsed.data.question } : {}),
          ...(parsed.data.answer !== undefined ? { answer: parsed.data.answer } : {}),
          ...(parsed.data.keywords !== undefined
            ? { keywords: parsed.data.keywords.trim() || null }
            : {}),
        },
      });
      return NextResponse.json({ success: true, entry });
    }

    const existingDoc = await prisma.aIKnowledgeDocument.findFirst({
      where: { id, organizationId: session.organizationId },
      select: { id: true },
    });
    if (!existingDoc) {
      return NextResponse.json({ success: false, error: "Knowledge document not found." }, { status: 404 });
    }
    const document = await prisma.aIKnowledgeDocument.update({
      where: { id },
      data: {
        ...(parsed.data.isActive !== undefined ? { isActive: parsed.data.isActive } : {}),
        ...(parsed.data.title !== undefined ? { title: parsed.data.title } : {}),
        ...(parsed.data.category !== undefined ? { category: parsed.data.category } : {}),
        ...(parsed.data.content !== undefined ? { content: parsed.data.content } : {}),
      },
    });
    return NextResponse.json({ success: true, document });
  } catch (error) {
    return handleAuthError(error);
  }
}

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const session = await requireActiveUserSession();
    const { id } = await context.params;
    const kind = req.nextUrl.searchParams.get("kind") || "entry";

    if (kind === "document") {
      const existing = await prisma.aIKnowledgeDocument.findFirst({
        where: { id, organizationId: session.organizationId },
        select: { id: true },
      });
      if (!existing) {
        return NextResponse.json({ success: false, error: "Knowledge document not found." }, { status: 404 });
      }
      await prisma.aIKnowledgeDocument.delete({ where: { id } });
      return NextResponse.json({ success: true, deletedId: id });
    }

    const existing = await prisma.aIKnowledgeEntry.findFirst({
      where: { id, organizationId: session.organizationId },
      select: { id: true },
    });
    if (!existing) {
      return NextResponse.json({ success: false, error: "FAQ entry not found." }, { status: 404 });
    }
    await prisma.aIKnowledgeEntry.delete({ where: { id } });
    return NextResponse.json({ success: true, deletedId: id });
  } catch (error) {
    return handleAuthError(error);
  }
}
