import crypto from "crypto";
import { prisma } from "@/lib/prisma";
import { getServerWhatsAppEnv, ServerWhatsAppEnv } from "@/lib/env";
import { encryptToken } from "@/lib/crypto";
import { parseEmbeddedSignupSession } from "@/lib/embedded-signup";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type DbClient = any;

export class ConflictError extends Error {
  public code: string;
  public details?: Record<string, unknown>;
  constructor(message: string, code = "CONFLICT", details?: Record<string, unknown>) {
    super(message);
    this.name = "ConflictError";
    this.code = code;
    this.details = details;
  }
}

export class ValidationError extends Error {
  public statusCode: number;
  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = "ValidationError";
    this.statusCode = statusCode;
  }
}

export interface EmbeddedSignupExchangeInput {
  organizationId: string;
  userId?: string;
  userEmail?: string;
  code: string;
  wabaId?: string | null;
  phoneNumberId?: string | null;
  sessionInfo?: unknown;
  event?: string | null;
  replaceExisting?: boolean;
}

export interface EmbeddedSignupServerDeps {
  db?: DbClient;
  fetchFn?: typeof fetch;
  encryptFn?: typeof encryptToken;
  env?: Partial<ServerWhatsAppEnv>;
  now?: () => Date;
}

// Single-flight lock & short replay window against duplicate temporary code submissions
const inFlightCodeExchanges = new Map<string, Promise<EmbeddedSignupExchangeResult>>();
const recentlyProcessedCodeKeys = new Map<string, number>();
const CODE_REPLAY_TTL_MS = 5 * 60 * 1000;

export function clearEmbeddedSignupReplayCacheForTest() {
  inFlightCodeExchanges.clear();
  recentlyProcessedCodeKeys.clear();
}

export interface CoexistenceOnboardingReport {
  detected: boolean;
  onboardingEvent: string | null;
  isOnBizApp: boolean;
  webhookSubscribed: boolean;
  webhookVerified: boolean;
  syncStatus: "not_applicable" | "pending_initial_sync" | "webhook_subscription_incomplete";
  requiredWebhookFields: string[];
  missingImplementationNote: string | null;
}

export interface EmbeddedSignupExchangeResult {
  success: true;
  message: string;
  configured: true;
  isCoexistence: boolean;
  coexistence: CoexistenceOnboardingReport;
  onboardingEvent: string;
  wabaId: string;
  phoneNumberId: string;
  businessId: string | null;
  primaryWaacId: string | null;
  businessName: string;
  displayPhoneNumber: string | null;
  verifiedName: string | null;
  webhookSubscribed: boolean;
}

function hashAuthorizationCode(orgId: string, code: string): string {
  return crypto.createHash("sha256").update(`${orgId}:${code}`).digest("hex");
}

function pruneReplayCache(nowMs: number) {
  for (const [key, expiresAt] of recentlyProcessedCodeKeys.entries()) {
    if (expiresAt <= nowMs) {
      recentlyProcessedCodeKeys.delete(key);
    }
  }
}

/**
 * Core server-side handler for Meta WhatsApp Embedded Signup v5 authorization code exchange.
 * - Rejects CANCEL / ERROR events immediately.
 * - Guards against duplicate concurrent code exchanges and authorization code replays.
 * - Exchanges single-use code on the server using META_APP_ID + META_APP_SECRET (never leaked).
 * - Resolves WABA ID & Phone Number ID (v5 arrays, v4 fallback, debug_token, WABA phone_numbers).
 * - Enforces cross-tenant ownership checks across WABA, Phone, Organization, and WhatsAppConnection.
 * - Prevents accidental overwriting of a different connected production WhatsApp number unless confirmed.
 * - Records Coexistence state truthfully without falsely claiming sync completion.
 */
export async function executeEmbeddedSignupExchange(
  input: EmbeddedSignupExchangeInput,
  deps: EmbeddedSignupServerDeps = {}
): Promise<EmbeddedSignupExchangeResult> {
  const db = deps.db || prisma;
  const fetchFn = deps.fetchFn || fetch;
  const encryptFn = deps.encryptFn || encryptToken;
  const nowFn = deps.now || (() => new Date());
  const now = nowFn();

  const code = typeof input.code === "string" ? input.code.trim() : "";
  if (!code) {
    throw new ValidationError("Temporary authorization code from Meta is required.", 400);
  }

  // Parse and strictly verify WA_EMBEDDED_SIGNUP session metadata
  const parsedSession = parseEmbeddedSignupSession(
    input.sessionInfo,
    input.event || undefined
  );

  if (parsedSession.status === "cancelled") {
    throw new ValidationError(
      "WhatsApp onboarding was cancelled by the user and cannot be completed.",
      400
    );
  }

  if (parsedSession.status === "error") {
    throw new ValidationError(
      parsedSession.errorMessage || "Meta reported an error during WhatsApp onboarding.",
      400
    );
  }

  const targetOrg = await db.organization.findUnique({
    where: { id: input.organizationId },
    select: {
      id: true,
      name: true,
      wabaId: true,
      phoneNumberId: true,
      accessToken: true,
    },
  });

  if (!targetOrg) {
    throw new ValidationError("Organization not found for active user.", 404);
  }

  const resolvedEnv = {
    ...getServerWhatsAppEnv(),
    ...(deps.env || {}),
  };
  const appId = resolvedEnv.appId?.trim();
  const appSecret = resolvedEnv.appSecret?.trim();
  const apiVersion = resolvedEnv.apiVersion?.trim() || "v24.0";

  if (!appId) {
    throw new ValidationError(
      "Meta App ID (META_APP_ID) is not configured on the server.",
      500
    );
  }

  if (!appSecret) {
    console.error("[Embedded Signup Error] META_APP_SECRET is not configured on the server.");
    throw new ValidationError(
      "Meta App Secret (META_APP_SECRET) is not configured on the server. Please add META_APP_SECRET to your environment variables.",
      500
    );
  }

  const codeKey = hashAuthorizationCode(targetOrg.id, code);
  pruneReplayCache(now.getTime());

  const existingReplayExpiry = recentlyProcessedCodeKeys.get(codeKey);
  if (existingReplayExpiry && existingReplayExpiry > now.getTime()) {
    throw new ConflictError(
      "This Meta authorization completion event has already been processed.",
      "DUPLICATE_COMPLETION"
    );
  }

  const existingInFlight = inFlightCodeExchanges.get(codeKey);
  if (existingInFlight) {
    return existingInFlight;
  }

  const runPromise = (async (): Promise<EmbeddedSignupExchangeResult> => {
    // 1. Server-side OAuth code -> access token exchange
    console.log(
      `[Embedded Signup] Exchanging authorization code with Meta Graph API (${apiVersion}) for org: ${targetOrg.id}`
    );

    const tokenUrl = new URL(`https://graph.facebook.com/${apiVersion}/oauth/access_token`);
    tokenUrl.searchParams.set("client_id", appId);
    tokenUrl.searchParams.set("client_secret", appSecret);
    tokenUrl.searchParams.set("code", code);

    const tokenRes = await fetchFn(tokenUrl.toString(), {
      method: "GET",
      headers: { Accept: "application/json" },
    });

    if (!tokenRes.ok) {
      const metaErr = await tokenRes.json().catch(() => ({}));
      const errorMsg = metaErr?.error?.message || "Meta authorization code exchange failed.";
      const errorCode = metaErr?.error?.code;
      const errorSubcode = metaErr?.error?.error_subcode;
      console.error(
        `[Embedded Signup Error] Meta rejected code exchange (code: ${errorCode}, subcode: ${errorSubcode}): ${errorMsg}`
      );
      throw new ValidationError(`Meta authorization failed: ${errorMsg}`, 400);
    }

    const tokenData = await tokenRes.json();
    const accessToken = tokenData?.access_token;

    if (!accessToken || typeof accessToken !== "string") {
      throw new ValidationError(
        "Meta token exchange succeeded but no access token was returned.",
        400
      );
    }

    // 2. Resolve WABA ID & Phone Number ID (never confuse primary_waac_id for phone_number_id)
    let resolvedWabaId =
      parsedSession.wabaId ||
      (input.wabaId && String(input.wabaId).trim() ? String(input.wabaId).trim() : null);

    const rawClientPhoneId =
      input.phoneNumberId && String(input.phoneNumberId).trim()
        ? String(input.phoneNumberId).trim()
        : null;
    const clientPhoneMatchesWaac =
      Boolean(rawClientPhoneId) &&
      !parsedSession.phoneNumberId &&
      parsedSession.primaryWaacIds.includes(rawClientPhoneId!);

    let resolvedPhoneId =
      parsedSession.phoneNumberId || (clientPhoneMatchesWaac ? null : rawClientPhoneId);
    let businessName: string | null = null;
    let displayPhone: string | null = null;
    let verifiedName: string | null = null;

    if (!resolvedWabaId) {
      try {
        const debugUrl = new URL(`https://graph.facebook.com/${apiVersion}/debug_token`);
        debugUrl.searchParams.set("input_token", accessToken);
        debugUrl.searchParams.set("access_token", `${appId}|${appSecret}`);

        const debugRes = await fetchFn(debugUrl.toString());
        if (debugRes.ok) {
          const debugData = await debugRes.json();
          const scopes = debugData?.data?.granular_scopes || [];
          for (const s of scopes) {
            if (s.scope === "whatsapp_business_management" && s.target_ids?.[0]) {
              resolvedWabaId = String(s.target_ids[0]);
              break;
            }
          }
        }
      } catch (err) {
        console.warn("[Embedded Signup] Could not resolve WABA ID from debug_token:", err);
      }
    }

    if (!resolvedWabaId) {
      throw new ValidationError(
        "Missing WhatsApp Business Account ID (WABA ID) from signup session. Ensure permissions were approved in the Meta dialog.",
        400
      );
    }

    // 3. Query WABA metadata
    try {
      const wabaRes = await fetchFn(
        `https://graph.facebook.com/${apiVersion}/${resolvedWabaId}?fields=id,name,currency,timezone_id`,
        { headers: { Authorization: `Bearer ${accessToken}` } }
      );
      if (wabaRes.ok) {
        const wabaData = await wabaRes.json();
        businessName = wabaData?.name || null;
      }
    } catch (err) {
      console.warn("[Embedded Signup] Could not query WABA details from Meta:", err);
    }

    // 4. Resolve Phone Number ID (supports FINISH_ONLY_WABA where phone_number_id is absent in postMessage)
    if (!resolvedPhoneId) {
      try {
        const phoneRes = await fetchFn(
          `https://graph.facebook.com/${apiVersion}/${resolvedWabaId}/phone_numbers?fields=id,display_phone_number,verified_name,quality_rating`,
          { headers: { Authorization: `Bearer ${accessToken}` } }
        );
        if (phoneRes.ok) {
          const phoneData = await phoneRes.json();
          const numbers = phoneData?.data || [];
          if (numbers.length > 0) {
            resolvedPhoneId = String(numbers[0].id);
            displayPhone = numbers[0].display_phone_number || null;
            verifiedName = numbers[0].verified_name || null;
          }
        }
      } catch (err) {
        console.warn("[Embedded Signup] Could not query phone numbers from Meta:", err);
      }
    } else {
      try {
        const phoneRes = await fetchFn(
          `https://graph.facebook.com/${apiVersion}/${resolvedPhoneId}?fields=id,display_phone_number,verified_name`,
          { headers: { Authorization: `Bearer ${accessToken}` } }
        );
        if (phoneRes.ok) {
          const phoneData = await phoneRes.json();
          displayPhone = phoneData?.display_phone_number || null;
          verifiedName = phoneData?.verified_name || null;
        }
      } catch (err) {
        console.warn("[Embedded Signup] Could not fetch phone details from Meta:", err);
      }
    }

    if (!resolvedPhoneId) {
      throw new ValidationError(
        "Missing Phone Number ID from signup session. Ensure a phone number is linked to your WhatsApp Business Account or complete number registration.",
        400
      );
    }

    // 5. Enforce cross-tenant isolation & accidental overwrite protection before DB writes
    let existingProdConn: {
      id: string;
      wabaId: string | null;
      phoneNumberId: string | null;
      status: string;
      accessToken: string | null;
    } | null = null;

    if (db?.whatsAppConnection?.findFirst) {
      try {
        const crossTenantConn = await db.whatsAppConnection.findFirst({
          where: {
            OR: [{ wabaId: resolvedWabaId }, { phoneNumberId: resolvedPhoneId }],
            NOT: { organizationId: targetOrg.id },
          },
          select: { id: true, organizationId: true },
        });
        if (crossTenantConn) {
          throw new ConflictError(
            "This WhatsApp Business Account or Phone Number ID is already connected to another organization."
          );
        }

        existingProdConn = await db.whatsAppConnection.findFirst({
          where: { organizationId: targetOrg.id, environment: "production" },
          select: {
            id: true,
            wabaId: true,
            phoneNumberId: true,
            status: true,
            accessToken: true,
          },
        });
      } catch (connErr) {
        if (connErr instanceof ConflictError) throw connErr;
        // Tolerate unmigrated WhatsAppConnection table on baseline schema
      }
    }

    // Check if the organization already has a DIFFERENT active production WhatsApp number
    const activeExistingPhone = existingProdConn?.phoneNumberId || targetOrg.phoneNumberId;
    const activeExistingWaba = existingProdConn?.wabaId || targetOrg.wabaId;
    const hasActiveToken = Boolean(existingProdConn?.accessToken || targetOrg.accessToken);
    const isDifferentConnection =
      Boolean(activeExistingPhone && activeExistingPhone !== resolvedPhoneId) ||
      Boolean(activeExistingWaba && activeExistingWaba !== resolvedWabaId);

    if (hasActiveToken && isDifferentConnection && input.replaceExisting !== true) {
      throw new ConflictError(
        "This workspace already has an active WhatsApp Business connection. Confirm replacing the existing connection to connect a different number.",
        "EXISTING_CONNECTION_CONFLICT",
        {
          requiresConfirmation: true,
          existingPhoneNumberId: activeExistingPhone,
          existingWabaId: activeExistingWaba,
        }
      );
    }

    // 6. Subscribe WABA to webhook app events & verify subscription
    let webhookSubscribed = false;
    let webhookVerified = false;
    try {
      const subRes = await fetchFn(
        `https://graph.facebook.com/${apiVersion}/${resolvedWabaId}/subscribed_apps`,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${accessToken}` },
        }
      );
      if (subRes.ok) {
        webhookSubscribed = true;
        console.log(`[Embedded Signup] Subscribed WABA ${resolvedWabaId} to webhook events.`);
        const verifyRes = await fetchFn(
          `https://graph.facebook.com/${apiVersion}/${resolvedWabaId}/subscribed_apps`,
          {
            method: "GET",
            headers: { Authorization: `Bearer ${accessToken}` },
          }
        ).catch(() => null);
        if (verifyRes?.ok) {
          const verifyJson = await verifyRes.json().catch(() => null);
          const apps = Array.isArray(verifyJson?.data) ? verifyJson.data : [];
          webhookVerified = apps.length > 0;
        }
      } else {
        const subErr = await subRes.json().catch(() => ({}));
        console.warn(
          `[Embedded Signup] Webhook subscription failed for WABA ${resolvedWabaId} (status ${subRes.status}):`,
          subErr?.error?.message || "Unknown Meta error"
        );
      }
    } catch (err) {
      console.warn("[Embedded Signup] Webhook subscription attempt:", err);
    }

    const encryptedAccessToken = encryptFn(accessToken);

    // 7. Atomic, tenant-isolated, idempotent database transaction
    await db.$transaction(async (tx: DbClient) => {
      const existingWabaRecord = await tx.whatsAppBusinessAccount.findUnique({
        where: { wabaId: resolvedWabaId! },
      });
      const existingOrgWithWaba = await tx.organization.findUnique({
        where: { wabaId: resolvedWabaId! },
        select: { id: true },
      });

      if (
        (existingWabaRecord && existingWabaRecord.organizationId !== targetOrg.id) ||
        (existingOrgWithWaba && existingOrgWithWaba.id !== targetOrg.id)
      ) {
        throw new ConflictError(
          "This WhatsApp Business Account (WABA ID) is already registered to another organization."
        );
      }

      const existingPhoneRecord = await tx.whatsAppPhoneNumber.findUnique({
        where: { phoneNumberId: resolvedPhoneId! },
        include: { wabaAccount: true },
      });
      const existingOrgWithPhone = await tx.organization.findUnique({
        where: { phoneNumberId: resolvedPhoneId! },
        select: { id: true },
      });

      if (
        (existingPhoneRecord?.wabaAccount &&
          existingPhoneRecord.wabaAccount.organizationId !== targetOrg.id) ||
        (existingOrgWithPhone && existingOrgWithPhone.id !== targetOrg.id)
      ) {
        throw new ConflictError(
          "This Phone Number ID is already registered to another organization."
        );
      }

      let wabaAccount = null;
      if (existingWabaRecord) {
        wabaAccount = await tx.whatsAppBusinessAccount.update({
          where: { id: existingWabaRecord.id },
          data: {
            organizationId: targetOrg.id,
            name: businessName || existingWabaRecord.name || targetOrg.name,
            updatedAt: now,
          },
        });
      } else {
        wabaAccount = await tx.whatsAppBusinessAccount.create({
          data: {
            wabaId: resolvedWabaId!,
            organizationId: targetOrg.id,
            name: businessName || targetOrg.name || "WhatsApp Business Account",
          },
        });
      }

      if (existingPhoneRecord) {
        await tx.whatsAppPhoneNumber.update({
          where: { id: existingPhoneRecord.id },
          data: {
            wabaAccountId: wabaAccount.id,
            displayPhone: displayPhone || existingPhoneRecord.displayPhone,
            verifiedName: verifiedName || existingPhoneRecord.verifiedName,
            updatedAt: now,
          },
        });
      } else {
        await tx.whatsAppPhoneNumber.create({
          data: {
            phoneNumberId: resolvedPhoneId!,
            wabaAccountId: wabaAccount.id,
            displayPhone: displayPhone || null,
            verifiedName: verifiedName || null,
          },
        });
      }

      await tx.organization.update({
        where: { id: targetOrg.id },
        data: {
          wabaId: resolvedWabaId,
          phoneNumberId: resolvedPhoneId,
          accessToken: encryptedAccessToken,
          displayPhoneNumber: displayPhone || undefined,
        },
        select: { id: true },
      });
    });

    // 8. Best-effort sync to WhatsAppConnection table (production only; sandbox untouched)
    try {
      await db.whatsAppConnection.upsert({
        where: {
          organizationId_environment: {
            organizationId: targetOrg.id,
            environment: "production",
          },
        },
        update: {
          wabaId: resolvedWabaId,
          phoneNumberId: resolvedPhoneId,
          displayPhoneNumber: displayPhone || undefined,
          verifiedName: verifiedName || undefined,
          accessToken: encryptedAccessToken,
          status: "connected",
          lastCheckedAt: now,
          lastError: null,
          updatedAt: now,
        },
        create: {
          organizationId: targetOrg.id,
          environment: "production",
          wabaId: resolvedWabaId,
          phoneNumberId: resolvedPhoneId,
          displayPhoneNumber: displayPhone || null,
          verifiedName: verifiedName || null,
          accessToken: encryptedAccessToken,
          status: "connected",
          lastCheckedAt: now,
        },
        select: { id: true },
      });
    } catch (connSyncErr) {
      console.warn(
        "[Embedded Signup] WhatsAppConnection sync notice (baseline schema active):",
        connSyncErr
      );
    }

    const isCoexistenceSession = parsedSession.isCoexistenceSession;
    const onboardingEvent = parsedSession.event || "FINISH";

    const coexistence: CoexistenceOnboardingReport = {
      detected: isCoexistenceSession,
      onboardingEvent: isCoexistenceSession ? onboardingEvent : null,
      isOnBizApp: parsedSession.isOnBizApp,
      webhookSubscribed,
      webhookVerified,
      syncStatus: !isCoexistenceSession
        ? "not_applicable"
        : webhookSubscribed
        ? "pending_initial_sync"
        : "webhook_subscription_incomplete",
      requiredWebhookFields: ["messages", "smb_message_echoes", "history", "smb_app_state_sync"],
      missingImplementationNote: isCoexistenceSession
        ? "Coexistence onboarding event recorded. Initial contact and chat history synchronization depends on Meta delivering smb_app_state_sync and history webhook events and explicit coexistence sync requests; synchronization is not marked complete from Embedded Signup completion alone."
        : null,
    };

    // 9. Sanitized AuditLog record (never logs tokens, secrets, or authorization codes)
    if (db?.auditLog?.create) {
      await db.auditLog
        .create({
          data: {
            actorId: input.userId || targetOrg.id,
            actorEmail: input.userEmail || "system@wafilow.in",
            action: isCoexistenceSession
              ? "WHATSAPP_COEXISTENCE_ONBOARDING_RECORDED"
              : "WHATSAPP_EMBEDDED_SIGNUP_COMPLETED",
            targetType: "ORGANIZATION",
            targetId: targetOrg.id,
            details: JSON.stringify({
              onboardingEvent,
              wabaId: resolvedWabaId,
              phoneNumberId: resolvedPhoneId,
              businessId: parsedSession.businessId || null,
              primaryWaacId: parsedSession.primaryWaacId || null,
              isCoexistence: isCoexistenceSession,
              coexistenceSyncStatus: coexistence.syncStatus,
              webhookSubscribed,
              webhookVerified,
            }),
          },
        })
        .catch(() => {});
    }

    recentlyProcessedCodeKeys.set(codeKey, now.getTime() + CODE_REPLAY_TTL_MS);

    console.log(
      `[Embedded Signup Success] Connected WABA: ${resolvedWabaId}, Phone: ${resolvedPhoneId} to org: ${targetOrg.id}`
    );

    return {
      success: true,
      message: isCoexistenceSession
        ? "WhatsApp Business Account connected. Coexistence onboarding event recorded — mobile app & history sync will activate once Meta delivers webhook sync events (smb_message_echoes / smb_app_state_sync / history)."
        : "WhatsApp Business Account connected successfully via Embedded Signup v5.",
      configured: true,
      isCoexistence: isCoexistenceSession,
      coexistence,
      onboardingEvent,
      wabaId: resolvedWabaId,
      phoneNumberId: resolvedPhoneId!,
      businessId: parsedSession.businessId || null,
      primaryWaacId: parsedSession.primaryWaacId || null,
      businessName: businessName || targetOrg.name,
      displayPhoneNumber: displayPhone,
      verifiedName: verifiedName,
      webhookSubscribed,
    };
  })();

  inFlightCodeExchanges.set(codeKey, runPromise);
  try {
    return await runPromise;
  } finally {
    inFlightCodeExchanges.delete(codeKey);
  }
}
