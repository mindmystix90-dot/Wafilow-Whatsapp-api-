import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireActiveUserSession, handleAuthError } from "@/lib/admin-auth";
import {
  executeAutomationWorkflow,
  matchesTrigger,
  normalizeAutomationRow,
} from "@/lib/automation-engine";

export const dynamic = "force-dynamic";

/**
 * POST /api/automations/[id]/test
 * Runs a tenant-isolated test execution against a real contact in the caller's workspace
 * (or a dry-run simulation if dryRun !== false).
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const user = await requireActiveUserSession();
    const { id } = await params;
    const body = await req.json().catch(() => ({}));

    const row = await prisma.automation.findFirst({
      where: { id, organizationId: user.organizationId },
    });

    if (!row) {
      return NextResponse.json(
        { success: false, error: "Automation workflow not found." },
        { status: 404 }
      );
    }

    const automation = normalizeAutomationRow(row as unknown as Record<string, unknown>);
    const dryRun = body.dryRun !== false; // Default to safe dry-run unless explicitly live-tested
    const sampleMessage =
      typeof body.messageContent === "string" ? body.messageContent : "Hello test message";

    let contactId = typeof body.contactId === "string" && body.contactId.trim() ? body.contactId.trim() : null;
    if (!contactId) {
      const sampleContact = await prisma.contact.findFirst({
        where: { organizationId: user.organizationId },
        orderBy: { updatedAt: "desc" },
        select: { id: true },
      });
      contactId = sampleContact?.id || null;
    }

    if (!contactId) {
      return NextResponse.json(
        {
          success: false,
          error: "Create at least one contact in your workspace before running an automation test.",
        },
        { status: 400 }
      );
    }

    const testEvent = {
      organizationId: user.organizationId,
      environment: (body.environment === "sandbox" ? "sandbox" : "production") as "production" | "sandbox",
      triggerType: automation.triggerType,
      eventId: `manual_test_${Date.now()}`,
      contactId,
      messageContent: sampleMessage,
      messageType: "text",
      assignedUserId: typeof body.assignedUserId === "string" ? body.assignedUserId : user.userId,
      isTest: true,
      dryRun,
    };

    const triggerMatched = matchesTrigger(automation, testEvent);
    if (!triggerMatched) {
      return NextResponse.json({
        success: true,
        result: {
          automationId: automation.id,
          automationName: automation.name,
          executionId: null,
          status: "skipped",
          matchedTrigger: false,
          matchedConditions: false,
          branchExecuted: "none",
          actionsExecuted: 0,
          actionsSucceeded: 0,
          attempts: 0,
          actionResults: [],
          errorMessage: "Sample event did not match this automation's trigger criteria.",
        },
      });
    }

    const result = await executeAutomationWorkflow(automation, testEvent);
    return NextResponse.json({ success: true, result });
  } catch (error: unknown) {
    return handleAuthError(error);
  }
}
