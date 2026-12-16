"use client";

import { useState, useEffect, Suspense } from "react";
import { useRouter } from "next/navigation";
import { signIn } from "next-auth/react";
import Link from "next/link";
import { ArrowRight, Eye, EyeOff, AlertCircle, AlertTriangle, Loader2, CheckCircle2 } from "lucide-react";
import { COUNTRY_CALLING_CODES, normalizePhoneToE164 } from "@/lib/phone";

function SignupForm() {
  const router = useRouter();

  const [name, setName] = useState("");
  const [organizationName, setOrganizationName] = useState("");
  const [email, setEmail] = useState("");
  const [countryDialCode, setCountryDialCode] = useState("+91");
  const [phoneInput, setPhoneInput] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [agreedToTerms, setAgreedToTerms] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [registrationPausedMsg, setRegistrationPausedMsg] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    async function checkStatus() {
      try {
        const res = await fetch("/api/platform/status");
        if (!res.ok) return;
        const data = await res.json();
        if (!active) return;
        if (data?.maintenanceMode || data?.registrationPaused) {
          setRegistrationPausedMsg(
            data.maintenanceMessage ||
              "New account registration is temporarily paused during scheduled maintenance."
          );
        }
      } catch {
        // Soft fail
      }
    }
    checkStatus();
    return () => {
      active = false;
    };
  }, []);

  const selectedCountry =
    COUNTRY_CALLING_CODES.find((c) => c.dialCode === countryDialCode) || COUNTRY_CALLING_CODES[0];
  const phonePreview = phoneInput.trim()
    ? normalizePhoneToE164(phoneInput, countryDialCode)
    : null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!agreedToTerms) {
      setError("Please agree to the Terms of Service and Privacy Policy to continue.");
      return;
    }

    if (!name.trim()) {
      setError("Full name is required.");
      return;
    }

    const phoneValidation = normalizePhoneToE164(phoneInput, countryDialCode);
    if (!phoneValidation.valid) {
      setError(phoneValidation.error || "Please enter a valid international phone number.");
      return;
    }

    if (password.length < 6) {
      setError("Password must be at least 6 characters long.");
      return;
    }

    if (password !== confirmPassword) {
      setError("Password and confirm password must match.");
      return;
    }

    setIsSubmitting(true);

    try {
      const res = await fetch("/api/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: name.trim(),
          organizationName: organizationName.trim() || undefined,
          email: email.trim().toLowerCase(),
          phoneCountryCode: phoneValidation.countryCode,
          phoneNumber: phoneValidation.e164,
          password,
          confirmPassword,
        }),
      });

      const data = await res.json().catch(() => ({}));

      if (!res.ok || !data.success) {
        setError(data.error || "Failed to create account. Please try again.");
        setIsSubmitting(false);
        return;
      }

      const loginRes = await signIn("credentials", {
        email: email.trim().toLowerCase(),
        password,
        redirect: false,
        callbackUrl: "/dashboard",
      });

      if (!loginRes || loginRes.error || !loginRes.ok) {
        router.push("/login?registered=true");
        return;
      }

      router.push("/dashboard");
      router.refresh();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Error";
      setError(`Registration error: ${msg}`);
      setIsSubmitting(false);
    }
  };

  return (
    <div className="w-full max-w-[480px] p-6 sm:p-9 rounded-3xl bg-white dark:bg-[#0c1220] border border-slate-200/80 dark:border-slate-800/80 shadow-2xl backdrop-blur-xl transition-all">
      <div className="flex flex-col items-center text-center mb-6">
        <Link href="/" className="inline-flex items-center gap-2.5 mb-4 group">
          <div className="w-11 h-11 rounded-2xl bg-gradient-to-tr from-indigo-700 via-indigo-600 to-violet-500 flex items-center justify-center text-white font-extrabold text-xl shadow-md group-hover:scale-105 transition-transform">
            W
          </div>
          <span className="text-2xl font-black tracking-tight text-slate-950 dark:text-white">
            Wafilow
          </span>
        </Link>
        <h1 className="text-2xl font-black tracking-tight text-slate-950 dark:text-white">
          Create Your Account
        </h1>
        <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 font-medium">
          Start your 7-day free trial today.
        </p>
      </div>

      {registrationPausedMsg && (
        <div className="mb-5 p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-800 text-amber-900 dark:text-amber-200 text-xs flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
          <span>{registrationPausedMsg}</span>
        </div>
      )}

      {error && (
        <div className="mb-5 p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900 text-rose-700 dark:text-rose-300 text-xs flex items-start gap-2 animate-in fade-in">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-3.5">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
              Full name
            </label>
            <input
              type="text"
              required
              placeholder="Aarav Sharma"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full px-3.5 py-2.5 text-xs sm:text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-900/60 text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-600 transition-all"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
              Business name
            </label>
            <input
              type="text"
              placeholder="Acme Retail Pvt Ltd"
              value={organizationName}
              onChange={(e) => setOrganizationName(e.target.value)}
              className="w-full px-3.5 py-2.5 text-xs sm:text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-900/60 text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-600 transition-all"
            />
          </div>
        </div>

        <div>
          <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
            Email address
          </label>
          <input
            type="email"
            required
            autoComplete="email"
            placeholder="you@company.com"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="w-full px-3.5 py-2.5 text-xs sm:text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-900/60 text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-600 transition-all"
          />
        </div>

        <div>
          <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
            Phone number
          </label>
          <div className="flex gap-2">
            <select
              aria-label="Country calling code"
              value={countryDialCode}
              onChange={(e) => setCountryDialCode(e.target.value)}
              className="w-[140px] shrink-0 px-2.5 py-2.5 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-900/60 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-600 tabular-nums"
            >
              {COUNTRY_CALLING_CODES.map((c) => (
                <option key={`${c.iso2}-${c.dialCode}`} value={c.dialCode}>
                  {c.iso2} ({c.dialCode}) — {c.name}
                </option>
              ))}
            </select>
            <input
              type="tel"
              required
              autoComplete="tel-national"
              placeholder={selectedCountry.placeholder}
              value={phoneInput}
              onChange={(e) => setPhoneInput(e.target.value)}
              className="flex-1 min-w-0 px-3.5 py-2.5 text-xs sm:text-sm font-mono tabular-nums rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-900/60 text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-600 transition-all"
            />
          </div>
          <div className="mt-1 flex items-center justify-between gap-2 text-[11px]">
            {phonePreview ? (
              phonePreview.valid ? (
                <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400 font-mono tabular-nums">
                  <CheckCircle2 className="w-3 h-3 shrink-0" />
                  Normalized: {phonePreview.e164}
                </span>
              ) : (
                <span className="text-amber-600 dark:text-amber-400">
                  {phonePreview.error}
                </span>
              )
            ) : (
              <span className="text-slate-400">
                Account contact only — connect your WhatsApp Business API number later in Settings.
              </span>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
              Password (min. 6 chars)
            </label>
            <div className="relative">
              <input
                type={showPassword ? "text" : "password"}
                required
                autoComplete="new-password"
                placeholder="••••••••••••"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full px-3.5 pr-10 py-2.5 text-xs sm:text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-900/60 text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-600 transition-all"
              />
              <button
                type="button"
                onClick={() => setShowPassword(!showPassword)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
                title={showPassword ? "Hide password" : "Show password"}
              >
                {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
              Confirm password
            </label>
            <input
              type={showPassword ? "text" : "password"}
              required
              autoComplete="new-password"
              placeholder="••••••••••••"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              className="w-full px-3.5 py-2.5 text-xs sm:text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-900/60 text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-600 transition-all"
            />
          </div>
        </div>

        <div className="flex items-center gap-2.5 pt-1">
          <input
            id="termsCheckbox"
            type="checkbox"
            checked={agreedToTerms}
            onChange={(e) => setAgreedToTerms(e.target.checked)}
            className="w-4 h-4 rounded text-indigo-600 border-slate-300 dark:border-slate-700 focus:ring-indigo-500 cursor-pointer"
          />
          <label htmlFor="termsCheckbox" className="text-xs text-slate-600 dark:text-slate-400 select-none cursor-pointer">
            I agree to the{" "}
            <Link href="/terms" className="text-indigo-600 dark:text-indigo-400 hover:underline font-semibold">
              Terms
            </Link>{" "}
            and{" "}
            <Link href="/privacy-policy" className="text-indigo-600 dark:text-indigo-400 hover:underline font-semibold">
              Privacy Policy
            </Link>
          </label>
        </div>

        <button
          type="submit"
          disabled={isSubmitting || Boolean(registrationPausedMsg)}
          className="w-full py-3.5 px-4 rounded-xl bg-gradient-to-r from-indigo-600 via-indigo-600 to-violet-600 hover:from-indigo-700 hover:to-violet-700 disabled:opacity-50 text-white font-bold text-sm shadow-md shadow-indigo-600/20 transition-all flex items-center justify-center gap-2 mt-2 cursor-pointer"
        >
          {isSubmitting ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>Creating your account...</span>
            </>
          ) : registrationPausedMsg ? (
            <span>Registration Temporarily Paused</span>
          ) : (
            <>
              <span>Create Account</span>
              <ArrowRight className="w-4 h-4" />
            </>
          )}
        </button>
      </form>

      <div className="mt-6 text-center text-xs text-slate-500 dark:text-slate-400">
        Already have an account?{" "}
        <Link
          href="/login"
          className="text-indigo-600 dark:text-indigo-400 hover:underline font-bold"
        >
          Login
        </Link>
      </div>
    </div>
  );
}

export default function SignupPage() {
  return (
    <div className="min-h-screen flex items-center justify-center p-4 bg-slate-50/80 dark:bg-[#070b12] text-slate-900 dark:text-slate-100 antialiased">
      <Suspense
        fallback={
          <div className="w-full max-w-[480px] p-8 rounded-3xl bg-white dark:bg-[#0c1220] border border-slate-200 dark:border-slate-800 shadow-xl flex items-center justify-center py-20">
            <Loader2 className="w-7 h-7 animate-spin text-indigo-600" />
          </div>
        }
      >
        <SignupForm />
      </Suspense>
    </div>
  );
}
