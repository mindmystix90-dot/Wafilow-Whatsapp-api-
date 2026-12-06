import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { handleAuthError, requireActiveUserSession } from "@/lib/admin-auth";
import { runInboxMessageAssistant } from "@/lib/ai-inbox-assistant";

const inboxAssistSchema = z
  .object({
    contactId: z.string().trim().min(1),
    environment: z.enum(["production", "sandbox"]).optional(),
    action: z.enum([
      "generate_reply",
      "improve_writing",
      "make_professional",
      "make_friendly",
      "make_shorter",
      "make_detailed",
      "translate",
      "fix_grammar",
      "summarize_conversation",
      "suggest_next_response",
    ]),
    draftText: z.string().max(4000).optional(),
    targetLanguage: z.string().trim().max(40).optional(),
  })
  .strict();

export async function POST(req: NextRequest) {
  try {
    const session = await requireActiveUserSession();
    const body = await req.json().catch(() => null);
    const parsed = inboxAssistSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: parsed.error.issues[0]?.message || "Invalid AI assistant request." },
        { status: 400 }
      );
    }

    const result = await runInboxMessageAssistant({
      organizationId: session.organizationId,
      userId: session.userId,
      contactId: parsed.data.contactId,
      environment: parsed.data.environment || "production",
      action: parsed.data.action,
      draftText: parsed.data.draftText,
      targetLanguage: parsed.data.targetLanguage,
    });

    return NextResponse.json(result, { status: result.statusCode || (result.success ? 200 : 500) });
  } catch (error) {
    return handleAuthError(error);
  }
}
