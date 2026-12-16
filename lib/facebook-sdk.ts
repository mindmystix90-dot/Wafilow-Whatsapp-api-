"use client";

import {
  extractEmbeddedSignupPayload,
  isVerifiedMetaOrigin,
  ParsedEmbeddedSignupSession,
  parseEmbeddedSignupSession,
} from "@/lib/embedded-signup";

/**
 * Facebook JavaScript SDK Loader and Meta WhatsApp Embedded Signup v5 Handler
 *
 * Strictly adheres to client-side security:
 * - NEVER hardcodes Meta secrets or exposes authorization codes / access tokens in logs.
 * - Initializes FB SDK at most once (`fbInitCompleted` + active promise lock).
 * - Launches `FB.login` with Embedded Signup v5 (`extras: { version: "v5", setup: {} }`),
 *   omitting legacy `sessionInfoVersion` and `featureType`.
 * - Verifies `postMessage` origin, structure, optional v5 fields, CANCEL/ERROR states,
 *   and prevents duplicate completion processing.
 */

export const DEFAULT_FB_SDK_GRAPH_VERSION = "v22.0";

let sdkPromise: Promise<void> | null = null;
let fbInitCompleted = false;
let fbInitializedAppId: string | null = null;

export { parseEmbeddedSignupSession, isVerifiedMetaOrigin };

/**
 * Test-only reset for unit tests inspecting single-initialization guards.
 */
export function resetFacebookSdkStateForTest() {
  sdkPromise = null;
  fbInitCompleted = false;
  fbInitializedAppId = null;
}

/**
 * Builds canonical Meta Facebook JavaScript SDK `FB.init` configuration.
 */
export function buildFacebookInitOptions(
  appId?: string | null,
  version: string = DEFAULT_FB_SDK_GRAPH_VERSION
): FbInitOptions {
  const cleanAppId = typeof appId === "string" ? appId.trim() : "";
  if (!cleanAppId) {
    throw new Error("Meta App ID (META_APP_ID) is not configured.");
  }
  const cleanVersion =
    typeof version === "string" && /^v\d+\.\d+$/.test(version.trim())
      ? version.trim()
      : DEFAULT_FB_SDK_GRAPH_VERSION;

  return {
    appId: cleanAppId,
    autoLogAppEvents: true,
    xfbml: true,
    version: cleanVersion,
  };
}

function initFacebookSdkOnce(appId: string, version: string) {
  if (typeof window === "undefined" || !window.FB) return;
  if (fbInitCompleted && fbInitializedAppId === appId) {
    return;
  }
  const initOpts = buildFacebookInitOptions(appId, version);
  window.FB.init(initOpts);
  fbInitCompleted = true;
  fbInitializedAppId = appId;
}

/**
 * Loads and initializes the Facebook JavaScript SDK once in a browser environment.
 */
export function loadFacebookSdk(
  appId?: string | null,
  version: string = DEFAULT_FB_SDK_GRAPH_VERSION
): Promise<void> {
  if (typeof window === "undefined") {
    return Promise.resolve();
  }

  const initOpts = buildFacebookInitOptions(appId, version);
  const cleanAppId = initOpts.appId!;
  const cleanVersion = initOpts.version!;

  if (window.FB) {
    initFacebookSdkOnce(cleanAppId, cleanVersion);
    return Promise.resolve();
  }

  if (sdkPromise) {
    return sdkPromise;
  }

  sdkPromise = new Promise<void>((resolve, reject) => {
    window.fbAsyncInit = function () {
      try {
        initFacebookSdkOnce(cleanAppId, cleanVersion);
        resolve();
      } catch (err) {
        sdkPromise = null;
        reject(err);
      }
    };

    const existingScript = document.getElementById("facebook-jssdk");
    if (existingScript) {
      if (window.FB) {
        initFacebookSdkOnce(cleanAppId, cleanVersion);
        resolve();
      } else {
        existingScript.addEventListener("load", () => {
          initFacebookSdkOnce(cleanAppId, cleanVersion);
          resolve();
        });
        existingScript.addEventListener("error", () => {
          sdkPromise = null;
          reject(
            new Error(
              "Failed to load Meta Facebook JavaScript SDK. Please check your internet connection or browser blockers."
            )
          );
        });
      }
      return;
    }

    const script = document.createElement("script");
    script.id = "facebook-jssdk";
    script.src = "https://connect.facebook.net/en_US/sdk.js";
    script.async = true;
    script.defer = true;
    script.crossOrigin = "anonymous";
    script.onerror = () => {
      sdkPromise = null;
      reject(
        new Error(
          "Failed to load Meta Facebook JavaScript SDK. Please check your internet connection or browser ad/tracking blockers."
        )
      );
    };

    document.body.appendChild(script);
  });

  return sdkPromise;
}

export interface EmbeddedSignupResult {
  code: string;
  wabaId?: string;
  phoneNumberId?: string;
  businessId?: string;
  primaryWaacId?: string;
  messagingAccountIds?: string[];
  primaryWaacIds?: string[];
  isOnBizApp?: boolean;
  sessionInfo?: Record<string, unknown>;
  event?: string;
  isCoexistence?: boolean;
}

/**
 * Builds Meta WhatsApp Embedded Signup v5 `FB.login` options.
 * - Explicitly sets `extras.version = "v5"` with `setup: {}` (Coexistence enabled by default in v5).
 * - Omits legacy `sessionInfoVersion` ("3") and `featureType` ("whatsapp_business_app_onboarding").
 */
export function buildEmbeddedSignupLoginOptions(
  configId?: string | null
): FbLoginOptions {
  const effectiveConfigId = typeof configId === "string" ? configId.trim() : "";
  if (!effectiveConfigId) {
    throw new Error(
      "Meta Embedded Signup Configuration ID (META_CONFIG_ID) is not configured on the server."
    );
  }
  return {
    config_id: effectiveConfigId,
    response_type: "code",
    override_default_response_type: true,
    extras: {
      version: "v5",
      setup: {},
    },
  };
}

export interface EmbeddedSignupMessageHandleResult {
  accepted: boolean;
  ignoredReason?: "untrusted_origin" | "invalid_payload" | "duplicate_completion";
  parsed?: ParsedEmbeddedSignupSession;
}

/**
 * Stateful tracker for `WA_EMBEDDED_SIGNUP` window `message` events during a single signup flow.
 * Prevents duplicate completion event processing, preserves partial optional v5 fields,
 * and enforces explicit CANCEL / ERROR state detection.
 */
export function createEmbeddedSignupSessionTracker() {
  let capturedSessionInfo: Record<string, unknown> = {};
  let capturedEvent: string | undefined;
  let isCancelled = false;
  let cancelStep: string | undefined;
  let metaErrorMessage: string | null = null;
  let hasTerminalCompletion = false;
  const seenCompletionFingerprints = new Set<string>();
  let duplicateCompletionCount = 0;

  return {
    processMessage(origin: string, rawData: unknown): EmbeddedSignupMessageHandleResult {
      if (!isVerifiedMetaOrigin(origin)) {
        return { accepted: false, ignoredReason: "untrusted_origin" };
      }

      const payload = extractEmbeddedSignupPayload(rawData);
      if (!payload) {
        return { accepted: false, ignoredReason: "invalid_payload" };
      }

      const parsed = parseEmbeddedSignupSession(payload);

      if (parsed.status === "cancelled") {
        isCancelled = true;
        cancelStep = parsed.currentStep;
        capturedEvent = parsed.event || "CANCEL";
        return { accepted: true, parsed };
      }

      if (parsed.status === "error") {
        metaErrorMessage =
          parsed.errorMessage || "Meta returned an error during WhatsApp onboarding.";
        capturedEvent = parsed.event || "ERROR";
        return { accepted: true, parsed };
      }

      // Guard against duplicate completion events in the same popup session
      if (parsed.status === "completed") {
        if (hasTerminalCompletion || seenCompletionFingerprints.has(parsed.fingerprint)) {
          duplicateCompletionCount += 1;
          return {
            accepted: false,
            ignoredReason: "duplicate_completion",
            parsed,
          };
        }
        hasTerminalCompletion = true;
        seenCompletionFingerprints.add(parsed.fingerprint);
      }

      const prevData =
        capturedSessionInfo.data &&
        typeof capturedSessionInfo.data === "object" &&
        !Array.isArray(capturedSessionInfo.data)
          ? (capturedSessionInfo.data as Record<string, unknown>)
          : {};
      const nextData =
        payload.data && typeof payload.data === "object" && !Array.isArray(payload.data)
          ? (payload.data as Record<string, unknown>)
          : {};

      capturedSessionInfo = {
        ...capturedSessionInfo,
        ...payload,
        data: { ...prevData, ...nextData },
      };

      if (parsed.event) {
        capturedEvent = parsed.event;
      }

      return { accepted: true, parsed };
    },

    getState() {
      const parsed = parseEmbeddedSignupSession(capturedSessionInfo, capturedEvent);
      return {
        capturedSessionInfo,
        capturedEvent,
        isCancelled,
        cancelStep,
        metaErrorMessage,
        hasTerminalCompletion,
        duplicateCompletionCount,
        parsed,
      };
    },
  };
}

/**
 * Launches Meta WhatsApp Embedded Signup v5 flow.
 * - Initializes FB SDK once (`version = "v22.0"` default) with `autoLogAppEvents: true` & `xfbml: true`.
 * - Launches `FB.login` with v5 `extras` (`version: "v5", setup: {}`).
 * - Captures `WA_EMBEDDED_SIGNUP` events with origin validation & duplicate completion guard.
 */
export async function launchEmbeddedSignup({
  appId,
  configId,
  version = DEFAULT_FB_SDK_GRAPH_VERSION,
}: {
  appId?: string | null;
  configId?: string | null;
  version?: string;
} = {}): Promise<EmbeddedSignupResult> {
  if (typeof window === "undefined") {
    throw new Error("Embedded Signup can only be launched in a browser environment.");
  }

  // Validate server-provided App ID & Config ID fail-closed before initializing Meta SDK
  buildFacebookInitOptions(appId, version);
  const loginOptions = buildEmbeddedSignupLoginOptions(configId);

  const ALLOWED_HOSTS = new Set([
    "wafilow-whatsapp-api.vercel.app",
    "wjr-orion-edmunds-projects.vercel.app",
    "localhost",
    "127.0.0.1",
  ]);

  if (
    window.location.hostname.endsWith(".vercel.app") &&
    !ALLOWED_HOSTS.has(window.location.hostname) &&
    process.env.NEXT_PUBLIC_DISABLE_CANONICAL_REDIRECT !== "true"
  ) {
    console.warn(
      `[Embedded Signup] Unregistered preview domain detected (${window.location.hostname}). Meta OAuth requires the domain to be registered in Meta App Settings.`
    );
  }

  await loadFacebookSdk(appId, version);

  if (!window.FB) {
    throw new Error("Facebook JavaScript SDK is not available.");
  }

  return new Promise<EmbeddedSignupResult>((resolve, reject) => {
    const tracker = createEmbeddedSignupSessionTracker();
    let settled = false;

    const cleanup = () => {
      window.removeEventListener("message", sessionMessageListener);
    };

    const settleReject = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    const settleResolve = (res: EmbeddedSignupResult) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(res);
    };

    const sessionMessageListener = (event: MessageEvent) => {
      tracker.processMessage(event.origin, event.data);
    };

    window.addEventListener("message", sessionMessageListener);

    const FB = window.FB;
    if (!FB) {
      settleReject(new Error("Facebook JavaScript SDK failed to initialize."));
      return;
    }

    const fbLoginCallback = (response: FbResponse) => {
      if (settled) return;
      const state = tracker.getState();

      if (state.isCancelled) {
        settleReject(
          new Error(
            state.cancelStep
              ? `WhatsApp onboarding was cancelled by the user at step: ${state.cancelStep}.`
              : "WhatsApp onboarding was cancelled by the user."
          )
        );
        return;
      }

      if (state.metaErrorMessage) {
        settleReject(new Error(state.metaErrorMessage));
        return;
      }

      const code = response?.authResponse?.code;
      if (!code || typeof code !== "string" || !code.trim()) {
        settleReject(
          new Error(
            "Meta authorization was closed or cancelled. No temporary authorization code was returned."
          )
        );
        return;
      }

      const parsed = state.parsed;

      settleResolve({
        code,
        wabaId: parsed.wabaId,
        phoneNumberId: parsed.phoneNumberId,
        businessId: parsed.businessId,
        primaryWaacId: parsed.primaryWaacId,
        messagingAccountIds: parsed.messagingAccountIds,
        primaryWaacIds: parsed.primaryWaacIds,
        isOnBizApp: parsed.isOnBizApp,
        sessionInfo: state.capturedSessionInfo,
        event: parsed.event,
        isCoexistence: parsed.isCoexistenceSession,
      });
    };

    if (process.env.NODE_ENV !== "production") {
      console.debug("[Embedded Signup] Launching Meta v5 login flow", {
        fbInitCompleted,
        configId: loginOptions.config_id,
        sdkVersion: version,
      });
    }

    try {
      FB.login(fbLoginCallback, loginOptions);
    } catch (err) {
      settleReject(
        err instanceof Error ? err : new Error("Failed to open Meta Embedded Signup dialog.")
      );
    }
  });
}

/**
 * Direct alias for launchEmbeddedSignup
 */
export const launchWhatsAppSignup = launchEmbeddedSignup;

if (typeof window !== "undefined") {
  (window as unknown as { launchWhatsAppSignup?: typeof launchEmbeddedSignup }).launchWhatsAppSignup =
    launchEmbeddedSignup;
}
