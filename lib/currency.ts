import { prisma } from "@/lib/prisma";
import { isMissingTableOrColumnError } from "@/lib/db-errors";
import { recordAuditLog } from "@/lib/audit-log";

export const DEFAULT_PLATFORM_CURRENCY = "INR";
export const SUPPORTED_CURRENCIES = ["INR", "USD", "EUR", "GBP"] as const;
export type SupportedCurrency = (typeof SUPPORTED_CURRENCIES)[number];

const PLATFORM_CURRENCY_SETTING_KEY = "default_currency";

const CURRENCY_LOCALES: Record<string, string> = {
  INR: "en-IN",
  USD: "en-US",
  EUR: "en-IE",
  GBP: "en-GB",
};

const CURRENCY_SYMBOLS: Record<string, string> = {
  INR: "₹",
  USD: "$",
  EUR: "€",
  GBP: "£",
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type DbClient = any;

export function normalizeCurrency(
  currency?: string | null,
  fallback: string = DEFAULT_PLATFORM_CURRENCY
): string {
  if (!currency || typeof currency !== "string") return fallback;
  const upper = currency.trim().toUpperCase().slice(0, 6);
  if (!upper) return fallback;
  return upper;
}

export function isSupportedCurrency(currency: string): currency is SupportedCurrency {
  return (SUPPORTED_CURRENCIES as readonly string[]).includes(currency.toUpperCase());
}

export function getCurrencySymbol(currency: string = DEFAULT_PLATFORM_CURRENCY): string {
  const code = normalizeCurrency(currency);
  return CURRENCY_SYMBOLS[code] || `${code} `;
}

/**
 * Converts major currency units (e.g., rupees) to integer minor units (e.g., paise).
 * Always uses Math.round to prevent IEEE-754 floating-point drift.
 */
export function majorToMinorUnits(amountMajor: number): number {
  if (!Number.isFinite(amountMajor) || amountMajor < 0) return 0;
  return Math.round(amountMajor * 100);
}

/**
 * Converts integer minor units (e.g., paise) to major currency units (e.g., rupees).
 */
export function minorToMajorUnits(amountMinor: number): number {
  if (!Number.isFinite(amountMinor)) return 0;
  return amountMinor / 100;
}

export const rupeesToPaise = majorToMinorUnits;
export const paiseToRupees = minorToMajorUnits;

/**
 * Formats an integer minor-unit amount (paise for INR, cents for USD) using proper
 * locale grouping (e.g., en-IN Indian grouping for INR: ₹1,25,000 or ₹1,499.50).
 * Never mislabels non-INR currencies as ₹.
 */
export function formatCurrency(
  amountMinor: number,
  currency: string = DEFAULT_PLATFORM_CURRENCY,
  options?: { showDecimals?: boolean }
): string {
  const code = normalizeCurrency(currency);
  const safeMinor = Number.isFinite(amountMinor) ? Math.round(amountMinor) : 0;
  const major = safeMinor / 100;
  const hasFraction = safeMinor % 100 !== 0;
  const fractionDigits = options?.showDecimals === true || hasFraction ? 2 : 0;
  const locale = CURRENCY_LOCALES[code] || "en-IN";

  try {
    return new Intl.NumberFormat(locale, {
      style: "currency",
      currency: code,
      minimumFractionDigits: fractionDigits,
      maximumFractionDigits: fractionDigits,
    }).format(major);
  } catch {
    const symbol = getCurrencySymbol(code);
    return `${symbol}${major.toFixed(fractionDigits)}`;
  }
}

/**
 * Applies percentage and/or flat minor-unit discount safely in integer minor units.
 */
export function applyDiscountMinorUnits(
  baseMinor: number,
  discountPercent = 0,
  discountAmountMinor = 0
): number {
  const safeBase = Number.isFinite(baseMinor) && baseMinor > 0 ? Math.round(baseMinor) : 0;
  const safePercent = Number.isFinite(discountPercent)
    ? Math.max(0, Math.min(100, discountPercent))
    : 0;
  const safeFlat = Number.isFinite(discountAmountMinor) && discountAmountMinor > 0
    ? Math.round(discountAmountMinor)
    : 0;

  const afterPercent = Math.round(safeBase * ((100 - safePercent) / 100));
  return Math.max(0, afterPercent - safeFlat);
}

/**
 * Reads the configurable platform default currency from PlatformSetting (defaults to INR).
 */
export async function getPlatformDefaultCurrency(db: DbClient = prisma): Promise<string> {
  try {
    if (!db?.platformSetting?.findUnique) {
      return DEFAULT_PLATFORM_CURRENCY;
    }
    const setting = await db.platformSetting.findUnique({
      where: { key: PLATFORM_CURRENCY_SETTING_KEY },
    });
    if (setting?.value) {
      const normalized = normalizeCurrency(setting.value);
      if (isSupportedCurrency(normalized)) {
        return normalized;
      }
    }
    return DEFAULT_PLATFORM_CURRENCY;
  } catch (err) {
    if (isMissingTableOrColumnError(err)) {
      return DEFAULT_PLATFORM_CURRENCY;
    }
    return DEFAULT_PLATFORM_CURRENCY;
  }
}

/**
 * Updates the configurable platform default currency and records an audit entry.
 */
export async function setPlatformDefaultCurrency(
  currency: string,
  admin: { adminId: string; adminEmail: string },
  db: DbClient = prisma
): Promise<string> {
  const normalized = normalizeCurrency(currency);
  if (!isSupportedCurrency(normalized)) {
    throw new Error(
      `Unsupported currency "${currency}". Supported currencies: ${SUPPORTED_CURRENCIES.join(", ")}.`
    );
  }

  if (db?.platformSetting?.upsert) {
    try {
      await db.platformSetting.upsert({
        where: { key: PLATFORM_CURRENCY_SETTING_KEY },
        update: {
          value: normalized,
          updatedBy: admin.adminEmail,
        },
        create: {
          key: PLATFORM_CURRENCY_SETTING_KEY,
          value: normalized,
          updatedBy: admin.adminEmail,
        },
      });
    } catch (err) {
      if (!isMissingTableOrColumnError(err)) {
        throw err;
      }
    }
  }

  await recordAuditLog(
    {
      actorId: admin.adminId,
      actorEmail: admin.adminEmail,
      action: "PLATFORM_CURRENCY_UPDATE",
      targetType: "SYSTEM",
      targetId: PLATFORM_CURRENCY_SETTING_KEY,
      details: { defaultCurrency: normalized },
    },
    db
  );

  return normalized;
}

export interface MrrInputItem {
  amountMinor: number;
  billingCycle?: string | null;
  currency?: string | null;
  status?: string | null;
  paymentStatus?: string | null;
  trialStatus?: string | null;
}

export interface MultiCurrencyMrrSummary {
  primaryCurrency: string;
  primaryMrrMinor: number;
  totalsByCurrency: Record<string, number>;
  foreignTotals: Record<string, number>;
  hasLegacyForeignCurrency: boolean;
}

/**
 * Aggregates Monthly Recurring Revenue strictly separated by explicit currency.
 * Never sums USD or other foreign currency subscriptions into INR totals.
 */
export function aggregateMrrByCurrency(
  items: MrrInputItem[],
  primaryCurrency: string = DEFAULT_PLATFORM_CURRENCY
): MultiCurrencyMrrSummary {
  const primary = normalizeCurrency(primaryCurrency);
  const totalsByCurrency: Record<string, number> = { [primary]: 0 };

  for (const item of items) {
    // Exclude suspended workspaces, unpaid/expired trials, and zero-value rows from MRR
    if (item.status && item.status.toLowerCase() === "suspended") continue;
    if (item.paymentStatus && item.paymentStatus.toLowerCase() === "trial") continue;
    if (item.trialStatus && (item.trialStatus === "active" || item.trialStatus === "expired" || item.trialStatus === "ended")) {
      continue;
    }

    const minor = Number.isFinite(item.amountMinor) && item.amountMinor > 0 ? Math.round(item.amountMinor) : 0;
    if (minor <= 0) continue;

    const cycle = (item.billingCycle || "monthly").toLowerCase();
    let monthlyEquivalent = minor;
    if (cycle === "annual" || cycle === "yearly") {
      monthlyEquivalent = Math.round(minor / 12);
    } else if (cycle === "quarterly") {
      monthlyEquivalent = Math.round(minor / 3);
    }

    const code = normalizeCurrency(item.currency, primary);
    totalsByCurrency[code] = (totalsByCurrency[code] || 0) + monthlyEquivalent;
  }

  const foreignTotals: Record<string, number> = {};
  for (const [code, total] of Object.entries(totalsByCurrency)) {
    if (code !== primary && total > 0) {
      foreignTotals[code] = total;
    }
  }

  return {
    primaryCurrency: primary,
    primaryMrrMinor: totalsByCurrency[primary] || 0,
    totalsByCurrency,
    foreignTotals,
    hasLegacyForeignCurrency: Object.keys(foreignTotals).length > 0,
  };
}
