export type CustomerNavSectionId = "core" | "engagement" | "system";

export interface CustomerNavDefinition {
  href: string;
  label: string;
  section: CustomerNavSectionId;
  iconKey:
    | "dashboard"
    | "inbox"
    | "contacts"
    | "reminders"
    | "templates"
    | "campaigns"
    | "automations"
    | "ai"
    | "media"
    | "integrations"
    | "analytics"
    | "team"
    | "billing"
    | "settings"
    | "profile";
  badge?: string;
}

export interface CustomerNavSection {
  id: CustomerNavSectionId;
  label: string;
}

export const CUSTOMER_NAV_SECTIONS: readonly CustomerNavSection[] = [
  { id: "core", label: "Core Workspace" },
  { id: "engagement", label: "Engagement & Performance" },
  { id: "system", label: "System & Configuration" },
] as const;

export const CUSTOMER_NAV_ITEMS: readonly CustomerNavDefinition[] = [
  { href: "/dashboard", label: "Dashboard", section: "core", iconKey: "dashboard" },
  { href: "/inbox", label: "Live Inbox", section: "core", iconKey: "inbox" },
  { href: "/contacts", label: "Contacts", section: "core", iconKey: "contacts" },
  { href: "/reminders", label: "Reminders", section: "core", iconKey: "reminders" },
  { href: "/templates", label: "Templates", section: "core", iconKey: "templates" },
  { href: "/campaigns", label: "Broadcasts", section: "engagement", iconKey: "campaigns" },
  { href: "/automations", label: "Automations", section: "engagement", iconKey: "automations" },
  { href: "/ai", label: "AI Assistant", section: "engagement", iconKey: "ai" },
  { href: "/media", label: "Media Library", section: "engagement", iconKey: "media" },
  { href: "/integrations", label: "Integrations", section: "engagement", iconKey: "integrations" },
  { href: "/analytics", label: "Analytics", section: "engagement", iconKey: "analytics" },
  { href: "/team", label: "Team", section: "system", iconKey: "team" },
  { href: "/billing", label: "Plan & Billing", section: "system", iconKey: "billing" },
  { href: "/settings", label: "Settings", section: "system", iconKey: "settings" },
  { href: "/profile", label: "Profile", section: "system", iconKey: "profile" },
] as const;

export interface AdminNavItemDefinition {
  href: string;
  label: string;
  iconKey:
    | "dashboard"
    | "organizations"
    | "users"
    | "data-management"
    | "subscriptions"
    | "whatsapp"
    | "ai"
    | "maintenance"
    | "system"
    | "audit-logs";
}

export interface AdminNavGroupDefinition {
  label: string;
  items: readonly AdminNavItemDefinition[];
}

export const ADMIN_NAV_GROUPS: readonly AdminNavGroupDefinition[] = [
  {
    label: "Platform",
    items: [
      { href: "/admin/dashboard", label: "Dashboard", iconKey: "dashboard" },
      { href: "/admin/organizations", label: "Organizations", iconKey: "organizations" },
      { href: "/admin/users", label: "Customers", iconKey: "users" },
      { href: "/admin/data-management", label: "Customer Data", iconKey: "data-management" },
    ],
  },
  {
    label: "Revenue & Plans",
    items: [
      { href: "/admin/subscriptions", label: "Billing & Plans", iconKey: "subscriptions" },
    ],
  },
  {
    label: "Operations",
    items: [
      { href: "/admin/whatsapp", label: "WhatsApp Fleet", iconKey: "whatsapp" },
      { href: "/admin/ai", label: "AI Controls", iconKey: "ai" },
      { href: "/admin/maintenance", label: "Maintenance", iconKey: "maintenance" },
      { href: "/admin/system", label: "System Health", iconKey: "system" },
      { href: "/admin/audit-logs", label: "Audit Logs", iconKey: "audit-logs" },
    ],
  },
] as const;

/**
 * Checks whether a navigation route is active for the current pathname.
 * Ensures exact segment matching (e.g. "/ai" matches "/ai" and "/ai/logs", not "/air").
 */
export function isNavItemActive(pathname: string | null | undefined, href: string): boolean {
  if (!pathname) return false;
  const normalizedPath = pathname.length > 1 && pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;
  const normalizedHref = href.length > 1 && href.endsWith("/") ? href.slice(0, -1) : href;
  return normalizedPath === normalizedHref || normalizedPath.startsWith(`${normalizedHref}/`);
}

/**
 * Returns customer-authorized navigation items only.
 * Never exposes Super Admin routes regardless of session role.
 */
export function getCustomerNavItems(): readonly CustomerNavDefinition[] {
  return CUSTOMER_NAV_ITEMS;
}

/**
 * Returns Super Admin navigation groups only when the caller has verified super_admin role.
 */
export function getAdminNavGroupsForRole(role: string | null | undefined): readonly AdminNavGroupDefinition[] {
  if (role !== "super_admin") {
    return [];
  }
  return ADMIN_NAV_GROUPS;
}

/**
 * Validates that a logout redirect target stays on the same origin or relative path.
 */
export function sanitizeLogoutRedirectUrl(
  candidateUrl: string | null | undefined,
  fallbackPath: string,
  currentOrigin?: string
): string {
  const safeFallback = fallbackPath.startsWith("/") && !fallbackPath.startsWith("//")
    ? fallbackPath
    : "/login";

  if (!candidateUrl || typeof candidateUrl !== "string") {
    return safeFallback;
  }

  const trimmed = candidateUrl.trim();
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) {
    return trimmed;
  }

  if (currentOrigin) {
    try {
      const parsed = new URL(trimmed);
      const originUrl = new URL(currentOrigin);
      if (parsed.origin === originUrl.origin) {
        return `${parsed.pathname}${parsed.search}${parsed.hash}` || safeFallback;
      }
    } catch {
      return safeFallback;
    }
  }

  return safeFallback;
}
