import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { handleAuthError, requireActiveUserSession } from "@/lib/admin-auth";
import { testChatbotReply } from "@/lib/ai-chatbot";

const testChatbotSchema = z
  .object({
    message: z.string().trim().min(1).max(2000),
    history: z
      .array(
        z.object({
          role: z.enum(["user", "assistant"]),
          content: z.string().max(2000),
        })
      )
      .max(12)
      .optional(),
    simulateWindowClosed: z.boolean().optional(),
  })
  .strict();

export async function POST(req: NextRequest) {
  try {
    const session = await requireActiveUserSession();
    const body = await req.json().catch(() => null);
    const parsed = testChatbotSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: parsed.error.issues[0]?.message || "Invalid test message." },
        { status: 400 }
      );
    }

    const result = await testChatbotReply({
      organizationId: session.organizationId,
      userId: session.userId,
      message: parsed.data.message,
      history: parsed.data.history,
      simulateWindowClosed: parsed.data.simulateWindowClosed,
    });

    return NextResponse.json(result, { status: result.success ? 200 : 502 });
  } catch (error) {
    return handleAuthError(error);
  }
}
