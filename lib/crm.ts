import { normalizePhoneToE164 } from "@/lib/phone";

/**
 * Shared CRM, Reminder, Scheduled Message, Timezone, and CSV Import helpers.
 */

export const LEAD_STATUS_OPTIONS = [
  { value: "new", label: "New" },
  { value: "contacted", label: "Contacted" },
  { value: "interested", label: "Interested" },
  { value: "follow_up", label: "Follow-up" },
  { value: "converted", label: "Converted" },
  { value: "lost", label: "Lost" },
] as const;

export type LeadStatus = (typeof LEAD_STATUS_OPTIONS)[number]["value"];

export const VALID_LEAD_STATUSES = new Set<string>(LEAD_STATUS_OPTIONS.map((o) => o.value));

export const CONTACT_STATUS_OPTIONS = [
  { value: "active", label: "Active" },
  { value: "opted_out", label: "Opted Out" },
  { value: "blocked", label: "Blocked" },
  { value: "archived", label: "Archived" },
] as const;

export type ContactCustomerStatus = (typeof CONTACT_STATUS_OPTIONS)[number]["value"];
export const VALID_CONTACT_STATUSES = new Set<string>(CONTACT_STATUS_OPTIONS.map((o) => o.value));

export const REMINDER_TYPE_OPTIONS = [
  { value: "follow_up_lead", label: "Follow up with lead" },
  { value: "call_customer", label: "Call customer" },
  { value: "send_whatsapp_message", label: "Send WhatsApp message" },
  { value: "payment_followup", label: "Payment follow-up" },
  { value: "appointment_reminder", label: "Appointment reminder" },
  { value: "custom", label: "Custom" },
] as const;

export type ReminderType = (typeof REMINDER_TYPE_OPTIONS)[number]["value"];
export const VALID_REMINDER_TYPES = new Set<string>(REMINDER_TYPE_OPTIONS.map((o) => o.value));

export const REMINDER_DELIVERY_METHODS = ["in_app", "email", "whatsapp"] as const;
export type ReminderDeliveryMethod = (typeof REMINDER_DELIVERY_METHODS)[number];

export const REMINDER_STATUSES = ["pending", "due", "completed", "snoozed", "cancelled"] as const;
export type ReminderStatus = (typeof REMINDER_STATUSES)[number];
export const VALID_REMINDER_STATUSES = new Set<string>(REMINDER_STATUSES);

export const COMMON_TIMEZONES: readonly string[] = [
  "Asia/Kolkata",
  "UTC",
  "Asia/Dubai",
  "Asia/Singapore",
  "Asia/Tokyo",
  "Europe/London",
  "Europe/Berlin",
  "Europe/Paris",
  "America/New_York",
  "America/Chicago",
  "America/Denver",
  "America/Los_Angeles",
  "America/Sao_Paulo",
  "Australia/Sydney",
  "Africa/Johannesburg",
] as const;

export function isValidTimeZone(tz: string): boolean {
  if (!tz || typeof tz !== "string") return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz.trim() }).format(new Date());
    return true;
  } catch {
    return false;
  }
}

/**
 * Extracts wall-clock date/time components for a UTC Date inside a specific IANA timezone.
 */
function getZonedDateTimeParts(date: Date, timeZone: string) {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
  const parts = formatter.formatToParts(date);
  const getNum = (type: string) => Number(parts.find((p) => p.type === type)?.value || 0);
  const hourRaw = getNum("hour");
  return {
    year: getNum("year"),
    month: getNum("month"),
    day: getNum("day"),
    hour: hourRaw === 24 ? 0 : hourRaw,
    minute: getNum("minute"),
    second: getNum("second"),
  };
}

/**
 * Converts a local calendar date ("YYYY-MM-DD") and time ("HH:mm") in a given
 * IANA timezone into an exact UTC Date instance.
 * Uses iterative offset correction so daylight saving boundaries are exact.
 */
export function localDateTimeToUtc(
  dateStr: string,
  timeStr: string,
  timezone: string = "UTC"
): Date {
  const tz = (timezone || "UTC").trim();
  if (!isValidTimeZone(tz)) {
    throw new Error(`Invalid IANA timezone: "${timezone}"`);
  }

  const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec((dateStr || "").trim());
  const timeMatch = /^(\d{2}):(\d{2})(?::(\d{2}))?$/.exec((timeStr || "").trim());
  if (!dateMatch || !timeMatch) {
    throw new Error("Scheduled date must be YYYY-MM-DD and time must be HH:mm.");
  }

  const year = Number(dateMatch[1]);
  const month = Number(dateMatch[2]);
  const day = Number(dateMatch[3]);
  const hour = Number(timeMatch[1]);
  const minute = Number(timeMatch[2]);
  const second = Number(timeMatch[3] || 0);

  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) {
    throw new Error("Scheduled date or time is out of valid calendar bounds.");
  }

  // Verify calendar date doesn't roll over (e.g., Feb 30 -> Mar 2)
  const calendarCheck = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (
    calendarCheck.getUTCFullYear() !== year ||
    calendarCheck.getUTCMonth() + 1 !== month ||
    calendarCheck.getUTCDate() !== day
  ) {
    throw new Error("Invalid calendar date.");
  }

  const targetEpoch = calendarCheck.getTime();
  let guess = targetEpoch;

  // Two passes resolve standard and DST-transition offsets cleanly
  for (let i = 0; i < 3; i++) {
    const zoned = getZonedDateTimeParts(new Date(guess), tz);
    const zonedEpoch = Date.UTC(
      zoned.year,
      zoned.month - 1,
      zoned.day,
      zoned.hour,
      zoned.minute,
      zoned.second
    );
    const diff = targetEpoch - zonedEpoch;
    if (diff === 0) break;
    guess += diff;
  }

  return new Date(guess);
}

/**
 * Formats a UTC Date into local "YYYY-MM-DD" and "HH:mm" strings in the specified timezone.
 */
export function formatUtcInTimezone(
  utcDate: Date,
  timezone: string = "UTC"
): { scheduledDate: string; scheduledTime: string } {
  const tz = isValidTimeZone(timezone) ? timezone : "UTC";
  const parts = getZonedDateTimeParts(utcDate, tz);
  const pad = (n: number) => String(n).padStart(2, "0");
  return {
    scheduledDate: `${parts.year}-${pad(parts.month)}-${pad(parts.day)}`,
    scheduledTime: `${pad(parts.hour)}:${pad(parts.minute)}`,
  };
}

/**
 * Computes a snooze destination timestamp from a preset or explicit duration in minutes.
 */
export function computeSnoozeUntil(
  presetOrMinutes: "15m" | "1h" | "3h" | "tomorrow" | "next_week" | number,
  now: Date = new Date()
): Date {
  if (typeof presetOrMinutes === "number" && Number.isFinite(presetOrMinutes)) {
    const mins = Math.max(1, Math.min(60 * 24 * 90, Math.round(presetOrMinutes)));
    return new Date(now.getTime() + mins * 60 * 1000);
  }

  switch (presetOrMinutes) {
    case "15m":
      return new Date(now.getTime() + 15 * 60 * 1000);
    case "1h":
      return new Date(now.getTime() + 60 * 60 * 1000);
    case "3h":
      return new Date(now.getTime() + 3 * 60 * 60 * 1000);
    case "tomorrow":
      return new Date(now.getTime() + 24 * 60 * 60 * 1000);
    case "next_week":
      return new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
    default:
      return new Date(now.getTime() + 60 * 60 * 1000);
  }
}

export function parseContactTags(raw?: string | null): string[] {
  if (!raw || typeof raw !== "string") return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(",")) {
    const trimmed = part.trim().slice(0, 48);
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(trimmed);
    }
  }
  return out;
}

export function serializeContactTags(tags: string[]): string | null {
  const clean = parseContactTags(tags.join(", "));
  return clean.length > 0 ? clean.join(", ") : null;
}

export function parseCustomFieldsJson(raw?: string | null): Record<string, string> {
  if (!raw || typeof raw !== "string") return {};
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) {
      const cleanKey = String(k).trim().slice(0, 64);
      if (!cleanKey) continue;
      if (v !== null && v !== undefined) {
        out[cleanKey] = String(v).trim().slice(0, 500);
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function serializeCustomFieldsJson(fields: Record<string, unknown>): string {
  const clean: Record<string, string> = {};
  for (const [k, v] of Object.entries(fields || {})) {
    const cleanKey = String(k).trim().slice(0, 64);
    if (!cleanKey) continue;
    if (v !== null && v !== undefined && String(v).trim() !== "") {
      clean[cleanKey] = String(v).trim().slice(0, 500);
    }
  }
  return JSON.stringify(clean);
}

export function normalizeDeliveryMethods(input: unknown): ReminderDeliveryMethod[] {
  const arr = Array.isArray(input)
    ? input
    : typeof input === "string"
    ? input.split(",")
    : [];
  const valid = new Set<ReminderDeliveryMethod>();
  for (const item of arr) {
    const s = String(item).trim().toLowerCase() as ReminderDeliveryMethod;
    if (s === "in_app" || s === "email" || s === "whatsapp") {
      valid.add(s);
    }
  }
  if (valid.size === 0) valid.add("in_app");
  return Array.from(valid);
}

export interface ParsedCsvContactRow {
  rowNumber: number;
  name: string;
  phoneDigits: string;
  phoneE164: string;
  email: string | null;
  company: string | null;
  tags: string[];
  leadStatus: LeadStatus;
  status: ContactCustomerStatus;
  source: string;
  customFields: Record<string, string>;
}

export interface CsvContactParseResult {
  validRows: ParsedCsvContactRow[];
  errors: Array<{ rowNumber: number; phone?: string; error: string }>;
  totalDataRows: number;
}

function splitCsvLines(csvText: string): string[][] {
  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentField = "";
  let inQuotes = false;

  const text = csvText.replace(/^\uFEFF/, ""); // Strip UTF-8 BOM
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        currentField += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        currentField += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      currentRow.push(currentField);
      currentField = "";
    } else if (ch === "\r" && next === "\n") {
      currentRow.push(currentField);
      rows.push(currentRow);
      currentRow = [];
      currentField = "";
      i += 1;
    } else if (ch === "\n" || ch === "\r") {
      currentRow.push(currentField);
      rows.push(currentRow);
      currentRow = [];
      currentField = "";
    } else {
      currentField += ch;
    }
  }

  if (currentField.length > 0 || currentRow.length > 0) {
    currentRow.push(currentField);
    rows.push(currentRow);
  }

  return rows.filter((r) => r.some((cell) => cell.trim() !== ""));
}

/**
 * Parses and validates CRM contacts from a CSV string.
 * Normalizes phone numbers to E.164, deduplicates within the uploaded file,
 * and rejects rows missing valid phone numbers without dropping the valid rows.
 */
export function parseCsvContacts(
  csvText: string,
  defaultCountryDialCode?: string | null
): CsvContactParseResult {
  const matrix = splitCsvLines(csvText || "");
  if (matrix.length < 2) {
    return {
      validRows: [],
      errors: [{ rowNumber: 1, error: "CSV must include a header row and at least one contact row." }],
      totalDataRows: 0,
    };
  }

  const headers = matrix[0].map((h) =>
    h
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
  );

  const validRows: ParsedCsvContactRow[] = [];
  const errors: Array<{ rowNumber: number; phone?: string; error: string }> = [];
  const seenPhonesInCsv = new Set<string>();

  for (let i = 1; i < matrix.length; i++) {
    const row = matrix[i];
    const rowNumber = i + 1;

    const record: Record<string, string> = {};
    headers.forEach((h, idx) => {
      if (h) record[h] = (row[idx] || "").trim();
    });

    const rawPhone =
      record.phone ||
      record.phone_number ||
      record.phonenumber ||
      record.mobile ||
      record.whatsapp ||
      record.whatsapp_number ||
      "";

    const phoneResult = normalizePhoneToE164(rawPhone, defaultCountryDialCode);
    if (!phoneResult.valid) {
      errors.push({
        rowNumber,
        phone: rawPhone || undefined,
        error: phoneResult.error || "Invalid phone number",
      });
      continue;
    }

    if (seenPhonesInCsv.has(phoneResult.digits)) {
      errors.push({
        rowNumber,
        phone: phoneResult.e164,
        error: "Duplicate phone number within CSV upload.",
      });
      continue;
    }
    seenPhonesInCsv.add(phoneResult.digits);

    const rawLeadStatus = (record.lead_status || record.stage || "new").toLowerCase().trim();
    const leadStatus: LeadStatus = VALID_LEAD_STATUSES.has(rawLeadStatus)
      ? (rawLeadStatus as LeadStatus)
      : "new";

    const rawStatus = (record.status || record.customer_status || "active").toLowerCase().trim();
    const status: ContactCustomerStatus = VALID_CONTACT_STATUSES.has(rawStatus)
      ? (rawStatus as ContactCustomerStatus)
      : "active";

    const rawEmail = (record.email || record.email_address || "").trim().toLowerCase();
    const email = rawEmail && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawEmail) ? rawEmail : null;

    const name =
      (record.name || record.full_name || record.contact_name || "").trim() || phoneResult.e164;
    const company = (record.company || record.business || record.business_name || "").trim() || null;
    const tags = parseContactTags(record.tags || record.tag || "");

    const knownKeys = new Set([
      "name",
      "full_name",
      "contact_name",
      "phone",
      "phone_number",
      "phonenumber",
      "mobile",
      "whatsapp",
      "whatsapp_number",
      "email",
      "email_address",
      "company",
      "business",
      "business_name",
      "tags",
      "tag",
      "lead_status",
      "stage",
      "status",
      "customer_status",
      "source",
    ]);

    const customFields: Record<string, string> = {};
    for (const [k, v] of Object.entries(record)) {
      if (!knownKeys.has(k) && v) {
        customFields[k] = v.slice(0, 500);
      }
    }

    validRows.push({
      rowNumber,
      name: name.slice(0, 120),
      phoneDigits: phoneResult.digits,
      phoneE164: phoneResult.e164,
      email,
      company: company ? company.slice(0, 120) : null,
      tags,
      leadStatus,
      status,
      source: (record.source || "csv_import").slice(0, 64),
      customFields,
    });
  }

  return {
    validRows,
    errors,
    totalDataRows: matrix.length - 1,
  };
}
