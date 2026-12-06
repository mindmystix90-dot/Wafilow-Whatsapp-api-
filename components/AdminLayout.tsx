"use client";

import { ReactNode, useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useSession } from "next-auth/react";
import {
  getAdminNavGroupsForRole,
  isNavItemActive,
  type AdminNavItemDefinition,
} from "@/lib/navigation";
import { executeSecureLogout } from "@/lib/client-logout";
import {
  ShieldCheck,
  Building2,
  Users,
  CreditCard,
  FileClock,
  LayoutDashboard,
  ArrowLeft,
  LogOut,
  AlertTriangle,
  Smartphone,
  Server,
  Wrench,
  Menu,
  X,
  Database,
  Sparkles,
  Loader2,
} from "lucide-react";

interface AdminLayoutProps {
  children: ReactNode;
  title: string;
  subtitle?: string;
  action?: ReactNode;
}

const ADMIN_ICON_MAP: Record<AdminNavItemDefinition["iconKey"], typeof LayoutDashboard> = {
  dashboard: LayoutDashboard,
  organizations: Building2,
  users: Users,
  "data-management": Database,
  subscriptions: CreditCard,
  whatsapp: Smartphone,
  ai: Sparkles,
  maintenance: Wrench,
  system: Server,
  "audit-logs": FileClock,
};

export default function AdminLayout({
  children,
  title,
  subtitle,
  action,
}: AdminLayoutProps) {
  const pathname = usePathname();
  const { data: session, status, update } = useSession();
  const hasRefreshedRef = useRef(false);
  const logoutInFlightRef = useRef(false);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const wasDrawerOpenRef = useRef(false);

  const currentPathKey = pathname ?? "/admin";
  const [refreshingRole, setRefreshingRole] = useState(false);
  const [drawerOpenPath, setDrawerOpenPath] = useState<string | null>(null);
  const mobileDrawerOpen = drawerOpenPath === currentPathKey;
  const [isLoggingOut, setIsLoggingOut] = useState(false);

  const openMobileDrawer = useCallback(() => {
    setDrawerOpenPath(currentPathKey);
  }, [currentPathKey]);

  const closeMobileDrawer = useCallback(() => {
    setDrawerOpenPath(null);
  }, []);

  const sessionUserId = session?.user?.id;
  const sessionUserRole = session?.user?.role;

  const handleAdminLogout = useCallback(async () => {
    if (logoutInFlightRef.current) return;
    logoutInFlightRef.current = true;
    setIsLoggingOut(true);
    try {
      await executeSecureLogout("/admin/login");
    } catch {
      logoutInFlightRef.current = false;
      setIsLoggingOut(false);
    }
  }, []);

  useEffect(() => {
    if (
      status === "authenticated" &&
      sessionUserId &&
      sessionUserRole !== "super_admin" &&
      !hasRefreshedRef.current
    ) {
      hasRefreshedRef.current = true;
      let active = true;
      Promise.resolve()
        .then(() => {
          if (active) setRefreshingRole(true);
          return update();
        })
        .catch(() => {
          // Ignore refresh error; fail-closed access check below will hold
        })
        .finally(() => {
          if (active) setRefreshingRole(false);
        });
      return () => {
        active = false;
      };
    }
  }, [status, sessionUserId, sessionUserRole, update]);

  // Close mobile drawer when viewport widens to >= 768px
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

  // Lock background scroll, handle Escape key, and restore focus
  useEffect(() => {
    if (!mobileDrawerOpen) {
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
  }, [mobileDrawerOpen]);

  if (status === "loading" || refreshingRole) {
    return (
      <div className="min-h-[100dvh] bg-slate-50 text-slate-900 flex items-center justify-center p-4">
        <div className="flex items-center gap-3 bg-white border border-slate-200 rounded-xl px-5 py-3.5 shadow-xs">
          <div className="w-4 h-4 border-2 border-orange-600 border-t-transparent rounded-full animate-spin" />
          <span className="text-sm text-slate-600 font-medium">
            Verifying Platform Owner authorization...
          </span>
        </div>
      </div>
    );
  }

  // Unauthenticated or revoked session
  if (!session?.user?.id) {
    return (
      <div className="min-h-[100dvh] bg-slate-50 text-slate-900 flex items-center justify-center p-4">
        <div className="max-w-md w-full bg-white border border-slate-200 rounded-2xl p-6 text-center space-y-4 shadow-sm">
          <div className="w-12 h-12 rounded-xl bg-orange-50 border border-orange-200 text-orange-600 flex items-center justify-center mx-auto">
            <ShieldCheck className="w-6 h-6" />
          </div>
          <div>
            <h1 className="text-lg font-bold text-slate-900">Owner Sign-In Required</h1>
            <p className="text-xs text-slate-500 mt-1 leading-relaxed">
              Your administrative session is missing or has expired. Please sign in with your Platform Owner account.
            </p>
          </div>
          <div className="pt-2 flex flex-col sm:flex-row gap-2 justify-center">
            <Link
              href="/admin/login"
              className="inline-flex items-center justify-center gap-2 px-4 min-h-[44px] rounded-lg text-xs font-semibold bg-orange-600 hover:bg-orange-700 text-white transition-colors"
            >
              <ShieldCheck className="w-4 h-4" />
              Sign In to Admin Console
            </Link>
            <Link
              href="/dashboard"
              className="inline-flex items-center justify-center gap-2 px-4 min-h-[44px] rounded-lg text-xs font-semibold bg-slate-100 hover:bg-slate-200 text-slate-700 transition-colors"
            >
              <ArrowLeft className="w-4 h-4" />
              Return to App
            </Link>
          </div>
        </div>
      </div>
    );
  }

  // Authenticated non-admin view
  if (session.user.role !== "super_admin") {
    return (
      <div className="min-h-[100dvh] bg-slate-50 text-slate-900 flex items-center justify-center p-4">
        <div className="max-w-md w-full bg-white border border-rose-200 rounded-2xl p-6 text-center space-y-4 shadow-sm">
          <div className="w-12 h-12 rounded-xl bg-rose-50 border border-rose-200 text-rose-600 flex items-center justify-center mx-auto">
            <AlertTriangle className="w-6 h-6" />
          </div>
          <div>
            <h1 className="text-lg font-bold text-slate-900">Access Denied</h1>
            <p className="text-xs text-slate-500 mt-1 leading-relaxed">
              Platform Owner clearance is strictly required to view this administrative interface.
            </p>
          </div>
          <div className="pt-2 flex flex-col sm:flex-row gap-2 justify-center">
            <Link
              href="/dashboard"
              className="inline-flex items-center justify-center gap-2 px-4 min-h-[44px] rounded-lg text-xs font-semibold bg-slate-100 hover:bg-slate-200 text-slate-700 transition-colors"
            >
              <ArrowLeft className="w-4 h-4" />
              Return to App
            </Link>
            <button
              type="button"
              onClick={handleAdminLogout}
              disabled={isLoggingOut}
              aria-busy={isLoggingOut}
              className="inline-flex items-center justify-center gap-2 px-4 min-h-[44px] rounded-lg text-xs font-semibold bg-rose-600 hover:bg-rose-700 text-white transition-colors cursor-pointer disabled:opacity-60"
            >
              {isLoggingOut ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <LogOut className="w-4 h-4" />
              )}
              {isLoggingOut ? "Logging out..." : "Logout & Switch Account"}
            </button>
          </div>
        </div>
      </div>
    );
  }

  const adminNavGroups = getAdminNavGroupsForRole(session.user.role);

  const renderNavGroups = (onNavigate?: () => void) => (
    <nav className="space-y-5" aria-label="Super Admin navigation">
      {adminNavGroups.map((group) => (
        <div key={group.label}>
          <p className="px-3 mb-1.5 text-[11px] font-semibold tracking-wide text-slate-400">
            {group.label}
          </p>
          <div className="space-y-0.5">
            {group.items.map((item) => {
              const Icon = ADMIN_ICON_MAP[item.iconKey];
              const isActive = isNavItemActive(pathname, item.href);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  onClick={onNavigate}
                  aria-current={isActive ? "page" : undefined}
                  className={`flex items-center gap-2.5 px-3 min-h-[44px] py-2 rounded-lg text-[13px] font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-500 ${
                    isActive
                      ? "bg-orange-50 text-orange-700 font-semibold"
                      : "text-slate-600 hover:text-slate-900 hover:bg-slate-100/80"
                  }`}
                >
                  <Icon
                    className={`w-4 h-4 shrink-0 ${
                      isActive ? "text-orange-600" : "text-slate-400"
                    }`}
                  />
                  <span className="truncate">{item.label}</span>
                </Link>
              );
            })}
          </div>
        </div>
      ))}
    </nav>
  );

  return (
    <div className="min-h-[100dvh] w-full max-w-full overflow-x-clip bg-white text-slate-900 flex flex-col md:flex-row antialiased">
      {/* Mobile Top Header (< 768px) */}
      <div className="md:hidden sticky top-0 z-40 safe-area-top bg-white border-b border-slate-200">
        <div className="px-3 h-14 flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            <button
              ref={menuButtonRef}
              type="button"
              onClick={openMobileDrawer}
              className="min-w-[44px] min-h-[44px] -ml-1 rounded-lg flex items-center justify-center text-slate-600 hover:text-slate-900 hover:bg-slate-100 transition-colors cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-500"
              aria-label="Open navigation menu"
              aria-expanded={mobileDrawerOpen}
              aria-controls="wafilow-admin-mobile-drawer"
            >
              <Menu className="w-5 h-5" />
            </button>
            <Link href="/admin/dashboard" className="flex items-center gap-2 min-w-0">
              <div className="w-7 h-7 rounded-lg bg-orange-600 flex items-center justify-center text-white font-bold text-xs shrink-0">
                W
              </div>
              <span className="font-bold text-sm text-slate-900 truncate">
                Wafilow Admin
              </span>
            </Link>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <Link
              href="/dashboard"
              className="inline-flex items-center gap-1 px-2.5 min-h-[40px] rounded-lg text-xs font-medium text-slate-600 hover:text-slate-900 border border-slate-200 bg-white hover:bg-slate-50 transition-colors"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>App</span>
            </Link>
            <button
              type="button"
              onClick={handleAdminLogout}
              disabled={isLoggingOut}
              aria-busy={isLoggingOut}
              className="min-w-[44px] min-h-[44px] rounded-lg flex items-center justify-center text-slate-500 hover:text-rose-600 hover:bg-rose-50 transition-colors cursor-pointer disabled:opacity-60"
              title="Logout"
              aria-label="Logout"
            >
              {isLoggingOut ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <LogOut className="w-4 h-4" />
              )}
            </button>
          </div>
        </div>
      </div>

      {/* Mobile Slide-Over Navigation Drawer (< 768px) */}
      {mobileDrawerOpen && (
        <div
          id="wafilow-admin-mobile-drawer"
          role="dialog"
          aria-modal="true"
          aria-label="Admin navigation menu"
          className="md:hidden fixed inset-0 z-50 flex"
        >
          <div
            aria-hidden="true"
            className="fixed inset-0 bg-slate-900/45 backdrop-blur-xs"
            onClick={closeMobileDrawer}
          />
          <aside className="relative z-10 w-[288px] max-w-[85vw] h-[100dvh] bg-slate-50 border-r border-slate-200 flex flex-col shadow-xl safe-area-top safe-area-left animate-in slide-in-from-left duration-200 motion-reduce:animate-none">
            <div className="shrink-0 flex items-center justify-between px-4 py-3 border-b border-slate-200">
              <Link
                href="/admin/dashboard"
                onClick={closeMobileDrawer}
                className="flex items-center gap-2.5 min-w-0"
              >
                <div className="w-8 h-8 rounded-lg bg-orange-600 flex items-center justify-center text-white font-bold text-sm shrink-0">
                  W
                </div>
                <div className="min-w-0">
                  <div className="font-bold text-sm text-slate-900 truncate">Wafilow Admin</div>
                  <div className="text-[11px] text-slate-500 truncate">Platform Owner</div>
                </div>
              </Link>
              <button
                ref={closeButtonRef}
                type="button"
                onClick={closeMobileDrawer}
                className="min-w-[44px] min-h-[44px] -mr-1.5 rounded-lg flex items-center justify-center text-slate-500 hover:text-slate-900 hover:bg-slate-200/70 cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-500"
                aria-label="Close navigation menu"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain p-3">
              {renderNavGroups(closeMobileDrawer)}
            </div>

            <div className="shrink-0 p-3 safe-area-bottom border-t border-slate-200 bg-slate-50 space-y-2">
              <div className="px-3 py-2 rounded-lg bg-white border border-slate-200">
                <div className="text-xs font-semibold text-slate-900 truncate">
                  {session.user.name || "Platform Owner"}
                </div>
                <div className="text-[11px] text-slate-500 truncate">
                  {session.user.email}
                </div>
              </div>
              <button
                type="button"
                onClick={handleAdminLogout}
                disabled={isLoggingOut}
                aria-busy={isLoggingOut}
                className="w-full min-h-[44px] flex items-center justify-center gap-2 px-3 py-2 rounded-lg text-xs font-semibold text-rose-600 bg-white border border-rose-200 hover:bg-rose-50 transition-colors cursor-pointer disabled:opacity-60"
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
          </aside>
        </div>
      )}

      {/* Desktop Fixed Left Sidebar (>= 768px) */}
      <aside className="hidden md:flex md:w-60 lg:w-64 flex-col bg-slate-50/90 border-r border-slate-200 sticky top-0 h-[100dvh] shrink-0 z-30">
        <div className="shrink-0 px-4 pt-5 pb-3.5 border-b border-slate-200/80">
          <Link href="/admin/dashboard" className="flex items-center gap-2.5 px-1">
            <div className="w-8 h-8 rounded-lg bg-orange-600 flex items-center justify-center text-white font-bold text-sm shrink-0">
              W
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="font-bold text-sm tracking-tight text-slate-900 truncate">
                  Wafilow
                </span>
                <span className="text-[10px] font-semibold uppercase tracking-wider text-orange-700">
                  Admin
                </span>
              </div>
              <p className="text-[11px] text-slate-500 truncate">Platform Control</p>
            </div>
          </Link>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-3 py-4">
          {renderNavGroups()}
        </div>

        <div className="shrink-0 px-3 py-3 border-t border-slate-200 bg-slate-50/95 space-y-2">
          <Link
            href="/dashboard"
            className="flex items-center justify-between px-3 min-h-[40px] rounded-lg text-xs font-medium text-slate-600 hover:text-slate-900 bg-white border border-slate-200 hover:bg-slate-100/70 transition-colors"
          >
            <span className="flex items-center gap-2">
              <ArrowLeft className="w-3.5 h-3.5 text-slate-400" />
              Customer Workspace
            </span>
          </Link>

          <div className="px-3 py-2 rounded-lg bg-white border border-slate-200">
            <div className="text-xs font-semibold text-slate-900 truncate">
              {session.user.name || "Platform Owner"}
            </div>
            <div className="text-[11px] text-slate-500 truncate">
              {session.user.email}
            </div>
          </div>

          <button
            type="button"
            onClick={handleAdminLogout}
            disabled={isLoggingOut}
            aria-busy={isLoggingOut}
            className="w-full min-h-[44px] flex items-center justify-center gap-2 px-3 py-2 rounded-lg text-xs font-semibold text-rose-600 bg-white border border-rose-200 hover:bg-rose-50 transition-colors cursor-pointer disabled:opacity-60"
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
      </aside>

      {/* Main Content Shell */}
      <div className="flex-1 flex flex-col min-w-0 bg-white">
        {/* Top Utility & Page Header Bar */}
        <header className="sticky top-14 md:top-0 z-20 bg-white/95 backdrop-blur-xs border-b border-slate-200 px-4 sm:px-6 lg:px-8 py-4">
          <div className="max-w-7xl mx-auto flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div className="min-w-0">
              <h1 className="text-lg sm:text-xl font-bold tracking-tight text-slate-900 break-words">
                {title}
              </h1>
              {subtitle && (
                <p className="text-xs sm:text-sm text-slate-500 mt-0.5 break-words">
                  {subtitle}
                </p>
              )}
            </div>
            {action && <div className="shrink-0 w-full sm:w-auto">{action}</div>}
          </div>
        </header>

        {/* Main Workspace Canvas */}
        <main className="flex-1 w-full max-w-7xl min-w-0 mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-6 safe-area-bottom">
          {children}
        </main>
      </div>
    </div>
  );
}
