import { NextResponse } from "next/server";
import { requireActiveUserSession, handleAuthError } from "@/lib/admin-auth";
import { getOrganizationBillingSummary } from "@/lib/plans";

export const dynamic = "force-dynamic";

/**
 * GET /api/billing
 * Returns the authenticated customer's OWN organization plan, trial status, usage vs limits,
 * available INR upgrade plans, and subscription history.
 * Strictly scoped to sessionUser.organizationId — client query params are ignored.
 */
export async function GET() {
  try {
    const sessionUser = await requireActiveUserSession();
    if (!sessionUser.organizationId) {
      return NextResponse.json(
        { success: false, error: "No workspace organization is linked to your account." },
        { status: 404 }
      );
    }

    const summary = await getOrganizationBillingSummary(sessionUser.organizationId);
    if (!summary) {
      return NextResponse.json(
        { success: false, error: "Workspace billing record not found." },
        { status: 404 }
      );
    }

    return NextResponse.json({
      success: true,
      billing: summary,
    });
  } catch (error: unknown) {
    return handleAuthError(error);
  }
}

function rejectCustomerMutation() {
  return NextResponse.json(
    {
      success: false,
      error:
        "Subscription plans, trials, and message quotas are managed server-side. Please contact support or your platform administrator to upgrade your plan.",
    },
    { status: 403 }
  );
}

export async function POST() {
  await requireActiveUserSession().catch(() => null);
  return rejectCustomerMutation();
}

export async function PUT() {
  await requireActiveUserSession().catch(() => null);
  return rejectCustomerMutation();
}

export async function PATCH() {
  await requireActiveUserSession().catch(() => null);
  return rejectCustomerMutation();
}

export async function DELETE() {
  await requireActiveUserSession().catch(() => null);
  return rejectCustomerMutation();
}
