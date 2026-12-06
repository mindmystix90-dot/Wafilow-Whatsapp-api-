"use client";

import { ReactNode, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useSession, signOut } from "next-auth/react";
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
} from "lucide-react";

interface AdminLayoutProps {
  children: ReactNode;
  title: string;
  subtitle?: string;
  action?: ReactNode;
}

interface AdminNavGroup {
  label: string;
  items: Array<{
    href: string;
    label: string;
    icon: typeof LayoutDashboard;
  }>;
}

const adminNavGroups: AdminNavGroup[] = [
  {
    label: "Platform",
    items: [
      { href: "/admin/dashboard", label: "Dashboard", icon: LayoutDashboard },
      { href: "/admin/organizations", label: "Organizations", icon: Building2 },
      { href: "/admin/users", label: "Customers", icon: Users },
      { href: "/admin/data-management", label: "Customer Data", icon: Database },
    ],
  },
  {
    label: "Revenue & Plans",
    items: [
      { href: "/admin/subscriptions", label: "Billing & Plans", icon: CreditCard },
    ],
  },
  {
    label: "Operations",
    items: [
      { href: "/admin/whatsapp", label: "WhatsApp Fleet", icon: Smartphone },
      { href: "/admin/ai", label: "AI Controls", icon: Sparkles },
      { href: "/admin/maintenance", label: "Maintenance", icon: Wrench },
      { href: "/admin/system", label: "System Health", icon: Server },
      { href: "/admin/audit-logs", label: "Audit Logs", icon: FileClock },
    ],
  },
];

export default function AdminLayout({
  children,
  title,
  subtitle,
  action,
}: AdminLayoutProps) {
  const pathname = usePathname();
  const { data: session, status, update } = useSession();
  const hasRefreshedRef = useRef(false);
  const [refreshingRole, setRefreshingRole] = useState(false);
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);

  const sessionUserId = session?.user?.id;
  const sessionUserRole = session?.user?.role;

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

  if (status === "loading" || refreshingRole) {
    return (
      <div className="min-h-screen bg-slate-50 text-slate-900 flex items-center justify-center p-4">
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
      <div className="min-h-screen bg-slate-50 text-slate-900 flex items-center justify-center p-4">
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
              className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg text-xs font-semibold bg-orange-600 hover:bg-orange-700 text-white transition-colors"
            >
              <ShieldCheck className="w-4 h-4" />
              Sign In to Admin Console
            </Link>
            <Link
              href="/dashboard"
              className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg text-xs font-semibold bg-slate-100 hover:bg-slate-200 text-slate-700 transition-colors"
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
      <div className="min-h-screen bg-slate-50 text-slate-900 flex items-center justify-center p-4">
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
              className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg text-xs font-semibold bg-slate-100 hover:bg-slate-200 text-slate-700 transition-colors"
            >
              <ArrowLeft className="w-4 h-4" />
              Return to App
            </Link>
            <button
              type="button"
              onClick={() => signOut({ callbackUrl: "/admin/login" })}
              className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg text-xs font-semibold bg-rose-600 hover:bg-rose-700 text-white transition-colors cursor-pointer"
            >
              <LogOut className="w-4 h-4" />
              Sign Out & Switch Account
            </button>
          </div>
        </div>
      </div>
    );
  }

  const renderNavGroups = (onNavigate?: () => void) => (
    <nav className="space-y-5" aria-label="Super Admin navigation">
      {adminNavGroups.map((group) => (
        <div key={group.label}>
          <p className="px-3 mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            {group.label}
          </p>
          <div className="space-y-0.5">
            {group.items.map((item) => {
              const Icon = item.icon;
              const isActive =
                pathname === item.href || pathname?.startsWith(`${item.href}/`);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  onClick={onNavigate}
                  className={`flex items-center gap-2.5 px-3 py-2 rounded-lg text-[13px] font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-500 ${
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
    <div className="min-h-screen w-full max-w-full overflow-x-hidden bg-white text-slate-900 flex flex-col lg:flex-row antialiased">
      {/* Mobile Top Header */}
      <div className="lg:hidden sticky top-0 z-40 bg-white border-b border-slate-200 px-4 h-14 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            type="button"
            onClick={() => setMobileDrawerOpen(true)}
            className="p-2 -ml-1.5 rounded-lg text-slate-600 hover:text-slate-900 hover:bg-slate-100 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-500"
            aria-label="Open navigation menu"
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
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium text-slate-600 hover:text-slate-900 border border-slate-200 bg-white hover:bg-slate-50 transition-colors"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>App</span>
          </Link>
          <button
            type="button"
            onClick={() => signOut({ callbackUrl: "/admin/login" })}
            className="p-2 rounded-lg text-slate-500 hover:text-rose-600 hover:bg-rose-50 transition-colors"
            title="Sign Out"
            aria-label="Sign Out"
          >
            <LogOut className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Mobile Slide-Over Navigation Drawer */}
      {mobileDrawerOpen && (
        <div className="lg:hidden fixed inset-0 z-50 flex">
          <div
            className="fixed inset-0 bg-slate-900/35 backdrop-blur-xs"
            onClick={() => setMobileDrawerOpen(false)}
          />
          <aside className="relative z-10 w-72 max-w-[82vw] bg-slate-50 border-r border-slate-200 flex flex-col justify-between p-4 h-full overflow-y-auto shadow-xl">
            <div className="space-y-6">
              <div className="flex items-center justify-between pb-3 border-b border-slate-200">
                <Link
                  href="/admin/dashboard"
                  onClick={() => setMobileDrawerOpen(false)}
                  className="flex items-center gap-2.5"
                >
                  <div className="w-8 h-8 rounded-lg bg-orange-600 flex items-center justify-center text-white font-bold text-sm">
                    W
                  </div>
                  <div>
                    <div className="font-bold text-sm text-slate-900">Wafilow Admin</div>
                    <div className="text-[11px] text-slate-500">Platform Owner</div>
                  </div>
                </Link>
                <button
                  type="button"
                  onClick={() => setMobileDrawerOpen(false)}
                  className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-200/70"
                  aria-label="Close navigation menu"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              {renderNavGroups(() => setMobileDrawerOpen(false))}
            </div>

            <div className="pt-4 mt-6 border-t border-slate-200 space-y-2">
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
                onClick={() => signOut({ callbackUrl: "/admin/login" })}
                className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-lg text-xs font-semibold text-rose-600 bg-white border border-slate-200 hover:bg-rose-50 transition-colors"
              >
                <LogOut className="w-3.5 h-3.5" />
                Sign Out
              </button>
            </div>
          </aside>
        </div>
      )}

      {/* Desktop Fixed Left Sidebar */}
      <aside className="hidden lg:flex w-64 flex-col justify-between bg-slate-50/90 border-r border-slate-200 sticky top-0 h-screen p-4 shrink-0 z-30 overflow-y-auto">
        <div className="space-y-6">
          <Link href="/admin/dashboard" className="flex items-center gap-2.5 px-1.5 pt-1">
            <div className="w-8 h-8 rounded-lg bg-orange-600 flex items-center justify-center text-white font-bold text-sm shrink-0">
              W
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="font-bold text-sm tracking-tight text-slate-900 truncate">
                  Wafilow
                </span>
                <span className="text-[10px] font-semibold uppercase tracking-wider text-orange-700 bg-orange-50 border border-orange-200 px-1.5 py-0.5 rounded">
                  Admin
                </span>
              </div>
              <p className="text-[11px] text-slate-500 truncate">Platform Control</p>
            </div>
          </Link>

          {renderNavGroups()}
        </div>

        <div className="pt-4 mt-6 border-t border-slate-200 space-y-2.5">
          <Link
            href="/dashboard"
            className="flex items-center justify-between px-3 py-2 rounded-lg text-xs font-medium text-slate-600 hover:text-slate-900 bg-white border border-slate-200 hover:bg-slate-100/70 transition-colors"
          >
            <span className="flex items-center gap-2">
              <ArrowLeft className="w-3.5 h-3.5 text-slate-400" />
              Customer Workspace
            </span>
          </Link>

          <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-white border border-slate-200">
            <div className="min-w-0">
              <div className="text-xs font-semibold text-slate-900 truncate">
                {session.user.name || "Platform Owner"}
              </div>
              <div className="text-[11px] text-slate-500 truncate">
                {session.user.email}
              </div>
            </div>
            <button
              type="button"
              onClick={() => signOut({ callbackUrl: "/admin/login" })}
              className="p-1.5 rounded-md text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition-colors shrink-0 cursor-pointer"
              title="Sign Out"
              aria-label="Sign Out"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </div>
      </aside>

      {/* Main Content Shell */}
      <div className="flex-1 flex flex-col min-w-0 bg-white">
        {/* Top Utility & Page Header Bar */}
        <header className="sticky top-14 lg:top-0 z-20 bg-white/95 backdrop-blur-xs border-b border-slate-200 px-4 sm:px-6 lg:px-8 py-4">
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
        <main className="flex-1 w-full max-w-7xl min-w-0 mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-6">
          {children}
        </main>
      </div>
    </div>
  );
}
