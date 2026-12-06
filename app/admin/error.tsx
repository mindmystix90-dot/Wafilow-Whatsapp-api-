"use client";

import { useEffect } from "react";
import Link from "next/link";
import { AlertTriangle, RefreshCw, ShieldCheck, LayoutDashboard } from "lucide-react";

export default function AdminErrorBoundary({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("[Admin Error Boundary]", error?.message || "Unexpected admin error", {
      digest: error?.digest,
    });
  }, [error]);

  return (
    <div className="min-h-[100dvh] bg-slate-50 text-slate-900 flex items-center justify-center p-4">
      <div className="max-w-md w-full bg-white border border-slate-200 rounded-2xl p-6 sm:p-8 text-center space-y-4 shadow-sm">
        <div className="w-12 h-12 rounded-xl bg-rose-50 border border-rose-200 text-rose-600 flex items-center justify-center mx-auto">
          <AlertTriangle className="w-6 h-6" />
        </div>

        <div className="space-y-1">
          <h1 className="text-lg font-bold text-slate-900">
            Admin view failed to load
          </h1>
          <p className="text-xs text-slate-500 leading-relaxed">
            An unexpected error interrupted this Super Admin page. Your session and data were not modified.
          </p>
        </div>

        {error?.digest && (
          <p className="text-[11px] font-mono text-slate-500 bg-slate-50 py-1.5 px-3 rounded-lg border border-slate-200">
            Reference: {error.digest}
          </p>
        )}

        <div className="pt-2 flex flex-col sm:flex-row gap-2 justify-center">
          <button
            type="button"
            onClick={() => reset()}
            className="inline-flex items-center justify-center gap-2 px-4 min-h-[44px] rounded-lg text-xs font-semibold bg-orange-600 hover:bg-orange-700 text-white transition-colors cursor-pointer"
          >
            <RefreshCw className="w-4 h-4" />
            Try Again
          </button>
          <Link
            href="/admin/dashboard"
            className="inline-flex items-center justify-center gap-2 px-4 min-h-[44px] rounded-lg text-xs font-semibold bg-slate-100 hover:bg-slate-200 text-slate-700 transition-colors"
          >
            <LayoutDashboard className="w-4 h-4" />
            Dashboard
          </Link>
          <Link
            href="/admin/login"
            className="inline-flex items-center justify-center gap-2 px-4 min-h-[44px] rounded-lg text-xs font-semibold bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 transition-colors"
          >
            <ShieldCheck className="w-4 h-4" />
            Sign In
          </Link>
        </div>
      </div>
    </div>
  );
}
