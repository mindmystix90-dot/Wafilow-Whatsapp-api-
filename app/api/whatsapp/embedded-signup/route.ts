import { NextRequest, NextResponse } from "next/server";
import { requireActiveUserSession, handleAuthError } from "@/lib/admin-auth";
import { evaluateReleaseGate } from "@/lib/release-gate";
import {
  ConflictError,
  executeEmbeddedSignupExchange,
  ValidationError,
} from "@/lib/embedded-signup-server";

export const dynamic = "force-dynamic";

/**
 * POST /api/whatsapp/embedded-signup
 *
 * Secure server-side endpoint for Meta WhatsApp Embedded Signup v5 (with v4 fallback).
 * - Enforces maintenance mode and feature rollout gate with super_admin owner bypass.
 * - Delegates OAuth exchange, tenant isolation, overwrite protection, webhook verification,
 *   and Coexistence onboarding state tracking to `executeEmbeddedSignupExchange`.
 * - NEVER exposes access tokens, secrets, or authorization codes to browser or logs.
 */
export async function POST(req: NextRequest) {
  try {
    const sessionUser = await requireActiveUserSession();
    const userOrgId = sessionUser.organizationId;

    const gateCheck = await evaluateReleaseGate({
      scope: "embedded_signup",
      userRole: sessionUser.userRole,
      organizationId: userOrgId,
      featureKey: "embedded_signup_v5",
    });

    if (!gateCheck.allowed) {
      return NextResponse.json(
        {
          success: false,
          error:
            gateCheck.reason ||
            "WhatsApp onboarding is temporarily unavailable during maintenance.",
        },
        { status: gateCheck.statusCode }
      );
    }

    const body = await req.json().catch(() => ({}));
    const result = await executeEmbeddedSignupExchange({
      organizationId: userOrgId,
      userId: sessionUser.userId,
      userEmail: sessionUser.userEmail,
      code: body.code,
      wabaId: body.wabaId,
      phoneNumberId: body.phoneNumberId,
      sessionInfo: body.sessionInfo,
      event: body.event,
      replaceExisting: body.replaceExisting === true,
    });

    return NextResponse.json(result);
  } catch (error: unknown) {
    if (error instanceof ConflictError) {
      return NextResponse.json(
        {
          success: false,
          code: error.code,
          error: error.message,
          ...(error.details || {}),
        },
        { status: 409 }
      );
    }

    if (error instanceof ValidationError) {
      return NextResponse.json(
        { success: false, error: error.message },
        { status: error.statusCode }
      );
    }

    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      (error as { code?: string }).code === "P2002"
    ) {
      return NextResponse.json(
        {
          success: false,
          error:
            "A unique constraint conflict occurred: This WABA or phone number is already registered to another organization.",
        },
        { status: 409 }
      );
    }

    const errMsg = error instanceof Error ? error.message : "Internal server error occurred.";
    console.error("[Embedded Signup Error]:", errMsg);
    return handleAuthError(error);
  }
}
