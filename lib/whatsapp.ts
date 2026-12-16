import { prisma } from "@/lib/prisma";
import { decryptToken, encryptToken } from "@/lib/crypto";
import { checkAndReserveQuota } from "@/lib/quota";
import { getServerWhatsAppEnv } from "@/lib/env";

export type WhatsAppEnvironment = "production" | "sandbox";

export interface WhatsAppConfig {
  accessToken: string;
  phoneNumberId: string;
  wabaId: string;
  displayPhoneNumber?: string | null;
  verifiedName?: string | null;
  webhookVerifyToken: string;
  appId?: string;
  appSecret?: string;
  organizationId?: string;
  environment: WhatsAppEnvironment;
  status: string; // "connected" | "disconnected" | "error"
  lastCheckedAt?: Date | null;
  lastError?: string | null;
  isConfigured: boolean;
}

/**
 * Validates environment parameter strictly.
 * Rejects invalid or ambiguous environment strings.
 */
export function validateEnvironment(env?: string | null): WhatsAppEnvironment {
  if (!env || env === "production") return "production";
  if (env === "sandbox") return "sandbox";
  throw new Error(`Invalid WhatsApp environment: '${env}'. Expected 'production' or 'sandbox'.`);
}

/**
 * Normalizes phone numbers to standard E.164 digits without '+'
 * Meta Cloud API requires digits only (e.g. 14155550192)
 */
export function normalizePhoneNumber(raw: string): { valid: boolean; digits: string; formatted: string; error?: string } {
  if (!raw || typeof raw !== "string") {
    return { valid: false, digits: "", formatted: "", error: "Phone number is required." };
  }

  // Strip all non-digit characters
  const digits = raw.replace(/\D/g, "");

  // International standard E.164 allows 7 to 15 digits
  if (digits.length < 7 || digits.length > 15) {
    return {
      valid: false,
      digits,
      formatted: `+${digits}`,
      error: `Invalid phone number format (${digits.length} digits). Standard international numbers must contain 7 to 15 digits.`,
    };
  }

  return {
    valid: true,
    digits,
    formatted: `+${digits}`,
  };
}

/**
 * Resolves Meta WhatsApp Cloud API credentials strictly for the specified organization and environment.
 * NEVER falls back from sandbox to production, or production to sandbox.
 * Strictly isolates customer credentials: never leaks one tenant's credentials to another.
 * Never leaks access tokens to client-side.
 */
export async function getWhatsAppConnection(
  organizationId?: string,
  envInput: string = "production"
): Promise<WhatsAppConfig> {
  const environment = validateEnvironment(envInput);
  const appId = process.env.META_APP_ID || process.env.FACEBOOK_APP_ID || "3356483501181888";
  const appSecret = process.env.META_APP_SECRET || process.env.FACEBOOK_APP_SECRET || "";
  const defaultWebhookVerifyToken =
    process.env.META_WEBHOOK_VERIFY_TOKEN || "wafilow_webhook_token_secure_9921";

  if (!organizationId) {
    return {
      accessToken: "",
      phoneNumberId: "",
      wabaId: "",
      displayPhoneNumber: null,
      verifiedName: null,
      webhookVerifyToken: defaultWebhookVerifyToken,
      appId,
      appSecret,
      environment,
      status: "disconnected",
      isConfigured: false,
    };
  }

  try {
    // 1. Try to find the explicit WhatsAppConnection model record for this environment
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let connection: any = null;
    try {
      connection = await prisma.whatsAppConnection.findUnique({
        where: {
          organizationId_environment: {
            organizationId,
            environment,
          },
        },
        include: {
          organization: {
            select: { webhookVerifyToken: true },
          },
        },
      });
    } catch (connErr) {
      console.warn("[getWhatsAppConnection] Notice querying WhatsAppConnection (proceeding to baseline fallback):", connErr);
      connection = null;
    }

    if (connection) {
      const accessToken = decryptToken(connection.accessToken || "");
      const isConfigured = Boolean(accessToken && connection.phoneNumberId);
      return {
        accessToken,
        phoneNumberId: connection.phoneNumberId || "",
        wabaId: connection.wabaId || "",
        displayPhoneNumber: connection.displayPhoneNumber || null,
        verifiedName: connection.verifiedName || null,
        webhookVerifyToken: connection.organization?.webhookVerifyToken || defaultWebhookVerifyToken,
        appId,
        appSecret,
        organizationId,
        environment,
        status: connection.status || (isConfigured ? "connected" : "disconnected"),
        lastCheckedAt: connection.lastCheckedAt,
        lastError: connection.lastError,
        isConfigured,
      };
    }

    // 2. Backward compatibility ONLY for "production":
    // If no explicit WhatsAppConnection exists yet for production, check legacy Organization fields.
    if (environment === "production") {
      const org = await prisma.organization.findUnique({
        where: { id: organizationId },
        select: {
          id: true,
          accessToken: true,
          phoneNumberId: true,
          wabaId: true,
          displayPhoneNumber: true,
          webhookVerifyToken: true,
        },
      });

      if (org) {
        const accessToken = decryptToken(org.accessToken || "");
        const isConfigured = Boolean(accessToken && org.phoneNumberId);

        // Best effort: backfill the WhatsAppConnection record for production
        if (isConfigured && org.phoneNumberId) {
          try {
            await prisma.whatsAppConnection.upsert({
              where: {
                organizationId_environment: {
                  organizationId,
                  environment: "production",
                },
              },
              update: {
                wabaId: org.wabaId,
                phoneNumberId: org.phoneNumberId,
                displayPhoneNumber: org.displayPhoneNumber,
                accessToken: org.accessToken,
                status: "connected",
                lastCheckedAt: new Date(),
              },
              create: {
                organizationId,
                environment: "production",
                wabaId: org.wabaId,
                phoneNumberId: org.phoneNumberId,
                displayPhoneNumber: org.displayPhoneNumber,
                accessToken: org.accessToken,
                status: "connected",
                lastCheckedAt: new Date(),
              },
            });
          } catch (backfillErr) {
            console.warn("[WhatsApp Connection] Non-blocking backfill error:", backfillErr);
          }
        }

        return {
          accessToken,
          phoneNumberId: org.phoneNumberId || "",
          wabaId: org.wabaId || "",
          displayPhoneNumber: org.displayPhoneNumber || null,
          verifiedName: null,
          webhookVerifyToken: org.webhookVerifyToken || defaultWebhookVerifyToken,
          appId,
          appSecret,
          organizationId: org.id,
          environment: "production",
          status: isConfigured ? "connected" : "disconnected",
          isConfigured,
        };
      }
    }

    // For "sandbox", if no record exists, strictly return unconfigured.
    // NEVER fall back to production credentials!
    const org = await prisma.organization.findUnique({
      where: { id: organizationId },
      select: {
        id: true,
        webhookVerifyToken: true,
      },
    });

    return {
      accessToken: "",
      phoneNumberId: "",
      wabaId: "",
      displayPhoneNumber: null,
      verifiedName: null,
      webhookVerifyToken: org?.webhookVerifyToken || defaultWebhookVerifyToken,
      appId,
      appSecret,
      organizationId,
      environment,
      status: "disconnected",
      isConfigured: false,
    };
  } catch (err) {
    console.error("[WhatsApp Config] DB query error for org:", organizationId, err);
    return {
      accessToken: "",
      phoneNumberId: "",
      wabaId: "",
      displayPhoneNumber: null,
      verifiedName: null,
      webhookVerifyToken: defaultWebhookVerifyToken,
      appId,
      appSecret,
      organizationId,
      environment,
      status: "error",
      lastError: err instanceof Error ? err.message : "Database connection issue",
      isConfigured: false,
    };
  }
}

/**
 * Legacy wrapper: retrieves production WhatsApp config.
 */
export async function getWhatsAppConfig(organizationId?: string): Promise<WhatsAppConfig> {
  return getWhatsAppConnection(organizationId, "production");
}

/**
 * Saves WhatsApp connection credentials for a given organization and environment.
 * Ensures production and sandbox credentials never overwrite each other.
 */
export async function saveWhatsAppConnection({
  organizationId,
  environment,
  phoneNumberId,
  wabaId,
  accessToken,
  displayPhoneNumber,
  verifiedName,
  status = "connected",
}: {
  organizationId: string;
  environment: WhatsAppEnvironment;
  phoneNumberId?: string | null;
  wabaId?: string | null;
  accessToken?: string | null;
  displayPhoneNumber?: string | null;
  verifiedName?: string | null;
  status?: string;
}): Promise<WhatsAppConfig> {
  const encryptedToken = accessToken ? encryptToken(accessToken) : undefined;

  // 1. Upsert WhatsAppConnection record (if table exists)
  try {
    await prisma.whatsAppConnection.upsert({
      where: {
        organizationId_environment: {
          organizationId,
          environment,
        },
      },
      update: {
        ...(phoneNumberId !== undefined ? { phoneNumberId } : {}),
        ...(wabaId !== undefined ? { wabaId } : {}),
        ...(encryptedToken !== undefined ? { accessToken: encryptedToken } : {}),
        ...(displayPhoneNumber !== undefined ? { displayPhoneNumber } : {}),
        ...(verifiedName !== undefined ? { verifiedName } : {}),
        status,
        lastCheckedAt: new Date(),
        lastError: null,
        updatedAt: new Date(),
      },
      create: {
        organizationId,
        environment,
        phoneNumberId: phoneNumberId || null,
        wabaId: wabaId || null,
        accessToken: encryptedToken || null,
        displayPhoneNumber: displayPhoneNumber || null,
        verifiedName: verifiedName || null,
        status,
        lastCheckedAt: new Date(),
      },
      select: { id: true },
    });
  } catch (connErr) {
    console.warn("[saveWhatsAppConnection] Notice upserting WhatsAppConnection (baseline schema active):", connErr);
  }

  // 2. If environment is production, keep legacy Organization columns in sync (select: { id: true } prevents querying missing Organization.status)
  if (environment === "production") {
    await prisma.organization.update({
      where: { id: organizationId },
      data: {
        ...(phoneNumberId !== undefined && phoneNumberId !== null ? { phoneNumberId } : {}),
        ...(wabaId !== undefined && wabaId !== null ? { wabaId } : {}),
        ...(encryptedToken !== undefined && encryptedToken !== null ? { accessToken: encryptedToken } : {}),
        ...(displayPhoneNumber !== undefined ? { displayPhoneNumber } : {}),
      },
      select: { id: true },
    });
  }

  return getWhatsAppConnection(organizationId, environment);
}

/**
 * Matches an incoming webhook to an organization and environment strictly.
 * NEVER attaches a message to an arbitrary first organization.
 */
export async function resolveOrganizationAndConnectionForWebhook(
  phoneNumberId?: string,
  wabaId?: string
): Promise<{ id: string; name: string; environment: WhatsAppEnvironment } | null> {
  if (!phoneNumberId && !wabaId) {
    return null;
  }

  try {
    // 1. Check WhatsAppConnection table for phone or WABA match (safe against baseline schema without WhatsAppConnection table)
    try {
      if (phoneNumberId) {
        const conn = await prisma.whatsAppConnection.findFirst({
          where: { phoneNumberId },
          include: { organization: { select: { id: true, name: true } } },
        });
        if (conn && conn.organization) {
          return {
            id: conn.organization.id,
            name: conn.organization.name,
            environment: conn.environment as WhatsAppEnvironment,
          };
        }
      }

      if (wabaId) {
        const conn = await prisma.whatsAppConnection.findFirst({
          where: { wabaId },
          include: { organization: { select: { id: true, name: true } } },
        });
        if (conn && conn.organization) {
          return {
            id: conn.organization.id,
            name: conn.organization.name,
            environment: conn.environment as WhatsAppEnvironment,
          };
        }
      }
    } catch (connErr) {
      console.warn(
        JSON.stringify({
          scope: "wafilow_inbox",
          event: "webhook_connection_table_lookup_fallback",
          phoneNumberId: phoneNumberId ?? null,
          wabaId: wabaId ?? null,
          errorCode: (connErr as { code?: string })?.code ?? null,
          reason: "WhatsAppConnection lookup failed; falling back to Organization/WhatsAppPhoneNumber",
        })
      );
    }

    // 2. Fall back to legacy Organization / WhatsAppPhoneNumber tables (default: production)
    const conditions: Array<Record<string, unknown>> = [];
    if (phoneNumberId) conditions.push({ phoneNumberId });
    if (wabaId) conditions.push({ wabaId });

    if (conditions.length > 0) {
      const existingOrg = await prisma.organization.findFirst({
        where: { OR: conditions },
        select: { id: true, name: true },
      });
      if (existingOrg) {
        return { id: existingOrg.id, name: existingOrg.name, environment: "production" };
      }
    }

    if (phoneNumberId) {
      const phoneRecord = await prisma.whatsAppPhoneNumber.findUnique({
        where: { phoneNumberId },
        include: {
          wabaAccount: {
            include: { organization: { select: { id: true, name: true } } },
          },
        },
      });
      if (phoneRecord?.wabaAccount?.organization) {
        return {
          id: phoneRecord.wabaAccount.organization.id,
          name: phoneRecord.wabaAccount.organization.name,
          environment: "production",
        };
      }
    }
  } catch (err) {
    console.error(
      JSON.stringify({
        scope: "wafilow_inbox",
        event: "webhook_connection_resolver_failed",
        phoneNumberId: phoneNumberId ?? null,
        wabaId: wabaId ?? null,
        errorCode: (err as { code?: string })?.code ?? null,
        reason: "Error resolving organization for incoming webhook",
      })
    );
  }

  return null;
}

export async function resolveOrganizationForWebhook(
  phoneNumberId?: string,
  wabaId?: string
): Promise<{ id: string; name: string } | null> {
  const result = await resolveOrganizationAndConnectionForWebhook(phoneNumberId, wabaId);
  return result ? { id: result.id, name: result.name } : null;
}

export interface CustomerWindowStatus {
  isOpen: boolean;
  expiresAt: Date | null;
  remainingMs: number;
  remainingHours: number;
  remainingMinutes: number;
}

/**
 * Calculates the 24-hour customer service window status strictly using
 * the customer's latest INBOUND message timestamp.
 * Outbound agent messages NEVER extend or reopen this window.
 */
export function calculateCustomerWindow(
  lastInboundTimestamp?: Date | string | null,
  referenceNow: Date = new Date()
): CustomerWindowStatus {
  if (!lastInboundTimestamp) {
    return {
      isOpen: false,
      expiresAt: null,
      remainingMs: 0,
      remainingHours: 0,
      remainingMinutes: 0,
    };
  }

  const inboundTime = new Date(lastInboundTimestamp).getTime();
  if (isNaN(inboundTime)) {
    return {
      isOpen: false,
      expiresAt: null,
      remainingMs: 0,
      remainingHours: 0,
      remainingMinutes: 0,
    };
  }

  const WINDOW_DURATION_MS = 24 * 60 * 60 * 1000;
  const expiresAtMs = inboundTime + WINDOW_DURATION_MS;
  const now = referenceNow.getTime();
  const remainingMs = expiresAtMs - now;
  const isOpen = remainingMs > 0;

  const validRemainingMs = Math.max(0, remainingMs);
  const remainingHours = Math.floor(validRemainingMs / (1000 * 60 * 60));
  const remainingMinutes = Math.floor((validRemainingMs % (1000 * 60 * 60)) / (1000 * 60));

  return {
    isOpen,
    expiresAt: new Date(expiresAtMs),
    remainingMs: validRemainingMs,
    remainingHours,
    remainingMinutes,
  };
}

export interface SendWhatsAppResult {
  success: boolean;
  messageId?: string;
  error?: string;
  errorCode?: number;
  errorType?: "phone_registration_required" | "registration" | "window_closed" | "token_expired" | "undeliverable" | "permission" | "general" | "sandbox_recipient" | "quota_exceeded" | "suspended" | "trial_expired";
  fbtraceId?: string;
  errorDetails?: string;
  rawMetaError?: unknown;
  status?: number;
  environment?: WhatsAppEnvironment;
}

/**
 * Diagnostic test for Meta WhatsApp Cloud API credentials.
 * Runs real Graph API verification against phone number and WABA.
 */
export async function testWhatsAppConnectionDiagnostic(
  organizationId: string,
  envInput: string = "production"
): Promise<{
  success: boolean;
  environment: WhatsAppEnvironment;
  phoneStatus?: {
    id: string;
    displayPhoneNumber?: string;
    verifiedName?: string;
    codeVerificationStatus?: string;
    qualityRating?: string;
  };
  wabaStatus?: {
    id: string;
    name?: string;
    currency?: string;
    timezone?: string;
    accountReviewStatus?: string;
  };
  sandboxRestrictions?: string[];
  isRegistered?: boolean;
  registrationRequired?: boolean;
  message?: string;
  error?: string;
  errorCode?: number;
}> {
  const environment = validateEnvironment(envInput);
  const conn = await getWhatsAppConnection(organizationId, environment);

  if (!conn.isConfigured || !conn.phoneNumberId || !conn.accessToken) {
    return {
      success: false,
      environment,
      error: `WhatsApp Cloud API credentials are not configured for ${environment.toUpperCase()} mode. Please enter Phone Number ID and Access Token in Settings.`,
    };
  }

  const apiVersion = getServerWhatsAppEnv().apiVersion;
  try {
    // 1. Test Phone Number endpoint
    const phoneRes = await fetch(
      `https://graph.facebook.com/${apiVersion}/${conn.phoneNumberId}?fields=id,display_phone_number,verified_name,code_verification_status,quality_rating`,
      {
        headers: {
          Authorization: `Bearer ${conn.accessToken}`,
        },
      }
    );

    const phoneData = await phoneRes.json();
    if (!phoneRes.ok || phoneData.error) {
      const err = phoneData.error || {};
      const errorMessage =
        err.message || `Failed to verify ${environment} Phone Number ID with Meta Graph API`;
      
      // Update connection error in DB
      try {
        await prisma.whatsAppConnection.update({
          where: {
            organizationId_environment: {
              organizationId,
              environment,
            },
          },
          data: {
            status: "error",
            lastError: errorMessage,
            lastCheckedAt: new Date(),
          },
        });
      } catch {}

      return {
        success: false,
        environment,
        errorCode: err.code,
        error: `Meta API Error (${err.code || phoneRes.status}): ${errorMessage}`,
      };
    }

    // 2. Test WABA endpoint if wabaId provided
    let wabaDetails = undefined;
    if (conn.wabaId) {
      try {
        const wabaRes = await fetch(
          `https://graph.facebook.com/${apiVersion}/${conn.wabaId}?fields=id,name,currency,timezone_id,account_review_status`,
          {
            headers: {
              Authorization: `Bearer ${conn.accessToken}`,
            },
          }
        );
        if (wabaRes.ok) {
          const wabaData = await wabaRes.json();
          wabaDetails = {
            id: wabaData.id,
            name: wabaData.name,
            currency: wabaData.currency,
            timezone: wabaData.timezone_id,
            accountReviewStatus: wabaData.account_review_status,
          };
        }
      } catch (wabaErr) {
        console.warn("[Test Diagnostic] Could not fetch WABA details:", wabaErr);
      }
    }

    // Distinguish "credentials accessible" from "phone registered for Cloud API messaging"
    const isRegistrationRequired = Boolean(
      environment === "production" &&
      (conn.lastError?.includes("133010") ||
       conn.lastError?.toLowerCase().includes("registration required") ||
       conn.lastError?.toLowerCase().includes("account not registered"))
    );

    // Update connection status in DB
    try {
      await prisma.whatsAppConnection.update({
        where: {
          organizationId_environment: {
            organizationId,
            environment,
          },
        },
        data: {
          status: isRegistrationRequired ? "error" : "connected",
          displayPhoneNumber: phoneData.display_phone_number || conn.displayPhoneNumber,
          verifiedName: phoneData.verified_name || conn.verifiedName,
          ...(isRegistrationRequired ? {} : { lastError: null }),
          lastCheckedAt: new Date(),
        },
      });
    } catch {}

    const sandboxRestrictions =
      environment === "sandbox"
        ? [
            "Test Phone Number can only send messages to up to 5 verified recipient numbers registered in Meta Developer Console (WhatsApp -> API Setup -> 'To').",
            "Temporary access tokens generated in the Meta Developer Console expire after 24 hours.",
            "Outside the 24-hour customer window, you must use pre-approved templates (such as 'hello_world').",
            "Meta sandbox does not support broadcasting to unverified production contacts.",
          ]
        : undefined;

    const diagnosticMessage = isRegistrationRequired
      ? "Meta credentials and phone details are accessible, but Cloud API phone registration is required before sending messages. Please complete registration with your 6-digit PIN."
      : `${environment === "sandbox" ? "Meta Sandbox" : "Production"} WhatsApp Cloud API verified successfully.`;

    return {
      success: true,
      environment,
      isRegistered: !isRegistrationRequired,
      registrationRequired: isRegistrationRequired,
      message: diagnosticMessage,
      phoneStatus: {
        id: phoneData.id,
        displayPhoneNumber: phoneData.display_phone_number,
        verifiedName: phoneData.verified_name,
        codeVerificationStatus: phoneData.code_verification_status,
        qualityRating: phoneData.quality_rating,
      },
      wabaStatus: wabaDetails,
      sandboxRestrictions,
    };
  } catch (networkErr: unknown) {
    const errorMsg = networkErr instanceof Error ? networkErr.message : "Network error contacting Meta";
    return {
      success: false,
      environment,
      error: `Network error connecting to Meta Graph API: ${errorMsg}`,
    };
  }
}

/**
 * Sends a real message or template through Meta WhatsApp Cloud API v24.0
 * Strictly uses the specified environment (production or sandbox).
 */
export async function sendWhatsAppMessage({
  to,
  type = "text",
  text,
  template,
  media,
  organizationId,
  environment: envInput = "production",
}: {
  to: string;
  type?: "text" | "template" | "image" | "audio" | "video" | "document";
  text?: string;
  template?: {
    name: string;
    language?: { code: string };
    components?: unknown[];
  };
  media?: {
    id?: string;
    link?: string;
    caption?: string;
    filename?: string;
  };
  organizationId?: string;
  environment?: string;
}): Promise<SendWhatsAppResult> {
  const environment = validateEnvironment(envInput);
  const norm = normalizePhoneNumber(to);
  if (!norm.valid) {
    return {
      success: false,
      error: norm.error,
      environment,
    };
  }

  const config = await getWhatsAppConnection(organizationId, environment);
  if (!config.isConfigured) {
    return {
      success: false,
      error: `WhatsApp Cloud API credentials are not configured for ${environment.toUpperCase()} mode. Please connect WhatsApp in Settings.`,
      environment,
    };
  }

  // Validate payload before claiming a quota reservation slot
  let payload: Record<string, unknown>;
  if (type === "template") {
    payload = {
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: norm.digits,
      type: "template",
      template: {
        name: template?.name || "hello_world",
        language: {
          code: template?.language?.code || "en_US",
        },
        ...(template?.components ? { components: template.components } : {}),
      },
    };
  } else if (type === "image" || type === "audio" || type === "video" || type === "document") {
    if (!media?.id && !media?.link) {
      return {
        success: false,
        error: `A valid WhatsApp media ID or signed URL is required to send a ${type} message.`,
        environment,
      };
    }
    const mediaPayload: Record<string, unknown> = {};
    if (media.id) {
      mediaPayload.id = media.id;
    } else if (media.link) {
      mediaPayload.link = media.link;
    }
    if ((type === "image" || type === "video" || type === "document") && media.caption?.trim()) {
      mediaPayload.caption = media.caption.trim().slice(0, 1024);
    }
    if (type === "document" && media.filename?.trim()) {
      mediaPayload.filename = media.filename.trim().slice(0, 240);
    }
    payload = {
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: norm.digits,
      type,
      [type]: mediaPayload,
    };
  } else {
    if (!text || !text.trim()) {
      return {
        success: false,
        error: "Message text cannot be empty.",
        environment,
      };
    }
    payload = {
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: norm.digits,
      type: "text",
      text: {
        preview_url: false,
        body: text.trim(),
      },
    };
  }

  // Atomic pre-dispatch organization active status, trial expiry, and quota reservation
  let quotaReservation: { release: () => void } | null = null;
  if (organizationId) {
    const quotaResult = await checkAndReserveQuota(organizationId, prisma, 1);
    if (!quotaResult.allowed) {
      return {
        success: false,
        error: quotaResult.error || "Message dispatch blocked by quota or organization policy.",
        errorType:
          quotaResult.reason === "QUOTA_EXCEEDED"
            ? "quota_exceeded"
            : quotaResult.reason === "TRIAL_EXPIRED"
            ? "trial_expired"
            : "suspended",
        environment,
      };
    }
    quotaReservation = quotaResult.reservation || null;
  }

  const apiVersion = getServerWhatsAppEnv().apiVersion;
  const endpoint = `https://graph.facebook.com/${apiVersion}/${config.phoneNumberId}/messages`;

  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    });

    const data = await response.json();

    if (!response.ok || data.error) {
      const metaErr = data.error || {};
      const code = typeof metaErr.code === "number" ? metaErr.code : undefined;
      const subcode = metaErr.error_subcode;
      let userFriendlyMessage = metaErr.message || "Failed to send message via Meta Cloud API";
      let errorType: SendWhatsAppResult["errorType"] = "general";

      const fbtraceId = typeof metaErr.fbtrace_id === "string" ? metaErr.fbtrace_id : undefined;
      const errorDetails = metaErr.error_data?.details || metaErr.error_user_msg || metaErr.message;

      if (code === 133010) {
        errorType = "phone_registration_required";
        userFriendlyMessage =
          environment === "sandbox"
            ? "Meta Error (Code 133010): Test Account not registered on WhatsApp Business Platform. Ensure your Test Phone Number ID is copied from Meta App -> WhatsApp -> API Setup."
            : "Meta Error (Code 133010): Phone number is not registered on WhatsApp Business Platform. Complete two-step verification PIN registration in Settings.";
      } else if (code === 131047) {
        errorType = "window_closed";
        userFriendlyMessage =
          "Meta Error (Code 131047): The 24-hour customer service window has expired (more than 24 hours have passed since the customer last replied). Outside this window, Meta requires sending an approved Template message (e.g. hello_world) to re-engage.";
      } else if (code === 131030) {
        errorType = "window_closed";
        userFriendlyMessage =
          "Meta Error (Code 131030): Message failed because more than 24 hours have passed or messaging window is restricted. Outside this window, send an approved Meta Template (e.g. hello_world).";
      } else if (code === 190) {
        errorType = "token_expired";
        userFriendlyMessage =
          environment === "sandbox"
            ? "Meta Error (Code 190): Meta Sandbox Access Token has expired (Developer Console temporary tokens last 24 hours). Generate a fresh token in Meta Developer Console -> WhatsApp -> API Setup."
            : "Meta Error (Code 190): Invalid or expired Meta Access Token. Refresh your Permanent System User Token in Meta Business Manager and update Settings.";
      } else if (code === 131026) {
        errorType = environment === "sandbox" ? "sandbox_recipient" : "undeliverable";
        userFriendlyMessage =
          environment === "sandbox"
            ? `Meta Error (Code 131026): In Meta Sandbox mode, you can only send messages to numbers pre-registered in your Meta Developer Console. Add ${norm.formatted} to the 'To' recipient list in Meta App -> WhatsApp -> API Setup.`
            : "Meta Error (Code 131026): Message undeliverable. The recipient number may not have a WhatsApp account or is unable to receive messages from this business number.";
      } else if (code === 200 || code === 10) {
        errorType = "permission";
        userFriendlyMessage =
          "Meta Error (Code 200/10): Missing permissions. Verify your Meta token has 'whatsapp_business_messaging' and 'whatsapp_business_management' permissions.";
      } else if (code === 131042) {
        errorType = "general";
        userFriendlyMessage =
          "Meta Error (Code 131042): Business account eligibility or payment method issue. Please review your WhatsApp Account status in Meta Business Manager.";
      } else if (code === 100) {
        userFriendlyMessage = `Meta Error (Code 100): Invalid request parameter: ${metaErr.error_data?.details || metaErr.message}`;
      } else if (code === 132000) {
        userFriendlyMessage = `Meta Error (Code 132000): Template does not exist or has not been approved in language ${template?.language?.code || "en_US"}.`;
      }

      console.error(`[WhatsApp Cloud API Send Error (${environment})]:`, {
        status: response.status,
        code,
        subcode,
        errorType,
        message: metaErr.message,
        details: errorDetails,
        fbtrace_id: fbtraceId,
      });

      // If registration is required, persist error status in DB so UI immediately highlights registration
      if (code === 133010 && organizationId) {
        try {
          await prisma.whatsAppConnection.update({
            where: {
              organizationId_environment: {
                organizationId,
                environment,
              },
            },
            data: {
              status: "error",
              lastError: userFriendlyMessage,
              lastCheckedAt: new Date(),
            },
          });
        } catch {}
      }

      return {
        success: false,
        error: userFriendlyMessage,
        errorCode: code,
        errorType,
        fbtraceId,
        errorDetails: typeof errorDetails === "string" ? errorDetails : undefined,
        rawMetaError: metaErr,
        status: response.status,
        environment,
      };
    }

    const messageId = data.messages?.[0]?.id;
    if (!messageId) {
      return {
        success: false,
        error: "WhatsApp API did not return a confirmed message ID.",
        environment,
      };
    }
    return {
      success: true,
      messageId,
      environment,
    };
  } catch (err: unknown) {
    const errorMsg = err instanceof Error ? err.message : "Network error contacting Meta Cloud API";
    console.error(`[WhatsApp Send Network Exception (${environment})]:`, err);
    return {
      success: false,
      error: `Network error reaching Meta Cloud API: ${errorMsg}`,
      environment,
    };
  } finally {
    quotaReservation?.release();
  }
}

export interface UploadWhatsAppMediaResult {
  success: boolean;
  mediaId?: string;
  error?: string;
  errorCode?: number;
}

/**
 * Uploads binary media to Meta WhatsApp Cloud API (`POST /{phoneNumberId}/media`)
 * and returns the official `media_id` required for sending real image/audio/video/document messages.
 */
export async function uploadMediaToWhatsApp({
  organizationId,
  environment: envInput = "production",
  buffer,
  mimeType,
  fileName,
}: {
  organizationId: string;
  environment?: string;
  buffer: Buffer;
  mimeType: string;
  fileName: string;
}): Promise<UploadWhatsAppMediaResult> {
  const environment = validateEnvironment(envInput);
  const config = await getWhatsAppConnection(organizationId, environment);
  if (!config.isConfigured || !config.phoneNumberId || !config.accessToken) {
    return {
      success: false,
      error: `WhatsApp Cloud API credentials are not configured for ${environment.toUpperCase()} mode.`,
    };
  }

  const apiVersion = getServerWhatsAppEnv().apiVersion;
  const endpoint = `https://graph.facebook.com/${apiVersion}/${config.phoneNumberId}/media`;

  try {
    const formData = new FormData();
    formData.append("messaging_product", "whatsapp");
    formData.append("type", mimeType);
    const uint8 = new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
    const blob = new Blob([uint8.slice()], { type: mimeType });
    formData.append("file", blob, fileName);

    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.accessToken}`,
      },
      body: formData,
    });

    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.error || !data.id) {
      const metaErr = data.error || {};
      return {
        success: false,
        error: metaErr.message || `WhatsApp media upload failed (HTTP ${response.status}).`,
        errorCode: typeof metaErr.code === "number" ? metaErr.code : undefined,
      };
    }

    return {
      success: true,
      mediaId: String(data.id),
    };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : "Network error uploading media to WhatsApp.",
    };
  }
}

export interface DownloadWhatsAppMediaResult {
  success: boolean;
  buffer?: Buffer;
  mimeType?: string;
  fileSize?: number;
  error?: string;
}

const MAX_INBOUND_MEDIA_BYTES = 25 * 1024 * 1024; // 25MB guard

/**
 * Resolves a Meta WhatsApp `media_id` via Graph API and downloads the private binary content
 * strictly using the tenant's decrypted access token. Never leaks tokens.
 */
export async function downloadWhatsAppMedia({
  organizationId,
  environment: envInput = "production",
  mediaId,
}: {
  organizationId: string;
  environment?: string;
  mediaId: string;
}): Promise<DownloadWhatsAppMediaResult> {
  const cleanMediaId = mediaId.trim();
  if (!cleanMediaId || !/^[a-zA-Z0-9_-]{3,128}$/.test(cleanMediaId)) {
    return { success: false, error: "Invalid WhatsApp media ID." };
  }

  const environment = validateEnvironment(envInput);
  const config = await getWhatsAppConnection(organizationId, environment);
  if (!config.isConfigured || !config.accessToken) {
    return { success: false, error: "WhatsApp connection is not configured for this workspace." };
  }

  const apiVersion = getServerWhatsAppEnv().apiVersion;
  try {
    const metaRes = await fetch(`https://graph.facebook.com/${apiVersion}/${cleanMediaId}`, {
      headers: { Authorization: `Bearer ${config.accessToken}` },
    });
    const metaJson = await metaRes.json().catch(() => ({}));
    if (!metaRes.ok || !metaJson.url) {
      return {
        success: false,
        error: metaJson?.error?.message || "Could not locate media on WhatsApp.",
      };
    }

    const declaredSize = Number(metaJson.file_size || 0);
    if (declaredSize > MAX_INBOUND_MEDIA_BYTES) {
      return { success: false, error: "Inbound media exceeds the 25 MB safety limit." };
    }

    const binaryRes = await fetch(String(metaJson.url), {
      headers: { Authorization: `Bearer ${config.accessToken}` },
    });
    if (!binaryRes.ok) {
      return { success: false, error: `Failed to download media binary (HTTP ${binaryRes.status}).` };
    }

    const arrayBuf = await binaryRes.arrayBuffer();
    if (arrayBuf.byteLength > MAX_INBOUND_MEDIA_BYTES) {
      return { success: false, error: "Downloaded media exceeds the 25 MB safety limit." };
    }

    const buffer = Buffer.from(arrayBuf);
    const mimeType =
      String(metaJson.mime_type || binaryRes.headers.get("content-type") || "application/octet-stream")
        .split(";")[0]
        .trim()
        .toLowerCase();

    return {
      success: true,
      buffer,
      mimeType,
      fileSize: buffer.length,
    };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : "Error downloading inbound WhatsApp media.",
    };
  }
}

export interface RegisterWhatsAppResult {
  success: boolean;
  message?: string;
  error?: string;
  errorCode?: number;
  errorSubcode?: number;
}

/**
 * Registers a phone number for WhatsApp Cloud API messaging (v24.0).
 * Dispatches POST https://graph.facebook.com/v24.0/{PHONE_NUMBER_ID}/register
 *
 * Strict Security & Safety:
 * - Never logs, persists, caches, or exposes the 6-digit PIN or decrypted access token.
 * - Enforces server-side resolution and validation.
 * - Does not perform automatic retries (protecting the customer from Meta 72-hour lockout).
 * - Updates database connection status only after Meta confirms registration success.
 */
export async function registerWhatsAppPhoneNumber({
  organizationId,
  pin,
}: {
  organizationId: string;
  pin: string;
}): Promise<RegisterWhatsAppResult> {
  const cleanPin = typeof pin === "string" ? pin.trim() : "";
  if (!cleanPin || !/^\d{6}$/.test(cleanPin)) {
    return {
      success: false,
      error: "Two-step verification PIN must be exactly 6 numeric digits.",
    };
  }

  const conn = await getWhatsAppConnection(organizationId, "production");
  if (!conn.isConfigured || !conn.phoneNumberId || !conn.accessToken) {
    return {
      success: false,
      error: "Production WhatsApp connection credentials are not configured. Please connect your account first.",
    };
  }

  const apiVersion = getServerWhatsAppEnv().apiVersion;
  const endpoint = `https://graph.facebook.com/${apiVersion}/${conn.phoneNumberId}/register`;

  console.log(`[WhatsApp Register] Submitting Cloud API registration for Phone ID ${conn.phoneNumberId} (Org: ${organizationId})`);

  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${conn.accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        pin: cleanPin,
      }),
    });

    const data = await response.json().catch(() => ({}));

    if (!response.ok || data.error) {
      const metaErr = data.error || {};
      const code = typeof metaErr.code === "number" ? metaErr.code : undefined;
      const subcode = metaErr.error_subcode;
      let userMessage = metaErr.message || "Failed to register phone number with Meta Cloud API.";

      if (code === 133005) {
        userMessage =
          "Two-step verification PIN mismatch. The entered 6-digit PIN does not match the PIN set for this phone number in Meta WhatsApp Manager.";
      } else if (code === 133015) {
        userMessage =
          "Meta rate limit reached. Meta allows a maximum of 10 registration attempts per 72 hours for this phone number. Please wait before trying again.";
      } else if (code === 190) {
        userMessage =
          "Meta Access Token is expired or invalid. Please update your token in WhatsApp Settings before registering.";
      } else if (code === 200 || code === 10) {
        userMessage =
          "Missing Meta permissions. Ensure your token has 'whatsapp_business_messaging' and 'whatsapp_business_management' permissions.";
      } else if (code === 100) {
        userMessage =
          "Invalid request format sent to Meta. Please verify phone number ID and try again.";
      }

      console.error("[WhatsApp Register Error]:", {
        phoneId: conn.phoneNumberId,
        status: response.status,
        code,
        subcode,
        message: metaErr.message,
      });

      return {
        success: false,
        error: userMessage,
        errorCode: code,
        errorSubcode: subcode,
      };
    }

    if (data.success === true) {
      // Confirm registration status after the operation with Meta Graph API
      let displayPhone = conn.displayPhoneNumber;
      let verifiedName = conn.verifiedName;
      try {
        const verifyRes = await fetch(
          `https://graph.facebook.com/${apiVersion}/${conn.phoneNumberId}?fields=id,status,code_verification_status,display_phone_number,verified_name`,
          {
            headers: {
              Authorization: `Bearer ${conn.accessToken}`,
            },
          }
        );
        if (verifyRes.ok) {
          const verifyData = await verifyRes.json();
          if (verifyData.display_phone_number) displayPhone = verifyData.display_phone_number;
          if (verifyData.verified_name) verifiedName = verifyData.verified_name;
        }
      } catch (verifyErr) {
        console.warn("[WhatsApp Register] Non-critical post-registration status check warning:", verifyErr);
      }

      try {
        await prisma.whatsAppConnection.update({
          where: {
            organizationId_environment: {
              organizationId,
              environment: "production",
            },
          },
          data: {
            status: "connected",
            displayPhoneNumber: displayPhone,
            verifiedName,
            lastError: null,
            lastCheckedAt: new Date(),
          },
        });
      } catch (dbErr) {
        console.warn("[WhatsApp Register] Non-critical DB status update error:", dbErr);
      }

      return {
        success: true,
        message: "WhatsApp phone number successfully registered with Meta Cloud API! You can now send and receive production messages.",
      };
    }

    return {
      success: false,
      error: "Meta did not return a successful registration confirmation.",
    };
  } catch (networkErr: unknown) {
    const errorMsg = networkErr instanceof Error ? networkErr.message : "Network error contacting Meta";
    return {
      success: false,
      error: `Network error connecting to Meta Graph API: ${errorMsg}`,
    };
  }
}

