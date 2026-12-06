"use client";

import { useCallback, useEffect, useState } from "react";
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
import {
  Database,
  Search,
  RefreshCw,
  Eye,
  Edit3,
  Ban,
  CheckCircle2,
  Trash2,
  Users,
  MessageSquare,
  MessagesSquare,
  ShieldAlert,
  FileClock,
  Smartphone,
} from "lucide-react";

interface TrialInfo {
  status: string;
  isTrialing: boolean;
  isExpired: boolean;
  daysRemaining: number;
  endsAt: string | null;
}

interface ManagedCustomer {
  id: string;
  name: string | null;
  email: string | null;
  role: string;
  status: string;
  organizationId: string | null;
  organization: {
    id: string;
    name: string;
    status: string;
    planTier: string;
    monthlyLimit: number;
  } | null;
  trial: TrialInfo;
  billing: {
    paymentStatus: string;
    subscriptionStatus: string;
    currency: string;
    amountCents: number;
  } | null;
  whatsappStatus: string;
  createdAt: string;
}

interface DeletionDependencies {
  userId: string;
  email: string | null;
  role: string;
  isSuperAdmin: boolean;
  isLastSuperAdmin: boolean;
  organizationId: string | null;
  organizationName: string | null;
  organizationUsersCount: number;
  isSoleOrganizationMember: boolean;
  contactsCount: number;
  conversationsCount: number;
  messagesCount: number;
  activeWhatsAppConnections: number;
  automationsCount: number;
  hasActivePaidSubscription: boolean;
  canDelete: boolean;
  blockers: string[];
  warnings: string[];
}

interface CustomerFullRecord {
  user: {
    id: string;
    name: string | null;
    email: string | null;
    role: string;
    status: string;
    createdAt: string;
    updatedAt: string;
  };
  organization: {
    id: string;
    name: string;
    status: string;
    planTier: string;
    monthlyLimit: number;
    createdAt: string;
  } | null;
  trial: TrialInfo;
  billing: {
    billingCycle: string;
    amountCents: number;
    currency: string;
    paymentStatus: string;
    subscriptionStatus: string;
    currentPeriodEnd: string | null;
  } | null;
  usage: {
    contacts: number;
    totalMessages: number;
    monthMessages: number;
    monthlyLimit: number;
    remaining: number;
    percentageUsed: number;
  };
  automations?: {
    totalWorkflows: number;
    activeWorkflows: number;
    totalExecutions: number;
  };
  mediaStorage?: {
    usedBytes: number;
    limitBytes: number;
    remainingBytes: number;
    percentageUsed: number;
    assetCount: number;
  };
  whatsapp: {
    status: string;
    phoneNumberId: string | null;
    displayPhoneNumber: string | null;
    verifiedName: string | null;
    lastCheckedAt: string | null;
    lastError: string | null;
  };
  auditLogs: Array<{
    id: string;
    action: string;
    actorEmail: string;
    targetType: string;
    details: string | null;
    createdAt: string;
  }>;
  dependencies: DeletionDependencies | null;
}

interface TenantRecordResponse {
  tab: "contacts" | "conversations" | "messages";
  records: Array<Record<string, unknown>>;
  total: number;
  page: number;
  pageSize: number;
}

const PAGE_SIZE = 10;
const RECORD_PAGE_SIZE = 8;

export default function AdminDataManagementPage() {
  const [customers, setCustomers] = useState<ManagedCustomer[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [planFilter, setPlanFilter] = useState("all");

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  // Selected customer inspection modal
  const [inspectOpen, setInspectOpen] = useState(false);
  const [inspectLoading, setInspectLoading] = useState(false);
  const [selectedRecord, setSelectedRecord] = useState<CustomerFullRecord | null>(null);
  const [activeTab, setActiveTab] = useState<"overview" | "contacts" | "conversations" | "messages" | "audit">("overview");
  const [tenantRecords, setTenantRecords] = useState<TenantRecordResponse | null>(null);
  const [tenantRecordsLoading, setTenantRecordsLoading] = useState(false);
  const [tenantRecordPage, setTenantRecordPage] = useState(1);
  const [tenantRecordSearch, setTenantRecordSearch] = useState("");

  // Edit customer + organization modal
  const [editTarget, setEditTarget] = useState<ManagedCustomer | null>(null);
  const [editUserName, setEditUserName] = useState("");
  const [editUserEmail, setEditUserEmail] = useState("");
  const [editUserRole, setEditUserRole] = useState("customer");
  const [editUserStatus, setEditUserStatus] = useState<"active" | "suspended">("active");
  const [editOrgName, setEditOrgName] = useState("");
  const [editOrgStatus, setEditOrgStatus] = useState<"active" | "suspended">("active");
  const [editOrgPlan, setEditOrgPlan] = useState("starter");
  const [editOrgLimit, setEditOrgLimit] = useState("");
  const [savingEdit, setSavingEdit] = useState(false);

  // Suspend / reactivate confirmation
  const [statusToggleTarget, setStatusToggleTarget] = useState<ManagedCustomer | null>(null);
  const [togglingStatus, setTogglingStatus] = useState(false);

  // Safe Delete Modal
  const [deleteTarget, setDeleteTarget] = useState<ManagedCustomer | null>(null);
  const [deleteDeps, setDeleteDeps] = useState<DeletionDependencies | null>(null);
  const [loadingDeleteDeps, setLoadingDeleteDeps] = useState(false);
  const [confirmEmailInput, setConfirmEmailInput] = useState("");
  const [confirmPhraseInput, setConfirmPhraseInput] = useState("");
  const [deleteEmptyOrg, setDeleteEmptyOrg] = useState(false);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(search);
      setPage(1);
    }, 250);
    return () => clearTimeout(timer);
  }, [search]);

  const loadCustomers = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({
        page: String(page),
        pageSize: String(PAGE_SIZE),
        status: statusFilter,
        planTier: planFilter,
      });
      if (debouncedSearch.trim()) qs.set("search", debouncedSearch.trim());

      const res = await fetch(`/api/admin/data-management/customers?${qs.toString()}`, {
        cache: "no-store",
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setError(data.error || "Failed to load customer records.");
      } else {
        setCustomers(data.customers || []);
        setTotal(data.total || 0);
      }
    } catch {
      setError("Network error while loading customer records.");
    } finally {
      setLoading(false);
    }
  }, [page, statusFilter, planFilter, debouncedSearch]);

  useEffect(() => {
    let active = true;
    const timer = setTimeout(() => {
      if (active) {
        void loadCustomers();
      }
    }, 0);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [loadCustomers]);

  const loadTenantTab = useCallback(
    async (userId: string, tab: "contacts" | "conversations" | "messages", nextPage: number, query: string) => {
      setTenantRecordsLoading(true);
      try {
        const qs = new URLSearchParams({
          tab,
          page: String(nextPage),
          pageSize: String(RECORD_PAGE_SIZE),
        });
        if (query.trim()) qs.set("search", query.trim());

        const res = await fetch(
          `/api/admin/data-management/customers/${userId}/records?${qs.toString()}`,
          { cache: "no-store" }
        );
        const data = await res.json();
        if (res.ok && data.success) {
          setTenantRecords({
            tab,
            records: data.records || [],
            total: data.total || 0,
            page: data.page || 1,
            pageSize: data.pageSize || RECORD_PAGE_SIZE,
          });
        } else {
          setError(data.error || `Unable to load ${tab}.`);
        }
      } catch {
        setError(`Network error while loading ${tab}.`);
      } finally {
        setTenantRecordsLoading(false);
      }
    },
    []
  );

  const openInspect = async (customer: ManagedCustomer) => {
    setInspectOpen(true);
    setInspectLoading(true);
    setSelectedRecord(null);
    setActiveTab("overview");
    setTenantRecords(null);
    setTenantRecordPage(1);
    setTenantRecordSearch("");
    setError(null);
    try {
      const res = await fetch(`/api/admin/data-management/customers/${customer.id}`, {
        cache: "no-store",
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setSelectedRecord(data.customer);
      } else {
        setError(data.error || "Unable to load customer profile.");
      }
    } catch {
      setError("Network error while loading customer details.");
    } finally {
      setInspectLoading(false);
    }
  };

  useEffect(() => {
    if (
      !inspectOpen ||
      !selectedRecord ||
      (activeTab !== "contacts" && activeTab !== "conversations" && activeTab !== "messages")
    ) {
      return;
    }
    let active = true;
    const userId = selectedRecord.user.id;
    const timer = setTimeout(() => {
      if (active) {
        void loadTenantTab(userId, activeTab, tenantRecordPage, tenantRecordSearch);
      }
    }, 0);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [inspectOpen, selectedRecord, activeTab, tenantRecordPage, tenantRecordSearch, loadTenantTab]);

  const openEdit = (customer: ManagedCustomer) => {
    setEditTarget(customer);
    setEditUserName(customer.name || "");
    setEditUserEmail(customer.email || "");
    setEditUserRole(customer.role || "customer");
    setEditUserStatus(customer.status === "suspended" ? "suspended" : "active");
    setEditOrgName(customer.organization?.name || "");
    setEditOrgStatus(customer.organization?.status === "suspended" ? "suspended" : "active");
    setEditOrgPlan(customer.organization?.planTier || "starter");
    setEditOrgLimit(customer.organization?.monthlyLimit !== undefined ? String(customer.organization.monthlyLimit) : "");
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editTarget) return;
    setSavingEdit(true);
    setError(null);
    setSuccess(null);

    try {
      const payload: Record<string, unknown> = {
        user: {
          name: editUserName,
          email: editUserEmail,
          ...(editTarget.role !== "super_admin"
            ? { role: editUserRole, status: editUserStatus }
            : {}),
        },
      };

      if (editTarget.organization) {
        const parsedLimit = editOrgLimit.trim() === "" ? null : Number.parseInt(editOrgLimit, 10);
        payload.organization = {
          name: editOrgName,
          ...(editTarget.role !== "super_admin" ? { status: editOrgStatus } : {}),
          planTier: editOrgPlan,
          monthlyLimit: parsedLimit !== null && Number.isFinite(parsedLimit) ? parsedLimit : null,
        };
      }

      const res = await fetch(`/api/admin/data-management/customers/${editTarget.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setError(data.error || "Unable to update customer record.");
      } else {
        setSuccess(data.message || "Customer and workspace updated.");
        setEditTarget(null);
        await loadCustomers();
      }
    } catch {
      setError("Network error while saving changes.");
    } finally {
      setSavingEdit(false);
    }
  };

  const handleConfirmStatusToggle = async () => {
    if (!statusToggleTarget) return;
    setTogglingStatus(true);
    setError(null);
    setSuccess(null);
    const nextStatus = statusToggleTarget.status === "active" ? "suspended" : "active";

    try {
      const res = await fetch(`/api/admin/data-management/customers/${statusToggleTarget.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ user: { status: nextStatus } }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setError(data.error || "Unable to change customer status.");
      } else {
        setSuccess(
          `Customer "${statusToggleTarget.email}" is now ${nextStatus}. Active sessions have been revoked.`
        );
        setStatusToggleTarget(null);
        await loadCustomers();
      }
    } catch {
      setError("Network error while changing customer status.");
    } finally {
      setTogglingStatus(false);
    }
  };

  const openDeleteModal = async (customer: ManagedCustomer) => {
    setDeleteTarget(customer);
    setDeleteDeps(null);
    setConfirmEmailInput("");
    setConfirmPhraseInput("");
    setDeleteEmptyOrg(false);
    setLoadingDeleteDeps(true);
    setError(null);

    try {
      const res = await fetch(`/api/admin/data-management/customers/${customer.id}`, {
        cache: "no-store",
      });
      const data = await res.json();
      if (res.ok && data.success && data.customer?.dependencies) {
        setDeleteDeps(data.customer.dependencies);
      } else {
        setError(data.error || "Unable to inspect deletion dependencies.");
      }
    } catch {
      setError("Network error while checking deletion dependencies.");
    } finally {
      setLoadingDeleteDeps(false);
    }
  };

  const handleConfirmDelete = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!deleteTarget) return;
    setDeleting(true);
    setError(null);
    setSuccess(null);

    try {
      const res = await fetch(`/api/admin/data-management/customers/${deleteTarget.id}`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          confirmEmail: confirmEmailInput,
          confirmPhrase: confirmPhraseInput,
          deleteOrganizationIfEmpty: deleteEmptyOrg,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setError(data.error || "Unable to delete customer account.");
      } else {
        setSuccess(data.message || "Customer account deleted safely.");
        setDeleteTarget(null);
        await loadCustomers();
      }
    } catch {
      setError("Network error while deleting customer account.");
    } finally {
      setDeleting(false);
    }
  };

  return (
    <AdminLayout
      title="Customer Data Management"
      subtitle="Validated customer and workspace records, tenant-isolated contacts/conversations/messages, and audited lifecycle operations"
      action={
        <button
          type="button"
          onClick={loadCustomers}
          disabled={loading}
          className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin text-orange-600" : ""}`} />
          Refresh
        </button>
      }
    >
      {error && <AdminAlert variant="error" message={error} onDismiss={() => setError(null)} />}
      {success && <AdminAlert variant="success" message={success} onDismiss={() => setSuccess(null)} />}

      {/* Search & Filter Controls */}
      <div className="flex flex-col sm:flex-row gap-3">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by customer name, email, ID, or organization..."
            className="w-full pl-9 pr-3 py-2 rounded-lg text-xs bg-white border border-slate-300 text-slate-900 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-orange-500/20 focus:border-orange-600"
          />
        </div>
        <select
          value={statusFilter}
          onChange={(e) => {
            setStatusFilter(e.target.value);
            setPage(1);
          }}
          className="px-3 py-2 rounded-lg text-xs bg-white border border-slate-300 text-slate-700"
        >
          <option value="all">All Statuses</option>
          <option value="active">Active</option>
          <option value="suspended">Suspended</option>
        </select>
        <select
          value={planFilter}
          onChange={(e) => {
            setPlanFilter(e.target.value);
            setPage(1);
          }}
          className="px-3 py-2 rounded-lg text-xs bg-white border border-slate-300 text-slate-700"
        >
          <option value="all">All Plans</option>
          <option value="free">Free</option>
          <option value="starter">Starter</option>
          <option value="growth">Growth</option>
          <option value="pro">Pro</option>
          <option value="enterprise">Enterprise</option>
        </select>
      </div>

      {/* Customer Directory Table */}
      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        {loading ? (
          <AdminSkeletonRows rows={6} />
        ) : customers.length === 0 ? (
          <AdminEmptyState
            icon={<Database className="w-5 h-5" />}
            title="No customer records found"
            description="Adjust your search query or filters to inspect customer accounts."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/80 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  <th className="py-3 px-4">Customer</th>
                  <th className="py-3 px-4">Status & Role</th>
                  <th className="py-3 px-4">Organization & Plan</th>
                  <th className="py-3 px-4">Trial / Billing</th>
                  <th className="py-3 px-4">WhatsApp</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {customers.map((customer) => (
                  <tr key={customer.id} className="hover:bg-slate-50/60 transition-colors">
                    <td className="py-3.5 px-4">
                      <div className="font-semibold text-slate-900">
                        {customer.name || "Unnamed Customer"}
                      </div>
                      <div className="text-[11px] text-slate-500">{customer.email || "No email"}</div>
                    </td>
                    <td className="py-3.5 px-4 space-x-1.5">
                      <AdminBadge tone={customer.status === "active" ? "emerald" : "rose"}>
                        {customer.status}
                      </AdminBadge>
                      <AdminBadge tone={customer.role === "super_admin" ? "orange" : "slate"}>
                        {customer.role}
                      </AdminBadge>
                    </td>
                    <td className="py-3.5 px-4">
                      {customer.organization ? (
                        <>
                          <div className="font-medium text-slate-900">{customer.organization.name}</div>
                          <div className="text-[11px] text-slate-500 capitalize">
                            {customer.organization.planTier} · {customer.organization.monthlyLimit.toLocaleString("en-IN")} msgs/mo
                          </div>
                        </>
                      ) : (
                        <span className="text-slate-400">Unassigned</span>
                      )}
                    </td>
                    <td className="py-3.5 px-4">
                      {customer.trial?.isTrialing ? (
                        <AdminBadge tone={customer.trial.daysRemaining <= 2 ? "amber" : "orange"}>
                          Trial · {customer.trial.daysRemaining}d left
                        </AdminBadge>
                      ) : customer.trial?.isExpired ? (
                        <AdminBadge tone="rose">Trial Expired</AdminBadge>
                      ) : customer.billing ? (
                        <AdminBadge tone={customer.billing.paymentStatus === "paid" ? "emerald" : "slate"}>
                          {customer.billing.paymentStatus}
                        </AdminBadge>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                    </td>
                    <td className="py-3.5 px-4">
                      <AdminBadge
                        tone={
                          customer.whatsappStatus === "connected"
                            ? "emerald"
                            : customer.whatsappStatus === "error"
                            ? "rose"
                            : "slate"
                        }
                      >
                        {customer.whatsappStatus}
                      </AdminBadge>
                    </td>
                    <td className="py-3.5 px-4 text-right">
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => openInspect(customer)}
                          className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 cursor-pointer"
                          title="Inspect Customer Data & Tenant Records"
                        >
                          <Eye className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => openEdit(customer)}
                          className="p-1.5 rounded-lg text-slate-500 hover:text-orange-700 hover:bg-orange-50 cursor-pointer"
                          title="Edit Permitted Fields"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                        </button>
                        {customer.role !== "super_admin" && (
                          <>
                            <button
                              type="button"
                              onClick={() => setStatusToggleTarget(customer)}
                              className={`p-1.5 rounded-lg cursor-pointer ${
                                customer.status === "active"
                                  ? "text-slate-500 hover:text-amber-700 hover:bg-amber-50"
                                  : "text-emerald-600 hover:bg-emerald-50"
                              }`}
                              title={customer.status === "active" ? "Suspend Customer" : "Reactivate Customer"}
                            >
                              {customer.status === "active" ? (
                                <Ban className="w-3.5 h-3.5" />
                              ) : (
                                <CheckCircle2 className="w-3.5 h-3.5" />
                              )}
                            </button>
                            <button
                              type="button"
                              onClick={() => openDeleteModal(customer)}
                              className="p-1.5 rounded-lg text-slate-500 hover:text-rose-700 hover:bg-rose-50 cursor-pointer"
                              title="Safe Account Deletion"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </>
                        )}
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
          total={total}
          onPageChange={setPage}
        />
      </div>

      {/* Customer & Tenant Records Inspector Modal */}
      <AdminModal
        open={inspectOpen}
        onClose={() => setInspectOpen(false)}
        title={
          selectedRecord
            ? `${selectedRecord.user.name || selectedRecord.user.email} — Tenant Data Inspector`
            : "Tenant Data Inspector"
        }
        subtitle={
          selectedRecord?.organization
            ? `Organization: ${selectedRecord.organization.name} · Strict read-only credential redaction enabled`
            : "Inspect customer account, subscription, usage, and records"
        }
        maxWidth="max-w-2xl"
      >
        {inspectLoading ? (
          <AdminSkeletonRows rows={5} />
        ) : selectedRecord ? (
          <div className="space-y-4 text-xs">
            {/* Tabs */}
            <div className="flex flex-wrap gap-1.5 border-b border-slate-200 pb-3">
              {[
                { key: "overview", label: "Profile & Usage", icon: Database },
                { key: "contacts", label: `Contacts (${selectedRecord.usage.contacts})`, icon: Users },
                { key: "conversations", label: "Conversations", icon: MessagesSquare },
                { key: "messages", label: `Messages (${selectedRecord.usage.totalMessages})`, icon: MessageSquare },
                { key: "audit", label: "Audit History", icon: FileClock },
              ].map((tab) => {
                const Icon = tab.icon;
                const active = activeTab === tab.key;
                return (
                  <button
                    key={tab.key}
                    type="button"
                    onClick={() => {
                      setActiveTab(tab.key as typeof activeTab);
                      setTenantRecordPage(1);
                      setTenantRecordSearch("");
                    }}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-semibold transition-colors cursor-pointer ${
                      active
                        ? "bg-orange-600 text-white"
                        : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" />
                    {tab.label}
                  </button>
                );
              })}
            </div>

            {activeTab === "overview" && (
              <div className="space-y-4">
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
                    <div className="text-[11px] text-slate-500">Account Status</div>
                    <div className="font-bold text-slate-900 capitalize mt-0.5">
                      {selectedRecord.user.status} ({selectedRecord.user.role})
                    </div>
                  </div>
                  <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
                    <div className="text-[11px] text-slate-500">Plan & Quota</div>
                    <div className="font-bold text-slate-900 capitalize mt-0.5">
                      {selectedRecord.organization?.planTier || "None"} ({selectedRecord.usage.percentageUsed}%)
                    </div>
                  </div>
                  <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
                    <div className="text-[11px] text-slate-500">Trial Status</div>
                    <div className="font-bold text-slate-900 mt-0.5 capitalize">
                      {selectedRecord.trial?.isTrialing
                        ? `${selectedRecord.trial.daysRemaining}d left`
                        : selectedRecord.trial?.status || "none"}
                    </div>
                  </div>
                  <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
                    <div className="text-[11px] text-slate-500">WhatsApp</div>
                    <div className="font-bold text-slate-900 capitalize mt-0.5">
                      {selectedRecord.whatsapp?.status || "disconnected"}
                    </div>
                  </div>
                </div>

                <div className="p-4 rounded-lg bg-slate-50 border border-slate-200 space-y-2 tabular-nums">
                  <div className="flex justify-between">
                    <span className="text-slate-500">Email</span>
                    <span className="font-medium text-slate-900">{selectedRecord.user.email}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-500">Organization</span>
                    <span className="font-medium text-slate-900">
                      {selectedRecord.organization?.name || "Unassigned"}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-500">Monthly Messages</span>
                    <span className="font-semibold text-slate-900">
                      {selectedRecord.usage.monthMessages.toLocaleString("en-IN")} /{" "}
                      {selectedRecord.usage.monthlyLimit.toLocaleString("en-IN")}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-500">Billing Status</span>
                    <span className="font-medium text-slate-900 capitalize">
                      {selectedRecord.billing
                        ? `${selectedRecord.billing.paymentStatus} · ${selectedRecord.billing.currency} ${(
                            selectedRecord.billing.amountCents / 100
                          ).toLocaleString("en-IN")}/${selectedRecord.billing.billingCycle}`
                        : "Standard"}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-500">Automations</span>
                    <span className="font-medium text-slate-900">
                      {selectedRecord.automations
                        ? `${selectedRecord.automations.activeWorkflows} active / ${selectedRecord.automations.totalWorkflows} total · ${selectedRecord.automations.totalExecutions.toLocaleString("en-IN")} runs`
                        : "0 workflows"}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-500">Media Storage</span>
                    <span className="font-medium text-slate-900">
                      {selectedRecord.mediaStorage
                        ? `${(selectedRecord.mediaStorage.usedBytes / (1024 * 1024)).toFixed(1)} MB / ${(
                            selectedRecord.mediaStorage.limitBytes /
                            (1024 * 1024)
                          ).toFixed(0)} MB (${selectedRecord.mediaStorage.assetCount} files · ${selectedRecord.mediaStorage.percentageUsed}%)`
                        : "0 MB"}
                    </span>
                  </div>
                  {selectedRecord.whatsapp?.displayPhoneNumber && (
                    <div className="flex justify-between">
                      <span className="text-slate-500 flex items-center gap-1">
                        <Smartphone className="w-3.5 h-3.5" /> Connected Phone
                      </span>
                      <span className="font-mono text-slate-900">
                        {selectedRecord.whatsapp.displayPhoneNumber}
                      </span>
                    </div>
                  )}
                </div>
              </div>
            )}

            {(activeTab === "contacts" || activeTab === "conversations" || activeTab === "messages") && (
              <div className="space-y-3">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={tenantRecordSearch}
                    onChange={(e) => {
                      setTenantRecordSearch(e.target.value);
                      setTenantRecordPage(1);
                    }}
                    placeholder={`Search ${activeTab}...`}
                    className="w-full pl-8 pr-3 py-1.5 rounded-lg text-xs bg-white border border-slate-300 text-slate-900"
                  />
                </div>

                {tenantRecordsLoading ? (
                  <AdminSkeletonRows rows={4} />
                ) : !tenantRecords || tenantRecords.records.length === 0 ? (
                  <AdminEmptyState
                    title={`No ${activeTab} found`}
                    description="No records matched for this customer's organization."
                  />
                ) : (
                  <div className="rounded-lg border border-slate-200 overflow-hidden">
                    <div className="divide-y divide-slate-100">
                      {tenantRecords.records.map((rec, idx) => {
                        const contactObj = rec.contact as { name?: string; phoneNumber?: string } | undefined;
                        return (
                          <div key={String(rec.id || idx)} className="px-3.5 py-2.5 bg-white flex items-start justify-between gap-3">
                            {activeTab === "contacts" && (
                              <>
                                <div className="min-w-0">
                                  <div className="font-semibold text-slate-900 truncate">
                                    {String(rec.name || "Unnamed")}
                                  </div>
                                  <div className="text-[11px] text-slate-500 font-mono">
                                    +{String(rec.phoneNumber || "").replace(/^\+/, "")}
                                    {rec.tags ? ` · ${String(rec.tags)}` : ""}
                                  </div>
                                </div>
                                <AdminBadge tone={rec.status === "active" ? "emerald" : "slate"}>
                                  {String(rec.status || "active")}
                                </AdminBadge>
                              </>
                            )}

                            {activeTab === "conversations" && (
                              <>
                                <div className="min-w-0">
                                  <div className="font-semibold text-slate-900 truncate">
                                    {contactObj?.name || `+${contactObj?.phoneNumber || "Unknown"}`}
                                  </div>
                                  <div className="text-[11px] text-slate-500">
                                    Last activity:{" "}
                                    {rec.lastMessageAt
                                      ? new Date(String(rec.lastMessageAt)).toLocaleString("en-IN")
                                      : "—"}
                                  </div>
                                </div>
                                <AdminBadge tone={rec.status === "open" ? "emerald" : "slate"}>
                                  {String(rec.status || "open")}
                                </AdminBadge>
                              </>
                            )}

                            {activeTab === "messages" && (
                              <>
                                <div className="min-w-0 flex-1">
                                  <div className="flex items-center gap-1.5">
                                    <AdminBadge tone={rec.direction === "inbound" ? "sky" : "indigo"}>
                                      {String(rec.direction || "outbound")}
                                    </AdminBadge>
                                    <span className="font-medium text-slate-800 truncate">
                                      {contactObj?.name || contactObj?.phoneNumber || "Contact"}
                                    </span>
                                  </div>
                                  <p className="text-slate-700 mt-1 break-words">
                                    {String(rec.content || "")}
                                  </p>
                                  {Boolean(rec.errorMessage) && (
                                    <p className="text-[11px] text-rose-600 mt-0.5 break-words">
                                      Error: {String(rec.errorMessage)}
                                    </p>
                                  )}
                                </div>
                                <div className="text-right shrink-0 space-y-1">
                                  <AdminBadge
                                    tone={
                                      rec.status === "failed"
                                        ? "rose"
                                        : rec.status === "read" || rec.status === "delivered"
                                        ? "emerald"
                                        : "slate"
                                    }
                                  >
                                    {String(rec.status || "sent")}
                                  </AdminBadge>
                                  <div className="text-[10px] text-slate-400 tabular-nums">
                                    {rec.timestamp
                                      ? new Date(String(rec.timestamp)).toLocaleDateString("en-IN")
                                      : ""}
                                  </div>
                                </div>
                              </>
                            )}
                          </div>
                        );
                      })}
                    </div>

                    <AdminPagination
                      page={tenantRecords.page}
                      pageSize={tenantRecords.pageSize}
                      total={tenantRecords.total}
                      onPageChange={setTenantRecordPage}
                    />
                  </div>
                )}
              </div>
            )}

            {activeTab === "audit" && (
              <div>
                {(selectedRecord.auditLogs || []).length === 0 ? (
                  <AdminEmptyState
                    title="No administrative changes yet"
                    description="All edits, suspensions, and lifecycle actions appear here automatically."
                  />
                ) : (
                  <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg overflow-hidden">
                    {selectedRecord.auditLogs.map((log) => (
                      <div key={log.id} className="px-3.5 py-2.5 bg-white flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="font-semibold text-slate-900">{log.action}</div>
                          <div className="text-[11px] text-slate-500 truncate">
                            By {log.actorEmail}
                          </div>
                        </div>
                        <span className="text-[11px] text-slate-400 tabular-nums shrink-0">
                          {new Date(log.createdAt).toLocaleString("en-IN")}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        ) : (
          <p className="text-xs text-slate-500">Customer record could not be loaded.</p>
        )}
      </AdminModal>

      {/* Edit Permitted Customer & Organization Fields Modal */}
      <AdminModal
        open={Boolean(editTarget)}
        onClose={() => setEditTarget(null)}
        title={`Edit Customer & Workspace: ${editTarget?.email || ""}`}
        subtitle="Only explicitly permitted fields can be updated. All mutations run transactionally and are audited."
      >
        <form onSubmit={handleSaveEdit} className="space-y-4">
          <div className="space-y-3">
            <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
              Customer Account
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="text-xs font-semibold text-slate-700 block mb-1">Full Name</label>
                <input
                  type="text"
                  value={editUserName}
                  onChange={(e) => setEditUserName(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg text-xs bg-white border border-slate-300 text-slate-900"
                />
              </div>
              <div>
                <label className="text-xs font-semibold text-slate-700 block mb-1">Email</label>
                <input
                  type="email"
                  required
                  value={editUserEmail}
                  onChange={(e) => setEditUserEmail(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg text-xs bg-white border border-slate-300 text-slate-900"
                />
              </div>
            </div>

            {editTarget?.role !== "super_admin" && (
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-semibold text-slate-700 block mb-1">Role</label>
                  <select
                    value={editUserRole}
                    onChange={(e) => setEditUserRole(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg text-xs bg-white border border-slate-300 text-slate-900"
                  >
                    <option value="customer">Customer</option>
                    <option value="admin">Workspace Admin</option>
                  </select>
                </div>
                <div>
                  <label className="text-xs font-semibold text-slate-700 block mb-1">Account Status</label>
                  <select
                    value={editUserStatus}
                    onChange={(e) => setEditUserStatus(e.target.value as "active" | "suspended")}
                    className="w-full px-3 py-2 rounded-lg text-xs bg-white border border-slate-300 text-slate-900"
                  >
                    <option value="active">Active</option>
                    <option value="suspended">Suspended</option>
                  </select>
                </div>
              </div>
            )}
          </div>

          {editTarget?.organization && (
            <div className="space-y-3 pt-3 border-t border-slate-200">
              <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                Organization Workspace
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-semibold text-slate-700 block mb-1">Organization Name</label>
                  <input
                    type="text"
                    required
                    value={editOrgName}
                    onChange={(e) => setEditOrgName(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg text-xs bg-white border border-slate-300 text-slate-900"
                  />
                </div>
                <div>
                  <label className="text-xs font-semibold text-slate-700 block mb-1">Plan Tier</label>
                  <select
                    value={editOrgPlan}
                    onChange={(e) => setEditOrgPlan(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg text-xs bg-white border border-slate-300 text-slate-900"
                  >
                    <option value="trial">Free Trial (7-day / 1,000 msgs)</option>
                    <option value="free">Free</option>
                    <option value="starter">Starter</option>
                    <option value="growth">Growth</option>
                    <option value="pro">Pro</option>
                    <option value="enterprise">Enterprise</option>
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-semibold text-slate-700 block mb-1">
                    Monthly Limit Override
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={10000000}
                    value={editOrgLimit}
                    onChange={(e) => setEditOrgLimit(e.target.value)}
                    placeholder="Plan default"
                    className="w-full px-3 py-2 rounded-lg text-xs bg-white border border-slate-300 text-slate-900"
                  />
                </div>
                {editTarget.role !== "super_admin" && (
                  <div>
                    <label className="text-xs font-semibold text-slate-700 block mb-1">
                      Workspace Status
                    </label>
                    <select
                      value={editOrgStatus}
                      onChange={(e) => setEditOrgStatus(e.target.value as "active" | "suspended")}
                      className="w-full px-3 py-2 rounded-lg text-xs bg-white border border-slate-300 text-slate-900"
                    >
                      <option value="active">Active</option>
                      <option value="suspended">Suspended</option>
                    </select>
                  </div>
                )}
              </div>
            </div>
          )}

          <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
            <button
              type="button"
              onClick={() => setEditTarget(null)}
              className="px-4 py-2 rounded-lg text-xs font-semibold border border-slate-200 text-slate-700 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={savingEdit}
              className="px-4 py-2 rounded-lg text-xs font-semibold bg-orange-600 hover:bg-orange-700 text-white cursor-pointer disabled:opacity-50"
            >
              {savingEdit ? "Saving..." : "Save Validated Changes"}
            </button>
          </div>
        </form>
      </AdminModal>

      {/* Suspend / Reactivate Confirmation Modal */}
      <AdminConfirmModal
        open={Boolean(statusToggleTarget)}
        onClose={() => setStatusToggleTarget(null)}
        onConfirm={handleConfirmStatusToggle}
        title={
          statusToggleTarget?.status === "active"
            ? "Suspend Customer Account?"
            : "Reactivate Customer Account?"
        }
        description={
          statusToggleTarget?.status === "active"
            ? `Suspending "${statusToggleTarget.email}" revokes all active sessions immediately and prevents sign-in until reactivated.`
            : `Reactivating "${statusToggleTarget?.email}" restores login access to their workspace.`
        }
        confirmLabel={statusToggleTarget?.status === "active" ? "Suspend Customer" : "Reactivate Customer"}
        confirmVariant={statusToggleTarget?.status === "active" ? "danger" : "primary"}
        loading={togglingStatus}
      />

      {/* Safe Deletion Modal with Dependency Checks */}
      <AdminModal
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        title="Safe Customer Account Deletion"
        subtitle="Dependency verification and explicit double-confirmation required"
        icon={<ShieldAlert className="w-5 h-5 text-rose-600" />}
      >
        {loadingDeleteDeps ? (
          <AdminSkeletonRows rows={3} />
        ) : deleteDeps ? (
          <form onSubmit={handleConfirmDelete} className="space-y-4 text-xs">
            <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200 space-y-1.5 tabular-nums">
              <div className="font-semibold text-slate-900">Dependency Summary</div>
              <div className="grid grid-cols-2 gap-2 text-[11px] text-slate-600">
                <div>Organization: {deleteDeps.organizationName || "None"}</div>
                <div>Org Members: {deleteDeps.organizationUsersCount}</div>
                <div>Contacts: {deleteDeps.contactsCount}</div>
                <div>Conversations: {deleteDeps.conversationsCount}</div>
                <div>Messages: {deleteDeps.messagesCount}</div>
                <div>Active WhatsApp: {deleteDeps.activeWhatsAppConnections}</div>
              </div>
            </div>

            {deleteDeps.blockers.length > 0 && (
              <AdminAlert variant="error" message={deleteDeps.blockers.join(" ")} />
            )}
            {deleteDeps.warnings.length > 0 && (
              <AdminAlert variant="warning" message={deleteDeps.warnings.join(" ")} />
            )}

            {deleteDeps.canDelete && (
              <>
                {deleteDeps.isSoleOrganizationMember && !deleteDeps.hasActivePaidSubscription && (
                  <label className="flex items-start gap-2 p-3 rounded-lg border border-slate-200 bg-white cursor-pointer">
                    <input
                      type="checkbox"
                      checked={deleteEmptyOrg}
                      onChange={(e) => setDeleteEmptyOrg(e.target.checked)}
                      className="mt-0.5"
                    />
                    <span className="text-slate-700 leading-relaxed">
                      Also permanently delete the empty organization workspace ({deleteDeps.organizationName}) after removing this user. Leave unchecked to preserve workspace data.
                    </span>
                  </label>
                )}

                <div>
                  <label className="font-semibold text-slate-700 block mb-1">
                    Type customer email ({deleteDeps.email}) to confirm
                  </label>
                  <input
                    type="email"
                    required
                    value={confirmEmailInput}
                    onChange={(e) => setConfirmEmailInput(e.target.value)}
                    placeholder={deleteDeps.email || ""}
                    className="w-full px-3 py-2 rounded-lg text-xs bg-white border border-slate-300 text-slate-900"
                  />
                </div>

                <div>
                  <label className="font-semibold text-slate-700 block mb-1">
                    Type <span className="font-mono text-rose-700">DELETE</span> to proceed
                  </label>
                  <input
                    type="text"
                    required
                    value={confirmPhraseInput}
                    onChange={(e) => setConfirmPhraseInput(e.target.value)}
                    placeholder="DELETE"
                    className="w-full px-3 py-2 rounded-lg text-xs bg-white border border-slate-300 text-slate-900 font-mono"
                  />
                </div>
              </>
            )}

            <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="px-4 py-2 rounded-lg text-xs font-semibold border border-slate-200 text-slate-700 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={
                  deleting ||
                  !deleteDeps.canDelete ||
                  confirmPhraseInput !== "DELETE" ||
                  confirmEmailInput.trim().toLowerCase() !== (deleteDeps.email || "").toLowerCase()
                }
                className="px-4 py-2 rounded-lg text-xs font-semibold bg-rose-600 hover:bg-rose-700 text-white cursor-pointer disabled:opacity-50"
              >
                {deleting ? "Deleting..." : "Permanently Delete Account"}
              </button>
            </div>
          </form>
        ) : (
          <p className="text-xs text-slate-500">Dependency report unavailable.</p>
        )}
      </AdminModal>
    </AdminLayout>
  );
}
