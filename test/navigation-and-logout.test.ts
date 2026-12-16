import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  CUSTOMER_NAV_ITEMS,
  CUSTOMER_NAV_SECTIONS,
  getAdminNavGroupsForRole,
  getCustomerNavItems,
  isNavItemActive,
  sanitizeLogoutRedirectUrl,
} from "../lib/navigation";
import { executeSecureLogout } from "../lib/client-logout";

const ROOT = process.cwd();

test("Wafilow Navigation, Responsive Drawer, and Logout Regression Suite", async (t) => {
  await t.test("1. Preserves all 15 required customer navigation destinations", () => {
    const items = getCustomerNavItems();
    const expected: Array<[string, string]> = [
      ["Dashboard", "/dashboard"],
      ["Live Inbox", "/inbox"],
      ["Contacts", "/contacts"],
      ["Reminders", "/reminders"],
      ["Templates", "/templates"],
      ["Broadcasts", "/campaigns"],
      ["Automations", "/automations"],
      ["AI Assistant", "/ai"],
      ["Media Library", "/media"],
      ["Integrations", "/integrations"],
      ["Analytics", "/analytics"],
      ["Team", "/team"],
      ["Plan & Billing", "/billing"],
      ["Settings", "/settings"],
      ["Profile", "/profile"],
    ];

    assert.equal(items.length, expected.length);
    for (const [label, href] of expected) {
      const match = items.find((item) => item.label === label && item.href === href);
      assert.ok(match, `Missing required navigation item: ${label} (${href})`);
    }

    // Every item must belong to a defined section
    const sectionIds = new Set(CUSTOMER_NAV_SECTIONS.map((s) => s.id));
    for (const item of CUSTOMER_NAV_ITEMS) {
      assert.ok(sectionIds.has(item.section), `Invalid section "${item.section}" on ${item.href}`);
    }
  });

  await t.test("2. Respects role permissions and never leaks Super Admin routes to customers", () => {
    const customerItems = getCustomerNavItems();
    assert.equal(
      customerItems.some((item) => item.href.startsWith("/admin")),
      false,
      "Customer navigation must never contain Super Admin routes"
    );

    assert.deepEqual(getAdminNavGroupsForRole(undefined), []);
    assert.deepEqual(getAdminNavGroupsForRole(null), []);
    assert.deepEqual(getAdminNavGroupsForRole("user"), []);
    assert.deepEqual(getAdminNavGroupsForRole("admin"), []);

    const superAdminGroups = getAdminNavGroupsForRole("super_admin");
    assert.ok(superAdminGroups.length > 0, "super_admin must receive admin navigation groups");
    assert.ok(
      superAdminGroups.every((g) => g.items.every((i) => i.href.startsWith("/admin/"))),
      "All Super Admin navigation links must be scoped under /admin/"
    );
  });

  await t.test("3. Active route matching highlights exact routes and sub-routes safely", () => {
    assert.equal(isNavItemActive("/profile", "/profile"), true);
    assert.equal(isNavItemActive("/profile/", "/profile"), true);
    assert.equal(isNavItemActive("/profile/security", "/profile"), true);
    assert.equal(isNavItemActive("/ai", "/ai"), true);
    assert.equal(isNavItemActive("/ai/logs", "/ai"), true);
    assert.equal(isNavItemActive("/air", "/ai"), false);
    assert.equal(isNavItemActive("/teams", "/team"), false);
    assert.equal(isNavItemActive("/dashboard", "/inbox"), false);
    assert.equal(isNavItemActive(null, "/dashboard"), false);
  });

  await t.test("4. Logout redirect URL sanitizer prevents open redirects", () => {
    assert.equal(sanitizeLogoutRedirectUrl("/login", "/login"), "/login");
    assert.equal(
      sanitizeLogoutRedirectUrl("https://www.wafilow.in/login?loggedOut=1", "/login", "https://www.wafilow.in"),
      "/login?loggedOut=1"
    );
    assert.equal(
      sanitizeLogoutRedirectUrl("https://evil.example/phish", "/login", "https://www.wafilow.in"),
      "/login"
    );
    assert.equal(
      sanitizeLogoutRedirectUrl("//evil.example/phish", "/login", "https://www.wafilow.in"),
      "/login"
    );
    assert.equal(sanitizeLogoutRedirectUrl(undefined, "/admin/login"), "/admin/login");
  });

  await t.test("5. executeSecureLogout calls NextAuth signOut and hard-navigates to login", async () => {
    const signOutCalls: Array<Record<string, unknown>> = [];
    const navigatedUrls: string[] = [];

    const mockSignOut = async (options?: Record<string, unknown>) => {
      signOutCalls.push(options ?? {});
      return { url: "https://www.wafilow.in/login" };
    };

    const target = await executeSecureLogout("/login", {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      signOutFn: mockSignOut as any,
      navigateFn: (url) => navigatedUrls.push(url),
      getOrigin: () => "https://www.wafilow.in",
    });

    assert.equal(signOutCalls.length, 1);
    assert.equal(signOutCalls[0].callbackUrl, "/login");
    assert.equal(signOutCalls[0].redirect, false);
    assert.equal(target, "/login");
    assert.deepEqual(navigatedUrls, ["/login"]);
  });

  await t.test("6. executeSecureLogout falls back cleanly to redirect signOut on error", async () => {
    const signOutCalls: Array<Record<string, unknown>> = [];
    let attempt = 0;

    const flakySignOut = async (options?: Record<string, unknown>) => {
      signOutCalls.push(options ?? {});
      attempt += 1;
      if (attempt === 1) {
        throw new Error("Network hiccup");
      }
      return undefined;
    };

    const target = await executeSecureLogout("/admin/login", {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      signOutFn: flakySignOut as any,
      navigateFn: () => {
        throw new Error("Should not call navigateFn when falling back to redirect: true");
      },
      getOrigin: () => "https://www.wafilow.in",
    });

    assert.equal(signOutCalls.length, 2);
    assert.equal(signOutCalls[0].redirect, false);
    assert.equal(signOutCalls[1].redirect, true);
    assert.equal(signOutCalls[1].callbackUrl, "/admin/login");
    assert.equal(target, "/admin/login");
  });

  await t.test("7. AppLayout enforces mobile drawer (<768px), 100dvh, scrollable desktop sidebar, and Logout", () => {
    const appLayoutSource = fs.readFileSync(path.join(ROOT, "components/AppLayout.tsx"), "utf8");

    // Mobile (<768px) header & drawer, Desktop (>=768px) sidebar
    assert.match(appLayoutSource, /md:hidden sticky top-0/, "Compact mobile top header must show below 768px");
    assert.match(appLayoutSource, /hidden md:flex/, "Desktop sidebar must show at >=768px and hide below 768px");
    assert.match(appLayoutSource, /overflow-x-clip/, "Root layout must prevent horizontal overflow");
    assert.match(appLayoutSource, /h-\[100dvh\]/, "Drawer and sidebar must use 100dvh");
    assert.match(appLayoutSource, /safe-area-top/, "Layout must handle top safe-area inset");
    assert.match(appLayoutSource, /safe-area-bottom/, "Layout must handle bottom safe-area inset");
    assert.match(appLayoutSource, /flex-1 min-h-0 overflow-y-auto overscroll-contain/, "Navigation lists must be independently scrollable");

    // Accessibility, body scroll lock, keyboard close, touch targets
    assert.match(appLayoutSource, /role="dialog"/, "Mobile drawer must use dialog semantics");
    assert.match(appLayoutSource, /aria-modal="true"/, "Mobile drawer must declare aria-modal");
    assert.match(appLayoutSource, /aria-label="Open navigation menu"/, "Hamburger button must have accessible label");
    assert.match(appLayoutSource, /aria-label="Close navigation menu"/, "Close button must have accessible label");
    assert.match(appLayoutSource, /document\.body\.style\.overflow = "hidden"/, "Must lock background page scrolling when drawer is open");
    assert.match(appLayoutSource, /event\.key === "Escape"/, "Must close drawer on Escape key");
    assert.match(appLayoutSource, /min-h-\[44px\]/, "Navigation controls must meet 44px touch target minimum");

    // Logout in mobile drawer, desktop sidebar, and account dropdown with duplicate-click guard
    assert.match(appLayoutSource, /executeSecureLogout\("\/login"\)/, "Must invoke real NextAuth logout helper");
    assert.match(appLayoutSource, /data-testid=\{variant === "mobile" \? "mobile-logout-button" : "desktop-logout-button"\}/);
    assert.match(appLayoutSource, /role="menu"/, "Account dropdown must be accessible");
    assert.match(appLayoutSource, /disabled=\{isLoggingOut\}/, "Logout button must disable while signing out");
    assert.match(appLayoutSource, /Logging out\.\.\./, "Logout button must show loading state");
  });

  await t.test("8. Root layout enables viewport-fit=cover and Profile page provides mobile-safe Logout", () => {
    const rootLayoutSource = fs.readFileSync(path.join(ROOT, "app/layout.tsx"), "utf8");
    const profileSource = fs.readFileSync(path.join(ROOT, "app/profile/page.tsx"), "utf8");
    const adminLayoutSource = fs.readFileSync(path.join(ROOT, "components/AdminLayout.tsx"), "utf8");

    assert.match(rootLayoutSource, /viewportFit:\s*"cover"/, "Root viewport must enable safe-area insets");
    assert.match(profileSource, /executeSecureLogout\("\/login"\)/, "Profile page must expose working Logout action");
    assert.match(adminLayoutSource, /executeSecureLogout\("\/admin\/login"\)/, "AdminLayout must use shared secure logout");
    assert.match(adminLayoutSource, /flex-1 min-h-0 overflow-y-auto overscroll-contain/, "Admin sidebar nav must be independently scrollable");
  });
});
