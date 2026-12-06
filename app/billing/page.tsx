"use client";

import { useEffect, useState } from "react";
import AppLayout from "@/components/AppLayout";
import { formatCurrency } from "@/lib/currency-format";
import {
  CreditCard,
  Clock,
  Check,
  AlertTriangle,
  ShieldCheck,
  MessageSquare,
  Users,
  Smartphone,
  History,
  Mail,
  X,
  CheckCircle2,
} from "lucide-react";

interface PlanItem {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  currency: string;
  monthlyPricePaise: number;
  annualPricePaise: number;
  messageLimit: number;
  whatsappAccountLimit: number;
  teamMemberLimit: number;
  features: string[];
  isPopular: boolean;
}

interface BillingSummary {
  organizationId: string;
  organizationName: string;
  workspaceStatus: string;
  plan: {
    slug: string;
    name: string;
    description: string | null;
    currency: string;
    monthlyPricePaise: number;
    annualPricePaise: number;
    features: string[];
  };
  limits: {
    monthlyMessages: number;
    whatsappAccounts: number;
    teamMembers: number;
  };
  usage: {
    outboundMessagesThisMonth: number;
    remainingMessages: number;
    percentageUsed: number;
    whatsappAccounts: number;
    teamMembers: number;
    resetDate: string;
  };
  trial: {
    status: "none" | "active" | "expired" | "converted" | "ended";
    isTrialing: boolean;
    isExpired: boolean;
    startedAt: string | null;
    endsAt: string | null;
    daysRemaining: number;
    hoursRemaining: number;
    activeNotification: {
      level: "3d" | "1d" | "expired";
      title: string;
      message: string;
    } | null;
  };
  billing: {
    billingCycle: string;
    amountMinor: number;
    currency: string;
    paymentStatus: string;
    subscriptionStatus: string;
    discountPercent: number;
    discountAmountPaise: number;
    currentPeriodStart: string | null;
    currentPeriodEnd: string | null;
    lastPaidAt: string | null;
    invoiceRef: string | null;
  };
  upgradePlans: PlanItem[];
  history: Array<{
    id: string;
    eventType: string;
    previousPlanSlug: string | null;
    newPlanSlug: string | null;
    billingCycle: string | null;
    amountPaise: number;
    currency: string;
    paymentStatus: string | null;
    notes: string | null;
    createdAt: string;
  }>;
}

export default function CustomerBillingPage() {
  const [summary, setSummary] = useState<BillingSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [billingCycleView, setBillingCycleView] = useState<"monthly" | "annual">("monthly");
  const [selectedUpgradePlan, setSelectedUpgradePlan] = useState<PlanItem | null>(null);

  useEffect(() => {
    let active = true;
    async function load() {
      setLoading(true);
      setError(null);
      try {
        const res = await fetch("/api/billing", { cache: "no-store" });
        const data = await res.json();
        if (!active) return;
        if (res.ok && data.success) {
          setSummary(data.billing);
        } else {
          setError(data.error || "Unable to load plan and billing details.");
        }
      } catch {
        if (active) setError("Network error while loading billing details.");
      } finally {
        if (active) setLoading(false);
      }
    }
    load();
    return () => {
      active = false;
    };
  }, []);

  const formatDate = (iso?: string | null) => {
    if (!iso) return "—";
    return new Date(iso).toLocaleDateString("en-IN", {
      day: "numeric",
      month: "short",
      year: "numeric",
    });
  };

  return (
    <AppLayout
      title="Plan & Billing"
      subtitle="View your active subscription, 7-day free trial status, monthly usage limits, and INR upgrade plans"
    >
      <div className="space-y-6 pb-10">
        {error && (
          <div className="p-4 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-200 text-sm flex items-center gap-2.5">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {loading ? (
          <div className="space-y-4">
            <div className="h-28 rounded-2xl bg-slate-200/70 dark:bg-slate-800/60 animate-pulse" />
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="h-32 rounded-2xl bg-slate-200/70 dark:bg-slate-800/60 animate-pulse" />
              <div className="h-32 rounded-2xl bg-slate-200/70 dark:bg-slate-800/60 animate-pulse" />
              <div className="h-32 rounded-2xl bg-slate-200/70 dark:bg-slate-800/60 animate-pulse" />
            </div>
          </div>
        ) : summary ? (
          <>
            {/* Trial Status Notification Banner */}
            {(summary.trial.isTrialing || summary.trial.isExpired) && (
              <div
                className={`p-5 rounded-2xl border flex flex-col sm:flex-row sm:items-center justify-between gap-4 ${
                  summary.trial.isExpired
                    ? "bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-800 text-rose-950 dark:text-rose-100"
                    : summary.trial.activeNotification
                    ? "bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-800 text-amber-950 dark:text-amber-100"
                    : "bg-indigo-50/80 dark:bg-indigo-950/30 border-indigo-200 dark:border-indigo-800 text-slate-900 dark:text-white"
                }`}
              >
                <div className="flex items-start gap-3.5">
                  <div className="w-10 h-10 rounded-xl bg-white/80 dark:bg-slate-900/60 border border-current/15 flex items-center justify-center shrink-0">
                    <Clock className="w-5 h-5" />
                  </div>
                  <div className="space-y-1">
                    <div className="font-bold text-sm">
                      {summary.trial.isExpired
                        ? "Your 7-day free trial has expired"
                        : `${summary.trial.daysRemaining} ${
                            summary.trial.daysRemaining === 1 ? "day" : "days"
                          } remaining in your 7-day free trial`}
                    </div>
                    <p className="text-xs opacity-85 max-w-2xl leading-relaxed">
                      {summary.trial.activeNotification
                        ? summary.trial.activeNotification.message
                        : `Trial started on ${formatDate(summary.trial.startedAt)} and ends on ${formatDate(
                            summary.trial.endsAt
                          )}. We never auto-charge when a trial finishes, and all your data remains intact.`}
                    </p>
                  </div>
                </div>
                <div className="text-xs font-semibold tabular-nums shrink-0 opacity-85">
                  {summary.trial.isExpired ? "Expired: " : "Expires: "}
                  {formatDate(summary.trial.endsAt)}
                </div>
              </div>
            )}

            {/* Current Plan Overview & Usage vs Limits */}
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
              <div className="p-6 rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-[#0c1220] shadow-sm space-y-4">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                    Current Subscription
                  </span>
                  <CreditCard className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                </div>
                <div>
                  <h2 className="text-2xl font-extrabold text-slate-950 dark:text-white">
                    {summary.plan.name}
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                    {summary.organizationName} · Status:{" "}
                    <span className="font-semibold capitalize text-slate-800 dark:text-slate-200">
                      {summary.billing.subscriptionStatus}
                    </span>
                  </p>
                </div>

                <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-2 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="text-slate-500">Current Rate</span>
                    <span className="font-bold text-slate-900 dark:text-white tabular-nums">
                      {summary.trial.isTrialing
                        ? "₹0 (Free Trial)"
                        : formatCurrency(summary.billing.amountMinor, summary.billing.currency)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-slate-500">Billing Cycle</span>
                    <span className="capitalize font-medium text-slate-800 dark:text-slate-200">
                      {summary.billing.billingCycle}
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-slate-500">Payment Status</span>
                    <span className="capitalize font-medium text-slate-800 dark:text-slate-200">
                      {summary.billing.paymentStatus}
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-slate-500">Current Period Ends</span>
                    <span className="font-medium text-slate-800 dark:text-slate-200 tabular-nums">
                      {formatDate(summary.billing.currentPeriodEnd)}
                    </span>
                  </div>
                </div>
              </div>

              {/* Usage vs Limits */}
              <div className="lg:col-span-2 p-6 rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-[#0c1220] shadow-sm space-y-5">
                <div className="flex items-center justify-between">
                  <div>
                    <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                      Workspace Usage vs Plan Limits
                    </h3>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Monthly message allowance resets on {formatDate(summary.usage.resetDate)}
                    </p>
                  </div>
                  <ShieldCheck className="w-5 h-5 text-emerald-600 dark:text-emerald-400" />
                </div>

                <div className="space-y-4">
                  {/* Outbound Messages */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-xs">
                      <span className="flex items-center gap-2 font-semibold text-slate-800 dark:text-slate-200">
                        <MessageSquare className="w-3.5 h-3.5 text-indigo-500" />
                        Outbound Messages (This Month)
                      </span>
                      <span className="font-mono font-semibold tabular-nums text-slate-900 dark:text-white">
                        {summary.usage.outboundMessagesThisMonth.toLocaleString("en-IN")} /{" "}
                        {summary.limits.monthlyMessages.toLocaleString("en-IN")}
                      </span>
                    </div>
                    <div className="h-2.5 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                      <div
                        className={`h-full rounded-full transition-all ${
                          summary.usage.percentageUsed >= 90
                            ? "bg-rose-500"
                            : summary.usage.percentageUsed >= 75
                            ? "bg-amber-500"
                            : "bg-indigo-600"
                        }`}
                        style={{ width: `${Math.min(100, summary.usage.percentageUsed)}%` }}
                      />
                    </div>
                  </div>

                  {/* WhatsApp Accounts */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-xs">
                      <span className="flex items-center gap-2 font-semibold text-slate-800 dark:text-slate-200">
                        <Smartphone className="w-3.5 h-3.5 text-emerald-500" />
                        Connected WhatsApp Numbers
                      </span>
                      <span className="font-mono font-semibold tabular-nums text-slate-900 dark:text-white">
                        {summary.usage.whatsappAccounts} / {summary.limits.whatsappAccounts}
                      </span>
                    </div>
                    <div className="h-2 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                      <div
                        className="h-full rounded-full bg-emerald-500"
                        style={{
                          width: `${Math.min(
                            100,
                            Math.round((summary.usage.whatsappAccounts / Math.max(1, summary.limits.whatsappAccounts)) * 100)
                          )}%`,
                        }}
                      />
                    </div>
                  </div>

                  {/* Team Members */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-xs">
                      <span className="flex items-center gap-2 font-semibold text-slate-800 dark:text-slate-200">
                        <Users className="w-3.5 h-3.5 text-blue-500" />
                        Team Members
                      </span>
                      <span className="font-mono font-semibold tabular-nums text-slate-900 dark:text-white">
                        {summary.usage.teamMembers} / {summary.limits.teamMembers}
                      </span>
                    </div>
                    <div className="h-2 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                      <div
                        className="h-full rounded-full bg-blue-500"
                        style={{
                          width: `${Math.min(
                            100,
                            Math.round((summary.usage.teamMembers / Math.max(1, summary.limits.teamMembers)) * 100)
                          )}%`,
                        }}
                      />
                    </div>
                  </div>
                </div>
              </div>
            </div>

            {/* Upgrade Plans Catalog (INR) */}
            <div className="space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h3 className="text-lg font-bold text-slate-950 dark:text-white">
                    Available Subscription Plans
                  </h3>
                  <p className="text-xs text-slate-500">
                    Transparent Indian Rupee (INR) pricing with zero hidden auto-charges.
                  </p>
                </div>
                <div className="inline-flex items-center p-1 rounded-xl bg-slate-100 dark:bg-slate-800 text-xs font-semibold self-start">
                  <button
                    type="button"
                    onClick={() => setBillingCycleView("monthly")}
                    className={`px-3.5 py-1.5 rounded-lg transition-all cursor-pointer ${
                      billingCycleView === "monthly"
                        ? "bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs"
                        : "text-slate-500"
                    }`}
                  >
                    Monthly
                  </button>
                  <button
                    type="button"
                    onClick={() => setBillingCycleView("annual")}
                    className={`px-3.5 py-1.5 rounded-lg transition-all cursor-pointer ${
                      billingCycleView === "annual"
                        ? "bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs"
                        : "text-slate-500"
                    }`}
                  >
                    Annual (Save ~20%)
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
                {summary.upgradePlans.map((plan) => {
                  const isCurrent =
                    plan.slug === summary.plan.slug && !summary.trial.isTrialing && !summary.trial.isExpired;
                  const pricePaise =
                    billingCycleView === "annual" ? plan.annualPricePaise : plan.monthlyPricePaise;

                  return (
                    <div
                      key={plan.id}
                      className={`p-5 rounded-2xl border flex flex-col justify-between bg-white dark:bg-[#0c1220] transition-all ${
                        plan.isPopular
                          ? "border-indigo-500 ring-1 ring-indigo-500/20 shadow-md"
                          : "border-slate-200 dark:border-slate-800 shadow-sm"
                      }`}
                    >
                      <div className="space-y-4">
                        <div className="flex items-center justify-between gap-2">
                          <h4 className="font-bold text-base text-slate-950 dark:text-white">
                            {plan.name}
                          </h4>
                          {plan.isPopular && (
                            <span className="text-[10px] font-bold uppercase tracking-wider text-indigo-600 dark:text-indigo-400">
                              Recommended
                            </span>
                          )}
                        </div>
                        {plan.description && (
                          <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                            {plan.description}
                          </p>
                        )}
                        <div className="pt-1">
                          <span className="text-2xl font-black text-slate-950 dark:text-white tabular-nums">
                            {formatCurrency(pricePaise, plan.currency)}
                          </span>
                          <span className="text-xs text-slate-500 ml-1">
                            /{billingCycleView === "annual" ? "year" : "month"}
                          </span>
                        </div>

                        <ul className="space-y-2 pt-3 border-t border-slate-100 dark:border-slate-800 text-xs text-slate-600 dark:text-slate-300">
                          <li className="flex items-start gap-2">
                            <Check className="w-3.5 h-3.5 text-emerald-500 shrink-0 mt-0.5" />
                            <span className="tabular-nums">
                              {plan.messageLimit.toLocaleString("en-IN")} outbound messages / mo
                            </span>
                          </li>
                          <li className="flex items-start gap-2">
                            <Check className="w-3.5 h-3.5 text-emerald-500 shrink-0 mt-0.5" />
                            <span>
                              {plan.whatsappAccountLimit} WhatsApp{" "}
                              {plan.whatsappAccountLimit === 1 ? "number" : "numbers"}
                            </span>
                          </li>
                          <li className="flex items-start gap-2">
                            <Check className="w-3.5 h-3.5 text-emerald-500 shrink-0 mt-0.5" />
                            <span>Up to {plan.teamMemberLimit} team members</span>
                          </li>
                          {plan.features.slice(0, 3).map((feat, idx) => (
                            <li key={idx} className="flex items-start gap-2">
                              <Check className="w-3.5 h-3.5 text-emerald-500 shrink-0 mt-0.5" />
                              <span>{feat}</span>
                            </li>
                          ))}
                        </ul>
                      </div>

                      <div className="pt-5">
                        {isCurrent ? (
                          <div className="w-full py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 text-xs font-semibold text-center flex items-center justify-center gap-1.5">
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500" />
                            Active Plan
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setSelectedUpgradePlan(plan)}
                            className={`w-full py-2.5 rounded-xl text-xs font-semibold transition-colors cursor-pointer ${
                              plan.isPopular
                                ? "bg-indigo-600 hover:bg-indigo-700 text-white"
                                : "bg-slate-900 dark:bg-white text-white dark:text-slate-900 hover:opacity-90"
                            }`}
                          >
                            Request {plan.name} Upgrade
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Subscription History */}
            <div className="p-6 rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-[#0c1220] shadow-sm space-y-4">
              <div className="flex items-center gap-2">
                <History className="w-4 h-4 text-slate-500" />
                <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                  Subscription & Trial History
                </h3>
              </div>

              {summary.history.length === 0 ? (
                <p className="text-xs text-slate-500 py-4">
                  No subscription events recorded yet for this workspace.
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-slate-800 text-[11px] uppercase tracking-wider text-slate-500">
                        <th className="py-2.5 pr-4 font-semibold">Date</th>
                        <th className="py-2.5 pr-4 font-semibold">Event</th>
                        <th className="py-2.5 pr-4 font-semibold">Plan</th>
                        <th className="py-2.5 pr-4 font-semibold">Amount</th>
                        <th className="py-2.5 font-semibold">Details</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                      {summary.history.map((item) => (
                        <tr key={item.id}>
                          <td className="py-3 pr-4 text-slate-500 tabular-nums whitespace-nowrap">
                            {formatDate(item.createdAt)}
                          </td>
                          <td className="py-3 pr-4 font-semibold text-slate-800 dark:text-slate-200 whitespace-nowrap">
                            {item.eventType.replace(/_/g, " ")}
                          </td>
                          <td className="py-3 pr-4 capitalize text-slate-700 dark:text-slate-300">
                            {item.newPlanSlug || "—"}
                          </td>
                          <td className="py-3 pr-4 font-semibold tabular-nums text-slate-900 dark:text-white">
                            {formatCurrency(item.amountPaise, item.currency)}
                          </td>
                          <td className="py-3 text-slate-500 max-w-md truncate">
                            {item.notes || "—"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </>
        ) : null}
      </div>

      {/* Honest Upgrade Request Modal (does not fake payment completion) */}
      {selectedUpgradePlan && summary && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white dark:bg-[#0c1220] border border-slate-200 dark:border-slate-800 rounded-2xl max-w-md w-full p-6 shadow-xl space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-base font-bold text-slate-950 dark:text-white">
                  Request Upgrade to {selectedUpgradePlan.name}
                </h3>
                <p className="text-xs text-slate-500 mt-1">
                  Manual invoice & UPI / bank transfer activation — no automated card charging.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedUpgradePlan(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-2 text-xs">
              <div className="flex justify-between">
                <span className="text-slate-500">Workspace</span>
                <span className="font-semibold text-slate-900 dark:text-white">
                  {summary.organizationName}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Workspace ID</span>
                <span className="font-mono text-slate-700 dark:text-slate-300">
                  {summary.organizationId}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Selected Plan</span>
                <span className="font-semibold text-slate-900 dark:text-white">
                  {selectedUpgradePlan.name} ({billingCycleView})
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Estimated Total</span>
                <span className="font-bold text-slate-900 dark:text-white tabular-nums">
                  {formatCurrency(
                    billingCycleView === "annual"
                      ? selectedUpgradePlan.annualPricePaise
                      : selectedUpgradePlan.monthlyPricePaise,
                    selectedUpgradePlan.currency
                  )}
                </span>
              </div>
            </div>

            <p className="text-xs text-slate-500 leading-relaxed">
              Your plan will be activated by our billing team once payment confirmation is received.
              Online self-serve checkout is not enabled yet, so nothing has been charged.
            </p>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setSelectedUpgradePlan(null)}
                className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                Close
              </button>
              <a
                href={`mailto:support@wafilow.in?subject=${encodeURIComponent(
                  `Wafilow Upgrade Request: ${selectedUpgradePlan.name} (${billingCycleView})`
                )}&body=${encodeURIComponent(
                  `Hello Wafilow Billing Team,\n\nPlease share invoice and activation details for:\n- Workspace: ${summary.organizationName} (${summary.organizationId})\n- Plan: ${selectedUpgradePlan.name} (${billingCycleView})\n- Price: ${formatCurrency(
                    billingCycleView === "annual"
                      ? selectedUpgradePlan.annualPricePaise
                      : selectedUpgradePlan.monthlyPricePaise,
                    selectedUpgradePlan.currency
                  )}\n`
                )}`}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold transition-colors"
              >
                <Mail className="w-3.5 h-3.5" />
                Email Billing Team
              </a>
            </div>
          </div>
        </div>
      )}
    </AppLayout>
  );
}
