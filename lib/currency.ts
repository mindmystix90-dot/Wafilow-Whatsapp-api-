import { prisma } from "@/lib/prisma";
import { isMissingTableOrColumnError } from "@/lib/db-errors";
import { recordAuditLog } from "@/lib/audit-log";
import {
  DEFAULT_PLATFORM_CURRENCY,
  SUPPORTED_CURRENCIES,
  isSupportedCurrency,
  normalizeCurrency,
} from "@/lib/currency-format";

export {
  DEFAULT_PLATFORM_CURRENCY,
  SUPPORTED_CURRENCIES,
  type SupportedCurrency,
  normalizeCurrency,
  isSupportedCurrency,
  getCurrencySymbol,
  majorToMinorUnits,
  minorToMajorUnits,
  rupeesToPaise,
  paiseToRupees,
  formatCurrency,
  applyDiscountMinorUnits,
  type MrrInputItem,
  type MultiCurrencyMrrSummary,
  aggregateMrrByCurrency,
} from "@/lib/currency-format";

const PLATFORM_CURRENCY_SETTING_KEY = "default_currency";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type DbClient = any;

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
