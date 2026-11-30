import { NextRequest, NextResponse } from "next/server";
import { requireSuperAdmin, handleAuthError } from "@/lib/admin-auth";
import { createSubscriptionPlan, listSubscriptionPlans } from "@/lib/plans";
import {
  SUPPORTED_CURRENCIES,
  getPlatformDefaultCurrency,
  setPlatformDefaultCurrency,
} from "@/lib/currency";
import { invalidateAdminMetricsCache } from "@/lib/admin-store";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    await requireSuperAdmin();
    const { searchParams } = new URL(req.url);
    const includeInactive = searchParams.get("includeInactive") !== "false";

    const [{ plans, schemaReady }, defaultCurrency] = await Promise.all([
      listSubscriptionPlans({ includeInactive }),
      getPlatformDefaultCurrency(),
    ]);

    return NextResponse.json({
      success: true,
      plans,
      schemaReady,
      defaultCurrency,
      supportedCurrencies: SUPPORTED_CURRENCIES,
    });
  } catch (error: unknown) {
    return handleAuthError(error);
  }
}

export async function POST(req: NextRequest) {
  try {
    const admin = await requireSuperAdmin();
    const body = await req.json().catch(() => ({}));

    if (body?.action === "set_default_currency") {
      if (typeof body.currency !== "string" || !body.currency.trim()) {
        return NextResponse.json(
          { success: false, error: "A valid currency code is required." },
          { status: 400 }
        );
      }
      const defaultCurrency = await setPlatformDefaultCurrency(body.currency, admin);
      invalidateAdminMetricsCache();
      return NextResponse.json({
        success: true,
        defaultCurrency,
        message: `Default platform currency updated to ${defaultCurrency}. Existing billing rows retain their explicit currency.`,
      });
    }

    const plan = await createSubscriptionPlan(
      {
        slug: String(body.slug || ""),
        name: String(body.name || ""),
        description: typeof body.description === "string" ? body.description : null,
        currency: typeof body.currency === "string" ? body.currency : undefined,
        monthlyPricePaise: Number(body.monthlyPricePaise ?? 0),
        annualPricePaise: Number(body.annualPricePaise ?? 0),
        messageLimit: Number(body.messageLimit ?? 5000),
        whatsappAccountLimit: Number(body.whatsappAccountLimit ?? 1),
        teamMemberLimit: Number(body.teamMemberLimit ?? 3),
        features: Array.isArray(body.features)
          ? body.features.map(String)
          : typeof body.features === "string"
          ? body.features
              .split("\n")
              .map((s: string) => s.trim())
              .filter(Boolean)
          : [],
        isActive: body.isActive !== false,
        isPopular: Boolean(body.isPopular),
        sortOrder: Number(body.sortOrder ?? 10),
      },
      admin
    );

    invalidateAdminMetricsCache();

    return NextResponse.json({
      success: true,
      plan,
      message: `Subscription plan "${plan.name}" created successfully.`,
    });
  } catch (error: unknown) {
    if (error instanceof Error && !error.message.startsWith("Unauthorized") && !error.message.startsWith("Forbidden")) {
      return NextResponse.json({ success: false, error: error.message }, { status: 400 });
    }
    return handleAuthError(error);
  }
}
