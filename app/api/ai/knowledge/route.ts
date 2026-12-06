import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { handleAuthError, requireActiveUserSession } from "@/lib/admin-auth";
import { isMissingTableOrColumnError } from "@/lib/db-errors";

const createEntrySchema = z.object({
  kind: z.literal("entry"),
  question: z.string().trim().min(2).max(500),
  answer: z.string().trim().min(2).max(4000),
  keywords: z.string().max(400).optional(),
  isActive: z.boolean().optional(),
});

const createDocumentSchema = z.object({
  kind: z.literal("document"),
  title: z.string().trim().min(2).max(160),
  category: z.string().trim().min(1).max(60).optional(),
  content: z.string().trim().min(5).max(15000),
  isActive: z.boolean().optional(),
});

const createKnowledgeSchema = z.discriminatedUnion("kind", [
  createEntrySchema,
  createDocumentSchema,
]);

export async function GET() {
  try {
    const session = await requireActiveUserSession();
    try {
      const [entries, documents] = await Promise.all([
        prisma.aIKnowledgeEntry.findMany({
          where: { organizationId: session.organizationId },
          orderBy: { updatedAt: "desc" },
          take: 100,
        }),
        prisma.aIKnowledgeDocument.findMany({
          where: { organizationId: session.organizationId },
          orderBy: { updatedAt: "desc" },
          take: 50,
        }),
      ]);
      return NextResponse.json({
        success: true,
        schemaReady: true,
        entries,
        documents,
      });
    } catch (dbErr) {
      if (isMissingTableOrColumnError(dbErr)) {
        return NextResponse.json({
          success: true,
          schemaReady: false,
          entries: [],
          documents: [],
        });
      }
      throw dbErr;
    }
  } catch (error) {
    return handleAuthError(error);
  }
}

export async function POST(req: NextRequest) {
  try {
    const session = await requireActiveUserSession();
    const body = await req.json().catch(() => null);
    const parsed = createKnowledgeSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: parsed.error.issues[0]?.message || "Invalid knowledge base payload." },
        { status: 400 }
      );
    }

    try {
      if (parsed.data.kind === "entry") {
        const entry = await prisma.aIKnowledgeEntry.create({
          data: {
            organizationId: session.organizationId,
            question: parsed.data.question,
            answer: parsed.data.answer,
            keywords: parsed.data.keywords?.trim() || null,
            isActive: parsed.data.isActive ?? true,
          },
        });
        return NextResponse.json({ success: true, entry }, { status: 201 });
      }

      const document = await prisma.aIKnowledgeDocument.create({
        data: {
          organizationId: session.organizationId,
          title: parsed.data.title,
          category: parsed.data.category || "General",
          content: parsed.data.content,
          isActive: parsed.data.isActive ?? true,
          createdBy: session.userEmail || session.userId,
        },
      });
      return NextResponse.json({ success: true, document }, { status: 201 });
    } catch (dbErr) {
      if (isMissingTableOrColumnError(dbErr)) {
        return NextResponse.json(
          { success: false, error: "AI knowledge tables are not migrated yet." },
          { status: 503 }
        );
      }
      throw dbErr;
    }
  } catch (error) {
    return handleAuthError(error);
  }
}
