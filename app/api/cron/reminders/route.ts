import crypto from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { processDueReminders } from "@/lib/reminder-engine";
import { processDueScheduledMessages } from "@/lib/scheduled-messages";
import { evaluateCrmTimeAutomations } from "@/lib/automation-engine";

export const dynamic = "force-dynamic";

export function verifyCronAuthorization(
  authorizationHeader: string | null,
  configuredSecret: string | undefined = process.env.CRON_SECRET
): { authorized: boolean; status: number; error?: string } {
  const secret = (configuredSecret || "").trim();
  if (!secret) {
    return {
      authorized: false,
      status: 503,
      error: "CRON_SECRET is not configured on the server.",
    };
  }

  if (!authorizationHeader || !authorizationHeader.startsWith("Bearer ")) {
    return {
      authorized: false,
      status: 401,
      error: "Missing Bearer authorization token.",
    };
  }

  const supplied = authorizationHeader.slice("Bearer ".length).trim();
  const a = Buffer.from(supplied, "utf8");
  const b = Buffer.from(secret, "utf8");
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return {
      authorized: false,
      status: 401,
      error: "Invalid cron secret.",
    };
  }

  return { authorized: true, status: 200 };
}

async function handleCronRun(req: NextRequest) {
  const auth = verifyCronAuthorization(req.headers.get("authorization"));
  if (!auth.authorized) {
    return NextResponse.json({ success: false, error: auth.error }, { status: auth.status });
  }

  try {
    const [reminders, scheduledMessages, crmAutomations] = await Promise.all([
      processDueReminders(),
      processDueScheduledMessages(),
      evaluateCrmTimeAutomations(),
    ]);

    return NextResponse.json({
      success: true,
      executedAt: new Date().toISOString(),
      reminders,
      scheduledMessages,
      crmAutomations,
    });
  } catch (err) {
    console.error("[Cron Reminders] Worker execution error:", err);
    return NextResponse.json(
      {
        success: false,
        error: err instanceof Error ? err.message : "Cron execution failed.",
      },
      { status: 500 }
    );
  }
}

export async function GET(req: NextRequest) {
  return handleCronRun(req);
}

export async function POST(req: NextRequest) {
  return handleCronRun(req);
}
