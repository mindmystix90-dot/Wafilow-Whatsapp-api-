/**
 * Meta WhatsApp Embedded Signup v5 — Comprehensive Unit & Integration Test Suite
 *
 * Covers all 15 verification criteria:
 *  1. v5 FB.login launch configuration (extras: { version: 'v5', setup: {} })
 *  2. Absence of legacy sessionInfoVersion
 *  3. Absence of legacy featureType ('whatsapp_business_app_onboarding')
 *  4. Correct config_id, response_type, override_default_response_type, FB.init(v22.0, autoLogAppEvents, xfbml), and single-init guard
 *  5. Valid FINISH event parsing (v4 & v5 fields)
 *  6. FINISH_ONLY_WABA parsing + backend phone_numbers fallback
 *  7. FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING parsing & truthful coexistence status (no false sync claim)
 *  8. CANCEL handling (client rejection & server rejection before OAuth exchange)
 *  9. ERROR handling (safe error extraction without secret leakage)
 * 10. Missing optional fields handling without crashing
 * 11. Invalid postMessage origin rejection & verified Meta origin acceptance
 * 12. Duplicate completion event prevention (client tracker + backend single-flight & replay guard)
 * 13. Backend OAuth code exchange (server-only app secret, encrypted token persistence, webhook verification, zero token/secret leaks)
 * 14. Organization ownership, cross-tenant conflict protection & accidental overwrite protection
 * 15. Frontend caller v5 regression checks + existing WhatsApp Cloud API compatibility
 */

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  extractEmbeddedSignupPayload,
  isVerifiedMetaOrigin,
  parseEmbeddedSignupSession,
} from "../lib/embedded-signup";
import {
  buildEmbeddedSignupLoginOptions,
  buildFacebookInitOptions,
  createEmbeddedSignupSessionTracker,
  DEFAULT_FB_SDK_GRAPH_VERSION,
  launchEmbeddedSignup,
  loadFacebookSdk,
  resetFacebookSdkStateForTest,
} from "../lib/facebook-sdk";
import {
  clearEmbeddedSignupReplayCacheForTest,
  ConflictError,
  executeEmbeddedSignupExchange,
  ValidationError,
} from "../lib/embedded-signup-server";
import { decryptToken, encryptToken } from "../lib/crypto";
import { getServerWhatsAppEnv } from "../lib/env";

// Helper to build a full in-memory mocked Prisma DB for executeEmbeddedSignupExchange
function createMockEmbeddedSignupDb(options?: {
  org?: {
    id: string;
    name: string;
    wabaId: string | null;
    phoneNumberId: string | null;
    accessToken: string | null;
  } | null;
  crossTenantConn?: { id: string; organizationId: string } | null;
  existingProdConn?: {
    id: string;
    wabaId: string | null;
    phoneNumberId: string | null;
    status: string;
    accessToken: string | null;
  } | null;
  existingWaba?: { id: string; wabaId: string; organizationId: string; name: string | null } | null;
  existingOrgWithWaba?: { id: string } | null;
  existingPhone?: {
    id: string;
    phoneNumberId: string;
    displayPhone: string | null;
    verifiedName: string | null;
    wabaAccount: { id: string; organizationId: string };
  } | null;
  existingOrgWithPhone?: { id: string } | null;
}) {
  const captured = {
    orgUpdates: [] as Array<Record<string, unknown>>,
    connUpserts: [] as Array<Record<string, unknown>>,
    auditLogs: [] as Array<Record<string, unknown>>,
    wabaCreates: [] as Array<Record<string, unknown>>,
    phoneCreates: [] as Array<Record<string, unknown>>,
  };

  const defaultOrg =
    options?.org !== undefined
      ? options.org
      : {
          id: "org_tenant_1",
          name: "Acme Workspace",
          wabaId: null,
          phoneNumberId: null,
          accessToken: null,
        };

  const db = {
    organization: {
      findUnique: async ({ where }: { where: { id?: string; wabaId?: string; phoneNumberId?: string } }) => {
        if (where.id) {
          return defaultOrg && defaultOrg.id === where.id ? defaultOrg : null;
        }
        if (where.wabaId) return options?.existingOrgWithWaba ?? null;
        if (where.phoneNumberId) return options?.existingOrgWithPhone ?? null;
        return null;
      },
      update: async ({ data }: { data: Record<string, unknown> }) => {
        captured.orgUpdates.push(data);
        return { id: defaultOrg?.id || "org_tenant_1" };
      },
    },
    whatsAppConnection: {
      findFirst: async ({ where }: { where: Record<string, unknown> }) => {
        if ("OR" in where) {
          return options?.crossTenantConn ?? null;
        }
        return options?.existingProdConn ?? null;
      },
      upsert: async (args: Record<string, unknown>) => {
        captured.connUpserts.push(args);
        return { id: "conn_prod_1" };
      },
    },
    whatsAppBusinessAccount: {
      findUnique: async () => options?.existingWaba ?? null,
      update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => ({
        id: where.id,
        ...data,
      }),
      create: async ({ data }: { data: Record<string, unknown> }) => {
        captured.wabaCreates.push(data);
        return { id: "waba_row_1", ...data };
      },
    },
    whatsAppPhoneNumber: {
      findUnique: async () => options?.existingPhone ?? null,
      update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => ({
        id: where.id,
        ...data,
      }),
      create: async ({ data }: { data: Record<string, unknown> }) => {
        captured.phoneCreates.push(data);
        return { id: "phone_row_1", ...data };
      },
    },
    auditLog: {
      create: async ({ data }: { data: Record<string, unknown> }) => {
        captured.auditLogs.push(data);
        return { id: "audit_1", ...data };
      },
    },
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(db),
  };

  return { db, captured };
}

test("Meta WhatsApp Embedded Signup v5 — FB.init, FB.login & Single-Init Guard", async (t) => {
  await t.test("1-4. builds canonical v5 FB.login options & v22.0 FB.init without legacy fields", () => {
    const initOpts = buildFacebookInitOptions("998877665544332");
    assert.deepEqual(initOpts, {
      appId: "998877665544332",
      autoLogAppEvents: true,
      xfbml: true,
      version: "v22.0",
    });
    assert.equal(DEFAULT_FB_SDK_GRAPH_VERSION, "v22.0");

    assert.throws(() => buildFacebookInitOptions(""), /META_APP_ID/);
    assert.throws(() => buildFacebookInitOptions(null), /META_APP_ID/);

    const loginOpts = buildEmbeddedSignupLoginOptions("1660930702392210");
    assert.equal(loginOpts.config_id, "1660930702392210");
    assert.equal(loginOpts.response_type, "code");
    assert.equal(loginOpts.override_default_response_type, true);
    assert.deepEqual(loginOpts.extras, { version: "v5", setup: {} });
    assert.equal("sessionInfoVersion" in (loginOpts.extras || {}), false);
    assert.equal("featureType" in (loginOpts.extras || {}), false);
  });

  await t.test("4b. single-init guard calls window.FB.init at most once even across repeated launches", async () => {
    const g = globalThis as unknown as {
      window?: Record<string, unknown>;
      document?: Record<string, unknown>;
    };
    const prevWindow = g.window;
    const prevDocument = g.document;

    let initCallCount = 0;
    const initPayloads: Array<Record<string, unknown>> = [];
    const loginPayloads: Array<Record<string, unknown>> = [];
    const listeners = new Map<string, Set<(ev: { origin: string; data: unknown }) => void>>();

    try {
      resetFacebookSdkStateForTest();

      const mockWindow: Record<string, unknown> = {
        location: { hostname: "localhost" },
        addEventListener: (type: string, fn: (ev: { origin: string; data: unknown }) => void) => {
          if (!listeners.has(type)) listeners.set(type, new Set());
          listeners.get(type)!.add(fn);
        },
        removeEventListener: (type: string, fn: (ev: { origin: string; data: unknown }) => void) => {
          listeners.get(type)?.delete(fn);
        },
        FB: {
          init: (opts: Record<string, unknown>) => {
            initCallCount += 1;
            initPayloads.push(opts);
          },
          login: (cb: (res: { authResponse?: { code?: string } }) => void, opts: Record<string, unknown>) => {
            loginPayloads.push(opts);
            const msgHandlers = Array.from(listeners.get("message") || []);
            for (const h of msgHandlers) {
              h({
                origin: "https://www.facebook.com",
                data: JSON.stringify({
                  type: "WA_EMBEDDED_SIGNUP",
                  event: "FINISH",
                  data: {
                    waba_id: "111222333444",
                    phone_number_id: "555666777888",
                    business_id: "999000111222",
                  },
                }),
              });
            }
            cb({ authResponse: { code: "temp_oauth_code_1" } });
          },
        },
      };

      g.window = mockWindow;
      g.document = {
        getElementById: () => null,
        createElement: () => ({}),
        body: { appendChild: () => {} },
      };

      await loadFacebookSdk("998877665544332");
      await loadFacebookSdk("998877665544332");

      const signupRes = await launchEmbeddedSignup({
        appId: "998877665544332",
        configId: "1660930702392210",
      });

      assert.equal(initCallCount, 1, "FB.init must run at most once for the same App ID");
      assert.deepEqual(initPayloads[0], {
        appId: "998877665544332",
        autoLogAppEvents: true,
        xfbml: true,
        version: "v22.0",
      });
      assert.equal(loginPayloads.length, 1);
      assert.deepEqual(loginPayloads[0], {
        config_id: "1660930702392210",
        response_type: "code",
        override_default_response_type: true,
        extras: { version: "v5", setup: {} },
      });
      assert.equal(signupRes.code, "temp_oauth_code_1");
      assert.equal(signupRes.wabaId, "111222333444");
      assert.equal(signupRes.phoneNumberId, "555666777888");
      assert.equal(signupRes.businessId, "999000111222");
      assert.equal(signupRes.event, "FINISH");
      assert.equal((listeners.get("message")?.size ?? 0), 0, "message listener must clean up after resolve");
    } finally {
      resetFacebookSdkStateForTest();
      g.window = prevWindow;
      g.document = prevDocument;
    }
  });
});

test("Meta WhatsApp Embedded Signup v5 — WA_EMBEDDED_SIGNUP Event Parsing, Origins & Duplicate Guard", async (t) => {
  await t.test("5. parses valid FINISH event with phone_number_id, waba_id, business_id and v5 arrays", () => {
    const raw = JSON.stringify({
      type: "WA_EMBEDDED_SIGNUP",
      event: "FINISH",
      data: {
        messaging_account_ids: ["100200300400"],
        primary_waac_ids: ["900800700600"],
        phone_number_id: "777888999000",
        business_id: "444555666777",
      },
    });
    const extracted = extractEmbeddedSignupPayload(raw);
    assert.ok(extracted);

    const parsed = parseEmbeddedSignupSession(extracted);
    assert.equal(parsed.isVerifiedMetaPayload, true);
    assert.equal(parsed.status, "completed");
    assert.equal(parsed.completionType, "FINISH");
    assert.equal(parsed.wabaId, "100200300400");
    assert.equal(parsed.phoneNumberId, "777888999000");
    assert.equal(parsed.primaryWaacId, "900800700600");
    assert.equal(parsed.businessId, "444555666777");
    assert.equal(parsed.isCoexistenceSession, false);
  });

  await t.test("6. parses FINISH_ONLY_WABA safely when phone_number_id is omitted", () => {
    const parsed = parseEmbeddedSignupSession({
      type: "WA_EMBEDDED_SIGNUP",
      event: "FINISH_ONLY_WABA",
      data: {
        waba_id: "223344556677",
        business_id: "889900112233",
      },
    });
    assert.equal(parsed.status, "completed");
    assert.equal(parsed.completionType, "FINISH_ONLY_WABA");
    assert.equal(parsed.wabaId, "223344556677");
    assert.equal(parsed.phoneNumberId, undefined);
    assert.equal(parsed.businessId, "889900112233");
    assert.equal(parsed.isCoexistenceSession, false);
  });

  await t.test("7. parses FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING and marks coexistence detected", () => {
    const parsed = parseEmbeddedSignupSession({
      type: "WA_EMBEDDED_SIGNUP",
      event: "FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING",
      data: {
        messaging_account_ids: ["998877665544"],
        phone_number_id: "1122334455",
        business_id: "6677889900",
        is_on_biz_app: true,
      },
    });
    assert.equal(parsed.status, "completed");
    assert.equal(parsed.completionType, "FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING");
    assert.equal(parsed.isOnBizApp, true);
    assert.equal(parsed.isCoexistenceSession, true);
  });

  await t.test("8. handles CANCEL safely and prevents onboarding completion", async () => {
    const tracker = createEmbeddedSignupSessionTracker();
    const res = tracker.processMessage("https://www.facebook.com", {
      type: "WA_EMBEDDED_SIGNUP",
      event: "CANCEL",
      data: { current_step: "PHONE_VERIFICATION" },
    });
    assert.equal(res.accepted, true);
    assert.equal(res.parsed?.status, "cancelled");
    assert.equal(tracker.getState().isCancelled, true);
    assert.equal(tracker.getState().cancelStep, "PHONE_VERIFICATION");

    // Client launchEmbeddedSignup rejects CANCEL even if FB.login somehow returns a code
    const g = globalThis as unknown as {
      window?: Record<string, unknown>;
      document?: Record<string, unknown>;
    };
    const prevWindow = g.window;
    const prevDocument = g.document;
    const listeners = new Map<string, Set<(ev: { origin: string; data: unknown }) => void>>();

    try {
      resetFacebookSdkStateForTest();
      g.window = {
        location: { hostname: "localhost" },
        addEventListener: (type: string, fn: (ev: { origin: string; data: unknown }) => void) => {
          if (!listeners.has(type)) listeners.set(type, new Set());
          listeners.get(type)!.add(fn);
        },
        removeEventListener: (type: string, fn: (ev: { origin: string; data: unknown }) => void) => {
          listeners.get(type)?.delete(fn);
        },
        FB: {
          init: () => {},
          login: (cb: (res: { authResponse?: { code?: string } }) => void) => {
            for (const h of listeners.get("message") || []) {
              h({
                origin: "https://web.facebook.com",
                data: {
                  type: "WA_EMBEDDED_SIGNUP",
                  event: "CANCEL",
                  data: { current_step: "SHARE_ASSETS" },
                },
              });
            }
            cb({ authResponse: { code: "should_never_be_exchanged" } });
          },
        },
      };
      g.document = {
        getElementById: () => null,
        createElement: () => ({}),
        body: { appendChild: () => {} },
      };

      await assert.rejects(
        () => launchEmbeddedSignup({ appId: "123456", configId: "654321" }),
        /cancelled by the user at step: SHARE_ASSETS/
      );
    } finally {
      resetFacebookSdkStateForTest();
      g.window = prevWindow;
      g.document = prevDocument;
    }
  });

  await t.test("9. handles ERROR payload and exposes safe message without leaking tokens", () => {
    const tracker = createEmbeddedSignupSessionTracker();
    const res = tracker.processMessage("https://business.facebook.com", {
      type: "WA_EMBEDDED_SIGNUP",
      event: "ERROR",
      data: {
        error_message: "Business portfolio verification failed.",
        error_code: "131000",
        error_id: "err_meta_987",
      },
    });
    assert.equal(res.accepted, true);
    assert.equal(res.parsed?.status, "error");
    assert.equal(res.parsed?.errorMessage, "Business portfolio verification failed.");
    assert.equal(res.parsed?.errorCode, "131000");
    assert.equal(res.parsed?.errorId, "err_meta_987");
    assert.equal(tracker.getState().metaErrorMessage, "Business portfolio verification failed.");
  });

  await t.test("10. handles missing/null/partial optional fields without crashing", () => {
    const partial = parseEmbeddedSignupSession({
      type: "WA_EMBEDDED_SIGNUP",
      event: "FINISH",
    });
    assert.equal(partial.isVerifiedMetaPayload, true);
    assert.equal(partial.status, "completed");
    assert.equal(partial.wabaId, undefined);
    assert.equal(partial.phoneNumberId, undefined);
    assert.equal(partial.businessId, undefined);
    assert.deepEqual(partial.messagingAccountIds, []);
    assert.deepEqual(partial.primaryWaacIds, []);

    const malformedArrays = parseEmbeddedSignupSession({
      type: "WA_EMBEDDED_SIGNUP",
      event: "FINISH",
      data: {
        messaging_account_ids: [null, "", { id: "555" }],
        primary_waac_ids: "not-an-array",
      },
    });
    assert.deepEqual(malformedArrays.messagingAccountIds, ["555"]);
    assert.deepEqual(malformedArrays.primaryWaacIds, []);
  });

  await t.test("11. rejects invalid postMessage origins and accepts verified Meta origins", () => {
    assert.equal(isVerifiedMetaOrigin("https://www.facebook.com"), true);
    assert.equal(isVerifiedMetaOrigin("https://web.facebook.com"), true);
    assert.equal(isVerifiedMetaOrigin("https://business.facebook.com"), true);
    assert.equal(isVerifiedMetaOrigin("https://evil-facebook.com"), false);
    assert.equal(isVerifiedMetaOrigin("http://www.facebook.com"), false);
    assert.equal(isVerifiedMetaOrigin(""), false);

    const tracker = createEmbeddedSignupSessionTracker();
    const rejected = tracker.processMessage("https://attacker.example", {
      type: "WA_EMBEDDED_SIGNUP",
      event: "FINISH",
      data: { waba_id: "spoofed_waba", phone_number_id: "spoofed_phone" },
    });
    assert.equal(rejected.accepted, false);
    assert.equal(rejected.ignoredReason, "untrusted_origin");
    assert.equal(tracker.getState().parsed.wabaId, undefined);

    const nonSignupMsg = tracker.processMessage("https://www.facebook.com", "not-json-at-all");
    assert.equal(nonSignupMsg.accepted, false);
    assert.equal(nonSignupMsg.ignoredReason, "invalid_payload");
  });

  await t.test("12. ignores duplicate terminal completion events in client tracker", () => {
    const tracker = createEmbeddedSignupSessionTracker();
    const eventPayload = {
      type: "WA_EMBEDDED_SIGNUP",
      event: "FINISH",
      data: {
        messaging_account_ids: ["100200300400"],
        phone_number_id: "500600700800",
        business_id: "900100200300",
      },
    };

    const first = tracker.processMessage("https://www.facebook.com", eventPayload);
    const second = tracker.processMessage("https://www.facebook.com", eventPayload);

    assert.equal(first.accepted, true);
    assert.equal(second.accepted, false);
    assert.equal(second.ignoredReason, "duplicate_completion");
    assert.equal(tracker.getState().duplicateCompletionCount, 1);
  });
});

test("Meta WhatsApp Embedded Signup v5 — Backend OAuth, Tenant Isolation & Coexistence", async (t) => {
  await t.test("13. exchanges code server-side, encrypts token, verifies webhook, and never exposes secrets", async () => {
    clearEmbeddedSignupReplayCacheForTest();
    const { db, captured } = createMockEmbeddedSignupDb();

    const fetchCalls: Array<{ url: string; method: string }> = [];
    const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      fetchCalls.push({ url, method: init?.method || "GET" });

      if (url.includes("/oauth/access_token")) {
        return new Response(JSON.stringify({ access_token: "EAAG_SECRET_LONG_LIVED_TOKEN" }), {
          status: 200,
        });
      }
      if (url.endsWith("/waba_v5_1?fields=id,name,currency,timezone_id")) {
        return new Response(JSON.stringify({ id: "waba_v5_1", name: "Acme Cloud Biz" }), {
          status: 200,
        });
      }
      if (url.includes("/waba_v5_1/phone_numbers")) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "phone_resolved_1",
                display_phone_number: "+1 555-019-9000",
                verified_name: "Acme Cloud Biz",
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (url.includes("/waba_v5_1/subscribed_apps") && init?.method === "POST") {
        return new Response(JSON.stringify({ success: true }), { status: 200 });
      }
      if (url.includes("/waba_v5_1/subscribed_apps")) {
        return new Response(
          JSON.stringify({ data: [{ whatsapp_business_api_data: { id: "99887766" } }] }),
          { status: 200 }
        );
      }
      return new Response("{}", { status: 404 });
    }) as typeof fetch;

    const result = await executeEmbeddedSignupExchange(
      {
        organizationId: "org_tenant_1",
        userId: "user_1",
        userEmail: "owner@acme.com",
        code: "temp_auth_code_only_waba",
        sessionInfo: {
          type: "WA_EMBEDDED_SIGNUP",
          event: "FINISH_ONLY_WABA",
          data: {
            messaging_account_ids: ["waba_v5_1"],
            business_id: "biz_123",
          },
        },
      },
      {
        db,
        fetchFn: mockFetch,
        encryptFn: encryptToken,
        env: {
          appId: "app_test_123",
          appSecret: "super_secret_never_leak",
          apiVersion: "v24.0",
        },
      }
    );

    assert.equal(result.success, true);
    assert.equal(result.wabaId, "waba_v5_1");
    assert.equal(result.phoneNumberId, "phone_resolved_1");
    assert.equal(result.businessName, "Acme Cloud Biz");
    assert.equal(result.webhookSubscribed, true);
    assert.equal(result.coexistence.webhookVerified, true);
    assert.equal(result.isCoexistence, false);
    assert.equal(result.coexistence.syncStatus, "not_applicable");

    // Verify server-side secret was sent ONLY to graph.facebook.com oauth endpoint
    const tokenCall = fetchCalls.find((c) => c.url.includes("/oauth/access_token"));
    assert.ok(tokenCall);
    assert.ok(tokenCall.url.includes("client_secret=super_secret_never_leak"));

    // Verify stored token is encrypted at rest and never returned in API response or AuditLog
    assert.equal(captured.orgUpdates.length, 1);
    const storedEncrypted = String(captured.orgUpdates[0].accessToken);
    assert.ok(storedEncrypted.startsWith("enc:v1:"));
    assert.equal(decryptToken(storedEncrypted), "EAAG_SECRET_LONG_LIVED_TOKEN");

    const serializedResult = JSON.stringify(result);
    const serializedAudit = JSON.stringify(captured.auditLogs);
    for (const secret of [
      "EAAG_SECRET_LONG_LIVED_TOKEN",
      "super_secret_never_leak",
      "temp_auth_code_only_waba",
    ]) {
      assert.equal(serializedResult.includes(secret), false);
      assert.equal(serializedAudit.includes(secret), false);
    }

    // Duplicate replay of same authorization code must be rejected before Meta exchange
    await assert.rejects(
      () =>
        executeEmbeddedSignupExchange(
          {
            organizationId: "org_tenant_1",
            code: "temp_auth_code_only_waba",
            sessionInfo: {
              type: "WA_EMBEDDED_SIGNUP",
              event: "FINISH_ONLY_WABA",
              data: { messaging_account_ids: ["waba_v5_1"] },
            },
          },
          {
            db,
            fetchFn: mockFetch,
            env: { appId: "app_test_123", appSecret: "super_secret_never_leak" },
          }
        ),
      (err: unknown) => err instanceof ConflictError && err.code === "DUPLICATE_COMPLETION"
    );
  });

  await t.test("7b. FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING reports coexistence truthfully (pending_initial_sync)", async () => {
    clearEmbeddedSignupReplayCacheForTest();
    const { db, captured } = createMockEmbeddedSignupDb();

    const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/oauth/access_token")) {
        return new Response(JSON.stringify({ access_token: "EAAG_COEXIST_TOKEN" }), { status: 200 });
      }
      if (url.includes("/waba_coex_1?fields")) {
        return new Response(JSON.stringify({ id: "waba_coex_1", name: "Coex Store" }), { status: 200 });
      }
      if (url.includes("/phone_coex_1?fields")) {
        return new Response(
          JSON.stringify({
            id: "phone_coex_1",
            display_phone_number: "+1 555-010-2020",
            verified_name: "Coex Store",
          }),
          { status: 200 }
        );
      }
      if (url.includes("/subscribed_apps") && init?.method === "POST") {
        return new Response(JSON.stringify({ success: true }), { status: 200 });
      }
      if (url.includes("/subscribed_apps")) {
        return new Response(JSON.stringify({ data: [{ id: "app_1" }] }), { status: 200 });
      }
      return new Response("{}", { status: 404 });
    }) as typeof fetch;

    const result = await executeEmbeddedSignupExchange(
      {
        organizationId: "org_tenant_1",
        code: "coex_code_1",
        sessionInfo: {
          type: "WA_EMBEDDED_SIGNUP",
          event: "FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING",
          data: {
            messaging_account_ids: ["waba_coex_1"],
            phone_number_id: "phone_coex_1",
            is_on_biz_app: true,
          },
        },
      },
      {
        db,
        fetchFn: mockFetch,
        env: { appId: "app_test_123", appSecret: "secret_123" },
      }
    );

    assert.equal(result.isCoexistence, true);
    assert.equal(result.coexistence.detected, true);
    assert.equal(result.coexistence.syncStatus, "pending_initial_sync");
    assert.equal((result.coexistence.syncStatus as string) === "synced", false);
    assert.ok(result.coexistence.missingImplementationNote);
    assert.equal(captured.auditLogs[0]?.action, "WHATSAPP_COEXISTENCE_ONBOARDING_RECORDED");
  });

  await t.test("8b. rejects CANCEL/ERROR session payload on backend without touching DB or Meta", async () => {
    clearEmbeddedSignupReplayCacheForTest();
    const { db } = createMockEmbeddedSignupDb();
    let fetchInvoked = false;
    const mockFetch = (async () => {
      fetchInvoked = true;
      return new Response("{}", { status: 500 });
    }) as typeof fetch;

    await assert.rejects(
      () =>
        executeEmbeddedSignupExchange(
          {
            organizationId: "org_tenant_1",
            code: "some_code",
            sessionInfo: { type: "WA_EMBEDDED_SIGNUP", event: "CANCEL" },
          },
          { db, fetchFn: mockFetch }
        ),
      (err: unknown) => err instanceof ValidationError && err.statusCode === 400
    );

    await assert.rejects(
      () =>
        executeEmbeddedSignupExchange(
          {
            organizationId: "org_tenant_1",
            code: "some_code",
            sessionInfo: {
              type: "WA_EMBEDDED_SIGNUP",
              event: "ERROR",
              data: { error_message: "User denied permissions" },
            },
          },
          { db, fetchFn: mockFetch }
        ),
      /User denied permissions/
    );

    assert.equal(fetchInvoked, false);
  });

  await t.test("14. enforces cross-tenant conflict & accidental existing connection overwrite protection", async () => {
    clearEmbeddedSignupReplayCacheForTest();

    const makeMockFetch = (wabaId: string, phoneId: string) =>
      (async (input: string | URL | Request, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (url.includes("/oauth/access_token")) {
          return new Response(JSON.stringify({ access_token: "EAAG_NEW_TOKEN" }), { status: 200 });
        }
        if (url.includes(`/${wabaId}?fields`)) {
          return new Response(JSON.stringify({ id: wabaId, name: "Biz" }), { status: 200 });
        }
        if (url.includes(`/${phoneId}?fields`)) {
          return new Response(JSON.stringify({ id: phoneId }), { status: 200 });
        }
        if (url.includes("/subscribed_apps") && init?.method === "POST") {
          return new Response(JSON.stringify({ success: true }), { status: 200 });
        }
        return new Response(JSON.stringify({ data: [] }), { status: 200 });
      }) as typeof fetch;

    // 14a. Cross-tenant WhatsAppConnection conflict must throw ConflictError
    const crossTenantDb = createMockEmbeddedSignupDb({
      crossTenantConn: { id: "conn_other_org", organizationId: "org_other" },
    }).db;

    await assert.rejects(
      () =>
        executeEmbeddedSignupExchange(
          {
            organizationId: "org_tenant_1",
            code: "code_cross_tenant",
            sessionInfo: {
              type: "WA_EMBEDDED_SIGNUP",
              event: "FINISH",
              data: { waba_id: "waba_shared", phone_number_id: "phone_shared" },
            },
          },
          {
            db: crossTenantDb,
            fetchFn: makeMockFetch("waba_shared", "phone_shared"),
            env: { appId: "app_1", appSecret: "sec_1" },
          }
        ),
      ConflictError
    );

    // 14b. Existing different production number requires replaceExisting: true
    clearEmbeddedSignupReplayCacheForTest();
    const existingNumberSetup = createMockEmbeddedSignupDb({
      org: {
        id: "org_tenant_1",
        name: "Acme Workspace",
        wabaId: "waba_old",
        phoneNumberId: "phone_old",
        accessToken: "enc:v1:existing",
      },
      existingProdConn: {
        id: "conn_old",
        wabaId: "waba_old",
        phoneNumberId: "phone_old",
        status: "connected",
        accessToken: "enc:v1:existing",
      },
    });

    await assert.rejects(
      () =>
        executeEmbeddedSignupExchange(
          {
            organizationId: "org_tenant_1",
            code: "code_overwrite_blocked",
            sessionInfo: {
              type: "WA_EMBEDDED_SIGNUP",
              event: "FINISH",
              data: { waba_id: "waba_new", phone_number_id: "phone_new" },
            },
          },
          {
            db: existingNumberSetup.db,
            fetchFn: makeMockFetch("waba_new", "phone_new"),
            env: { appId: "app_1", appSecret: "sec_1" },
          }
        ),
      (err: unknown) =>
        err instanceof ConflictError &&
        err.code === "EXISTING_CONNECTION_CONFLICT" &&
        err.details?.requiresConfirmation === true
    );

    // 14c. Explicit replaceExisting: true succeeds safely
    clearEmbeddedSignupReplayCacheForTest();
    const replaced = await executeEmbeddedSignupExchange(
      {
        organizationId: "org_tenant_1",
        code: "code_overwrite_confirmed",
        replaceExisting: true,
        sessionInfo: {
          type: "WA_EMBEDDED_SIGNUP",
          event: "FINISH",
          data: { waba_id: "waba_new", phone_number_id: "phone_new" },
        },
      },
      {
        db: existingNumberSetup.db,
        fetchFn: makeMockFetch("waba_new", "phone_new"),
        env: { appId: "app_1", appSecret: "sec_1" },
      }
    );
    assert.equal(replaced.success, true);
    assert.equal(replaced.wabaId, "waba_new");
    assert.equal(replaced.phoneNumberId, "phone_new");
  });

  await t.test("15. frontend v5 callers omit legacy SDK overrides and do not falsely claim coexistence sync", () => {
    const rootDir = process.cwd();
    const envDefault = getServerWhatsAppEnv().apiVersion;
    assert.equal(typeof envDefault, "string");
    assert.ok(envDefault.startsWith("v"));

    for (const relPath of ["app/integrations/page.tsx", "app/settings/page.tsx"]) {
      const content = fs.readFileSync(path.join(rootDir, relPath), "utf8");
      assert.equal(
        content.includes('useState("3356483501181888")'),
        false,
        `${relPath} must not hardcode appId fallback in React state`
      );
      assert.equal(
        content.includes("version: apiVersion"),
        false,
        `${relPath} must not override FB.init v22.0 with backend Cloud API version`
      );
      assert.equal(
        content.includes("synced with Wafilow"),
        false,
        `${relPath} must not falsely claim coexistence sync is complete on signup`
      );
      assert.equal(
        content.includes("signupInFlightRef"),
        true,
        `${relPath} must guard against duplicate signup triggers`
      );
    }
  });
});
