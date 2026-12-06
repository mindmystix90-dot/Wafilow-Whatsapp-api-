import { NextRequest, NextResponse } from "next/server";
import {
  normalizePhoneNumber,
  sendWhatsAppMessage,
  getWhatsAppConnection,
  validateEnvironment,
  WhatsAppEnvironment,
} from "@/lib/whatsapp";
import { prisma } from "@/lib/prisma";
import { requireActiveUserSession, handleAuthError } from "@/lib/admin-auth";
import {
  createMessageSchemaSafe,
  extractPrismaErrorCode,
  logInboxDiagnostic,
  upsertConversationTimestampSchemaSafe,
} from "@/lib/inbox-service";

export async function POST(req: NextRequest) {
  try {
    const sessionUser = await requireActiveUserSession();
    const orgId = sessionUser.organizationId;


    const body = await req.json().catch(() => ({}));
    const { to, messageType = "template", text, environment: rawEnv = "production" } = body;

    let environment: WhatsAppEnvironment;
    try {
      environment = validateEnvironment(rawEnv);
    } catch {
      return NextResponse.json(
        { success: false, error: `Invalid environment '${rawEnv}'. Expected 'production' or 'sandbox'.` },
        { status: 400 }
      );
    }

    if (!to) {
      return NextResponse.json(
        { success: false, error: "Recipient phone number ('to') is required." },
        { status: 400 }
      );
    }

    const norm = normalizePhoneNumber(to);
    if (!norm.valid) {
      return NextResponse.json(
        { success: false, error: norm.error },
        { status: 400 }
      );
    }

    const config = await getWhatsAppConnection(orgId, environment);
    if (!config.isConfigured) {
      return NextResponse.json(
        {
          success: false,
          error: `WhatsApp Cloud API is not configured for ${environment.toUpperCase()} mode. Please enter credentials in Settings.`,
          environment,
          configured: false,
        },
        { status: 400 }
      );
    }

    // Default to 'hello_world' template which is pre-approved by Meta for all WABAs
    const sendResult = await sendWhatsAppMessage({
      to: norm.digits,
      type: messageType === "text" ? "text" : "template",
      text: text || `Test ping from Wafilow WhatsApp Cloud API [${environment.toUpperCase()} MODE]`,
      template: {
        name: "hello_world",
        language: { code: "en_US" },
      },
      organizationId: orgId,
      environment,
    });

    if (!sendResult.success) {
      return NextResponse.json(
        {
          success: false,
          environment,
          error: sendResult.error,
          errorCode: sendResult.errorCode,
          errorType: sendResult.errorType,
          metaError: sendResult.rawMetaError,
        },
        { status: 400 }
      );
    }

    // Persist contact, message & conversation to database for audit and inbox tracking with strict tenant isolation
    try {
      const existingContact = await prisma.contact.findUnique({
        where: { phoneNumber: norm.digits },
        select: { id: true, organizationId: true, environment: true },
      });

      if (existingContact && existingContact.organizationId && existingContact.organizationId !== orgId) {
        logInboxDiagnostic("warn", "test_route_contact_org_mismatch", {
          organizationId: orgId,
          environment,
          contactId: existingContact.id,
          reason: "Skipping contact log because phone number belongs to a different organization",
        });
      } else {
        const now = new Date();
        const contact = existingContact
          ? await prisma.contact.update({
              where: { id: existingContact.id },
              data: {
                status: "active",
                organizationId: orgId,
                environment: existingContact.environment === "production" ? "production" : environment,
                updatedAt: now,
              },
              select: { id: true },
            })
          : await prisma.contact.create({
              data: {
                name: `WhatsApp User (${norm.formatted})`,
                phoneNumber: norm.digits,
                waId: norm.digits,
                tags: `${environment === "sandbox" ? "Sandbox Test Ping" : "Test Ping"}`,
                status: "active",
                organizationId: orgId,
                environment,
              },
              select: { id: true },
            });

        await createMessageSchemaSafe({
          contactId: contact.id,
          organizationId: orgId,
          environment,
          wamId: sendResult.messageId,
          direction: "outbound",
          content:
            messageType === "text" && text
              ? text
              : `Template: hello_world (${environment.toUpperCase()} Ping)`,
          type: messageType === "text" ? "text" : "template",
          status: "sent",
          timestamp: now,
        });

        await upsertConversationTimestampSchemaSafe({
          contactId: contact.id,
          organizationId: orgId,
          environment,
          messageTimestamp: now,
        });
      }
    } catch (dbErr) {
      logInboxDiagnostic("error", "test_route_persistence_failed", {
        organizationId: orgId,
        environment,
        wamId: sendResult.messageId ?? null,
        errorCode: extractPrismaErrorCode(dbErr),
        reason: "Could not persist outbound test message to database",
      });
    }

    return NextResponse.json({
      success: true,
      environment,
      messageId: sendResult.messageId,
      recipient: norm.formatted,
      message: `Test WhatsApp ping successfully dispatched via Meta Cloud API in ${environment.toUpperCase()} mode (ID: ${sendResult.messageId}).`,
    });
  } catch (error: unknown) {
    return handleAuthError(error);
  }
}

