/**
 * International E.164 phone number country catalog, validation, and normalization.
 * Strictly separates personal CRM account phone numbers (`e164` with `+`)
 * from WhatsApp Cloud API digits (`digits` without `+`).
 */

export interface CountryCallingOption {
  iso2: string;
  name: string;
  dialCode: string; // e.g. "+91"
  placeholder: string;
  minTotalDigits?: number;
  maxTotalDigits?: number;
}

export const COUNTRY_CALLING_CODES: readonly CountryCallingOption[] = [
  { iso2: "IN", name: "India", dialCode: "+91", placeholder: "9876543210", minTotalDigits: 12, maxTotalDigits: 12 },
  { iso2: "US", name: "United States", dialCode: "+1", placeholder: "4155550192", minTotalDigits: 11, maxTotalDigits: 11 },
  { iso2: "CA", name: "Canada", dialCode: "+1", placeholder: "4165550199", minTotalDigits: 11, maxTotalDigits: 11 },
  { iso2: "GB", name: "United Kingdom", dialCode: "+44", placeholder: "7700900077", minTotalDigits: 12, maxTotalDigits: 13 },
  { iso2: "AE", name: "United Arab Emirates", dialCode: "+971", placeholder: "501234567", minTotalDigits: 12, maxTotalDigits: 12 },
  { iso2: "SA", name: "Saudi Arabia", dialCode: "+966", placeholder: "501234567", minTotalDigits: 12, maxTotalDigits: 12 },
  { iso2: "SG", name: "Singapore", dialCode: "+65", placeholder: "81234567", minTotalDigits: 10, maxTotalDigits: 10 },
  { iso2: "AU", name: "Australia", dialCode: "+61", placeholder: "412345678", minTotalDigits: 11, maxTotalDigits: 11 },
  { iso2: "DE", name: "Germany", dialCode: "+49", placeholder: "15123456789", minTotalDigits: 10, maxTotalDigits: 15 },
  { iso2: "FR", name: "France", dialCode: "+33", placeholder: "612345678", minTotalDigits: 11, maxTotalDigits: 11 },
  { iso2: "ES", name: "Spain", dialCode: "+34", placeholder: "612345678", minTotalDigits: 11, maxTotalDigits: 11 },
  { iso2: "IT", name: "Italy", dialCode: "+39", placeholder: "3123456789", minTotalDigits: 11, maxTotalDigits: 13 },
  { iso2: "NL", name: "Netherlands", dialCode: "+31", placeholder: "612345678", minTotalDigits: 11, maxTotalDigits: 11 },
  { iso2: "CH", name: "Switzerland", dialCode: "+41", placeholder: "781234567", minTotalDigits: 11, maxTotalDigits: 11 },
  { iso2: "BR", name: "Brazil", dialCode: "+55", placeholder: "11999999999", minTotalDigits: 12, maxTotalDigits: 13 },
  { iso2: "MX", name: "Mexico", dialCode: "+52", placeholder: "5512345678", minTotalDigits: 12, maxTotalDigits: 13 },
  { iso2: "ID", name: "Indonesia", dialCode: "+62", placeholder: "81234567890", minTotalDigits: 10, maxTotalDigits: 14 },
  { iso2: "MY", name: "Malaysia", dialCode: "+60", placeholder: "123456789", minTotalDigits: 11, maxTotalDigits: 12 },
  { iso2: "PH", name: "Philippines", dialCode: "+63", placeholder: "9171234567", minTotalDigits: 12, maxTotalDigits: 12 },
  { iso2: "TH", name: "Thailand", dialCode: "+66", placeholder: "812345678", minTotalDigits: 11, maxTotalDigits: 11 },
  { iso2: "VN", name: "Vietnam", dialCode: "+84", placeholder: "912345678", minTotalDigits: 11, maxTotalDigits: 12 },
  { iso2: "JP", name: "Japan", dialCode: "+81", placeholder: "9012345678", minTotalDigits: 12, maxTotalDigits: 12 },
  { iso2: "KR", name: "South Korea", dialCode: "+82", placeholder: "1012345678", minTotalDigits: 11, maxTotalDigits: 12 },
  { iso2: "PK", name: "Pakistan", dialCode: "+92", placeholder: "3001234567", minTotalDigits: 12, maxTotalDigits: 12 },
  { iso2: "BD", name: "Bangladesh", dialCode: "+880", placeholder: "1712345678", minTotalDigits: 13, maxTotalDigits: 13 },
  { iso2: "LK", name: "Sri Lanka", dialCode: "+94", placeholder: "712345678", minTotalDigits: 11, maxTotalDigits: 11 },
  { iso2: "NP", name: "Nepal", dialCode: "+977", placeholder: "9841234567", minTotalDigits: 13, maxTotalDigits: 13 },
  { iso2: "NG", name: "Nigeria", dialCode: "+234", placeholder: "8012345678", minTotalDigits: 13, maxTotalDigits: 13 },
  { iso2: "ZA", name: "South Africa", dialCode: "+27", placeholder: "821234567", minTotalDigits: 11, maxTotalDigits: 11 },
  { iso2: "KE", name: "Kenya", dialCode: "+254", placeholder: "712345678", minTotalDigits: 12, maxTotalDigits: 12 },
  { iso2: "EG", name: "Egypt", dialCode: "+20", placeholder: "1012345678", minTotalDigits: 12, maxTotalDigits: 12 },
  { iso2: "TR", name: "Turkey", dialCode: "+90", placeholder: "5321234567", minTotalDigits: 12, maxTotalDigits: 12 },
  { iso2: "QA", name: "Qatar", dialCode: "+974", placeholder: "50123456", minTotalDigits: 11, maxTotalDigits: 11 },
  { iso2: "KW", name: "Kuwait", dialCode: "+965", placeholder: "50123456", minTotalDigits: 11, maxTotalDigits: 11 },
  { iso2: "OM", name: "Oman", dialCode: "+968", placeholder: "91234567", minTotalDigits: 11, maxTotalDigits: 11 },
  { iso2: "BH", name: "Bahrain", dialCode: "+973", placeholder: "36123456", minTotalDigits: 11, maxTotalDigits: 11 },
  { iso2: "IL", name: "Israel", dialCode: "+972", placeholder: "501234567", minTotalDigits: 12, maxTotalDigits: 12 },
  { iso2: "NZ", name: "New Zealand", dialCode: "+64", placeholder: "211234567", minTotalDigits: 10, maxTotalDigits: 12 },
  { iso2: "IE", name: "Ireland", dialCode: "+353", placeholder: "851234567", minTotalDigits: 12, maxTotalDigits: 12 },
  { iso2: "PT", name: "Portugal", dialCode: "+351", placeholder: "912345678", minTotalDigits: 12, maxTotalDigits: 12 },
  { iso2: "PL", name: "Poland", dialCode: "+48", placeholder: "501234567", minTotalDigits: 11, maxTotalDigits: 11 },
  { iso2: "SE", name: "Sweden", dialCode: "+46", placeholder: "701234567", minTotalDigits: 11, maxTotalDigits: 12 },
  { iso2: "HK", name: "Hong Kong", dialCode: "+852", placeholder: "91234567", minTotalDigits: 11, maxTotalDigits: 11 },
] as const;

export interface NormalizedPhoneResult {
  valid: boolean;
  e164: string; // e.g. "+919876543210"
  digits: string; // e.g. "919876543210"
  countryCode: string; // e.g. "+91"
  iso2: string | null;
  nationalNumber: string;
  error?: string;
}

const DIAL_CODE_SORTED = [...COUNTRY_CALLING_CODES].sort(
  (a, b) => b.dialCode.length - a.dialCode.length
);

export function inferCountryFromE164(e164OrDigits: string): CountryCallingOption | null {
  const digits = (e164OrDigits || "").replace(/\D/g, "");
  if (!digits) return null;
  const withPlus = `+${digits}`;
  return DIAL_CODE_SORTED.find((c) => withPlus.startsWith(c.dialCode)) || null;
}

/**
 * Validates and normalizes an international or local+country-code phone number to E.164 format.
 * Rejects numbers outside the ITU-T E.164 specification (7 to 15 digits, non-zero leading country digit).
 */
export function normalizePhoneToE164(
  rawPhone: string,
  countryDialCode?: string | null
): NormalizedPhoneResult {
  const trimmed = typeof rawPhone === "string" ? rawPhone.trim() : "";
  if (!trimmed) {
    return {
      valid: false,
      e164: "",
      digits: "",
      countryCode: (countryDialCode || "").trim(),
      iso2: null,
      nationalNumber: "",
      error: "Phone number is required.",
    };
  }

  let digits = "";
  let explicitCountryOption: CountryCallingOption | null = null;
  const cleanDial = (countryDialCode || "").trim();
  const dialDigits = cleanDial.replace(/\D/g, "");

  if (dialDigits) {
    explicitCountryOption =
      COUNTRY_CALLING_CODES.find((c) => c.dialCode === `+${dialDigits}`) || null;
  }

  if (trimmed.startsWith("+")) {
    digits = trimmed.replace(/\D/g, "");
  } else if (trimmed.startsWith("00")) {
    digits = trimmed.slice(2).replace(/\D/g, "");
  } else if (dialDigits) {
    let nationalDigits = trimmed.replace(/\D/g, "");
    // Strip international trunk zero if user typed e.g. 09876543210 with +91 selected
    if (nationalDigits.startsWith("0")) {
      nationalDigits = nationalDigits.replace(/^0+/, "");
    }
    // If user pasted full E.164 digits including the dial code and it exceeds typical local length
    if (
      nationalDigits.startsWith(dialDigits) &&
      explicitCountryOption?.minTotalDigits &&
      nationalDigits.length === explicitCountryOption.minTotalDigits
    ) {
      digits = nationalDigits;
    } else {
      digits = `${dialDigits}${nationalDigits}`;
    }
  } else {
    digits = trimmed.replace(/\D/g, "");
  }

  if (!digits || !/^[1-9]\d{6,14}$/.test(digits)) {
    return {
      valid: false,
      e164: digits ? `+${digits}` : "",
      digits,
      countryCode: dialDigits ? `+${dialDigits}` : "",
      iso2: explicitCountryOption?.iso2 || null,
      nationalNumber: digits,
      error:
        "Enter a valid international phone number in E.164 format (7 to 15 digits, including country code).",
    };
  }

  const matchedCountry =
    (explicitCountryOption && `+${digits}`.startsWith(explicitCountryOption.dialCode)
      ? explicitCountryOption
      : null) || inferCountryFromE164(digits);

  if (matchedCountry?.minTotalDigits && matchedCountry?.maxTotalDigits) {
    if (digits.length < matchedCountry.minTotalDigits || digits.length > matchedCountry.maxTotalDigits) {
      return {
        valid: false,
        e164: `+${digits}`,
        digits,
        countryCode: matchedCountry.dialCode,
        iso2: matchedCountry.iso2,
        nationalNumber: digits.slice(matchedCountry.dialCode.length - 1),
        error: `Please enter a valid ${matchedCountry.name} (${matchedCountry.dialCode}) phone number.`,
      };
    }
  }

  const resolvedDial = matchedCountry?.dialCode || (dialDigits ? `+${dialDigits}` : `+${digits.slice(0, 2)}`);
  const resolvedDialDigits = resolvedDial.replace(/\D/g, "");
  const nationalNumber = digits.startsWith(resolvedDialDigits)
    ? digits.slice(resolvedDialDigits.length)
    : digits;

  return {
    valid: true,
    e164: `+${digits}`,
    digits,
    countryCode: resolvedDial,
    iso2: matchedCountry?.iso2 || null,
    nationalNumber,
  };
}
