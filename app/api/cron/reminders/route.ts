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

export interface CronSweepDeps {
  runReminders?: typeof processDueReminders;
  runScheduledMessages?: typeof processDueScheduledMessages;
  runCrmAutomations?: typeof evaluateCrmTimeAutomations;
  now?: () => Date;
}

export interface CronSweepResponse {
  success: true;
  executedAt: string;
  overlapSkipped?: boolean;
  reminders: Awaited<ReturnType<typeof processDueReminders>>;
  scheduledMessages: Awaited<ReturnType<typeof processDueScheduledMessages>>;
  crmAutomations: Awaited<ReturnType<typeof evaluateCrmTimeAutomations>>;
}

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store, no-cache, must-revalidate, proxy-revalidate",
  Pragma: "no-cache",
} as const;

let activeCronSweepInFlight = false;

export function resetCronOverlapGuardForTest() {
  activeCronSweepInFlight = false;
}

export function sanitizeCronErrorMessage(err: unknown, configuredSecret = process.env.CRON_SECRET): string {
  let msg = err instanceof Error ? err.message : "Cron execution failed.";
  const secret = (configuredSecret || "").trim();
  if (secret) {
    msg = msg.split(secret).join("[REDACTED]");
  }
  msg = msg.replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [REDACTED]");
  msg = msg.replace(/postgres(?:ql)?:\/\/[^\s"']+/gi, "[REDACTED_DATABASE_URL]");
  return msg.slice(0, 300);
}

export async function executeCronSweep(deps: CronSweepDeps = {}): Promise<CronSweepResponse> {
  const nowFn = deps.now || (() => new Date());

  if (activeCronSweepInFlight) {
    return {
      success: true,
      overlapSkipped: true,
      executedAt: nowFn().toISOString(),
      reminders: { scanned: 0, claimed: 0, delivered: 0, failed: 0, skipped: 0 },
      scheduledMessages: { scanned: 0, claimed: 0, sent: 0, failed: 0, skipped: 0 },
      crmAutomations: { overdueTriggered: 0, inactiveTriggered: 0 },
    };
  }

  activeCronSweepInFlight = true;
  try {
    const runReminders = deps.runReminders || processDueReminders;
    const runScheduledMessages = deps.runScheduledMessages || processDueScheduledMessages;
    const runCrmAutomations = deps.runCrmAutomations || evaluateCrmTimeAutomations;

    const [reminders, scheduledMessages, crmAutomations] = await Promise.all([
      runReminders(),
      runScheduledMessages(),
      runCrmAutomations(),
    ]);

    return {
      success: true,
      executedAt: nowFn().toISOString(),
      reminders,
      scheduledMessages,
      crmAutomations,
    };
  } finally {
    activeCronSweepInFlight = false;
  }
}

export async function handleCronRun(req: NextRequest, deps: CronSweepDeps = {}) {
  const auth = verifyCronAuthorization(req.headers.get("authorization"));
  if (!auth.authorized) {
    return NextResponse.json(
      { success: false, error: auth.error },
      { status: auth.status, headers: NO_STORE_HEADERS }
    );
  }

  try {
    const result = await executeCronSweep(deps);
    return NextResponse.json(result, { status: 200, headers: NO_STORE_HEADERS });
  } catch (err) {
    const safeMessage = sanitizeCronErrorMessage(err);
    console.error("[Cron Reminders] Worker execution error:", safeMessage);
    return NextResponse.json(
      {
        success: false,
        error: safeMessage,
      },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}

export async function GET(req: NextRequest) {
  return handleCronRun(req);
}

export async function POST(req: NextRequest) {
  return handleCronRun(req);
}
