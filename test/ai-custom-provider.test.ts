import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import {
  assertPublicHostnameResolution,
  isBlockedNetworkAddress,
  normalizeAndValidateCustomBaseUrl,
  validateCustomModelId,
} from "../lib/ai-custom-provider";
import {
  clearAIRuntimeGuards,
  defaultCustomOpenAICompatibleAdapter,
  generateAICompletion,
  getCentralAIAdminStatus,
  isCentralAIServiceAvailable,
  saveCustomAIProviderConfig,
  testCentralAIConnection,
  toggleCustomAIProvider,
  toCustomerSafeAIConfig,
  getDefaultAIConfig,
  updateCentralAIConfig,
  AI_CENTRAL_CREDENTIAL_CUSTOM_KEY,
  AIProviderError,
} from "../lib/ai-engine";
import { parseCustomerAIConfigUpdatePayload } from "../lib/ai-config-schema";
import { handleInboundChatbotMessage, clearChatbotIdempotencyCache } from "../lib/ai-chatbot";
import { runInboxMessageAssistant } from "../lib/ai-inbox-assistant";
import { generateAutomationWorkflowFromPrompt } from "../lib/ai-automation";
import {
  GET as adminAiGet,
  PATCH as adminAiPatch,
  POST as adminAiPost,
} from "../app/api/admin/ai/route";

const TEST_ENC_ENV = {
  AI_CREDENTIALS_ENCRYPTION_KEY: "test-wafilow-custom-ai-encryption-key-32bytes",
  AI_ENABLED: "true",
};

function createCustomTestDb(options: {
  platformSettings?: Record<string, string>;
  globalEnabled?: boolean;
  configs?: Record<string, Record<string, unknown>>;
  initialUsageRows?: Array<Record<string, unknown>>;
} = {}) {
  const settings = new Map<string, string>(Object.entries(options.platformSettings || {}));
  if (options.globalEnabled !== undefined) {
    settings.set("ai_global_enabled", options.globalEnabled ? "true" : "false");
  }

  const usageRows: Array<Record<string, unknown>> = [...(options.initialUsageRows || [])];
  const createdMessages: Array<Record<string, unknown>> = [];
  const convStates = new Map<string, Record<string, unknown>>();

  const configs = options.configs || {
    org_custom_test: {
      organizationId: "org_custom_test",
      enabled: true,
      monthlyTokenLimit: 100_000,
      monthlyRequestLimit: 100,
      chatbotEnabled: true,
      assistantName: "Support Helper",
      personality: "Helpful and polite",
      language: "English",
      tone: "friendly",
      businessDescription: "Wafilow Demo Store",
      policies: "14-day return policy",
      productsServices: "Business Messaging SaaS",
      fallbackResponse: "Our team will reply shortly.",
      handoffEnabled: true,
      handoffKeywords: "human,agent",
      handoffMessage: "Connecting you to an agent.",
      answerMode: "all_messages",
      operatingHours: "Mon-Fri 09:00-18:00",
      timezone: "UTC",
      allowedBehavior: "Use only tenant KB.",
      templateOutsideWindow: "",
    },
  };

  const matchUsageWhere = (r: Record<string, unknown>, where: Record<string, unknown> = {}) => {
    if (where.organizationId && r.organizationId !== where.organizationId) return false;
    if (where.status && r.status !== where.status) return false;
    const createdAtFilter = where.createdAt as { gte?: Date } | undefined;
    if (createdAtFilter?.gte) {
      const rowTime = r.createdAt ? new Date(r.createdAt as string | Date).getTime() : 0;
      if (rowTime < createdAtFilter.gte.getTime()) return false;
    }
    return true;
  };

  const db = {
    settings,
    usageRows,
    createdMessages,
    platformSetting: {
      findUnique: async ({ where }: { where: { key: string } }) => {
        if (!settings.has(where.key)) return null;
        return { key: where.key, value: settings.get(where.key)! };
      },
      upsert: async ({
        where,
        create,
        update,
      }: {
        where: { key: string };
        create: { key: string; value: string };
        update: { value: string };
      }) => {
        const val = settings.has(where.key) ? update.value : create.value;
        settings.set(where.key, val);
        return { key: where.key, value: val };
      },
      deleteMany: async ({ where }: { where: { key: string } }) => {
        const existed = settings.delete(where.key);
        return { count: existed ? 1 : 0 };
      },
    },
    aIConfiguration: {
      findUnique: async ({ where }: { where: { organizationId: string } }) =>
        configs[where.organizationId] || null,
    },
    aIUsage: {
      create: async ({ data }: { data: Record<string, unknown> }) => {
        const row = { id: `usage_${usageRows.length + 1}`, createdAt: new Date(), ...data };
        usageRows.push(row);
        return { id: row.id };
      },
      count: async ({ where }: { where?: Record<string, unknown> } = {}) =>
        usageRows.filter((r) => matchUsageWhere(r, where)).length,
      findMany: async ({ where }: { where?: Record<string, unknown> } = {}) =>
        usageRows.filter((r) => matchUsageWhere(r, where)),
    },
    aIKnowledgeEntry: {
      findMany: async () => [],
    },
    aIKnowledgeDocument: {
      findMany: async () => [],
    },
    aIConversationState: {
      findUnique: async ({
        where,
      }: {
        where: {
          organizationId_contactId_environment: {
            organizationId: string;
            contactId: string;
            environment: string;
          };
        };
      }) => {
        const w = where.organizationId_contactId_environment;
        return convStates.get(`${w.organizationId}:${w.contactId}:${w.environment}`) || null;
      },
      upsert: async ({
        where,
        create,
        update,
      }: {
        where: {
          organizationId_contactId_environment: {
            organizationId: string;
            contactId: string;
            environment: string;
          };
        };
        create: Record<string, unknown>;
        update: Record<string, unknown>;
      }) => {
        const w = where.organizationId_contactId_environment;
        const k = `${w.organizationId}:${w.contactId}:${w.environment}`;
        const existing = convStates.get(k);
        const next = existing ? { ...existing, ...update } : { id: `st_${k}`, ...create };
        convStates.set(k, next);
        return { id: next.id };
      },
    },
    contact: {
      findFirst: async () => ({
        id: "c_1",
        name: "Maya",
        phone: "15551234567",
        tags: [],
      }),
      update: async () => ({ id: "c_1" }),
    },
    conversation: {
      findFirst: async () => null,
      update: async () => ({ id: "conv_1" }),
    },
    message: {
      findFirst: async () => null,
      findMany: async () => [],
      create: async ({ data }: { data: Record<string, unknown> }) => {
        const row = { id: `msg_${createdMessages.length + 1}`, ...data };
        createdMessages.push(row);
        return { id: row.id };
      },
    },
  };

  return db;
}

function createOkCustomFetch(options: {
  replyText?: string;
  capture?: { url: string; headers: Record<string, string>; body: Record<string, unknown> };
  promptTokens?: number;
  completionTokens?: number;
} = {}): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    const headers = (init?.headers || {}) as Record<string, string>;
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    if (options.capture) {
      options.capture.url = url;
      options.capture.headers = headers;
      options.capture.body = body;
    }
    const promptTokens = options.promptTokens ?? 18;
    const completionTokens = options.completionTokens ?? 12;
    return new Response(
      JSON.stringify({
        id: "cmpl_test_1",
        choices: [
          {
            index: 0,
            message: {
              role: "assistant",
              content: options.replyText ?? "OK from custom endpoint",
            },
          },
        ],
        usage: {
          prompt_tokens: promptTokens,
          completion_tokens: completionTokens,
          total_tokens: promptTokens + completionTokens,
        },
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  }) as typeof fetch;
}

test("Custom AI Endpoint URL normalization avoids duplicating /v1 or /chat/completions and is idempotent", () => {
  const cases = [
    ["https://api.example.com", "https://api.example.com/v1", "https://api.example.com/v1/chat/completions"],
    ["https://api.example.com/", "https://api.example.com/v1", "https://api.example.com/v1/chat/completions"],
    ["https://api.example.com/v1", "https://api.example.com/v1", "https://api.example.com/v1/chat/completions"],
    ["https://api.example.com/v1/", "https://api.example.com/v1", "https://api.example.com/v1/chat/completions"],
    [
      "https://api.example.com/v1/chat/completions",
      "https://api.example.com/v1",
      "https://api.example.com/v1/chat/completions",
    ],
    [
      "https://api.example.com/v1/v1/chat/completions/chat/completions",
      "https://api.example.com/v1",
      "https://api.example.com/v1/chat/completions",
    ],
    [
      "https://gateway.example.com/openai/v1/",
      "https://gateway.example.com/openai/v1",
      "https://gateway.example.com/openai/v1/chat/completions",
    ],
    [
      "https://gateway.example.com/openai",
      "https://gateway.example.com/openai/v1",
      "https://gateway.example.com/openai/v1/chat/completions",
    ],
    [
      "https://api.example.com/chat/completions",
      "https://api.example.com/chat/completions",
      "https://api.example.com/chat/completions",
    ],
  ];

  for (const [input, expectedBase, expectedCompletions] of cases) {
    const res = normalizeAndValidateCustomBaseUrl(input);
    assert.equal(res.valid, true, `Expected valid for ${input}: ${res.error}`);
    assert.equal(res.baseUrl, expectedBase);
    assert.equal(res.chatCompletionsUrl, expectedCompletions);

    // Idempotency: re-normalizing normalized baseUrl preserves the exact chatCompletionsUrl
    const recheck = normalizeAndValidateCustomBaseUrl(res.baseUrl);
    assert.equal(recheck.valid, true);
    assert.equal(recheck.chatCompletionsUrl, expectedCompletions);
  }
});

test("Custom AI Endpoint validation strictly blocks HTTP, credentials, query/hash, SSRF IPs, metadata hosts, and DNS rebinding", async () => {
  const rejectedUrls = [
    "",
    "http://api.example.com/v1",
    "ftp://api.example.com/v1",
    "https://user:pass@api.example.com/v1",
    "https://api.example.com/v1?token=abc",
    "https://api.example.com/v1#frag",
    "https://localhost/v1",
    "https://localhost:8443/v1",
    "https://127.0.0.1/v1",
    "https://10.0.0.5/v1",
    "https://172.16.10.2/v1",
    "https://192.168.1.50/v1",
    "https://169.254.169.254/latest/meta-data",
    "https://[::1]/v1",
    "https://[::ffff:127.0.0.1]/v1",
    "https://[fd00:ec2::254]/v1",
    "https://metadata.google.internal/v1",
    "https://service.internal/v1",
    "https://printer.local/v1",
    "https://singlelabel/v1",
  ];

  for (const url of rejectedUrls) {
    const res = normalizeAndValidateCustomBaseUrl(url);
    assert.equal(res.valid, false, `Expected rejection for ${url}`);
  }

  assert.equal(isBlockedNetworkAddress("100.64.0.1"), true);
  assert.equal(isBlockedNetworkAddress("fe80::1"), true);
  assert.equal(isBlockedNetworkAddress("8.8.8.8"), false);

  await assert.rejects(
    () =>
      assertPublicHostnameResolution("rebind.example.com", async () => [
        { address: "10.0.0.42", family: 4 },
      ]),
    /restricted network address/i
  );

  await assertPublicHostnameResolution("api.example.com", async () => [
    { address: "93.184.216.34", family: 4 },
  ]);
});

test("Custom Model ID validation accepts valid OpenAI-compatible IDs and rejects invalid values", () => {
  assert.equal(validateCustomModelId("meta-llama/Llama-3.3-70B-Instruct").valid, true);
  assert.equal(validateCustomModelId("deepseek-ai/DeepSeek-V3:free").valid, true);
  assert.equal(validateCustomModelId("").valid, false);
  assert.equal(validateCustomModelId("../secret").valid, false);
  assert.equal(validateCustomModelId("model with spaces").valid, false);
  assert.equal(validateCustomModelId("bad\nmodel").valid, false);
});

test("Custom OpenAI-compatible adapter sends Bearer auth, optional Org header, blocks redirects, and handles provider errors", async () => {
  const captured = { url: "", headers: {} as Record<string, string>, body: {} as Record<string, unknown> };
  const okFetch = createOkCustomFetch({
    replyText: "Hello from FreeAPI LM",
    capture: captured,
    promptTokens: 25,
    completionTokens: 15,
  });

  const out = await defaultCustomOpenAICompatibleAdapter({
    provider: "custom",
    model: "vendor/custom-model-v1",
    apiKey: "custom_secret_key_123456",
    baseUrl: "https://provider.example.com/v1/chat/completions",
    organizationIdentifier: "org_proj_42",
    systemPrompt: "Be helpful",
    userPrompt: "Hi there",
    history: [{ role: "user", content: "Prev" }],
    jsonMode: true,
    maxOutputTokens: 256,
    timeoutMs: 5000,
    fetchFn: okFetch,
    dnsLookup: async () => [{ address: "93.184.216.34", family: 4 }],
  });

  assert.equal(out.text, "Hello from FreeAPI LM");
  assert.equal(out.promptTokens, 25);
  assert.equal(out.completionTokens, 15);
  assert.equal(out.totalTokens, 40);
  assert.equal(captured.url, "https://provider.example.com/v1/chat/completions");
  assert.equal(captured.headers.Authorization, "Bearer custom_secret_key_123456");
  assert.equal(captured.headers["OpenAI-Organization"], "org_proj_42");
  assert.equal(captured.body.model, "vendor/custom-model-v1");
  assert.equal(captured.body.stream, false);
  assert.deepEqual(captured.body.response_format, { type: "json_object" });

  // Redirect must be blocked (SSRF guard)
  await assert.rejects(
    () =>
      defaultCustomOpenAICompatibleAdapter({
        provider: "custom",
        model: "vendor/custom-model-v1",
        apiKey: "custom_secret_key_123456",
        baseUrl: "https://provider.example.com/v1",
        systemPrompt: "Sys",
        userPrompt: "Ping",
        history: [],
        jsonMode: false,
        maxOutputTokens: 64,
        timeoutMs: 5000,
        fetchFn: (async () =>
          new Response(null, {
            status: 302,
            headers: { Location: "http://169.254.169.254/latest" },
          })) as typeof fetch,
      }),
    (err: unknown) => err instanceof AIProviderError && err.code === "invalid_configuration"
  );

  // 401 rejected key
  await assert.rejects(
    () =>
      defaultCustomOpenAICompatibleAdapter({
        provider: "custom",
        model: "vendor/custom-model-v1",
        apiKey: "custom_bad_key_123456",
        baseUrl: "https://provider.example.com/v1",
        systemPrompt: "Sys",
        userPrompt: "Ping",
        history: [],
        jsonMode: false,
        maxOutputTokens: 64,
        timeoutMs: 5000,
        fetchFn: (async () => new Response("Unauthorized", { status: 401 })) as typeof fetch,
      }),
    (err: unknown) => err instanceof AIProviderError && err.code === "invalid_api_key"
  );

  // 429 rate limited (retryable)
  await assert.rejects(
    () =>
      defaultCustomOpenAICompatibleAdapter({
        provider: "custom",
        model: "vendor/custom-model-v1",
        apiKey: "custom_secret_key_123456",
        baseUrl: "https://provider.example.com/v1",
        systemPrompt: "Sys",
        userPrompt: "Ping",
        history: [],
        jsonMode: false,
        maxOutputTokens: 64,
        timeoutMs: 5000,
        fetchFn: (async () => new Response("Rate limit", { status: 429 })) as typeof fetch,
      }),
    (err: unknown) => err instanceof AIProviderError && err.code === "rate_limited" && err.retryable
  );

  // Invalid JSON
  await assert.rejects(
    () =>
      defaultCustomOpenAICompatibleAdapter({
        provider: "custom",
        model: "vendor/custom-model-v1",
        apiKey: "custom_secret_key_123456",
        baseUrl: "https://provider.example.com/v1",
        systemPrompt: "Sys",
        userPrompt: "Ping",
        history: [],
        jsonMode: false,
        maxOutputTokens: 64,
        timeoutMs: 5000,
        fetchFn: (async () => new Response("<html>bad</html>", { status: 200 })) as typeof fetch,
      }),
    (err: unknown) => err instanceof AIProviderError && err.code === "provider_error"
  );
});

test("Failed custom configuration is NEVER saved as enabled or active; valid test encrypts key and activates cleanly", async () => {
  const db = createCustomTestDb({ globalEnabled: true });

  // 1. Failing upstream probe must prevent saving/activating
  const failedSave = await saveCustomAIProviderConfig(
    {
      displayName: "FreeAPI LM",
      baseUrl: "https://freeapi.example.com/v1",
      modelId: "open/model-alpha",
      apiKey: "freeapi_secret_1234567890",
      organizationId: "org_x",
      enabled: true,
      setAsActive: true,
    },
    "superadmin@wafilow.in",
    {
      db,
      env: TEST_ENC_ENV,
      fetchFn: (async () => new Response("Invalid key", { status: 401 })) as typeof fetch,
      dnsLookup: async () => [{ address: "93.184.216.34", family: 4 }],
    }
  );

  assert.equal(failedSave.success, false);
  assert.equal(failedSave.errorCategory, "invalid_api_key");
  assert.equal(db.settings.has(AI_CENTRAL_CREDENTIAL_CUSTOM_KEY), false);
  assert.equal(db.settings.get("ai_central_provider"), undefined);
  assert.equal(db.settings.get("ai_central_custom_enabled"), undefined);

  // 2. Successful probe saves encrypted credential (AES-256-GCM) and activates
  const saved = await saveCustomAIProviderConfig(
    {
      displayName: "FreeAPI LM",
      baseUrl: "https://freeapi.example.com/v1/",
      modelId: "open/model-alpha",
      apiKey: "freeapi_secret_1234567890",
      organizationId: "org_x",
      enabled: true,
      setAsActive: true,
    },
    "superadmin@wafilow.in",
    {
      db,
      env: TEST_ENC_ENV,
      fetchFn: createOkCustomFetch({ replyText: "OK" }),
      dnsLookup: async () => [{ address: "93.184.216.34", family: 4 }],
    }
  );

  assert.equal(saved.success, true);
  const cipher = db.settings.get(AI_CENTRAL_CREDENTIAL_CUSTOM_KEY) || "";
  assert.equal(cipher.startsWith("ai-enc:v1:"), true);
  assert.equal(cipher.includes("freeapi_secret_1234567890"), false);

  const adminStatus = await getCentralAIAdminStatus(db, TEST_ENC_ENV);
  assert.equal(adminStatus.provider, "custom");
  assert.equal(adminStatus.model, "open/model-alpha");
  assert.equal(adminStatus.customProvider.enabled, true);
  assert.equal(adminStatus.customProvider.baseUrl, "https://freeapi.example.com/v1");
  assert.equal(adminStatus.credentials.custom.configured, true);
  assert.equal(adminStatus.credentials.custom.source, "encrypted_db");
  assert.equal(adminStatus.credentials.custom.maskedIndicator, "••••••••7890");
  assert.equal(JSON.stringify(adminStatus).includes("freeapi_secret_1234567890"), false);
  assert.equal(JSON.stringify(adminStatus).includes("ai-enc:v1:"), false);

  // 3. Disabling custom provider immediately fails closed without fallback to Gemini
  const disabled = await toggleCustomAIProvider(false, "superadmin@wafilow.in", {
    db,
    env: TEST_ENC_ENV,
  });
  assert.equal(disabled.success, true);
  assert.equal(await isCentralAIServiceAvailable(db, TEST_ENC_ENV), false);

  clearAIRuntimeGuards();
  const completionWhenDisabled = await generateAICompletion(
    {
      organizationId: "org_custom_test",
      feature: "chatbot",
      systemPrompt: "Help",
      userPrompt: "Hi",
    },
    { db, env: TEST_ENC_ENV }
  );
  assert.equal(completionWhenDisabled.success, false);
  assert.equal(completionWhenDisabled.errorCode, "ai_disabled");
});

test("Custom provider completion tracks unpriced usage without inventing cost, enforces global request limit, and never fails over silently", async () => {
  clearAIRuntimeGuards();
  const db = createCustomTestDb({ globalEnabled: true });

  await saveCustomAIProviderConfig(
    {
      displayName: "FreeAPI LM",
      baseUrl: "https://freeapi.example.com",
      modelId: "custom/llama-70b",
      apiKey: "freeapi_key_abc123456",
      enabled: true,
      setAsActive: true,
    },
    "superadmin@wafilow.in",
    {
      db,
      env: TEST_ENC_ENV,
      fetchFn: createOkCustomFetch({ replyText: "OK" }),
      dnsLookup: async () => [{ address: "93.184.216.34", family: 4 }],
    }
  );

  // Also set Gemini credential to prove NO silent failover happens if custom fails
  const envWithBoth = {
    ...TEST_ENC_ENV,
    GEMINI_API_KEY: "gemini_backup_key_123456",
  };
  let geminiCalled = false;

  const failNoFallback = await generateAICompletion(
    {
      organizationId: "org_custom_test",
      feature: "inbox_assistant",
      systemPrompt: "Draft reply",
      userPrompt: "Customer asked about pricing",
    },
    {
      db,
      env: envWithBoth,
      maxRetries: 0,
      adapters: {
        gemini: async () => {
          geminiCalled = true;
          return { text: "Should never run", promptTokens: 1, completionTokens: 1, totalTokens: 2 };
        },
      },
      fetchFn: (async () => new Response("Server down", { status: 500 })) as typeof fetch,
      dnsLookup: async () => [{ address: "93.184.216.34", family: 4 }],
    }
  );

  assert.equal(failNoFallback.success, false);
  assert.equal(geminiCalled, false);
  assert.equal(failNoFallback.errorCode, "provider_error");

  // Successful custom request marks costAvailable: false and estimatedCostUsd: 0
  const ok = await generateAICompletion(
    {
      organizationId: "org_custom_test",
      feature: "inbox_assistant",
      systemPrompt: "Draft reply",
      userPrompt: "Customer asked about hours",
    },
    {
      db,
      env: envWithBoth,
      fetchFn: createOkCustomFetch({
        replyText: "We are open 9am-6pm UTC.",
        promptTokens: 40,
        completionTokens: 20,
      }),
      dnsLookup: async () => [{ address: "93.184.216.34", family: 4 }],
    }
  );

  assert.equal(ok.success, true);
  assert.equal(ok.text, "We are open 9am-6pm UTC.");
  assert.equal(ok.costAvailable, false);
  assert.equal(ok.estimatedCostUsd, 0);
  assert.equal(ok.totalTokens, 60);
  assert.equal(db.usageRows[db.usageRows.length - 1].provider, "custom");
  assert.equal(db.usageRows[db.usageRows.length - 1].estimatedCostUsd, 0);

  // Enforce global monthly request limit even when custom pricing is unavailable ($0)
  await updateCentralAIConfig(
    {
      provider: "custom",
      model: "custom/llama-70b",
      globalMonthlyRequestLimit: 1,
    },
    "superadmin@wafilow.in",
    db
  );

  const blockedByGlobalReqCap = await generateAICompletion(
    {
      organizationId: "org_custom_test",
      feature: "inbox_assistant",
      systemPrompt: "Draft",
      userPrompt: "Second request",
    },
    {
      db,
      env: envWithBoth,
      fetchFn: createOkCustomFetch(),
    }
  );
  assert.equal(blockedByGlobalReqCap.success, false);
  assert.equal(blockedByGlobalReqCap.errorCode, "global_limit_exceeded");
});

test("Chatbot, Inbox Assistant, and Automation AI work seamlessly through central custom provider without customer exposure", async () => {
  clearAIRuntimeGuards();
  clearChatbotIdempotencyCache();
  const db = createCustomTestDb({ globalEnabled: true });

  await saveCustomAIProviderConfig(
    {
      displayName: "FreeAPI LM",
      baseUrl: "https://freeapi.example.com/v1",
      modelId: "custom/support-model",
      apiKey: "freeapi_secret_xyz123456",
      enabled: true,
      setAsActive: true,
    },
    "superadmin@wafilow.in",
    {
      db,
      env: TEST_ENC_ENV,
      fetchFn: createOkCustomFetch({ replyText: "OK" }),
      dnsLookup: async () => [{ address: "93.184.216.34", family: 4 }],
    }
  );

  // 1. Chatbot
  const chatRes = await handleInboundChatbotMessage(
    {
      organizationId: "org_custom_test",
      contactId: "c_1",
      contactPhone: "15551234567",
      environment: "production",
      inboundWamId: "wamid.custom_1",
      messageContent: "What is your return policy?",
      lastInboundTimestamp: new Date(),
    },
    {
      db,
      env: TEST_ENC_ENV,
      sendMessage: async () => ({ success: true, messageId: "wamid.out_1" }),
      fetchFn: createOkCustomFetch({
        replyText: JSON.stringify({
          reply: "We offer a 14-day return policy.",
          handoffRequested: false,
        }),
      }),
      dnsLookup: async () => [{ address: "93.184.216.34", family: 4 }],
    }
  );
  assert.equal(chatRes.handled, true);
  assert.equal(chatRes.replyText, "We offer a 14-day return policy.");

  // 2. Inbox assistant
  const inboxRes = await runInboxMessageAssistant(
    {
      organizationId: "org_custom_test",
      userId: "u_1",
      contactId: "c_1",
      action: "generate_reply",
      draftText: "",
    },
    {
      db,
      env: TEST_ENC_ENV,
      fetchFn: createOkCustomFetch({ replyText: "Yes, we ship internationally." }),
      dnsLookup: async () => [{ address: "93.184.216.34", family: 4 }],
    }
  );
  assert.equal(inboxRes.success, true);
  assert.equal(inboxRes.suggestion, "Yes, we ship internationally.");

  // 3. Automation generator (JSON mode)
  const workflowJson = JSON.stringify({
    name: "Welcome Flow",
    description: "Greets new messages",
    triggerType: "incoming_message",
    triggerConfig: {},
    conditions: { combinator: "all", rules: [] },
    thenActions: [{ type: "send_whatsapp_text", message: "Welcome!" }],
    elseActions: [],
  });
  const autoRes = await generateAutomationWorkflowFromPrompt(
    {
      organizationId: "org_custom_test",
      userId: "u_1",
      prompt: "Send a welcome message when a new message arrives",
    },
    {
      db,
      env: TEST_ENC_ENV,
      fetchFn: createOkCustomFetch({ replyText: workflowJson }),
      dnsLookup: async () => [{ address: "93.184.216.34", family: 4 }],
    }
  );
  assert.equal(autoRes.success, true);
  assert.equal(autoRes.name, "Welcome Flow");
  assert.equal(autoRes.triggerType, "incoming_message");
  assert.equal(autoRes.actions[0]?.type, "send_whatsapp_text");

  // 4. Customer config & schema isolation
  const customerSafe = toCustomerSafeAIConfig(getDefaultAIConfig("org_custom_test"));
  assert.equal("baseUrl" in customerSafe, false);
  assert.equal("provider" in customerSafe, false);
  assert.equal("model" in customerSafe, false);

  for (const forbidden of [
    { baseUrl: "https://evil.example.com" },
    { endpoint: "https://evil.example.com" },
    { provider: "custom" },
    { model: "custom/llama" },
    { apiKey: "sk-stolen" },
    { organizationIdentifier: "org_123" },
  ]) {
    assert.equal(parseCustomerAIConfigUpdatePayload(forbidden).success, false);
  }
});

test("Super Admin AI endpoints reject unauthenticated callers and never leak credentials on draft probe", async () => {
  const getRes = await adminAiGet();
  assert.equal(getRes.status, 401);

  const patchRes = await adminAiPatch(
    new NextRequest("http://localhost:3000/api/admin/ai", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "save_custom_provider",
        displayName: "FreeAPI LM",
        baseUrl: "https://freeapi.example.com/v1",
        modelId: "open/model",
        enabled: true,
      }),
    })
  );
  assert.equal(patchRes.status, 401);

  const postRes = await adminAiPost(
    new NextRequest("http://localhost:3000/api/admin/ai", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        provider: "custom",
        baseUrl: "https://freeapi.example.com/v1",
        modelId: "open/model",
      }),
    })
  );
  assert.equal(postRes.status, 401);

  // Direct draft probe test never leaks apiKey in response
  const db = createCustomTestDb({ globalEnabled: true });
  const secretProbeKey = "draft_secret_key_never_leak_999";
  const probe = await testCentralAIConnection(
    {
      db,
      env: TEST_ENC_ENV,
      fetchFn: (async () => new Response("Rejected", { status: 401 })) as typeof fetch,
      dnsLookup: async () => [{ address: "93.184.216.34", family: 4 }],
    },
    {
      provider: "custom",
      baseUrl: "https://freeapi.example.com/v1",
      modelId: "open/model",
      apiKey: secretProbeKey,
    }
  );
  assert.equal(probe.success, false);
  assert.equal(probe.errorCategory, "invalid_api_key");
  assert.equal(JSON.stringify(probe).includes(secretProbeKey), false);
  assert.equal(db.settings.has(AI_CENTRAL_CREDENTIAL_CUSTOM_KEY), false);

  // Confirm customer AI page still does not reference custom endpoints or providers
  const customerAiPage = fs.readFileSync(path.join(process.cwd(), "app/ai/page.tsx"), "utf8");
  assert.equal(customerAiPage.includes("FreeAPI"), false);
  assert.equal(customerAiPage.includes("baseUrl"), false);
});
