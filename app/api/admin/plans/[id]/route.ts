import { NextRequest, NextResponse } from "next/server";
import { requireSuperAdmin, handleAuthError } from "@/lib/admin-auth";
import { setSubscriptionPlanActive, updateSubscriptionPlan } from "@/lib/plans";
import { invalidateAdminMetricsCache } from "@/lib/admin-store";

export const dynamic = "force-dynamic";

export async function PUT(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const admin = await requireSuperAdmin();
    const { id } = await params;
    const body = await req.json().catch(() => ({}));

    const features =
      body.features === undefined
        ? undefined
        : Array.isArray(body.features)
        ? body.features.map(String)
        : typeof body.features === "string"
        ? body.features
            .split("\n")
            .map((s: string) => s.trim())
            .filter(Boolean)
        : [];

    const plan = await updateSubscriptionPlan(
      id,
      {
        name: typeof body.name === "string" ? body.name : undefined,
        description:
          body.description === null || typeof body.description === "string"
            ? body.description
            : undefined,
        currency: typeof body.currency === "string" ? body.currency : undefined,
        monthlyPricePaise:
          body.monthlyPricePaise !== undefined ? Number(body.monthlyPricePaise) : undefined,
        annualPricePaise:
          body.annualPricePaise !== undefined ? Number(body.annualPricePaise) : undefined,
        messageLimit: body.messageLimit !== undefined ? Number(body.messageLimit) : undefined,
        whatsappAccountLimit:
          body.whatsappAccountLimit !== undefined ? Number(body.whatsappAccountLimit) : undefined,
        teamMemberLimit:
          body.teamMemberLimit !== undefined ? Number(body.teamMemberLimit) : undefined,
        features,
        isActive: typeof body.isActive === "boolean" ? body.isActive : undefined,
        isPopular: typeof body.isPopular === "boolean" ? body.isPopular : undefined,
        sortOrder: body.sortOrder !== undefined ? Number(body.sortOrder) : undefined,
      },
      admin
    );

    invalidateAdminMetricsCache();

    return NextResponse.json({
      success: true,
      plan,
      message: `Subscription plan "${plan.name}" updated successfully.`,
    });
  } catch (error: unknown) {
    if (error instanceof Error && !error.message.startsWith("Unauthorized") && !error.message.startsWith("Forbidden")) {
      return NextResponse.json({ success: false, error: error.message }, { status: 400 });
    }
    return handleAuthError(error);
  }
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const admin = await requireSuperAdmin();
    const { id } = await params;
    const body = await req.json().catch(() => ({}));

    if (typeof body.isActive !== "boolean") {
      return NextResponse.json(
        { success: false, error: "Boolean isActive field is required." },
        { status: 400 }
      );
    }

    const plan = await setSubscriptionPlanActive(id, body.isActive, admin);
    invalidateAdminMetricsCache();

    return NextResponse.json({
      success: true,
      plan,
      message: `Plan "${plan.name}" ${plan.isActive ? "activated" : "deactivated"}.`,
    });
  } catch (error: unknown) {
    if (error instanceof Error && !error.message.startsWith("Unauthorized") && !error.message.startsWith("Forbidden")) {
      return NextResponse.json({ success: false, error: error.message }, { status: 400 });
    }
    return handleAuthError(error);
  }
}
