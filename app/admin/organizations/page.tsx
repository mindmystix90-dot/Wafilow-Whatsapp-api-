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
import {
  Building2,
  Plus,
  Search,
  RefreshCw,
  Edit3,
  Clock,
  Eye,
  Ban,
  CheckCircle2,
} from "lucide-react";

interface TrialInfo {
  status: "none" | "active" | "expired" | "converted" | "ended";
  isTrialing: boolean;
  isExpired: boolean;
  endsAt: string | null;
  daysRemaining: number;
}

interface OrgItem {
  id: string;
  name: string;
  status: string;
  planTier: string;
  monthlyLimit: number;
  displayPhoneNumber: string | null;
  phoneNumberId: string | null;
  wabaId: string | null;
  userCount: number;
  contactCount: number;
  messageCount: number;
  whatsappStatus: {
    production: string;
    sandbox: string;
  };
  trial: TrialInfo;
  createdAt: string;
}

interface OrgDetails {
  id: string;
  name: string;
  status: string;
  planTier: string;
  monthlyLimit: number;
  monthOutboundMessages: number;
  trial: TrialInfo;
  users: Array<{ id: string; name: string | null; email: string | null; role: string; status: string }>;
  whatsappConnections: Array<{
    id: string;
    environment: string;
    status: string;
    displayPhoneNumber: string | null;
    phoneNumberId: string | null;
  }>;
  auditLogs: Array<{
    id: string;
    action: string;
    actorEmail: string;
    createdAt: string;
  }>;
}

const PAGE_SIZE = 10;

export default function AdminOrganizationsPage() {
  const [orgs, setOrgs] = useState<OrgItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [planFilter, setPlanFilter] = useState("all");
  const [page, setPage] = useState(1);

  // Create Org Modal
  const [createOpen, setCreateOpen] = useState(false);
  const [newOrgName, setNewOrgName] = useState("");
  const [newOrgPlan, setNewOrgPlan] = useState("starter");
  const [creating, setCreating] = useState(false);

  // Edit Org Modal
  const [editingOrg, setEditingOrg] = useState<OrgItem | null>(null);
  const [editName, setEditName] = useState("");
  const [editPlan, setEditPlan] = useState("starter");
  const [editLimit, setEditLimit] = useState("5000");
  const [editDisplayPhone, setEditDisplayPhone] = useState("");
  const [editPhoneId, setEditPhoneId] = useState("");
  const [editWabaId, setEditWabaId] = useState("");
  const [savingEdit, setSavingEdit] = useState(false);

  // Quick Trial Extend Modal
  const [trialOrg, setTrialOrg] = useState<OrgItem | null>(null);
  const [trialDays, setTrialDays] = useState("7");
  const [trialNotes, setTrialNotes] = useState("");
  const [savingTrial, setSavingTrial] = useState(false);

  // Inspect Dossier Modal
  const [detailOrg, setDetailOrg] = useState<OrgDetails | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [detailOpen, setDetailOpen] = useState(false);

  // Suspend / Reactivate Confirm Modal
  const [statusConfirmOrg, setStatusConfirmOrg] = useState<OrgItem | null>(null);
  const [togglingStatus, setTogglingStatus] = useState(false);

  const loadOrgs = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/admin/organizations", { cache: "no-store" });
      const data = await res.json();
      if (res.ok && data.success) {
        setOrgs(data.organizations || []);
      } else {
        setError(data.error || "Unable to load organizations.");
      }
    } catch {
      setError("Network error while loading organizations.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    Promise.resolve().then(() => {
      if (active) loadOrgs();
    });
    return () => {
      active = false;
    };
  }, [loadOrgs]);

  const filteredOrgs = useMemo(() => {
    return orgs.filter((org) => {
      if (search.trim()) {
        const q = search.trim().toLowerCase();
        if (
          !org.name.toLowerCase().includes(q) &&
          !org.id.toLowerCase().includes(q) &&
          !(org.displayPhoneNumber || "").toLowerCase().includes(q)
        ) {
          return false;
        }
      }
      if (statusFilter !== "all" && org.status !== statusFilter) return false;
      if (planFilter !== "all" && org.planTier !== planFilter) return false;
      return true;
    });
  }, [orgs, search, statusFilter, planFilter]);

  const paginatedOrgs = useMemo(() => {
    const start = (page - 1) * PAGE_SIZE;
    return filteredOrgs.slice(start, start + PAGE_SIZE);
  }, [filteredOrgs, page]);

  const handleCreateOrg = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreating(true);
    setError(null);
    try {
      const res = await fetch("/api/admin/organizations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: newOrgName, planTier: newOrgPlan }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setError(data.error || "Failed to create organization.");
      } else {
        setSuccess(`Workspace "${newOrgName}" created with an automatic 7-day trial.`);
        setCreateOpen(false);
        setNewOrgName("");
        await loadOrgs();
      }
    } catch {
      setError("Network error while creating organization.");
    } finally {
      setCreating(false);
    }
  };

  const openEditModal = (org: OrgItem) => {
    setEditingOrg(org);
    setEditName(org.name);
    setEditPlan(org.planTier || "starter");
    setEditLimit(String(org.monthlyLimit));
    setEditDisplayPhone(org.displayPhoneNumber || "");
    setEditPhoneId(org.phoneNumberId || "");
    setEditWabaId(org.wabaId || "");
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingOrg) return;
    setSavingEdit(true);
    setError(null);
    try {
      const res = await fetch(`/api/admin/organizations/${editingOrg.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: editName,
          planTier: editPlan,
          monthlyLimit: Number(editLimit),
          displayPhoneNumber: editDisplayPhone || null,
          phoneNumberId: editPhoneId || null,
          wabaId: editWabaId || null,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setError(data.error || "Unable to update organization.");
      } else {
        setSuccess(`Organization "${editName}" updated successfully.`);
        setEditingOrg(null);
        await loadOrgs();
      }
    } catch {
      setError("Network error while updating organization.");
    } finally {
      setSavingEdit(false);
    }
  };

  const handleConfirmStatusToggle = async () => {
    if (!statusConfirmOrg) return;
    setTogglingStatus(true);
    setError(null);
    const nextStatus = statusConfirmOrg.status === "active" ? "suspended" : "active";
    try {
      const res = await fetch(`/api/admin/organizations/${statusConfirmOrg.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: nextStatus }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setError(data.error || "Unable to change organization status.");
      } else {
        setSuccess(
          `Organization "${statusConfirmOrg.name}" is now ${nextStatus}.`
        );
        setStatusConfirmOrg(null);
        await loadOrgs();
      }
    } catch {
      setError("Network error while changing organization status.");
    } finally {
      setTogglingStatus(false);
    }
  };

  const handleExtendTrial = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!trialOrg) return;
    setSavingTrial(true);
    setError(null);
    try {
      const res = await fetch(`/api/admin/trials/${trialOrg.id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "extend",
          additionalDays: Number(trialDays) || 7,
          notes: trialNotes || null,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setError(data.error || "Unable to extend trial.");
      } else {
        setSuccess(data.message || "Trial extended.");
        setTrialOrg(null);
        await loadOrgs();
      }
    } catch {
      setError("Network error while extending trial.");
    } finally {
      setSavingTrial(false);
    }
  };

  const openDetails = async (org: OrgItem) => {
    setDetailOpen(true);
    setLoadingDetail(true);
    setDetailOrg(null);
    try {
      const res = await fetch(`/api/admin/organizations/${org.id}`, { cache: "no-store" });
      const data = await res.json();
      if (res.ok && data.success) {
        setDetailOrg(data.organization);
      }
    } finally {
      setLoadingDetail(false);
    }
  };

  return (
    <AdminLayout
      title="Organizations"
      subtitle="Inspect tenant workspaces, trial remaining days, message quotas, WhatsApp connections, and audit history"
      action={
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={loadOrgs}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin text-orange-600" : ""}`} />
            Refresh
          </button>
          <button
            type="button"
            onClick={() => setCreateOpen(true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold bg-orange-600 hover:bg-orange-700 text-white cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            New Workspace
          </button>
        </div>
      }
    >
      {error && <AdminAlert variant="error" message={error} onDismiss={() => setError(null)} />}
      {success && <AdminAlert variant="success" message={success} onDismiss={() => setSuccess(null)} />}

      {/* Filter Bar */}
      <div className="flex flex-col sm:flex-row gap-3">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder="Search workspace name, ID, or WhatsApp number..."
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
          <option value="starter">Starter</option>
          <option value="growth">Growth</option>
          <option value="pro">Pro</option>
          <option value="enterprise">Enterprise</option>
        </select>
      </div>

      {/* Table */}
      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        {loading ? (
          <AdminSkeletonRows rows={6} />
        ) : paginatedOrgs.length === 0 ? (
          <AdminEmptyState
            icon={<Building2 className="w-5 h-5" />}
            title="No organizations found"
            description="Create a new workspace or adjust your search filters."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/80 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  <th className="py-3 px-4">Workspace</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4">Plan & Quota</th>
                  <th className="py-3 px-4">Trial</th>
                  <th className="py-3 px-4">WhatsApp</th>
                  <th className="py-3 px-4">Activity</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {paginatedOrgs.map((org) => (
                  <tr key={org.id} className="hover:bg-slate-50/60 transition-colors">
                    <td className="py-3.5 px-4">
                      <div className="font-semibold text-slate-900">{org.name}</div>
                      <div className="text-[11px] text-slate-400 font-mono">{org.id}</div>
                    </td>
                    <td className="py-3.5 px-4">
                      <AdminBadge tone={org.status === "active" ? "emerald" : "rose"}>
                        {org.status}
                      </AdminBadge>
                    </td>
                    <td className="py-3.5 px-4">
                      <div className="font-semibold text-slate-900 capitalize">{org.planTier}</div>
                      <div className="text-[11px] text-slate-500 tabular-nums">
                        {org.monthlyLimit.toLocaleString("en-IN")} msgs/mo
                      </div>
                    </td>
                    <td className="py-3.5 px-4">
                      {org.trial?.isTrialing ? (
                        <AdminBadge
                          tone={org.trial.daysRemaining <= 1 ? "rose" : org.trial.daysRemaining <= 3 ? "amber" : "orange"}
                        >
                          {org.trial.daysRemaining}d left
                        </AdminBadge>
                      ) : org.trial?.isExpired ? (
                        <AdminBadge tone="rose">Expired</AdminBadge>
                      ) : org.trial?.status === "converted" ? (
                        <AdminBadge tone="emerald">Paid</AdminBadge>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                    </td>
                    <td className="py-3.5 px-4">
                      <AdminBadge
                        tone={org.whatsappStatus.production === "connected" ? "emerald" : "slate"}
                      >
                        {org.whatsappStatus.production}
                      </AdminBadge>
                      {org.displayPhoneNumber && (
                        <div className="text-[11px] text-slate-500 font-mono mt-0.5">
                          {org.displayPhoneNumber}
                        </div>
                      )}
                    </td>
                    <td className="py-3.5 px-4 text-slate-600 tabular-nums">
                      <div>{org.userCount} users · {org.contactCount} contacts</div>
                      <div className="text-[11px] text-slate-400">{org.messageCount} msgs</div>
                    </td>
                    <td className="py-3.5 px-4 text-right">
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => openDetails(org)}
                          className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 cursor-pointer"
                          title="Inspect Dossier & Audit Trail"
                        >
                          <Eye className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => openEditModal(org)}
                          className="p-1.5 rounded-lg text-slate-500 hover:text-orange-700 hover:bg-orange-50 cursor-pointer"
                          title="Edit Organization"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setTrialOrg(org);
                            setTrialDays("7");
                            setTrialNotes("");
                          }}
                          className="p-1.5 rounded-lg text-slate-500 hover:text-amber-700 hover:bg-amber-50 cursor-pointer"
                          title="Extend Trial"
                        >
                          <Clock className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setStatusConfirmOrg(org)}
                          className={`p-1.5 rounded-lg cursor-pointer ${
                            org.status === "active"
                              ? "text-slate-500 hover:text-rose-600 hover:bg-rose-50"
                              : "text-emerald-600 hover:bg-emerald-50"
                          }`}
                          title={org.status === "active" ? "Suspend Workspace" : "Reactivate Workspace"}
                        >
                          {org.status === "active" ? (
                            <Ban className="w-3.5 h-3.5" />
                          ) : (
                            <CheckCircle2 className="w-3.5 h-3.5" />
                          )}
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
          total={filteredOrgs.length}
          onPageChange={setPage}
        />
      </div>

      {/* Create Workspace Modal */}
      <AdminModal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="Create Organization Workspace"
        subtitle="Creates a clean isolated tenant with an automatic 7-day free trial"
      >
        <form onSubmit={handleCreateOrg} className="space-y-4">
          <div>
            <label className="text-xs font-semibold text-slate-700 block mb-1">
              Organization Name
            </label>
            <input
              type="text"
              required
              value={newOrgName}
              onChange={(e) => setNewOrgName(e.target.value)}
              placeholder="Acme Retail Pvt Ltd"
              className="w-full px-3 py-2 rounded-lg text-xs bg-white border border-slate-300 text-slate-900"
            />
          </div>
          <div>
            <label className="text-xs font-semibold text-slate-700 block mb-1">Initial Plan</label>
            <select
              value={newOrgPlan}
              onChange={(e) => setNewOrgPlan(e.target.value)}
              className="w-full px-3 py-2 rounded-lg text-xs bg-white border border-slate-300 text-slate-900"
            >
              <option value="starter">Starter</option>
              <option value="growth">Growth</option>
              <option value="pro">Pro</option>
              <option value="enterprise">Enterprise</option>
            </select>
          </div>
          <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
            <button
              type="button"
              onClick={() => setCreateOpen(false)}
              className="px-4 py-2 rounded-lg text-xs font-semibold border border-slate-200 text-slate-700 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={creating}
              className="px-4 py-2 rounded-lg text-xs font-semibold bg-orange-600 hover:bg-orange-700 text-white cursor-pointer disabled:opacity-50"
            >
              {creating ? "Creating..." : "Create Workspace"}
            </button>
          </div>
        </form>
      </AdminModal>

      {/* Edit Workspace Modal */}
      <AdminModal
        open={Boolean(editingOrg)}
        onClose={() => setEditingOrg(null)}
        title={`Edit Organization: ${editingOrg?.name || ""}`}
        maxWidth="max-w-xl"
      >
        <form onSubmit={handleSaveEdit} className="space-y-4">
          <div>
            <label className="text-xs font-semibold text-slate-700 block mb-1">Workspace Name</label>
            <input
              type="text"
              required
              value={editName}
              onChange={(e) => setEditName(e.target.value)}
              className="w-full px-3 py-2 rounded-lg text-xs bg-white border border-slate-300 text-slate-900"
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-xs font-semibold text-slate-700 block mb-1">Plan Tier</label>
              <select
                value={editPlan}
                onChange={(e) => setEditPlan(e.target.value)}
                className="w-full px-3 py-2 rounded-lg text-xs bg-white border border-slate-300 text-slate-900"
              >
                <option value="starter">Starter</option>
                <option value="growth">Growth</option>
                <option value="pro">Pro</option>
                <option value="enterprise">Enterprise</option>
              </select>
            </div>
            <div>
              <label className="text-xs font-semibold text-slate-700 block mb-1">
                Monthly Message Limit
              </label>
              <input
                type="number"
                min={0}
                value={editLimit}
                onChange={(e) => setEditLimit(e.target.value)}
                className="w-full px-3 py-2 rounded-lg text-xs bg-white border border-slate-300 text-slate-900 tabular-nums"
              />
            </div>
          </div>

          <div className="pt-2 border-t border-slate-100 space-y-3">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              WhatsApp Cloud API Metadata (Read/Sync Identifiers Only)
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="text-xs font-semibold text-slate-700 block mb-1">
                  Display Phone
                </label>
                <input
                  type="text"
                  value={editDisplayPhone}
                  onChange={(e) => setEditDisplayPhone(e.target.value)}
                  placeholder="+91..."
                  className="w-full px-3 py-2 rounded-lg text-xs bg-white border border-slate-300 text-slate-900 font-mono"
                />
              </div>
              <div>
                <label className="text-xs font-semibold text-slate-700 block mb-1">
                  Phone Number ID
                </label>
                <input
                  type="text"
                  value={editPhoneId}
                  onChange={(e) => setEditPhoneId(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg text-xs bg-white border border-slate-300 text-slate-900 font-mono"
                />
              </div>
              <div>
                <label className="text-xs font-semibold text-slate-700 block mb-1">WABA ID</label>
                <input
                  type="text"
                  value={editWabaId}
                  onChange={(e) => setEditWabaId(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg text-xs bg-white border border-slate-300 text-slate-900 font-mono"
                />
              </div>
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
            <button
              type="button"
              onClick={() => setEditingOrg(null)}
              className="px-4 py-2 rounded-lg text-xs font-semibold border border-slate-200 text-slate-700 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={savingEdit}
              className="px-4 py-2 rounded-lg text-xs font-semibold bg-orange-600 hover:bg-orange-700 text-white cursor-pointer disabled:opacity-50"
            >
              {savingEdit ? "Saving..." : "Save Changes"}
            </button>
          </div>
        </form>
      </AdminModal>

      {/* Extend Trial Modal */}
      <AdminModal
        open={Boolean(trialOrg)}
        onClose={() => setTrialOrg(null)}
        title={`Extend Trial: ${trialOrg?.name || ""}`}
      >
        <form onSubmit={handleExtendTrial} className="space-y-4">
          <div>
            <label className="text-xs font-semibold text-slate-700 block mb-1">
              Additional Trial Days (1–90)
            </label>
            <input
              type="number"
              min={1}
              max={90}
              required
              value={trialDays}
              onChange={(e) => setTrialDays(e.target.value)}
              className="w-full px-3 py-2 rounded-lg text-xs bg-white border border-slate-300 text-slate-900 tabular-nums"
            />
          </div>
          <div>
            <label className="text-xs font-semibold text-slate-700 block mb-1">Reason / Notes</label>
            <input
              type="text"
              value={trialNotes}
              onChange={(e) => setTrialNotes(e.target.value)}
              placeholder="e.g. Onboarding extension requested by customer"
              className="w-full px-3 py-2 rounded-lg text-xs bg-white border border-slate-300 text-slate-900"
            />
          </div>
          <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
            <button
              type="button"
              onClick={() => setTrialOrg(null)}
              className="px-4 py-2 rounded-lg text-xs font-semibold border border-slate-200 text-slate-700 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={savingTrial}
              className="px-4 py-2 rounded-lg text-xs font-semibold bg-orange-600 hover:bg-orange-700 text-white cursor-pointer disabled:opacity-50"
            >
              {savingTrial ? "Extending..." : "Extend Trial"}
            </button>
          </div>
        </form>
      </AdminModal>

      {/* Organization Dossier Modal */}
      <AdminModal
        open={detailOpen}
        onClose={() => setDetailOpen(false)}
        title={detailOrg ? `Workspace Dossier: ${detailOrg.name}` : "Workspace Dossier"}
        maxWidth="max-w-2xl"
      >
        {loadingDetail ? (
          <AdminSkeletonRows rows={4} />
        ) : detailOrg ? (
          <div className="space-y-5 text-xs">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
                <div className="text-[11px] text-slate-500">Status</div>
                <div className="font-bold text-slate-900 capitalize mt-0.5">{detailOrg.status}</div>
              </div>
              <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
                <div className="text-[11px] text-slate-500">Plan</div>
                <div className="font-bold text-slate-900 capitalize mt-0.5">{detailOrg.planTier}</div>
              </div>
              <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
                <div className="text-[11px] text-slate-500">Monthly Usage</div>
                <div className="font-bold text-slate-900 tabular-nums mt-0.5">
                  {(detailOrg.monthOutboundMessages ?? 0).toLocaleString("en-IN")} /{" "}
                  {detailOrg.monthlyLimit.toLocaleString("en-IN")}
                </div>
              </div>
              <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
                <div className="text-[11px] text-slate-500">Trial</div>
                <div className="font-bold text-slate-900 mt-0.5">
                  {detailOrg.trial?.isTrialing
                    ? `${detailOrg.trial.daysRemaining}d left`
                    : detailOrg.trial?.status || "none"}
                </div>
              </div>
            </div>

            <div>
              <h4 className="font-bold text-slate-900 mb-2">Workspace Members ({detailOrg.users?.length || 0})</h4>
              <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg overflow-hidden">
                {(detailOrg.users || []).map((u) => (
                  <div key={u.id} className="px-3 py-2 flex items-center justify-between bg-white">
                    <div>
                      <span className="font-semibold text-slate-900">{u.name || "Unnamed"}</span>
                      <span className="text-slate-500 ml-2">{u.email}</span>
                    </div>
                    <AdminBadge tone={u.status === "active" ? "emerald" : "rose"}>
                      {u.role} · {u.status}
                    </AdminBadge>
                  </div>
                ))}
              </div>
            </div>

            <div>
              <h4 className="font-bold text-slate-900 mb-2">Recent Audit Events</h4>
              {(detailOrg.auditLogs || []).length === 0 ? (
                <p className="text-slate-500">No audit events logged for this organization yet.</p>
              ) : (
                <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg overflow-hidden">
                  {detailOrg.auditLogs.map((log) => (
                    <div key={log.id} className="px-3 py-2 flex items-center justify-between bg-white">
                      <div>
                        <span className="font-semibold text-slate-900">{log.action}</span>
                        <span className="text-slate-500 ml-2">by {log.actorEmail}</span>
                      </div>
                      <span className="text-[11px] text-slate-400 tabular-nums">
                        {new Date(log.createdAt).toLocaleString("en-IN")}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        ) : (
          <p className="text-xs text-slate-500">Organization details unavailable.</p>
        )}
      </AdminModal>

      {/* Suspend / Reactivate Confirmation Modal */}
      <AdminConfirmModal
        open={Boolean(statusConfirmOrg)}
        onClose={() => setStatusConfirmOrg(null)}
        onConfirm={handleConfirmStatusToggle}
        title={
          statusConfirmOrg?.status === "active"
            ? "Suspend Organization Workspace?"
            : "Reactivate Organization Workspace?"
        }
        description={
          statusConfirmOrg?.status === "active"
            ? `Suspending "${statusConfirmOrg.name}" blocks all outbound WhatsApp messages and dashboard access for this workspace until reactivated. No customer data is deleted.`
            : `Reactivating "${statusConfirmOrg?.name}" restores workspace access and outbound messaging according to its plan limits.`
        }
        confirmLabel={statusConfirmOrg?.status === "active" ? "Suspend Workspace" : "Reactivate Workspace"}
        confirmVariant={statusConfirmOrg?.status === "active" ? "danger" : "primary"}
        loading={togglingStatus}
      />
    </AdminLayout>
  );
}
