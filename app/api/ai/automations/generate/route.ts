import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { handleAuthError, requireActiveUserSession } from "@/lib/admin-auth";
import { generateAutomationWorkflowFromPrompt } from "@/lib/ai-automation";

const generateSchema = z
  .object({
    prompt: z
      .string()
      .trim()
      .min(6, "Describe the automation workflow in at least 6 characters.")
      .max(2000),
  })
  .strict();

export async function POST(req: NextRequest) {
  try {
    const session = await requireActiveUserSession();
    const body = await req.json().catch(() => null);
    const parsed = generateSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: parsed.error.issues[0]?.message || "Invalid automation prompt." },
        { status: 400 }
      );
    }

    const preview = await generateAutomationWorkflowFromPrompt({
      organizationId: session.organizationId,
      userId: session.userId,
      prompt: parsed.data.prompt,
    });

    return NextResponse.json(preview, { status: preview.success ? 200 : 422 });
  } catch (error) {
    return handleAuthError(error);
  }
}
