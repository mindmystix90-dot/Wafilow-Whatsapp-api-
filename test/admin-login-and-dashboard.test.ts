/* eslint-disable @typescript-eslint/no-explicit-any */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import bcrypt from "bcryptjs";
import {
  normalizeDashboardMetrics,
  normalizeSchemaHealthStatus,
  sanitizeAdminLoginCallbackUrl,
} from "../lib/admin-dashboard-helpers";
import { formatCurrency, majorToMinorUnits, minorToMajorUnits } from "../lib/currency-format";
import { createAuthCallbacks, createAuthorize } from "../lib/auth";
import { AuthError, createAuthGuards } from "../lib/admin-auth";
import { getSuperAdminDashboardMetrics } from "../lib/admin-store";
import { executeSecureLogout } from "../lib/client-logout";

const ROOT = process.cwd();

test("Super Admin Login, Dashboard Resilience, and Role Isolation Suite", async (t) => {
  await t.test("1. Regression: legacy /api/admin/schema-status payload without healthy/missingTables never crashes", () => {
    // Exact payload shape returned by /api/admin/schema-status before this fix
    const legacyHealthyPayload = {
      success: true,
      ready: true,
      missingCount: 0,
      checks: [
        { table: "User", migration: "20261020", tableExists: true, missingColumns: [], ready: true },
        { table: "Organization", migration: "20261020", tableExists: true, missingColumns: [], ready: true },
      ],
    };

    const normalized = normalizeSchemaHealthStatus(legacyHealthyPayload);
    assert.ok(normalized, "Normalized schema status should not be null");
    assert.equal(normalized.healthy, true);
    assert.deepEqual(normalized.missingTables, []);
    assert.deepEqual(normalized.missingColumns, []);

    // Unhealthy legacy payload derives missingTables & missingColumns safely
    const legacyUnhealthyPayload = {
      success: true,
      ready: false,
      missingCount: 2,
      checks: [
        { table: "User", migration: "20261020", tableExists: true, missingColumns: ["status"], ready: false },
        { table: "MediaAsset", migration: "20261205", tableExists: false, missingColumns: ["id"], ready: false },
      ],
    };

    const unhealthy = normalizeSchemaHealthStatus(legacyUnhealthyPayload);
    assert.ok(unhealthy);
    assert.equal(unhealthy.healthy, false);
    assert.deepEqual(unhealthy.missingTables, ["MediaAsset"]);
    assert.deepEqual(unhealthy.missingColumns, [{ table: "User", column: "status" }]);

    // Error / malformed payloads safely return null
    assert.equal(normalizeSchemaHealthStatus(null), null);
    assert.equal(normalizeSchemaHealthStatus({ success: false, error: "Forbidden" }), null);
  });

  await t.test("2. Dashboard metrics normalizer handles empty, partial, and complete payloads safely", () => {
    const partial = normalizeDashboardMetrics({ success: true });
    assert.ok(partial);
    assert.equal(partial.organizations.total, 0);
    assert.equal(partial.users.total, 0);
    assert.equal(partial.messaging.totalAllTime, 0);
    assert.equal(partial.whatsapp.connected, 0);
    assert.equal(partial.trials.active, 0);
    assert.equal(partial.subscriptions.currency, "INR");
    assert.equal(partial.subscriptions.estimatedMRRPaise, 0);
    assert.equal(partial.subscriptions.hasLegacyForeignCurrency, false);
    assert.equal(formatCurrency(partial.subscriptions.estimatedMRRPaise, partial.subscriptions.currency), "₹0");

    assert.equal(normalizeDashboardMetrics({ success: false }), null);
    assert.equal(normalizeDashboardMetrics(undefined), null);
  });

  await t.test("3. Admin login callbackUrl sanitizer restricts redirects strictly to /admin/*", () => {
    assert.equal(sanitizeAdminLoginCallbackUrl(null), "/admin/dashboard");
    assert.equal(sanitizeAdminLoginCallbackUrl("/admin"), "/admin/dashboard");
    assert.equal(sanitizeAdminLoginCallbackUrl("/admin/login"), "/admin/dashboard");
    assert.equal(sanitizeAdminLoginCallbackUrl("/admin/organizations"), "/admin/organizations");
    assert.equal(
      sanitizeAdminLoginCallbackUrl("https://www.wafilow.in/admin/users?page=2"),
      "/admin/users?page=2"
    );
    assert.equal(sanitizeAdminLoginCallbackUrl("/dashboard"), "/admin/dashboard");
    assert.equal(sanitizeAdminLoginCallbackUrl("//evil.example/admin"), "/admin/dashboard");
    assert.equal(sanitizeAdminLoginCallbackUrl("https://evil.example/login"), "/admin/dashboard");
    assert.equal(sanitizeAdminLoginCallbackUrl("javascript:alert(1)"), "/admin/dashboard");
  });

  await t.test("4. End-to-end Super Admin sign-in, session refresh, empty-DB metrics, and logout", async () => {
    const passwordHash = await bcrypt.hash("OwnerSecret#2026!", 10);
    const superAdminRow = {
      id: "usr_super_admin_1",
      name: "Platform Owner",
      email: "owner@wafilow.in",
      image: null,
      password: passwordHash,
      role: "super_admin",
      status: "active",
      sessionVersion: 2,
      organizationId: null,
      organization: null,
    };

    const mockDb = {
      user: {
        findUnique: async ({ where }: any) => {
          if (where.email === superAdminRow.email || where.id === superAdminRow.id) {
            return { ...superAdminRow };
          }
          return null;
        },
        findMany: async () => [superAdminRow],
      },
      organization: {
        findMany: async () => [],
      },
      message: {
        groupBy: async () => [],
        count: async () => 0,
      },
      tenantBilling: {
        findMany: async () => [],
      },
      whatsAppConnection: {
        findMany: async () => [],
      },
      platformSetting: {
        findUnique: async () => null,
      },
    };

    // 1. Authenticate at /admin/login
    const authorize = createAuthorize(mockDb);
    const authenticated = await authorize({
      email: "owner@wafilow.in",
      password: "OwnerSecret#2026!",
      isAdminPortal: "true",
    });

    assert.ok(authenticated, "Existing Super Admin must authenticate");
    assert.equal(authenticated.role, "super_admin");
    assert.equal(authenticated.sessionVersion, 2);

    // 2. JWT & Session callbacks preserve valid session across page refreshes
    const callbacks = createAuthCallbacks(mockDb);
    const initialToken = await callbacks.jwt({
      token: {},
      user: authenticated as any,
      trigger: "signIn",
    });
    const refreshedToken = await callbacks.jwt({
      token: initialToken,
      trigger: undefined,
    });
    const session = await callbacks.session({
      session: { expires: "2099-01-01T00:00:00.000Z" } as any,
      token: refreshedToken,
    });

    assert.equal(session.user?.id, "usr_super_admin_1");
    assert.equal(session.user?.role, "super_admin");

    // 3. Server-side requireSuperAdmin guard succeeds
    const guards = createAuthGuards({
      getSession: async () => session,
      db: mockDb,
    });
    const verifiedAdmin = await guards.requireSuperAdmin();
    assert.equal(verifiedAdmin.adminId, "usr_super_admin_1");

    // 4. Dashboard metrics load cleanly even with 0 organizations, 0 messages, 0 billing rows
    const metrics = await getSuperAdminDashboardMetrics(mockDb, { bypassCache: true });
    const normalizedMetrics = normalizeDashboardMetrics(metrics);
    assert.ok(normalizedMetrics);
    assert.equal(normalizedMetrics.organizations.total, 0);
    assert.equal(normalizedMetrics.users.superAdmins, 1);

    // 5. Logout invalidates session via NextAuth signOut and redirects to /admin/login
    let signedOut = false;
    let navigatedTo = "";
    await executeSecureLogout("/admin/login", {
      signOutFn: (async () => {
        signedOut = true;
        return { url: "/admin/login" };
      }) as any,
      navigateFn: (url) => {
        navigatedTo = url;
      },
    });
    assert.equal(signedOut, true);
    assert.equal(navigatedTo, "/admin/login");

    // 6. After logout (null session), requireSuperAdmin denies access with 401
    const loggedOutGuards = createAuthGuards({
      getSession: async () => null,
      db: mockDb,
    });
    await assert.rejects(
      async () => loggedOutGuards.requireSuperAdmin(),
      (err: AuthError) => err.statusCode === 401
    );
  });

  await t.test("5. Customer account cannot log into /admin/login or call Super Admin APIs, while customer login still works", async () => {
    const customerHash = await bcrypt.hash("CustomerPass#2026", 10);
    const customerRow = {
      id: "usr_customer_42",
      name: "Regular Customer",
      email: "customer@acme.in",
      image: null,
      password: customerHash,
      role: "user",
      status: "active",
      sessionVersion: 1,
      organizationId: "org_acme_1",
      organization: { id: "org_acme_1", status: "active" },
    };

    const mockDb = {
      user: {
        findUnique: async ({ where }: any) => {
          if (where.email === customerRow.email || where.id === customerRow.id) {
            return { ...customerRow };
          }
          return null;
        },
      },
      organization: {
        findUnique: async () => ({ id: "org_acme_1", status: "active" }),
      },
    };

    const authorize = createAuthorize(mockDb);

    // Blocked at /admin/login
    const adminAttempt = await authorize({
      email: "customer@acme.in",
      password: "CustomerPass#2026",
      isAdminPortal: "true",
    });
    assert.equal(adminAttempt, null, "Customer must be rejected on /admin/login");

    // Still succeeds at standard customer /login
    const customerLogin = await authorize({
      email: "customer@acme.in",
      password: "CustomerPass#2026",
    });
    assert.ok(customerLogin, "Customer must still authenticate on standard login");
    assert.equal(customerLogin.role, "user");

    // Rejected by requireSuperAdmin with 403
    const guards = createAuthGuards({
      getSession: async () => ({
        expires: "2099-01-01",
        user: { id: "usr_customer_42", role: "user", sessionVersion: 1 },
      }),
      db: mockDb,
    });
    await assert.rejects(
      async () => guards.requireSuperAdmin(),
      (err: AuthError) => err.statusCode === 403
    );

    // Customer active session guard still works for Inbox & customer APIs
    const activeCustomer = await guards.requireActiveUserSession();
    assert.equal(activeCustomer.organizationId, "org_acme_1");
  });

  await t.test("6. Client components never import server-only Prisma via lib/currency, and admin error boundary exists", () => {
    const clientFilesToCheck = [
      "app/admin/dashboard/page.tsx",
      "app/admin/subscriptions/page.tsx",
      "app/billing/page.tsx",
      "app/admin/login/page.tsx",
      "app/admin/system/page.tsx",
    ];

    for (const relPath of clientFilesToCheck) {
      const content = fs.readFileSync(path.join(ROOT, relPath), "utf8");
      assert.equal(
        /from\s+["']@\/lib\/(currency|prisma)["']/.test(content),
        false,
        `${relPath} must not import server-only @/lib/currency or @/lib/prisma`
      );
    }

    assert.equal(
      fs.existsSync(path.join(ROOT, "app/admin/error.tsx")),
      true,
      "app/admin/error.tsx route-level error boundary must exist"
    );

    const schemaStatusRoute = fs.readFileSync(
      path.join(ROOT, "app/api/admin/schema-status/route.ts"),
      "utf8"
    );
    assert.match(schemaStatusRoute, /healthy:\s*allReady/);
    assert.match(schemaStatusRoute, /missingTables/);
    assert.match(schemaStatusRoute, /missingColumns/);

    // Sanity check client-safe currency math
    assert.equal(majorToMinorUnits(499), 49900);
    assert.equal(minorToMajorUnits(49900), 499);
    assert.equal(formatCurrency(49900, "INR"), "₹499");
  });
});
