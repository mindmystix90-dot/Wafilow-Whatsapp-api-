/**
 * Shared Meta WhatsApp Embedded Signup v5 + v4 Payload Parser & Origin Validator
 *
 * Pure, isomorphic utility usable in both client SDK listeners and server API routes.
 * Parses v5 fields (messaging_account_ids, primary_waac_ids, is_on_biz_app, business_id)
 * while supporting optional v4/v5 fields (waba_id, phone_number_id) and all Meta
 * WA_EMBEDDED_SIGNUP events (FINISH, FINISH_ONLY_WABA, FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING,
 * CANCEL, ERROR).
 *
 * Security invariant: Coexistence mode is strictly derived from verified
 * WA_EMBEDDED_SIGNUP session payload fields—never from a standalone client boolean.
 */

export const VERIFIED_META_ORIGINS = new Set<string>([
  "https://www.facebook.com",
  "https://web.facebook.com",
  "https://business.facebook.com",
]);

export type EmbeddedSignupCompletionEvent =
  | "FINISH"
  | "FINISH_ONLY_WABA"
  | "FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING";

export const EMBEDDED_SIGNUP_COMPLETION_EVENTS = new Set<string>([
  "FINISH",
  "FINISH_ONLY_WABA",
  "FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING",
]);

export type EmbeddedSignupSessionStatus = "completed" | "cancelled" | "error" | "unknown";

export interface ParsedEmbeddedSignupSession {
  isVerifiedMetaPayload: boolean;
  event?: string;
  status: EmbeddedSignupSessionStatus;
  completionType?: EmbeddedSignupCompletionEvent;
  currentStep?: string;
  wabaId?: string;
  phoneNumberId?: string;
  primaryWaacId?: string;
  businessId?: string;
  messagingAccountIds: string[];
  primaryWaacIds: string[];
  isOnBizApp: boolean;
  isCoexistenceSession: boolean;
  errorMessage?: string;
  errorCode?: string;
  errorId?: string;
  fingerprint: string;
}

export function isVerifiedMetaOrigin(origin: string | null | undefined): boolean {
  if (!origin || typeof origin !== "string") return false;
  return VERIFIED_META_ORIGINS.has(origin.trim());
}

function extractIdList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const results: string[] = [];
  for (const item of raw) {
    if (typeof item === "string" || typeof item === "number") {
      const cleaned = String(item).trim();
      if (cleaned) results.push(cleaned);
    } else if (item && typeof item === "object") {
      const obj = item as Record<string, unknown>;
      const candidate =
        obj.id ?? obj.waba_id ?? obj.wabaId ?? obj.phone_number_id ?? obj.phoneNumberId;
      if (typeof candidate === "string" || typeof candidate === "number") {
        const cleaned = String(candidate).trim();
        if (cleaned) results.push(cleaned);
      }
    }
  }
  return results;
}

function toCleanString(value: unknown): string | undefined {
  if (typeof value === "string" || typeof value === "number") {
    const trimmed = String(value).trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  return undefined;
}

/**
 * Safely parses raw postMessage `event.data` (string JSON or plain object) into a verified
 * WA_EMBEDDED_SIGNUP payload object, or returns null if malformed / unrelated.
 */
export function extractEmbeddedSignupPayload(
  rawMessageData: unknown
): Record<string, unknown> | null {
  let candidate: unknown = rawMessageData;
  if (typeof rawMessageData === "string") {
    const trimmed = rawMessageData.trim();
    if (!trimmed || (!trimmed.startsWith("{") && !trimmed.startsWith("["))) {
      return null;
    }
    try {
      candidate = JSON.parse(trimmed);
    } catch {
      return null;
    }
  }

  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
    return null;
  }

  const record = candidate as Record<string, unknown>;
  if (record.type !== "WA_EMBEDDED_SIGNUP") {
    return null;
  }

  return record;
}

/**
 * Parses a Meta WA_EMBEDDED_SIGNUP postMessage payload (v5 or v4) into normalized identifiers,
 * normalized completion/cancellation/error status, and strictly verified Coexistence state.
 */
export function parseEmbeddedSignupSession(
  rawSessionInfo: unknown,
  fallbackClientEvent?: string
): ParsedEmbeddedSignupSession {
  const payload =
    rawSessionInfo && typeof rawSessionInfo === "object" && !Array.isArray(rawSessionInfo)
      ? (rawSessionInfo as Record<string, unknown>)
      : null;

  const data =
    payload?.data && typeof payload.data === "object" && !Array.isArray(payload.data)
      ? (payload.data as Record<string, unknown>)
      : {};

  const isVerifiedMetaPayload = payload?.type === "WA_EMBEDDED_SIGNUP";

  const payloadEvent = toCleanString(payload?.event)?.toUpperCase();
  const normalizedFallback = toCleanString(fallbackClientEvent)?.toUpperCase();
  const event = payloadEvent || normalizedFallback;
  const currentStep = toCleanString(data.current_step) || toCleanString(payload?.current_step);

  // Embedded Signup v5 arrays:
  // - messaging_account_ids: Messaging Account IDs (maps to WABA ID)
  // - primary_waac_ids: Primary WhatsApp Account (WAAC) IDs (distinct from phone_number_id)
  const messagingAccountIds = extractIdList(
    data.messaging_account_ids ?? payload?.messaging_account_ids
  );
  const primaryWaacIds = extractIdList(
    data.primary_waac_ids ?? payload?.primary_waac_ids
  );

  // Explicit WABA ID (scalar v4/v5 fallback)
  const v4WabaId =
    toCleanString(data.waba_id) ||
    toCleanString(data.wabaId) ||
    toCleanString(payload?.waba_id) ||
    toCleanString(payload?.wabaId);

  // Explicit Phone Number ID (optional in v5 e.g. FINISH_ONLY_WABA)
  const explicitPhoneNumberId =
    toCleanString(data.phone_number_id) ||
    toCleanString(data.phoneNumberId) ||
    toCleanString(payload?.phone_number_id) ||
    toCleanString(payload?.phoneNumberId);

  const businessId =
    toCleanString(data.business_id) ||
    toCleanString(data.businessId) ||
    toCleanString(payload?.business_id) ||
    toCleanString(payload?.businessId);

  // Prefer explicit v5 messaging_account_ids[0], falling back to scalar waba_id
  const wabaId = messagingAccountIds[0] || v4WabaId;

  // Preserve Primary WAAC ID separately; never conflate it with phone_number_id
  const primaryWaacId = primaryWaacIds[0];

  // Resolve phoneNumberId strictly from explicit phone_number_id only
  const phoneNumberId = explicitPhoneNumberId;

  // Classify event status cleanly
  const isErrorEvent =
    payloadEvent === "ERROR" ||
    Boolean(toCleanString(data.error_message) || toCleanString(data.error_id));
  const isCancelEvent = payloadEvent === "CANCEL";
  const isCompletionEvent = Boolean(
    payloadEvent && EMBEDDED_SIGNUP_COMPLETION_EVENTS.has(payloadEvent)
  );

  let status: EmbeddedSignupSessionStatus = "unknown";
  let completionType: EmbeddedSignupCompletionEvent | undefined;
  if (isCancelEvent) {
    status = "cancelled";
  } else if (isErrorEvent) {
    status = "error";
  } else if (isVerifiedMetaPayload && isCompletionEvent && payloadEvent) {
    status = "completed";
    completionType = payloadEvent as EmbeddedSignupCompletionEvent;
  }

  const errorMessage =
    toCleanString(data.error_message) ||
    toCleanString(data.message) ||
    toCleanString(payload?.error_message) ||
    (status === "error" ? "Meta returned an error during WhatsApp onboarding." : undefined);
  const errorCode = toCleanString(data.error_code) || toCleanString(payload?.error_code);
  const errorId = toCleanString(data.error_id) || toCleanString(payload?.error_id);

  // Strict Coexistence detection from verified Meta session payload ONLY
  const rawBizAppFlag = data.is_on_biz_app ?? payload?.is_on_biz_app;
  const isOnBizApp = isVerifiedMetaPayload && rawBizAppFlag === true;

  const isCoexistenceEvent =
    payloadEvent === "FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING" ||
    currentStep?.toLowerCase() === "finish_whatsapp_business_app_onboarding";

  const isCoexistenceSession =
    isVerifiedMetaPayload && status !== "cancelled" && (isOnBizApp || isCoexistenceEvent);

  const fingerprint = [
    event || "UNKNOWN",
    wabaId || "",
    phoneNumberId || "",
    businessId || "",
    currentStep || "",
  ].join("|");

  return {
    isVerifiedMetaPayload,
    event,
    status,
    completionType,
    currentStep,
    wabaId,
    phoneNumberId,
    primaryWaacId,
    businessId,
    messagingAccountIds,
    primaryWaacIds,
    isOnBizApp,
    isCoexistenceSession,
    errorMessage,
    errorCode,
    errorId,
    fingerprint,
  };
}
