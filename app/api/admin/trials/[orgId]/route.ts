import { NextRequest, NextResponse } from "next/server";
import { requireSuperAdmin, handleAuthError } from "@/lib/admin-auth";
import {
  convertTrialToPaidSubscription,
  endOrganizationTrial,
  extendOrganizationTrial,
} from "@/lib/trial";
import { invalidateAdminMetricsCache } from "@/lib/admin-store";

export const dynamic = "force-dynamic";

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ orgId: string }> }
) {
  try {
    const admin = await requireSuperAdmin();
    const { orgId } = await params;
    const body = await req.json().catch(() => ({}));
    const action = typeof body.action === "string" ? body.action.trim().toLowerCase() : "";

    if (action === "extend") {
      const additionalDays = Number(body.additionalDays ?? 7);
      const result = await extendOrganizationTrial(
        orgId,
        {
          additionalDays,
          notes: typeof body.notes === "string" ? body.notes : null,
        },
        admin
      );
      invalidateAdminMetricsCache();
      return NextResponse.json({
        success: true,
        ...result,
        message: `Trial extended by ${additionalDays} day(s).`,
      });
    }

    if (action === "end") {
      const result = await endOrganizationTrial(
        orgId,
        {
          notes: typeof body.notes === "string" ? body.notes : null,
        },
        admin
      );
      invalidateAdminMetricsCache();
      return NextResponse.json({
        success: true,
        ...result,
        message: "Trial ended. Customer workspace data has been preserved.",
      });
    }

    if (action === "activate_paid") {
      if (typeof body.planSlug !== "string" || !body.planSlug.trim()) {
        return NextResponse.json(
          { success: false, error: "planSlug is required to activate a paid subscription." },
          { status: 400 }
        );
      }

      const result = await convertTrialToPaidSubscription(
        orgId,
        {
          planSlug: body.planSlug,
          billingCycle: body.billingCycle || "monthly",
          amountPaise:
            typeof body.amountPaise === "number" ? body.amountPaise : undefined,
          currency: typeof body.currency === "string" ? body.currency : undefined,
          paymentStatus: body.paymentStatus || "pending",
          paymentMethod: typeof body.paymentMethod === "string" ? body.paymentMethod : "manual",
          discountPercent:
            typeof body.discountPercent === "number" ? body.discountPercent : 0,
          discountAmountPaise:
            typeof body.discountAmountPaise === "number" ? body.discountAmountPaise : 0,
          discountNotes: typeof body.discountNotes === "string" ? body.discountNotes : null,
          invoiceRef: typeof body.invoiceRef === "string" ? body.invoiceRef : null,
          notes: typeof body.notes === "string" ? body.notes : null,
          periodDays: typeof body.periodDays === "number" ? body.periodDays : undefined,
        },
        admin
      );
      invalidateAdminMetricsCache();
      return NextResponse.json({
        success: true,
        ...result,
        message: `Organization converted to paid "${result.planSlug}" plan.`,
      });
    }

    return NextResponse.json(
      {
        success: false,
        error: 'Invalid trial action. Supported actions: "extend", "end", "activate_paid".',
      },
      { status: 400 }
    );
  } catch (error: unknown) {
    if (error instanceof Error && !error.message.startsWith("Unauthorized") && !error.message.startsWith("Forbidden")) {
      return NextResponse.json({ success: false, error: error.message }, { status: 400 });
    }
    return handleAuthError(error);
  }
}
