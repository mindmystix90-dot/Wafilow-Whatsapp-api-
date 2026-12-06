"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import AdminLayout from "@/components/AdminLayout";
import {
  AdminAlert,
  AdminBadge,
  AdminConfirmModal,
  AdminEmptyState,
  AdminModal,
  AdminPagination,
  AdminSkeletonRows,
} from "@/components/admin/AdminUI";
import { formatCurrency, majorToMinorUnits, minorToMajorUnits } from "@/lib/currency-format";
import {
  CreditCard,
  Search,
  RefreshCw,
  Plus,
  Edit3,
  Clock,
  History,
  Settings2,
  CheckCircle2,
  Ban,
} from "lucide-react";

interface TrialInfo {
  status: "none" | "active" | "expired" | "converted" | "ended";
  isTrialing: boolean;
  isExpired: boolean;
  startedAt: string | null;
  endsAt: string | null;
  daysRemaining: number;
  extendedCount: number;
}

interface SubscriptionItem {
  id: string;
  organizationId: string;
  organizationName: string;
  status: string;
  planTier: string;
  subscriptionPlanId: string | null;
  monthlyLimit: number;
  billingCycle: string;
  amountCents: number;
  currency: string;
  paymentStatus: string;
  subscriptionStatus: string;
  paymentMethod: string;
  discountPercent: number;
  discountAmountPaise: number;
  discountNotes: string | null;
  invoiceRef: string | null;
  notes: string | null;
  currentPeriodStart: string;
  currentPeriodEnd: string;
  lastPaidAt: string | null;
  trial: TrialInfo;
  createdAt: string;
}

interface PlanCatalogItem {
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
  isActive: boolean;
  isPopular: boolean;
  sortOrder: number;
}

interface HistoryRow {
  id: string;
  eventType: string;
  previousPlanSlug: string | null;
  newPlanSlug: string | null;
  billingCycle: string | null;
  amountPaise: number;
  discountPercent: number;
  currency: string;
  paymentStatus: string | null;
  periodEnd: string | null;
  notes: string | null;
  actorEmail: string | null;
  createdAt: string;
}

const PAGE_SIZE = 10;

export default function AdminSubscriptionsPage() {
  const [activeTab, setActiveTab] = useState<"subscriptions" | "plans">("subscriptions");
  const [subscriptions, setSubscriptions] = useState<SubscriptionItem[]>([]);
  const [plans, setPlans] = useState<PlanCatalogItem[]>([]);
  const [defaultCurrency, setDefaultCurrency] = useState("INR");
  const [supportedCurrencies, setSupportedCurrencies] = useState<string[]>(["INR", "USD", "EUR", "GBP"]);
  const [loading, setLoading] = useState(true);
  const [billingSchemaReady, setBillingSchemaReady] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  // Filters & Pagination
  const [search, setSearch] = useState("");
  const [planFilter, setPlanFilter] = useState("all");
  const [trialFilter, setTrialFilter] = useState("all");
  const [page, setPage] = useState(1);

  // Manage Subscription Modal
  const [editingSub, setEditingSub] = useState<SubscriptionItem | null>(null);
  const [subPlanTier, setSubPlanTier] = useState("starter");
  const [subMonthlyLimit, setSubMonthlyLimit] = useState(5000);
  const [subStatus, setSubStatus] = useState<"active" | "suspended">("active");
  const [subBillingCycle, setSubBillingCycle] = useState("monthly");
  const [subAmountMajor, setSubAmountMajor] = useState("499");
  const [subCurrency, setSubCurrency] = useState("INR");
  const [subPaymentStatus, setSubPaymentStatus] = useState("pending");
  const [subPaymentMethod, setSubPaymentMethod] = useState("manual");
  const [subDiscountPercent, setSubDiscountPercent] = useState("0");
  const [subDiscountMajor, setSubDiscountMajor] = useState("0");
  const [subDiscountNotes, setSubDiscountNotes] = useState("");
  const [subExtendDays, setSubExtendDays] = useState("0");
  const [subInvoiceRef, setSubInvoiceRef] = useState("");
  const [subNotes, setSubNotes] = useState("");
  const [savingSub, setSavingSub] = useState(false);

  // Trial Control Modal
  const [trialTarget, setTrialTarget] = useState<SubscriptionItem | null>(null);
  const [trialAction, setTrialAction] = useState<"extend" | "end" | "activate_paid">("extend");
  const [trialExtendDays, setTrialExtendDays] = useState("7");
  const [trialConvertPlan, setTrialConvertPlan] = useState("starter");
  const [trialConvertCycle, setTrialConvertCycle] = useState<"monthly" | "annual">("monthly");
  const [trialConvertPaymentStatus, setTrialConvertPaymentStatus] = useState<"paid" | "pending">("paid");
  const [trialNotes, setTrialNotes] = useState("");
  const [savingTrial, setSavingTrial] = useState(false);

  // History Modal
  const [historyTarget, setHistoryTarget] = useState<SubscriptionItem | null>(null);
  const [historyRows, setHistoryRows] = useState<HistoryRow[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);

  // Plan CRUD Modal
  const [planModalOpen, setPlanModalOpen] = useState(false);
  const [editingPlan, setEditingPlan] = useState<PlanCatalogItem | null>(null);
  const [planSlug, setPlanSlug] = useState("");
  const [planName, setPlanName] = useState("");
  const [planDesc, setPlanDesc] = useState("");
  const [planCurrency, setPlanCurrency] = useState("INR");
  const [planMonthlyMajor, setPlanMonthlyMajor] = useState("499");
  const [planAnnualMajor, setPlanAnnualMajor] = useState("4790");
  const [planMsgLimit, setPlanMsgLimit] = useState("5000");
  const [planWaLimit, setPlanWaLimit] = useState("1");
  const [planTeamLimit, setPlanTeamLimit] = useState("3");
  const [planFeaturesText, setPlanFeaturesText] = useState("");
  const [planIsPopular, setPlanIsPopular] = useState(false);
  const [savingPlan, setSavingPlan] = useState(false);

  // Confirm Deactivate/Activate Plan
  const [confirmPlanToggle, setConfirmPlanToggle] = useState<PlanCatalogItem | null>(null);
  const [togglingPlan, setTogglingPlan] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [subRes, planRes] = await Promise.all([
        fetch("/api/admin/subscriptions", { cache: "no-store" }),
        fetch("/api/admin/plans?includeInactive=true", { cache: "no-store" }),
      ]);
      const [subData, planData] = await Promise.all([subRes.json(), planRes.json()]);

      if (subRes.ok && subData.success) {
        setSubscriptions(subData.subscriptions || []);
        if (typeof subData.billingSchemaReady === "boolean") {
          setBillingSchemaReady(subData.billingSchemaReady);
        }
        if (subData.defaultCurrency) setDefaultCurrency(subData.defaultCurrency);
      } else {
        setError(subData.error || "Unable to load subscriptions.");
      }

      if (planRes.ok && planData.success) {
        setPlans(planData.plans || []);
        if (planData.defaultCurrency) setDefaultCurrency(planData.defaultCurrency);
        if (Array.isArray(planData.supportedCurrencies)) {
          setSupportedCurrencies(planData.supportedCurrencies);
        }
      }
    } catch {
      setError("Network error while loading billing and plan catalog.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    Promise.resolve().then(() => {
      if (active) loadAll();
    });
    return () => {
      active = false;
    };
  }, [loadAll]);

  const filteredSubs = useMemo(() => {
    return subscriptions.filter((sub) => {
      if (search.trim()) {
        const q = search.trim().toLowerCase();
        if (
          !sub.organizationName.toLowerCase().includes(q) &&
          !sub.organizationId.toLowerCase().includes(q) &&
          !(sub.invoiceRef || "").toLowerCase().includes(q)
        ) {
          return false;
        }
      }
      if (planFilter !== "all" && sub.planTier.toLowerCase() !== planFilter) {
        return false;
      }
      if (trialFilter === "active_trial" && !sub.trial.isTrialing) return false;
      if (trialFilter === "expired_trial" && !sub.trial.isExpired) return false;
      if (trialFilter === "paid" && (sub.trial.isTrialing || sub.trial.isExpired)) return false;
      return true;
    });
  }, [subscriptions, search, planFilter, trialFilter]);

  const paginatedSubs = useMemo(() => {
    const start = (page - 1) * PAGE_SIZE;
    return filteredSubs.slice(start, start + PAGE_SIZE);
  }, [filteredSubs, page]);

  const openManageSub = (sub: SubscriptionItem) => {
    setEditingSub(sub);
    setSubPlanTier(sub.planTier || "starter");
    setSubMonthlyLimit(sub.monthlyLimit);
    setSubStatus(sub.status === "suspended" ? "suspended" : "active");
    setSubBillingCycle(sub.billingCycle || "monthly");
    setSubAmountMajor(String(minorToMajorUnits(sub.amountCents)));
    setSubCurrency(sub.currency || defaultCurrency);
    setSubPaymentStatus(sub.paymentStatus || "pending");
    setSubPaymentMethod(sub.paymentMethod || "manual");
    setSubDiscountPercent(String(sub.discountPercent || 0));
    setSubDiscountMajor(String(minorToMajorUnits(sub.discountAmountPaise || 0)));
    setSubDiscountNotes(sub.discountNotes || "");
    setSubExtendDays("0");
    setSubInvoiceRef(sub.invoiceRef || "");
    setSubNotes(sub.notes || "");
  };

  const handlePlanSelectionInSubModal = (slug: string) => {
    setSubPlanTier(slug);
    const matched = plans.find((p) => p.slug === slug);
    if (matched) {
      setSubMonthlyLimit(matched.messageLimit);
      setSubCurrency(matched.currency);
      const baseMinor =
        subBillingCycle === "annual" ? matched.annualPricePaise : matched.monthlyPricePaise;
      setSubAmountMajor(String(minorToMajorUnits(baseMinor)));
    }
  };

  const handleSaveSubscription = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingSub) return;
    setSavingSub(true);
    setError(null);
    try {
      const matchedPlan = plans.find((p) => p.slug === subPlanTier);
      const res = await fetch(`/api/admin/subscriptions/${editingSub.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          planTier: subPlanTier,
          subscriptionPlanId: matchedPlan?.id || null,
          monthlyLimit: Number(subMonthlyLimit),
          status: subStatus,
          billingCycle: subBillingCycle,
          amountCents: majorToMinorUnits(Number(subAmountMajor) || 0),
          currency: subCurrency,
          paymentStatus: subPaymentStatus,
          paymentMethod: subPaymentMethod,
          discountPercent: Number(subDiscountPercent) || 0,
          discountAmountPaise: majorToMinorUnits(Number(subDiscountMajor) || 0),
          discountNotes: subDiscountNotes || null,
          extendDays: Number(subExtendDays) > 0 ? Number(subExtendDays) : undefined,
          invoiceRef: subInvoiceRef || null,
          notes: subNotes || null,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setError(data.error || "Failed to update subscription.");
      } else {
        setSuccess(data.message || "Subscription updated.");
        setEditingSub(null);
        await loadAll();
      }
    } catch {
      setError("Network error while updating subscription.");
    } finally {
      setSavingSub(false);
    }
  };

  const openTrialModal = (sub: SubscriptionItem) => {
    setTrialTarget(sub);
    setTrialAction(sub.trial.isExpired ? "activate_paid" : "extend");
    setTrialExtendDays("7");
    setTrialConvertPlan(sub.planTier || "starter");
    setTrialConvertCycle("monthly");
    setTrialConvertPaymentStatus("paid");
    setTrialNotes("");
  };

  const handleTrialSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!trialTarget) return;
    setSavingTrial(true);
    setError(null);
    try {
      const payload: Record<string, unknown> = {
        action: trialAction,
        notes: trialNotes || null,
      };
      if (trialAction === "extend") {
        payload.additionalDays = Number(trialExtendDays) || 7;
      } else if (trialAction === "activate_paid") {
        payload.planSlug = trialConvertPlan;
        payload.billingCycle = trialConvertCycle;
        payload.paymentStatus = trialConvertPaymentStatus;
      }

      const res = await fetch(`/api/admin/trials/${trialTarget.organizationId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setError(data.error || "Unable to apply trial action.");
      } else {
        setSuccess(data.message || "Trial updated successfully.");
        setTrialTarget(null);
        await loadAll();
      }
    } catch {
      setError("Network error while updating trial.");
    } finally {
      setSavingTrial(false);
    }
  };

  const openHistoryModal = async (sub: SubscriptionItem) => {
    setHistoryTarget(sub);
    setHistoryRows([]);
    setLoadingHistory(true);
    try {
      const res = await fetch(`/api/admin/subscriptions/${sub.organizationId}`, {
        cache: "no-store",
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setHistoryRows(data.history || []);
      }
    } catch {
      setHistoryRows([]);
    } finally {
      setLoadingHistory(false);
    }
  };

  const openCreatePlanModal = () => {
    setEditingPlan(null);
    setPlanSlug("");
    setPlanName("");
    setPlanDesc("");
    setPlanCurrency(defaultCurrency);
    setPlanMonthlyMajor("999");
    setPlanAnnualMajor("9590");
    setPlanMsgLimit("25000");
    setPlanWaLimit("3");
    setPlanTeamLimit("10");
    setPlanFeaturesText("Shared team inbox\nApproved Meta templates\nCampaign broadcasts");
    setPlanIsPopular(false);
    setPlanModalOpen(true);
  };

  const openEditPlanModal = (plan: PlanCatalogItem) => {
    setEditingPlan(plan);
    setPlanSlug(plan.slug);
    setPlanName(plan.name);
    setPlanDesc(plan.description || "");
    setPlanCurrency(plan.currency || "INR");
    setPlanMonthlyMajor(String(minorToMajorUnits(plan.monthlyPricePaise)));
    setPlanAnnualMajor(String(minorToMajorUnits(plan.annualPricePaise)));
    setPlanMsgLimit(String(plan.messageLimit));
    setPlanWaLimit(String(plan.whatsappAccountLimit));
    setPlanTeamLimit(String(plan.teamMemberLimit));
    setPlanFeaturesText(plan.features.join("\n"));
    setPlanIsPopular(plan.isPopular);
    setPlanModalOpen(true);
  };

  const handleSavePlan = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingPlan(true);
    setError(null);
    try {
      const url = editingPlan ? `/api/admin/plans/${editingPlan.id}` : "/api/admin/plans";
      const method = editingPlan ? "PUT" : "POST";
      const res = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          slug: planSlug,
          name: planName,
          description: planDesc || null,
          currency: planCurrency,
          monthlyPricePaise: majorToMinorUnits(Number(planMonthlyMajor) || 0),
          annualPricePaise: majorToMinorUnits(Number(planAnnualMajor) || 0),
          messageLimit: Number(planMsgLimit) || 5000,
          whatsappAccountLimit: Number(planWaLimit) || 1,
          teamMemberLimit: Number(planTeamLimit) || 3,
          features: planFeaturesText
            .split("\n")
            .map((line) => line.trim())
            .filter(Boolean),
          isPopular: planIsPopular,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setError(data.error || "Unable to save subscription plan.");
      } else {
        setSuccess(data.message || "Subscription plan saved.");
        setPlanModalOpen(false);
        await loadAll();
      }
    } catch {
      setError("Network error while saving plan.");
    } finally {
      setSavingPlan(false);
    }
  };

  const handleConfirmTogglePlan = async () => {
    if (!confirmPlanToggle) return;
    setTogglingPlan(true);
    setError(null);
    try {
      const res = await fetch(`/api/admin/plans/${confirmPlanToggle.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isActive: !confirmPlanToggle.isActive }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setError(data.error || "Unable to toggle plan status.");
      } else {
        setSuccess(data.message || "Plan status updated.");
        setConfirmPlanToggle(null);
        await loadAll();
      }
    } catch {
      setError("Network error while updating plan status.");
    } finally {
      setTogglingPlan(false);
    }
  };

  const handleDefaultCurrencyChange = async (nextCurrency: string) => {
    setError(null);
    try {
      const res = await fetch("/api/admin/plans", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "set_default_currency", currency: nextCurrency }),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setDefaultCurrency(data.defaultCurrency);
        setSuccess(data.message);
      } else {
        setError(data.error || "Unable to update default platform currency.");
      }
    } catch {
      setError("Network error while saving default platform currency.");
    }
  };

  const renderTrialBadge = (trial: TrialInfo) => {
    if (trial.isTrialing) {
      return (
        <AdminBadge tone={trial.daysRemaining <= 1 ? "rose" : trial.daysRemaining <= 3 ? "amber" : "orange"}>
          Trial: {trial.daysRemaining}d left
        </AdminBadge>
      );
    }
    if (trial.isExpired) {
      return <AdminBadge tone="rose">Trial Expired</AdminBadge>;
    }
    if (trial.status === "converted") {
      return <AdminBadge tone="emerald">Converted</AdminBadge>;
    }
    return <AdminBadge tone="slate">Standard</AdminBadge>;
  };

  return (
    <AdminLayout
      title="Billing, Trials & Subscription Plans"
      subtitle="Manage INR subscription plans, 7-day tenant trials, discounts, renewals, and billing history"
      action={
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={loadAll}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin text-orange-600" : ""}`} />
            Refresh
          </button>
          <button
            type="button"
            onClick={() => {
              setActiveTab("plans");
              openCreatePlanModal();
            }}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold bg-orange-600 hover:bg-orange-700 text-white cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            New Plan
          </button>
        </div>
      }
    >
      {error && <AdminAlert variant="error" message={error} onDismiss={() => setError(null)} />}
      {success && <AdminAlert variant="success" message={success} onDismiss={() => setSuccess(null)} />}
      {!billingSchemaReady && (
        <AdminAlert
          variant="warning"
          message="Database billing tables are pending migration. Displaying safe workspace defaults until pending migrations are applied."
        />
      )}

      {/* Tab Navigation */}
      <div className="flex items-center justify-between flex-wrap gap-3 border-b border-slate-200">
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setActiveTab("subscriptions")}
            className={`px-4 py-2.5 text-xs font-semibold border-b-2 transition-colors cursor-pointer ${
              activeTab === "subscriptions"
                ? "border-orange-600 text-orange-700"
                : "border-transparent text-slate-500 hover:text-slate-900"
            }`}
          >
            Tenant Subscriptions & Trials ({subscriptions.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("plans")}
            className={`px-4 py-2.5 text-xs font-semibold border-b-2 transition-colors cursor-pointer ${
              activeTab === "plans"
                ? "border-orange-600 text-orange-700"
                : "border-transparent text-slate-500 hover:text-slate-900"
            }`}
          >
            Plan Catalog & Currency ({plans.length})
          </button>
        </div>
      </div>

      {activeTab === "subscriptions" ? (
        <div className="space-y-4">
          {/* Search & Filters */}
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(1);
                }}
                placeholder="Search organization, ID, or invoice reference..."
                className="w-full pl-9 pr-3 py-2 rounded-lg text-xs bg-white border border-slate-300 text-slate-900 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-orange-500/20 focus:border-orange-600"
              />
            </div>

            <select
              value={planFilter}
              onChange={(e) => {
                setPlanFilter(e.target.value);
                setPage(1);
              }}
              className="px-3 py-2 rounded-lg text-xs bg-white border border-slate-300 text-slate-700"
            >
              <option value="all">All Plans</option>
              {!plans.some((p) => p.slug === "trial") && (
                <option value="trial">Free Trial (7d / 1,000 msgs)</option>
              )}
              {plans.map((p) => (
                <option key={p.slug} value={p.slug}>
                  {p.name}
                </option>
              ))}
            </select>

            <select
              value={trialFilter}
              onChange={(e) => {
                setTrialFilter(e.target.value);
                setPage(1);
              }}
              className="px-3 py-2 rounded-lg text-xs bg-white border border-slate-300 text-slate-700"
            >
              <option value="all">All Trial States</option>
              <option value="active_trial">Active 7-Day Trial</option>
              <option value="expired_trial">Expired Trial</option>
              <option value="paid">Paid / Standard</option>
            </select>
          </div>

          {/* Subscriptions Table */}
          <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
            {loading ? (
              <AdminSkeletonRows rows={6} />
            ) : paginatedSubs.length === 0 ? (
              <AdminEmptyState
                icon={<CreditCard className="w-5 h-5" />}
                title="No matching tenant subscriptions"
                description="Adjust your search query or filters to view other workspaces."
              />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50/80 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                      <th className="py-3 px-4">Organization</th>
                      <th className="py-3 px-4">Plan & Quota</th>
                      <th className="py-3 px-4">Trial Status</th>
                      <th className="py-3 px-4">Billing Amount</th>
                      <th className="py-3 px-4">Payment / Renewal</th>
                      <th className="py-3 px-4 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {paginatedSubs.map((sub) => (
                      <tr key={sub.id} className="hover:bg-slate-50/60 transition-colors">
                        <td className="py-3.5 px-4">
                          <div className="font-semibold text-slate-900">{sub.organizationName}</div>
                          <div className="text-[11px] text-slate-400 font-mono">{sub.organizationId}</div>
                        </td>
                        <td className="py-3.5 px-4">
                          <div className="font-semibold text-slate-900 capitalize">{sub.planTier}</div>
                          <div className="text-[11px] text-slate-500 tabular-nums">
                            {sub.monthlyLimit.toLocaleString("en-IN")} msgs/mo
                          </div>
                        </td>
                        <td className="py-3.5 px-4 space-y-1">
                          <div>{renderTrialBadge(sub.trial)}</div>
                          {sub.trial.endsAt && (sub.trial.isTrialing || sub.trial.isExpired) && (
                            <div className="text-[11px] text-slate-500 tabular-nums">
                              {sub.trial.isExpired ? "Ended" : "Ends"}{" "}
                              {new Date(sub.trial.endsAt).toLocaleDateString("en-IN", {
                                day: "numeric",
                                month: "short",
                              })}
                            </div>
                          )}
                        </td>
                        <td className="py-3.5 px-4 tabular-nums">
                          <div className="font-bold text-slate-900">
                            {formatCurrency(sub.amountCents, sub.currency)}
                          </div>
                          <div className="text-[11px] text-slate-500 capitalize">
                            {sub.billingCycle} · {sub.currency}
                            {sub.discountPercent > 0 ? ` (${sub.discountPercent}% off)` : ""}
                          </div>
                        </td>
                        <td className="py-3.5 px-4">
                          <div className="flex items-center gap-1.5">
                            <AdminBadge
                              tone={
                                sub.paymentStatus === "paid"
                                  ? "emerald"
                                  : sub.paymentStatus === "overdue"
                                  ? "rose"
                                  : sub.paymentStatus === "trial"
                                  ? "orange"
                                  : "amber"
                              }
                            >
                              {sub.paymentStatus}
                            </AdminBadge>
                          </div>
                          <div className="text-[11px] text-slate-500 mt-1 tabular-nums">
                            Period end:{" "}
                            {new Date(sub.currentPeriodEnd).toLocaleDateString("en-IN", {
                              day: "numeric",
                              month: "short",
                              year: "numeric",
                            })}
                          </div>
                        </td>
                        <td className="py-3.5 px-4 text-right">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => openManageSub(sub)}
                              className="px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-white border border-slate-200 text-slate-700 hover:border-orange-300 hover:text-orange-700 cursor-pointer"
                            >
                              Manage
                            </button>
                            <button
                              type="button"
                              onClick={() => openTrialModal(sub)}
                              className="px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-orange-50 border border-orange-200 text-orange-700 hover:bg-orange-100 cursor-pointer inline-flex items-center gap-1"
                            >
                              <Clock className="w-3 h-3" />
                              Trial
                            </button>
                            <button
                              type="button"
                              onClick={() => openHistoryModal(sub)}
                              className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 cursor-pointer"
                              title="Subscription History"
                            >
                              <History className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            <AdminPagination
              page={page}
              pageSize={PAGE_SIZE}
              total={filteredSubs.length}
              onPageChange={setPage}
            />
          </div>
        </div>
      ) : (
        /* Plan Catalog & Currency Tab */
        <div className="space-y-5">
          <div className="p-4 rounded-xl border border-slate-200 bg-slate-50/70 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h3 className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
                <Settings2 className="w-3.5 h-3.5 text-orange-600" />
                Default Platform Billing Currency
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Applies to newly created plans, trials, and subscriptions. Historical records preserve their explicit currency.
              </p>
            </div>
            <select
              value={defaultCurrency}
              onChange={(e) => handleDefaultCurrencyChange(e.target.value)}
              className="px-3 py-2 rounded-lg text-xs font-semibold bg-white border border-slate-300 text-slate-900 self-start sm:self-auto"
            >
              {supportedCurrencies.map((c) => (
                <option key={c} value={c}>
                  {c} {c === "INR" ? "(₹ Indian Rupee)" : ""}
                </option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
            {plans.map((plan) => (
              <div
                key={plan.id}
                className={`p-5 rounded-xl border bg-white flex flex-col justify-between space-y-4 ${
                  plan.isActive ? "border-slate-200" : "border-slate-200 opacity-65 bg-slate-50"
                }`}
              >
                <div className="space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <h4 className="font-bold text-sm text-slate-900">{plan.name}</h4>
                      <span className="text-[11px] font-mono text-slate-400">{plan.slug}</span>
                    </div>
                    <AdminBadge tone={plan.isActive ? "emerald" : "slate"}>
                      {plan.isActive ? "Active" : "Inactive"}
                    </AdminBadge>
                  </div>

                  {plan.description && (
                    <p className="text-xs text-slate-500 leading-relaxed">{plan.description}</p>
                  )}

                  <div className="pt-2 border-t border-slate-100 space-y-1 tabular-nums">
                    <div className="text-xl font-bold text-slate-900">
                      {formatCurrency(plan.monthlyPricePaise, plan.currency)}
                      <span className="text-xs font-normal text-slate-500">/mo</span>
                    </div>
                    <div className="text-xs text-slate-500">
                      Annual: {formatCurrency(plan.annualPricePaise, plan.currency)}/yr
                    </div>
                  </div>

                  <div className="pt-2 border-t border-slate-100 space-y-1 text-xs text-slate-600 tabular-nums">
                    <div>{plan.messageLimit.toLocaleString("en-IN")} messages / mo</div>
                    <div>{plan.whatsappAccountLimit} WhatsApp numbers</div>
                    <div>{plan.teamMemberLimit} team members</div>
                  </div>
                </div>

                <div className="flex items-center gap-2 pt-3 border-t border-slate-100">
                  <button
                    type="button"
                    onClick={() => openEditPlanModal(plan)}
                    className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 cursor-pointer"
                  >
                    <Edit3 className="w-3.5 h-3.5" />
                    Edit
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmPlanToggle(plan)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold border cursor-pointer inline-flex items-center gap-1 ${
                      plan.isActive
                        ? "border-rose-200 text-rose-700 bg-rose-50 hover:bg-rose-100"
                        : "border-emerald-200 text-emerald-700 bg-emerald-50 hover:bg-emerald-100"
                    }`}
                  >
                    {plan.isActive ? <Ban className="w-3.5 h-3.5" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
                    {plan.isActive ? "Deactivate" : "Activate"}
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Manage Subscription Modal */}
      <AdminModal
        open={Boolean(editingSub)}
        onClose={() => setEditingSub(null)}
        title={`Manage Subscription: ${editingSub?.organizationName || ""}`}
        subtitle="Update plan tier, INR billing rate, discounts, period extensions, and payment status"
        maxWidth="max-w-xl"
      >
        <form onSubmit={handleSaveSubscription} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="text-xs font-semibold text-slate-700 block mb-1">Plan</label>
              <select
                value={subPlanTier}
                onChange={(e) => handlePlanSelectionInSubModal(e.target.value)}
                className="w-full px-3 py-2 rounded-lg text-xs bg-white border border-slate-300 text-slate-900"
              >
                {plans.map((p) => (
                  <option key={p.slug} value={p.slug}>
                    {p.name} ({formatCurrency(p.monthlyPricePaise, p.currency)}/mo)
                  </option>
                ))}
                <option value="free">Legacy Free</option>
              </select>
            </div>
            <div>
              <label className="text-xs font-semibold text-slate-700 block mb-1">
                Monthly Message Limit
              </label>
              <input
                type="number"
                min={0}
                value={subMonthlyLimit}
                onChange={(e) => setSubMonthlyLimit(Number(e.target.value))}
                className="w-full px-3 py-2 rounded-lg text-xs bg-white border border-slate-300 text-slate-900 tabular-nums"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="text-xs font-semibold text-slate-700 block mb-1">Billing Cycle</label>
              <select
                value={subBillingCycle}
                onChange={(e) => setSubBillingCycle(e.target.value)}
                className="w-full px-3 py-2 rounded-lg text-xs bg-white border border-slate-300 text-slate-900"
              >
                <option value="monthly">Monthly</option>
                <option value="quarterly">Quarterly</option>
                <option value="annual">Annual</option>
                <option value="custom">Custom</option>
              </select>
            </div>
            <div>
              <label className="text-xs font-semibold text-slate-700 block mb-1">
                Amount ({subCurrency})
              </label>
              <input
                type="number"
                step="0.01"
                min={0}
                value={subAmountMajor}
                onChange={(e) => setSubAmountMajor(e.target.value)}
                className="w-full px-3 py-2 rounded-lg text-xs bg-white border border-slate-300 text-slate-900 tabular-nums"
              />
            </div>
            <div>
              <label className="text-xs font-semibold text-slate-700 block mb-1">Currency</label>
              <select
                value={subCurrency}
                onChange={(e) => setSubCurrency(e.target.value)}
                className="w-full px-3 py-2 rounded-lg text-xs bg-white border border-slate-300 text-slate-900"
              >
                {supportedCurrencies.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="text-xs font-semibold text-slate-700 block mb-1">Discount (%)</label>
              <input
                type="number"
                min={0}
                max={100}
                value={subDiscountPercent}
                onChange={(e) => setSubDiscountPercent(e.target.value)}
                className="w-full px-3 py-2 rounded-lg text-xs bg-white border border-slate-300 text-slate-900 tabular-nums"
              />
            </div>
            <div>
              <label className="text-xs font-semibold text-slate-700 block mb-1">
                Flat Discount ({subCurrency})
              </label>
              <input
                type="number"
                min={0}
                step="0.01"
                value={subDiscountMajor}
                onChange={(e) => setSubDiscountMajor(e.target.value)}
                className="w-full px-3 py-2 rounded-lg text-xs bg-white border border-slate-300 text-slate-900 tabular-nums"
              />
            </div>
            <div>
              <label className="text-xs font-semibold text-slate-700 block mb-1">
                Extend Period (Days)
              </label>
              <input
                type="number"
                min={0}
                max={1095}
                value={subExtendDays}
                onChange={(e) => setSubExtendDays(e.target.value)}
                className="w-full px-3 py-2 rounded-lg text-xs bg-white border border-slate-300 text-slate-900 tabular-nums"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="text-xs font-semibold text-slate-700 block mb-1">Payment Status</label>
              <select
                value={subPaymentStatus}
                onChange={(e) => setSubPaymentStatus(e.target.value)}
                className="w-full px-3 py-2 rounded-lg text-xs bg-white border border-slate-300 text-slate-900"
              >
                <option value="paid">Paid (Confirmed)</option>
                <option value="pending">Pending</option>
                <option value="overdue">Overdue</option>
                <option value="trial">Trial</option>
                <option value="waived">Waived</option>
              </select>
            </div>
            <div>
              <label className="text-xs font-semibold text-slate-700 block mb-1">Workspace Status</label>
              <select
                value={subStatus}
                onChange={(e) => setSubStatus(e.target.value as "active" | "suspended")}
                className="w-full px-3 py-2 rounded-lg text-xs bg-white border border-slate-300 text-slate-900"
              >
                <option value="active">Active</option>
                <option value="suspended">Suspended</option>
              </select>
            </div>
            <div>
              <label className="text-xs font-semibold text-slate-700 block mb-1">Invoice Reference</label>
              <input
                type="text"
                value={subInvoiceRef}
                onChange={(e) => setSubInvoiceRef(e.target.value)}
                placeholder="INV-2026-001"
                className="w-full px-3 py-2 rounded-lg text-xs bg-white border border-slate-300 text-slate-900"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="text-xs font-semibold text-slate-700 block mb-1">Discount Notes</label>
              <input
                type="text"
                value={subDiscountNotes}
                onChange={(e) => setSubDiscountNotes(e.target.value)}
                placeholder="e.g. Launch partner 20% discount"
                className="w-full px-3 py-2 rounded-lg text-xs bg-white border border-slate-300 text-slate-900"
              />
            </div>
            <div>
              <label className="text-xs font-semibold text-slate-700 block mb-1">Internal Notes</label>
              <input
                type="text"
                value={subNotes}
                onChange={(e) => setSubNotes(e.target.value)}
                placeholder="UPI / NEFT receipt or approval notes"
                className="w-full px-3 py-2 rounded-lg text-xs bg-white border border-slate-300 text-slate-900"
              />
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
            <button
              type="button"
              onClick={() => setEditingSub(null)}
              className="px-4 py-2 rounded-lg text-xs font-semibold border border-slate-200 text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={savingSub}
              className="px-4 py-2 rounded-lg text-xs font-semibold bg-orange-600 hover:bg-orange-700 text-white cursor-pointer disabled:opacity-50"
            >
              {savingSub ? "Saving..." : "Save Subscription"}
            </button>
          </div>
        </form>
      </AdminModal>

      {/* Trial Lifecycle Control Modal */}
      <AdminModal
        open={Boolean(trialTarget)}
        onClose={() => setTrialTarget(null)}
        title={`Trial Controls: ${trialTarget?.organizationName || ""}`}
        subtitle="Extend trial days, end trial without deleting customer data, or convert to a paid plan"
      >
        <form onSubmit={handleTrialSubmit} className="space-y-4">
          <div className="grid grid-cols-3 gap-2">
            {(
              [
                { id: "extend", label: "Extend Trial" },
                { id: "activate_paid", label: "Convert to Paid" },
                { id: "end", label: "End Trial" },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setTrialAction(opt.id)}
                className={`py-2 px-3 rounded-lg text-xs font-semibold border cursor-pointer transition-colors ${
                  trialAction === opt.id
                    ? "bg-orange-50 border-orange-300 text-orange-700"
                    : "bg-white border-slate-200 text-slate-600 hover:bg-slate-50"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {trialAction === "extend" && (
            <div>
              <label className="text-xs font-semibold text-slate-700 block mb-1">
                Additional Days (1–90)
              </label>
              <input
                type="number"
                min={1}
                max={90}
                value={trialExtendDays}
                onChange={(e) => setTrialExtendDays(e.target.value)}
                className="w-full px-3 py-2 rounded-lg text-xs bg-white border border-slate-300 text-slate-900 tabular-nums"
              />
            </div>
          )}

          {trialAction === "activate_paid" && (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="text-xs font-semibold text-slate-700 block mb-1">Paid Plan</label>
                <select
                  value={trialConvertPlan}
                  onChange={(e) => setTrialConvertPlan(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg text-xs bg-white border border-slate-300 text-slate-900"
                >
                  {plans.filter((p) => p.isActive).map((p) => (
                    <option key={p.slug} value={p.slug}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="text-xs font-semibold text-slate-700 block mb-1">Cycle</label>
                <select
                  value={trialConvertCycle}
                  onChange={(e) => setTrialConvertCycle(e.target.value as "monthly" | "annual")}
                  className="w-full px-3 py-2 rounded-lg text-xs bg-white border border-slate-300 text-slate-900"
                >
                  <option value="monthly">Monthly</option>
                  <option value="annual">Annual</option>
                </select>
              </div>
              <div>
                <label className="text-xs font-semibold text-slate-700 block mb-1">Payment</label>
                <select
                  value={trialConvertPaymentStatus}
                  onChange={(e) => setTrialConvertPaymentStatus(e.target.value as "paid" | "pending")}
                  className="w-full px-3 py-2 rounded-lg text-xs bg-white border border-slate-300 text-slate-900"
                >
                  <option value="paid">Paid (Confirmed)</option>
                  <option value="pending">Pending Invoice</option>
                </select>
              </div>
            </div>
          )}

          {trialAction === "end" && (
            <AdminAlert
              variant="warning"
              message="Ending this trial immediately blocks outbound messaging until a paid plan is activated. All customer contacts, messages, and WhatsApp settings are preserved."
            />
          )}

          <div>
            <label className="text-xs font-semibold text-slate-700 block mb-1">Audit Notes</label>
            <input
              type="text"
              value={trialNotes}
              onChange={(e) => setTrialNotes(e.target.value)}
              placeholder="Reason for trial update (recorded in audit & history)"
              className="w-full px-3 py-2 rounded-lg text-xs bg-white border border-slate-300 text-slate-900"
            />
          </div>

          <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
            <button
              type="button"
              onClick={() => setTrialTarget(null)}
              className="px-4 py-2 rounded-lg text-xs font-semibold border border-slate-200 text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={savingTrial}
              className={`px-4 py-2 rounded-lg text-xs font-semibold text-white cursor-pointer disabled:opacity-50 ${
                trialAction === "end" ? "bg-rose-600 hover:bg-rose-700" : "bg-orange-600 hover:bg-orange-700"
              }`}
            >
              {savingTrial ? "Applying..." : "Apply Action"}
            </button>
          </div>
        </form>
      </AdminModal>

      {/* Subscription History Modal */}
      <AdminModal
        open={Boolean(historyTarget)}
        onClose={() => setHistoryTarget(null)}
        title={`Subscription History: ${historyTarget?.organizationName || ""}`}
        maxWidth="max-w-2xl"
      >
        {loadingHistory ? (
          <AdminSkeletonRows rows={4} />
        ) : historyRows.length === 0 ? (
          <AdminEmptyState
            icon={<History className="w-5 h-5" />}
            title="No history entries yet"
            description="Trial events, plan changes, and renewals will appear here."
          />
        ) : (
          <div className="divide-y divide-slate-100">
            {historyRows.map((row) => (
              <div key={row.id} className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                <div>
                  <div className="font-semibold text-slate-900">
                    {row.eventType.replace(/_/g, " ")}
                    {row.newPlanSlug ? ` · ${row.newPlanSlug}` : ""}
                  </div>
                  <div className="text-slate-500 mt-0.5">{row.notes || "—"}</div>
                  <div className="text-[11px] text-slate-400 mt-0.5">
                    By {row.actorEmail || "system"} · {new Date(row.createdAt).toLocaleString("en-IN")}
                  </div>
                </div>
                <div className="text-right tabular-nums shrink-0">
                  <div className="font-bold text-slate-900">
                    {formatCurrency(row.amountPaise, row.currency)}
                  </div>
                  {row.paymentStatus && (
                    <div className="text-[11px] text-slate-500 capitalize">{row.paymentStatus}</div>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </AdminModal>

      {/* Create / Edit Plan Modal */}
      <AdminModal
        open={planModalOpen}
        onClose={() => setPlanModalOpen(false)}
        title={editingPlan ? `Edit Plan: ${editingPlan.name}` : "Create Subscription Plan"}
        subtitle="Configure INR monthly & annual pricing, messaging limits, WhatsApp accounts, and team capacity"
        maxWidth="max-w-xl"
      >
        <form onSubmit={handleSavePlan} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="text-xs font-semibold text-slate-700 block mb-1">Plan Slug</label>
              <input
                type="text"
                required
                disabled={Boolean(editingPlan)}
                value={planSlug}
                onChange={(e) => setPlanSlug(e.target.value)}
                placeholder="e.g. business_plus"
                className="w-full px-3 py-2 rounded-lg text-xs bg-white border border-slate-300 text-slate-900 disabled:bg-slate-100"
              />
            </div>
            <div>
              <label className="text-xs font-semibold text-slate-700 block mb-1">Plan Name</label>
              <input
                type="text"
                required
                value={planName}
                onChange={(e) => setPlanName(e.target.value)}
                placeholder="e.g. Business Plus"
                className="w-full px-3 py-2 rounded-lg text-xs bg-white border border-slate-300 text-slate-900"
              />
            </div>
          </div>

          <div>
            <label className="text-xs font-semibold text-slate-700 block mb-1">Description</label>
            <input
              type="text"
              value={planDesc}
              onChange={(e) => setPlanDesc(e.target.value)}
              placeholder="Short description shown to customers"
              className="w-full px-3 py-2 rounded-lg text-xs bg-white border border-slate-300 text-slate-900"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="text-xs font-semibold text-slate-700 block mb-1">Currency</label>
              <select
                value={planCurrency}
                onChange={(e) => setPlanCurrency(e.target.value)}
                className="w-full px-3 py-2 rounded-lg text-xs bg-white border border-slate-300 text-slate-900"
              >
                {supportedCurrencies.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="text-xs font-semibold text-slate-700 block mb-1">
                Monthly Price ({planCurrency})
              </label>
              <input
                type="number"
                min={0}
                step="0.01"
                required
                value={planMonthlyMajor}
                onChange={(e) => setPlanMonthlyMajor(e.target.value)}
                className="w-full px-3 py-2 rounded-lg text-xs bg-white border border-slate-300 text-slate-900 tabular-nums"
              />
            </div>
            <div>
              <label className="text-xs font-semibold text-slate-700 block mb-1">
                Annual Price ({planCurrency})
              </label>
              <input
                type="number"
                min={0}
                step="0.01"
                required
                value={planAnnualMajor}
                onChange={(e) => setPlanAnnualMajor(e.target.value)}
                className="w-full px-3 py-2 rounded-lg text-xs bg-white border border-slate-300 text-slate-900 tabular-nums"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="text-xs font-semibold text-slate-700 block mb-1">
                Monthly Message Limit
              </label>
              <input
                type="number"
                min={0}
                required
                value={planMsgLimit}
                onChange={(e) => setPlanMsgLimit(e.target.value)}
                className="w-full px-3 py-2 rounded-lg text-xs bg-white border border-slate-300 text-slate-900 tabular-nums"
              />
            </div>
            <div>
              <label className="text-xs font-semibold text-slate-700 block mb-1">
                WhatsApp Numbers
              </label>
              <input
                type="number"
                min={1}
                required
                value={planWaLimit}
                onChange={(e) => setPlanWaLimit(e.target.value)}
                className="w-full px-3 py-2 rounded-lg text-xs bg-white border border-slate-300 text-slate-900 tabular-nums"
              />
            </div>
            <div>
              <label className="text-xs font-semibold text-slate-700 block mb-1">
                Team Members
              </label>
              <input
                type="number"
                min={1}
                required
                value={planTeamLimit}
                onChange={(e) => setPlanTeamLimit(e.target.value)}
                className="w-full px-3 py-2 rounded-lg text-xs bg-white border border-slate-300 text-slate-900 tabular-nums"
              />
            </div>
          </div>

          <div>
            <label className="text-xs font-semibold text-slate-700 block mb-1">
              Plan Features (one per line)
            </label>
            <textarea
              rows={4}
              value={planFeaturesText}
              onChange={(e) => setPlanFeaturesText(e.target.value)}
              className="w-full px-3 py-2 rounded-lg text-xs bg-white border border-slate-300 text-slate-900"
            />
          </div>

          <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={planIsPopular}
              onChange={(e) => setPlanIsPopular(e.target.checked)}
              className="rounded border-slate-300 text-orange-600 focus:ring-orange-500"
            />
            Highlight as recommended plan on customer billing page
          </label>

          <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
            <button
              type="button"
              onClick={() => setPlanModalOpen(false)}
              className="px-4 py-2 rounded-lg text-xs font-semibold border border-slate-200 text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={savingPlan}
              className="px-4 py-2 rounded-lg text-xs font-semibold bg-orange-600 hover:bg-orange-700 text-white cursor-pointer disabled:opacity-50"
            >
              {savingPlan ? "Saving..." : editingPlan ? "Update Plan" : "Create Plan"}
            </button>
          </div>
        </form>
      </AdminModal>

      {/* Confirm Plan Activate / Deactivate */}
      <AdminConfirmModal
        open={Boolean(confirmPlanToggle)}
        onClose={() => setConfirmPlanToggle(null)}
        onConfirm={handleConfirmTogglePlan}
        title={confirmPlanToggle?.isActive ? "Deactivate Plan?" : "Activate Plan?"}
        description={
          confirmPlanToggle?.isActive
            ? `Deactivating "${confirmPlanToggle.name}" hides it from new customer upgrades while preserving existing organizations currently subscribed to it.`
            : `Activating "${confirmPlanToggle?.name}" makes it visible for customer upgrades and tenant assignments.`
        }
        confirmLabel={confirmPlanToggle?.isActive ? "Deactivate Plan" : "Activate Plan"}
        confirmVariant={confirmPlanToggle?.isActive ? "danger" : "primary"}
        loading={togglingPlan}
      />
    </AdminLayout>
  );
}
