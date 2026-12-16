import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireActiveUserSession, handleAuthError } from "@/lib/admin-auth";
import {
  enrollContactInAutomation,
  updateAutomationEnrollmentStatus,
} from "@/lib/automation-engine";
import { validateEnvironment, WhatsAppEnvironment } from "@/lib/whatsapp";
import { isMissingTableOrColumnError } from "@/lib/db-errors";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const sessionUser = await requireActiveUserSession();
    const { searchParams } = new URL(req.url);
    const contactId = searchParams.get("contactId")?.trim() || undefined;
    const automationId = searchParams.get("automationId")?.trim() || undefined;

    try {
      const enrollments = await prisma.automationEnrollment.findMany({
        where: {
          organizationId: sessionUser.organizationId,
          ...(contactId ? { contactId } : {}),
          ...(automationId ? { automationId } : {}),
        },
        include: {
          automation: { select: { id: true, name: true, triggerType: true, status: true } },
          contact: { select: { id: true, name: true, phoneNumber: true } },
        },
        orderBy: { createdAt: "desc" },
        take: 100,
      });
      return NextResponse.json({ success: true, enrollments });
    } catch (err) {
      if (isMissingTableOrColumnError(err)) {
        return NextResponse.json({ success: true, enrollments: [], schemaReady: false });
      }
      throw err;
    }
  } catch (error: unknown) {
    return handleAuthError(error);
  }
}

export async function POST(req: NextRequest) {
  try {
    const sessionUser = await requireActiveUserSession();
    const body = await req.json().catch(() => ({}));
    const automationId = typeof body.automationId === "string" ? body.automationId.trim() : "";
    const contactId = typeof body.contactId === "string" ? body.contactId.trim() : "";
    const executeImmediately = body.executeImmediately !== false;

    let environment: WhatsAppEnvironment = "production";
    try {
      environment = validateEnvironment(body.environment || "production");
    } catch {
      environment = "production";
    }

    if (!automationId || !contactId) {
      return NextResponse.json(
        { success: false, error: "automationId and contactId are required." },
        { status: 400 }
      );
    }

    const res = await enrollContactInAutomation({
      organizationId: sessionUser.organizationId,
      automationId,
      contactId,
      environment,
      enrolledByUserId: sessionUser.userId,
      executeImmediately,
    });

    if (!res.ok) {
      return NextResponse.json({ success: false, error: res.error }, { status: res.status });
    }
    return NextResponse.json({
      success: true,
      enrollment: res.enrollment,
      runSummary: res.runSummary,
    });
  } catch (error: unknown) {
    return handleAuthError(error);
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const sessionUser = await requireActiveUserSession();
    const body = await req.json().catch(() => ({}));
    const enrollmentId = typeof body.enrollmentId === "string" ? body.enrollmentId.trim() : "";
    const status = typeof body.status === "string" ? body.status.trim() : "";

    if (!enrollmentId || !["active", "paused", "cancelled", "completed"].includes(status)) {
      return NextResponse.json(
        { success: false, error: "Valid enrollmentId and status (active|paused|cancelled|completed) required." },
        { status: 400 }
      );
    }

    const res = await updateAutomationEnrollmentStatus({
      organizationId: sessionUser.organizationId,
      enrollmentId,
      status: status as "active" | "paused" | "cancelled" | "completed",
    });
    if (!res.ok) {
      return NextResponse.json({ success: false, error: res.error }, { status: res.status });
    }
    return NextResponse.json({ success: true, enrollment: res.enrollment });
  } catch (error: unknown) {
    return handleAuthError(error);
  }
}
