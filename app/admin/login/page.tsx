"use client";

import { Suspense, useState } from "react";
import { signIn, signOut, useSession } from "next-auth/react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import { ShieldCheck, Lock, Mail, ArrowLeft, AlertCircle } from "lucide-react";
import { sanitizeAdminLoginCallbackUrl } from "@/lib/admin-dashboard-helpers";

function AdminLoginForm() {
  const searchParams = useSearchParams();
  const { update: updateSession } = useSession();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const targetDestination = sanitizeAdminLoginCallbackUrl(
    searchParams.get("callbackUrl")
  );

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loading) return;
    setLoading(true);
    setError(null);

    try {
      const res = await signIn("credentials", {
        redirect: false,
        email: email.trim().toLowerCase(),
        password,
        isAdminPortal: "true",
      });

      if (!res || res.error || !res.ok) {
        if (res?.error && res.error !== "CredentialsSignin") {
          setError(res.error);
        } else {
          setError("Invalid credentials or insufficient Platform Owner clearance.");
        }
        setLoading(false);
        return;
      }

      // Verify authoritative server session role before entering admin console
      const sessionRes = await fetch("/api/auth/session", { cache: "no-store" });
      if (!sessionRes.ok) {
        setError("Unable to verify administrator session. Please try again.");
        setLoading(false);
        return;
      }

      const session = await sessionRes.json().catch(() => null);

      if (session?.user?.role !== "super_admin") {
        await signOut({ redirect: false }).catch(() => undefined);
        setError(
          "Access restricted. The account credentials provided do not have Super Admin clearance."
        );
        setLoading(false);
        return;
      }

      // Refresh client SessionProvider if mounted, then perform a clean navigation so the fresh cookie is applied immediately
      try {
        await updateSession();
      } catch {
        // Proceed with full navigation which hydrates session from the authoritative HTTP-only cookie
      }

      window.location.assign(targetDestination);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Sign-in error occurred.");
      setLoading(false);
    }
  };

  return (
    <div className="w-full max-w-md bg-white border border-slate-200 rounded-2xl p-6 sm:p-8 space-y-6 shadow-sm">
      <div className="text-center space-y-2">
        <div className="w-11 h-11 rounded-xl bg-orange-600 text-white flex items-center justify-center mx-auto">
          <ShieldCheck className="w-5 h-5" />
        </div>
        <h1 className="text-xl font-bold tracking-tight text-slate-900">
          Wafilow Platform Admin
        </h1>
        <p className="text-xs text-slate-500">
          Sign in with your Platform Owner credentials to manage organizations, trials, and INR billing
        </p>
      </div>

      {error && (
        <div
          role="alert"
          className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs flex items-start gap-2.5"
        >
          <AlertCircle className="w-4 h-4 shrink-0 text-rose-600 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-4">
        <div>
          <label className="text-xs font-semibold text-slate-700 block mb-1.5">
            Owner Email
          </label>
          <div className="relative">
            <Mail className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="owner@domain.com"
              className="w-full pl-9 pr-3 py-2.5 rounded-lg text-sm bg-white border border-slate-300 text-slate-900 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-orange-500/30 focus:border-orange-600"
            />
          </div>
        </div>

        <div>
          <label className="text-xs font-semibold text-slate-700 block mb-1.5">
            Password
          </label>
          <div className="relative">
            <Lock className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              type="password"
              required
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••••••"
              className="w-full pl-9 pr-3 py-2.5 rounded-lg text-sm bg-white border border-slate-300 text-slate-900 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-orange-500/30 focus:border-orange-600"
            />
          </div>
        </div>

        <button
          type="submit"
          disabled={loading}
          aria-busy={loading}
          className="w-full min-h-[44px] py-2.5 rounded-lg text-xs font-semibold bg-orange-600 hover:bg-orange-700 text-white transition-colors cursor-pointer disabled:opacity-50"
        >
          {loading ? "Verifying Authorization..." : "Sign In to Admin Console"}
        </button>
      </form>

      <div className="pt-3 text-center border-t border-slate-100">
        <Link
          href="/dashboard"
          className="inline-flex items-center gap-1.5 text-xs text-slate-500 hover:text-slate-900 transition-colors py-1"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          <span>Return to Customer App</span>
        </Link>
      </div>
    </div>
  );
}

export default function AdminLoginPage() {
  return (
    <div className="min-h-[100dvh] w-full overflow-x-clip bg-slate-50 text-slate-900 flex flex-col justify-center items-center p-4">
      <Suspense
        fallback={
          <div className="w-full max-w-md bg-white border border-slate-200 rounded-2xl p-8 text-center text-xs text-slate-500 shadow-sm">
            Loading Admin Console sign-in...
          </div>
        }
      >
        <AdminLoginForm />
      </Suspense>
    </div>
  );
}
