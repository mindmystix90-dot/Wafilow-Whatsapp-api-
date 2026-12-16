"use client";

import { ReactNode, useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useSession } from "next-auth/react";
import { useWhatsAppConnection } from "@/contexts/WhatsAppConnectionContext";
import {
  CUSTOMER_NAV_SECTIONS,
  getCustomerNavItems,
  isNavItemActive,
  type CustomerNavDefinition,
} from "@/lib/navigation";
import { executeSecureLogout } from "@/lib/client-logout";
import {
  MessageSquare,
  Users,
  FileText,
  Megaphone,
  Settings,
  BarChart3,
  Bot,
  UserCheck,
  LogOut,
  Menu,
  X,
  ExternalLink,
  Layers,
  User,
  AlertTriangle,
  CreditCard,
  Image as ImageIcon,
  Sparkles,
  Loader2,
  ChevronDown,
  CalendarClock,
  Bell,
  CheckCheck,
} from "lucide-react";

interface AppLayoutProps {
  children: ReactNode;
  title: string;
  subtitle?: string;
  action?: ReactNode;
  hideMobileBottomNav?: boolean;
  noMainPadding?: boolean;
  hideMobileHeader?: boolean;
}

interface NotificationItem {
  id: string;
  title: string;
  message: string;
  type: string;
  linkUrl: string | null;
  isRead: boolean;
  createdAt: string;
}

const NAV_ICON_MAP: Record<CustomerNavDefinition["iconKey"], typeof BarChart3> = {
  dashboard: BarChart3,
  inbox: MessageSquare,
  contacts: Users,
  reminders: CalendarClock,
  templates: FileText,
  campaigns: Megaphone,
  automations: Bot,
  ai: Sparkles,
  media: ImageIcon,
  integrations: Layers,
  analytics: BarChart3,
  team: UserCheck,
  billing: CreditCard,
  settings: Settings,
  profile: User,
};

export default function AppLayout({
  children,
  title,
  subtitle,
  action,
  noMainPadding = false,
  hideMobileHeader = false,
}: AppLayoutProps) {
  const pathname = usePathname();
  const { data: session } = useSession();
  const { isConfigured, isLoading } = useWhatsAppConnection();

  const currentPathKey = pathname ?? "/";
  const [drawerOpenPath, setDrawerOpenPath] = useState<string | null>(null);
  const [accountMenuOpenPath, setAccountMenuOpenPath] = useState<string | null>(null);
  const [notifOpen, setNotifOpen] = useState(false);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [unreadNotifs, setUnreadNotifs] = useState(0);
  const mobileMenuOpen = drawerOpenPath === currentPathKey;
  const accountMenuOpen = accountMenuOpenPath === currentPathKey;

  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const [maintenanceNotice, setMaintenanceNotice] = useState<string | null>(null);

  const logoutInFlightRef = useRef(false);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const accountMenuRef = useRef<HTMLDivElement>(null);
  const notifContainerRef = useRef<HTMLDivElement>(null);
  const wasDrawerOpenRef = useRef(false);

  const navItems = getCustomerNavItems();

  const userName =
    session?.user?.name || session?.user?.email?.split("@")[0] || "Account";
  const userEmail = session?.user?.email || "";
  const userInitial = (
    session?.user?.name ||
    session?.user?.email ||
    "U"
  )
    .charAt(0)
    .toUpperCase();

  const openMobileMenu = useCallback(() => {
    setAccountMenuOpenPath(null);
    setDrawerOpenPath(currentPathKey);
  }, [currentPathKey]);

  const closeMobileMenu = useCallback(() => {
    setDrawerOpenPath(null);
  }, []);

  const handleLogout = useCallback(async () => {
    if (logoutInFlightRef.current) return;
    logoutInFlightRef.current = true;
    setIsLoggingOut(true);
    setAccountMenuOpenPath(null);
    try {
      await executeSecureLogout("/login");
    } catch {
      logoutInFlightRef.current = false;
      setIsLoggingOut(false);
    }
  }, []);

  // Load platform maintenance banner
  useEffect(() => {
    let active = true;
    async function loadPlatformStatus() {
      try {
        const res = await fetch("/api/platform/status");
        if (!res.ok) return;
        const data = await res.json();
        if (!active) return;
        if (data?.maintenanceMode) {
          setMaintenanceNotice(
            data.maintenanceMessage ||
              "Wafilow is currently undergoing scheduled maintenance. Some actions may be temporarily paused."
          );
        } else if (data?.outboundPaused) {
          setMaintenanceNotice(
            data.maintenanceMessage ||
              "Outbound messaging is temporarily paused for maintenance."
          );
        } else {
          setMaintenanceNotice(null);
        }
      } catch {
        // Soft fail
      }
    }
    loadPlatformStatus();
    return () => {
      active = false;
    };
  }, []);

  const refreshNotifications = useCallback(async () => {
    try {
      const res = await fetch("/api/notifications?limit=15", { cache: "no-store" });
      if (!res.ok) return;
      const data = await res.json();
      if (data?.success) {
        setNotifications(Array.isArray(data.notifications) ? data.notifications : []);
        setUnreadNotifs(Number(data.unreadCount || 0));
      }
    } catch {
      // Non-blocking notification fetch
    }
  }, []);

  useEffect(() => {
    let active = true;
    async function loadNotifs() {
      try {
        const res = await fetch("/api/notifications?limit=15", { cache: "no-store" });
        if (!res.ok) return;
        const data = await res.json();
        if (active && data?.success) {
          setNotifications(Array.isArray(data.notifications) ? data.notifications : []);
          setUnreadNotifs(Number(data.unreadCount || 0));
        }
      } catch {
        // Soft fail
      }
    }
    loadNotifs();
    const timer = window.setInterval(loadNotifs, 60000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);

  const handleMarkNotificationRead = async (id?: string) => {
    try {
      await fetch("/api/notifications", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(id ? { id } : { markAll: true }),
      });
      await refreshNotifications();
    } catch {
      // Soft fail
    }
  };

  // Close mobile drawer when viewport widens to desktop/tablet (>= 768px)
  useEffect(() => {
    if (typeof window === "undefined") return;
    const mediaQuery = window.matchMedia("(min-width: 768px)");
    const handleViewportChange = (event: MediaQueryListEvent) => {
      if (event.matches) {
        setDrawerOpenPath(null);
      }
    };
    mediaQuery.addEventListener("change", handleViewportChange);
    return () => {
      mediaQuery.removeEventListener("change", handleViewportChange);
    };
  }, []);

  // Lock background page scroll, handle Escape key, and manage focus while mobile drawer is open
  useEffect(() => {
    if (!mobileMenuOpen) {
      if (wasDrawerOpenRef.current) {
        wasDrawerOpenRef.current = false;
        menuButtonRef.current?.focus();
      }
      return;
    }

    wasDrawerOpenRef.current = true;
    const previousBodyOverflow = document.body.style.overflow;
    const previousHtmlOverscroll = document.documentElement.style.overscrollBehavior;

    document.body.style.overflow = "hidden";
    document.documentElement.style.overscrollBehavior = "none";

    // Move focus into the drawer close control for keyboard accessibility
    const focusTimer = window.setTimeout(() => {
      closeButtonRef.current?.focus();
    }, 0);

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setDrawerOpenPath(null);
      }
    };

    document.addEventListener("keydown", handleKeyDown);
    return () => {
      window.clearTimeout(focusTimer);
      document.removeEventListener("keydown", handleKeyDown);
      document.body.style.overflow = previousBodyOverflow;
      document.documentElement.style.overscrollBehavior = previousHtmlOverscroll;
    };
  }, [mobileMenuOpen]);

  // Close account dropdown on outside click or Escape
  useEffect(() => {
    if (!accountMenuOpen) return;

    const handleClickOutside = (event: MouseEvent) => {
      if (
        accountMenuRef.current &&
        !accountMenuRef.current.contains(event.target as Node)
      ) {
        setAccountMenuOpenPath(null);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setAccountMenuOpenPath(null);
      }
    };

    document.addEventListener("mousedown", handleClickOutside);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [accountMenuOpen]);

  // Close notification popover on outside click or Escape
  useEffect(() => {
    if (!notifOpen) return;

    const handleClickOutside = (event: MouseEvent) => {
      if (
        notifContainerRef.current &&
        !notifContainerRef.current.contains(event.target as Node)
      ) {
        setNotifOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setNotifOpen(false);
      }
    };

    document.addEventListener("mousedown", handleClickOutside);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [notifOpen]);

  const renderWhatsAppStatusLink = (onNavigate?: () => void) => (
    <Link
      href="/settings"
      onClick={onNavigate}
      className="flex items-center justify-between gap-2 px-3 py-2.5 min-h-[44px] rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-900/60 hover:bg-slate-100 dark:hover:bg-slate-800/80 transition-colors text-xs group focus:outline-none focus-visible:ring-2 focus-visible:ring-[#5938F5]"
    >
      <div className="flex items-center gap-2 min-w-0">
        <span
          className={`w-2 h-2 rounded-full shrink-0 ${
            isConfigured === null && isLoading
              ? "bg-slate-400 animate-pulse"
              : isConfigured
              ? "bg-emerald-500 shadow-[0_0_8px_rgba(16,185,129,0.5)]"
              : "bg-amber-500"
          }`}
        />
        <span className="font-semibold text-slate-700 dark:text-slate-200 truncate">
          {isConfigured === null && isLoading
            ? "Checking Status..."
            : isConfigured
            ? "WhatsApp Connected"
            : "Connect WhatsApp"}
        </span>
      </div>
      <ExternalLink className="w-3.5 h-3.5 text-slate-400 group-hover:text-[#5938F5] dark:group-hover:text-indigo-400 transition-colors shrink-0" />
    </Link>
  );

  const renderNavigationSections = (variant: "mobile" | "desktop", onNavigate?: () => void) => (
    <nav
      className="space-y-5"
      aria-label={variant === "mobile" ? "Mobile navigation" : "Main navigation"}
    >
      {CUSTOMER_NAV_SECTIONS.map((section) => {
        const items = navItems.filter((item) => item.section === section.id);
        return (
          <div key={section.id}>
            <p className="text-[11px] font-semibold tracking-wide text-slate-400 dark:text-slate-500 px-3 mb-1.5">
              {section.label}
            </p>
            <div className="space-y-1">
              {items.map((item) => {
                const Icon = NAV_ICON_MAP[item.iconKey];
                const isActive = isNavItemActive(pathname, item.href);
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    onClick={onNavigate}
                    aria-current={isActive ? "page" : undefined}
                    className={`flex items-center justify-between gap-2 px-3 rounded-xl font-semibold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[#5938F5] ${
                      variant === "mobile"
                        ? "min-h-[44px] py-2.5 text-sm"
                        : "min-h-[44px] py-2 text-[13px]"
                    } ${
                      isActive
                        ? "bg-[#5938F5] text-white shadow-sm shadow-indigo-600/20"
                        : "text-slate-600 dark:text-slate-300 hover:text-slate-950 dark:hover:text-white hover:bg-slate-100/80 dark:hover:bg-slate-800/60"
                    }`}
                  >
                    <span className="flex items-center gap-2.5 min-w-0">
                      <Icon
                        className={`w-4 h-4 shrink-0 ${
                          isActive
                            ? "text-white"
                            : "text-slate-500 dark:text-slate-400"
                        }`}
                      />
                      <span className="truncate">{item.label}</span>
                    </span>
                    {item.badge && (
                      <span
                        className={`text-[10px] font-bold px-1.5 py-0.5 rounded shrink-0 ${
                          isActive
                            ? "bg-white/20 text-white"
                            : "bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400"
                        }`}
                      >
                        {item.badge}
                      </span>
                    )}
                  </Link>
                );
              })}
            </div>
          </div>
        );
      })}
    </nav>
  );

  const renderLogoutButton = (variant: "mobile" | "desktop") => (
    <button
      type="button"
      onClick={handleLogout}
      disabled={isLoggingOut}
      aria-busy={isLoggingOut}
      data-testid={variant === "mobile" ? "mobile-logout-button" : "desktop-logout-button"}
      className="w-full min-h-[44px] px-3 py-2.5 rounded-xl text-xs font-semibold text-rose-600 dark:text-rose-400 bg-rose-50/80 dark:bg-rose-950/30 hover:bg-rose-100 dark:hover:bg-rose-950/60 border border-rose-200/70 dark:border-rose-900/50 transition-colors flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed focus:outline-none focus-visible:ring-2 focus-visible:ring-rose-500"
    >
      {isLoggingOut ? (
        <>
          <Loader2 className="w-4 h-4 animate-spin shrink-0" />
          <span>Logging out...</span>
        </>
      ) : (
        <>
          <LogOut className="w-4 h-4 shrink-0" />
          <span>Logout</span>
        </>
      )}
    </button>
  );

  return (
    <div className="min-h-[100dvh] w-full max-w-full overflow-x-clip bg-slate-50/70 dark:bg-[#070b12] text-slate-900 dark:text-slate-100 flex flex-col md:flex-row antialiased">
      {/* Compact Mobile Top Header (< 768px) */}
      {!hideMobileHeader && (
        <div className="md:hidden sticky top-0 z-40 safe-area-top bg-white/95 dark:bg-[#0c1220]/95 backdrop-blur-md border-b border-slate-200/80 dark:border-slate-800/80">
          <div className="h-14 px-3 flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 min-w-0">
              <button
                ref={menuButtonRef}
                type="button"
                onClick={openMobileMenu}
                aria-label="Open navigation menu"
                aria-expanded={mobileMenuOpen}
                aria-controls="wafilow-mobile-drawer"
                className="min-w-[44px] min-h-[44px] -ml-1 rounded-xl flex items-center justify-center text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors shrink-0 cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[#5938F5]"
              >
                <Menu className="w-5 h-5" />
              </button>

              <Link
                href="/dashboard"
                className="flex items-center gap-2 min-w-0 py-1 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#5938F5] rounded-lg"
              >
                <div className="w-8 h-8 rounded-xl bg-gradient-to-tr from-[#5938F5] to-violet-600 flex items-center justify-center text-white font-extrabold text-sm shadow-xs shrink-0">
                  W
                </div>
                <span className="font-extrabold text-sm tracking-tight text-slate-950 dark:text-white whitespace-nowrap">
                  Wafilow
                </span>
              </Link>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <Link
                href="/settings"
                aria-label="WhatsApp connection status"
                className="hidden min-[360px]:inline-flex items-center gap-1.5 px-2.5 min-h-[36px] rounded-lg text-[11px] font-semibold border border-slate-200/90 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 text-slate-700 dark:text-slate-200 whitespace-nowrap focus:outline-none focus-visible:ring-2 focus-visible:ring-[#5938F5]"
              >
                <span
                  className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                    isConfigured === null && isLoading
                      ? "bg-slate-400 animate-pulse"
                      : isConfigured
                      ? "bg-emerald-500"
                      : "bg-amber-500"
                  }`}
                />
                <span>
                  {isConfigured === null && isLoading
                    ? "Checking"
                    : isConfigured
                    ? "Connected"
                    : "Setup"}
                </span>
              </Link>

              <Link
                href="/reminders"
                aria-label="Reminders and notifications"
                className="relative min-w-[40px] min-h-[40px] rounded-xl flex items-center justify-center text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
              >
                <Bell className="w-4 h-4" />
                {unreadNotifs > 0 && (
                  <span className="absolute top-1.5 right-1.5 min-w-[16px] h-4 px-1 rounded-full bg-rose-600 text-white text-[10px] font-bold flex items-center justify-center tabular-nums">
                    {unreadNotifs > 9 ? "9+" : unreadNotifs}
                  </span>
                )}
              </Link>

              {/* Mobile Account Dropdown */}
              <div className="relative" ref={accountMenuRef}>
                <button
                  type="button"
                  onClick={() =>
                    setAccountMenuOpenPath((prev) =>
                      prev === currentPathKey ? null : currentPathKey
                    )
                  }
                  aria-label="Account menu"
                  aria-haspopup="menu"
                  aria-expanded={accountMenuOpen}
                  className="min-w-[44px] min-h-[44px] px-1.5 rounded-xl flex items-center justify-center gap-1 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[#5938F5]"
                >
                  <span className="w-8 h-8 rounded-lg overflow-hidden bg-gradient-to-tr from-slate-900 to-[#5938F5] text-white font-bold text-xs flex items-center justify-center shrink-0 border border-slate-200 dark:border-slate-700">
                    {session?.user?.image ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={session.user.image}
                        alt={userName}
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      userInitial
                    )}
                  </span>
                  <ChevronDown className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" />
                </button>

                {accountMenuOpen && (
                  <div
                    role="menu"
                    aria-label="Account options"
                    className="absolute right-0 mt-1.5 w-60 max-w-[calc(100vw-1.5rem)] rounded-2xl bg-white dark:bg-[#0c1220] border border-slate-200 dark:border-slate-800 shadow-xl py-2 z-50"
                  >
                    <div className="px-3.5 py-2 border-b border-slate-100 dark:border-slate-800">
                      <div className="text-xs font-bold text-slate-900 dark:text-white truncate">
                        {userName}
                      </div>
                      {userEmail && (
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                          {userEmail}
                        </div>
                      )}
                    </div>

                    <div className="p-1.5 space-y-0.5">
                      <Link
                        href="/profile"
                        role="menuitem"
                        onClick={() => setAccountMenuOpenPath(null)}
                        className="flex items-center gap-2.5 px-3 min-h-[44px] rounded-xl text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                      >
                        <User className="w-4 h-4 text-slate-400" />
                        <span>Profile &amp; Photo</span>
                      </Link>
                      <Link
                        href="/settings"
                        role="menuitem"
                        onClick={() => setAccountMenuOpenPath(null)}
                        className="flex items-center gap-2.5 px-3 min-h-[44px] rounded-xl text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                      >
                        <Settings className="w-4 h-4 text-slate-400" />
                        <span>Settings</span>
                      </Link>
                    </div>

                    <div className="p-1.5 pt-1 border-t border-slate-100 dark:border-slate-800">
                      <button
                        type="button"
                        role="menuitem"
                        onClick={handleLogout}
                        disabled={isLoggingOut}
                        aria-busy={isLoggingOut}
                        className="w-full flex items-center gap-2.5 px-3 min-h-[44px] rounded-xl text-xs font-semibold text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
                      >
                        {isLoggingOut ? (
                          <>
                            <Loader2 className="w-4 h-4 animate-spin" />
                            <span>Logging out...</span>
                          </>
                        ) : (
                          <>
                            <LogOut className="w-4 h-4" />
                            <span>Logout</span>
                          </>
                        )}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Mobile Slide-In Navigation Drawer (< 768px) */}
      {mobileMenuOpen && (
        <div
          id="wafilow-mobile-drawer"
          role="dialog"
          aria-modal="true"
          aria-label="Navigation menu"
          className="md:hidden fixed inset-0 z-50 flex"
        >
          {/* Backdrop */}
          <div
            aria-hidden="true"
            onClick={closeMobileMenu}
            className="fixed inset-0 bg-slate-950/55 backdrop-blur-xs transition-opacity duration-200 motion-reduce:transition-none"
          />

          {/* Slide-In Drawer Panel */}
          <aside className="relative z-10 flex flex-col w-[288px] max-w-[85vw] h-[100dvh] bg-white dark:bg-[#0c1220] border-r border-slate-200 dark:border-slate-800 shadow-2xl safe-area-top safe-area-left animate-in slide-in-from-left duration-200 motion-reduce:animate-none">
            {/* Pinned Drawer Header */}
            <div className="shrink-0 flex items-center justify-between gap-2 px-4 py-3 border-b border-slate-200/80 dark:border-slate-800/80">
              <Link
                href="/dashboard"
                onClick={closeMobileMenu}
                className="flex items-center gap-2.5 min-w-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#5938F5] rounded-lg"
              >
                <div className="w-9 h-9 rounded-xl bg-gradient-to-tr from-[#5938F5] to-violet-600 flex items-center justify-center text-white font-extrabold text-base shadow-sm shrink-0">
                  W
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="font-extrabold text-sm tracking-tight text-slate-950 dark:text-white truncate">
                      Wafilow
                    </span>
                    <span className="text-[10px] font-bold uppercase tracking-wider text-[#5938F5] dark:text-indigo-400">
                      CRM
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                    WhatsApp Business Platform
                  </p>
                </div>
              </Link>

              <button
                ref={closeButtonRef}
                type="button"
                onClick={closeMobileMenu}
                aria-label="Close navigation menu"
                className="min-w-[44px] min-h-[44px] -mr-1.5 rounded-xl flex items-center justify-center text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors shrink-0 cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[#5938F5]"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Independently Scrollable Navigation Region */}
            <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-3 py-3 space-y-4">
              {renderWhatsAppStatusLink(closeMobileMenu)}
              {renderNavigationSections("mobile", closeMobileMenu)}
            </div>

            {/* Pinned Account & Logout Footer */}
            <div className="shrink-0 p-3 safe-area-bottom border-t border-slate-200/80 dark:border-slate-800/80 bg-white dark:bg-[#0c1220] space-y-2">
              <Link
                href="/profile"
                onClick={closeMobileMenu}
                className="flex items-center gap-2.5 p-2 min-h-[44px] rounded-xl bg-slate-50 dark:bg-slate-900/60 border border-slate-200/70 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800/80 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[#5938F5]"
              >
                <div className="w-9 h-9 rounded-lg overflow-hidden bg-gradient-to-tr from-slate-900 to-[#5938F5] text-white font-bold text-xs flex items-center justify-center shrink-0 border border-slate-200 dark:border-slate-700">
                  {session?.user?.image ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={session.user.image}
                      alt={userName}
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    userInitial
                  )}
                </div>
                <div className="min-w-0 flex-1 text-left">
                  <div className="text-xs font-bold text-slate-900 dark:text-white truncate">
                    {userName}
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                    {userEmail || "View Profile"}
                  </div>
                </div>
              </Link>

              {renderLogoutButton("mobile")}
            </div>
          </aside>
        </div>
      )}

      {/* Desktop & Tablet Fixed Left Sidebar (>= 768px) */}
      <aside className="hidden md:flex md:w-60 lg:w-64 xl:w-72 flex-col border-r border-slate-200/80 dark:border-slate-800/80 bg-white/95 dark:bg-[#0c1220]/95 backdrop-blur-md sticky top-0 h-[100dvh] shrink-0 z-30">
        {/* Pinned Brand Logo & Connection Status */}
        <div className="shrink-0 px-4 pt-5 pb-3.5 space-y-4 border-b border-slate-100 dark:border-slate-800/80">
          <Link
            href="/dashboard"
            className="flex items-center gap-3 group focus:outline-none focus-visible:ring-2 focus-visible:ring-[#5938F5] rounded-xl"
          >
            <div className="w-10 h-10 rounded-xl bg-gradient-to-tr from-slate-950 via-[#5938F5] to-violet-500 dark:from-[#5938F5] dark:to-violet-500 flex items-center justify-center text-white font-extrabold text-lg shadow-sm group-hover:scale-105 transition-transform shrink-0">
              W
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="font-extrabold text-base tracking-tight text-slate-950 dark:text-white truncate">
                  Wafilow
                </span>
                <span className="text-[10px] font-bold uppercase tracking-wider text-[#5938F5] dark:text-indigo-400">
                  CRM
                </span>
              </div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 font-medium truncate">
                WhatsApp Business Platform
              </p>
            </div>
          </Link>

          {renderWhatsAppStatusLink()}
        </div>

        {/* Independently Scrollable Navigation List */}
        <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-3.5 py-4">
          {renderNavigationSections("desktop")}
        </div>

        {/* Pinned Account & Logout Footer */}
        <div className="shrink-0 px-3.5 py-3 border-t border-slate-200/80 dark:border-slate-800/80 bg-white/95 dark:bg-[#0c1220]/95 space-y-2">
          <Link
            href="/profile"
            className="flex items-center gap-2.5 p-2 min-h-[44px] rounded-xl bg-slate-50 dark:bg-slate-900/60 border border-slate-200/70 dark:border-slate-800/80 hover:bg-slate-100 dark:hover:bg-slate-800/80 transition-colors group focus:outline-none focus-visible:ring-2 focus-visible:ring-[#5938F5]"
            title="View and edit profile"
          >
            <div className="w-8 h-8 rounded-lg overflow-hidden bg-gradient-to-tr from-slate-900 to-[#5938F5] text-white font-bold text-xs flex items-center justify-center shrink-0 border border-slate-200 dark:border-slate-700">
              {session?.user?.image ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={session.user.image}
                  alt={userName}
                  className="w-full h-full object-cover"
                />
              ) : (
                userInitial
              )}
            </div>
            <div className="overflow-hidden min-w-0 flex-1">
              <div className="text-xs font-bold text-slate-900 dark:text-white truncate group-hover:text-[#5938F5] dark:group-hover:text-indigo-400 transition-colors">
                {userName}
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                {userEmail || "Edit Profile & Photo"}
              </div>
            </div>
          </Link>

          {renderLogoutButton("desktop")}
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0 w-full">
        {/* Page Header Bar */}
        <header
          className={`${
            hideMobileHeader ? "hidden md:block" : "block"
          } border-b border-slate-200/80 dark:border-slate-800/80 bg-white/75 dark:bg-[#0c1220]/75 backdrop-blur-md px-4 sm:px-6 lg:px-8 py-4 sm:py-5`}
        >
          <div className="max-w-7xl mx-auto flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 sm:gap-4 min-w-0">
            <div className="min-w-0">
              <div className="flex items-center gap-2 text-xs text-slate-400 mb-1">
                <span>Wafilow CRM</span>
                <span aria-hidden="true">/</span>
                <span className="text-slate-600 dark:text-slate-300 font-medium truncate">
                  {title}
                </span>
              </div>
              <h1 className="text-xl sm:text-2xl lg:text-3xl font-extrabold tracking-tight text-slate-950 dark:text-white break-words">
                {title}
              </h1>
              {subtitle && (
                <p className="mt-1 text-xs sm:text-sm text-slate-500 dark:text-slate-400 max-w-2xl break-words">
                  {subtitle}
                </p>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0 w-full sm:w-auto justify-end">
              {/* Notification Center Bell */}
              <div className="relative hidden md:block" ref={notifContainerRef}>
                <button
                  type="button"
                  onClick={() => {
                    const next = !notifOpen;
                    setNotifOpen(next);
                    if (next) {
                      void refreshNotifications();
                    }
                  }}
                  aria-label="Open notifications"
                  aria-expanded={notifOpen}
                  className="relative min-w-[40px] min-h-[40px] rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center justify-center text-slate-700 dark:text-slate-200 transition-colors cursor-pointer"
                >
                  <Bell className="w-4 h-4" />
                  {unreadNotifs > 0 && (
                    <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-rose-600 text-white text-[10px] font-bold flex items-center justify-center tabular-nums">
                      {unreadNotifs > 9 ? "9+" : unreadNotifs}
                    </span>
                  )}
                </button>

                {notifOpen && (
                  <div className="absolute right-0 mt-2 w-80 sm:w-96 rounded-2xl bg-white dark:bg-[#0c1220] border border-slate-200 dark:border-slate-800 shadow-xl z-50 overflow-hidden">
                    <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-bold text-slate-900 dark:text-white">
                          Notifications
                        </span>
                        {unreadNotifs > 0 && (
                          <span className="text-[11px] font-semibold text-[#5938F5] tabular-nums">
                            {unreadNotifs} unread
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-2">
                        {unreadNotifs > 0 && (
                          <button
                            type="button"
                            onClick={() => void handleMarkNotificationRead()}
                            className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-600 dark:text-slate-300 hover:text-[#5938F5] cursor-pointer"
                          >
                            <CheckCheck className="w-3.5 h-3.5" />
                            Mark all read
                          </button>
                        )}
                        <Link
                          href="/reminders"
                          onClick={() => setNotifOpen(false)}
                          className="text-[11px] font-semibold text-[#5938F5] hover:underline"
                        >
                          Reminders
                        </Link>
                      </div>
                    </div>

                    <div className="max-h-80 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800/80">
                      {notifications.length === 0 ? (
                        <div className="p-6 text-center text-xs text-slate-500">
                          No notifications yet. Due reminders and CRM alerts will appear here.
                        </div>
                      ) : (
                        notifications.map((n) => (
                          <div
                            key={n.id}
                            className={`px-4 py-3 text-xs transition-colors ${
                              n.isRead
                                ? "bg-white dark:bg-[#0c1220] text-slate-600 dark:text-slate-400"
                                : "bg-indigo-50/50 dark:bg-indigo-950/20 text-slate-900 dark:text-slate-100"
                            }`}
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0 flex-1">
                                <div className="font-semibold text-slate-900 dark:text-white truncate">
                                  {n.title}
                                </div>
                                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 leading-relaxed">
                                  {n.message}
                                </p>
                                <div className="flex items-center gap-3 mt-1.5 text-[10px] text-slate-400 tabular-nums">
                                  <span>
                                    {new Date(n.createdAt).toLocaleString([], {
                                      month: "short",
                                      day: "numeric",
                                      hour: "2-digit",
                                      minute: "2-digit",
                                    })}
                                  </span>
                                  {n.linkUrl && (
                                    <Link
                                      href={n.linkUrl}
                                      onClick={() => {
                                        if (!n.isRead) void handleMarkNotificationRead(n.id);
                                        setNotifOpen(false);
                                      }}
                                      className="font-semibold text-[#5938F5] hover:underline"
                                    >
                                      Open →
                                    </Link>
                                  )}
                                  {!n.isRead && (
                                    <button
                                      type="button"
                                      onClick={() => void handleMarkNotificationRead(n.id)}
                                      className="font-semibold text-slate-500 hover:text-slate-900 dark:hover:text-white cursor-pointer"
                                    >
                                      Mark read
                                    </button>
                                  )}
                                </div>
                              </div>
                              {!n.isRead && (
                                <span className="w-2 h-2 rounded-full bg-[#5938F5] shrink-0 mt-1" />
                              )}
                            </div>
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                )}
              </div>

              {action && <div className="shrink-0 w-full sm:w-auto">{action}</div>}
            </div>
          </div>
        </header>

        {/* Maintenance Notice Banner */}
        {maintenanceNotice && (
          <div className="bg-amber-50 dark:bg-amber-950/60 border-b border-amber-200 dark:border-amber-800/80 px-4 sm:px-6 lg:px-8 py-2.5">
            <div className="max-w-7xl mx-auto flex items-start sm:items-center gap-2.5 text-xs text-amber-900 dark:text-amber-200">
              <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5 sm:mt-0" />
              <span className="font-medium leading-relaxed">{maintenanceNotice}</span>
            </div>
          </div>
        )}

        {/* Page Content */}
        <main
          className={`flex-1 ${
            noMainPadding
              ? "p-0 md:px-6 lg:px-8 md:py-6"
              : "px-4 sm:px-6 lg:px-8 py-5 sm:py-6"
          } max-w-7xl mx-auto w-full min-w-0 flex flex-col min-h-0 safe-area-bottom`}
        >
          {children}
        </main>
      </div>
    </div>
  );
}
