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
  Users,
  Search,
  RefreshCw,
  Eye,
  Edit3,
  KeyRound,
  Ban,
  CheckCircle2,
  Copy,
  Check,
} from "lucide-react";

interface TrialInfo {
  status: "none" | "active" | "expired" | "converted" | "ended";
  isTrialing: boolean;
  isExpired: boolean;
  daysRemaining: number;
  endsAt: string | null;
}

interface UserItem {
  id: string;
  name: string | null;
  email: string | null;
  role: string;
  status: string;
  organizationId: string | null;
  organization?: {
    id: string;
    name: string | null;
    status: string;
    planTier?: string | null;
  } | null;
  trial?: TrialInfo;
  createdAt: string;
}

interface OrgOption {
  id: string;
  name: string;
}

interface CustomerDossier {
  user: {
    id: string;
    name: string | null;
    email: string | null;
    role: string;
    status: string;
    createdAt: string;
  };
  organization: {
    id: string;
    name: string;
    status: string;
    planTier: string;
    monthlyLimit: number;
  } | null;
  trial: TrialInfo;
  usage: {
    contacts: number;
    totalMessages: number;
    monthMessages: number;
    monthlyLimit: number;
    percentageUsed: number;
  };
  whatsapp: {
    status: string;
    displayPhoneNumber: string | null;
    phoneNumberId: string | null;
  };
  auditLogs: Array<{
    id: string;
    action: string;
    actorEmail: string;
    createdAt: string;
  }>;
}

const PAGE_SIZE = 10;

export default function AdminUsersPage() {
  const [users, setUsers] = useState<UserItem[]>([]);
  const [orgs, setOrgs] = useState<OrgOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const [search, setSearch] = useState("");
  const [roleFilter, setRoleFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [page, setPage] = useState(1);

  // Dossier Modal
  const [dossierOpen, setDossierOpen] = useState(false);
  const [loadingDossier, setLoadingDossier] = useState(false);
  const [dossier, setDossier] = useState<CustomerDossier | null>(null);

  // Edit User Modal
  const [editingUser, setEditingUser] = useState<UserItem | null>(null);
  const [editName, setEditName] = useState("");
  const [editEmail, setEditEmail] = useState("");
  const [editRole, setEditRole] = useState("customer");
  const [editOrgId, setEditOrgId] = useState("");
  const [editStatus, setEditStatus] = useState<"active" | "suspended">("active");
  const [savingEdit, setSavingEdit] = useState(false);

  // Password Reset Modal (never reveals existing password!)
  const [resetUser, setResetUser] = useState<UserItem | null>(null);
  const [resetMode, setResetMode] = useState<"token" | "temporary_password">("token");
  const [tempPassword, setTempPassword] = useState("");
  const [generatedResetUrl, setGeneratedResetUrl] = useState<string | null>(null);
  const [copiedReset, setCopiedReset] = useState(false);
  const [resetting, setResetting] = useState(false);

  // Confirm Suspend / Reactivate
  const [confirmStatusUser, setConfirmStatusUser] = useState<UserItem | null>(null);
  const [togglingStatus, setTogglingStatus] = useState(false);

  const loadDirectory = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [userRes, orgRes] = await Promise.all([
        fetch("/api/admin/users", { cache: "no-store" }),
        fetch("/api/admin/organizations", { cache: "no-store" }),
      ]);
      const [userData, orgData] = await Promise.all([userRes.json(), orgRes.json()]);
      if (userRes.ok && userData.success) {
        setUsers(userData.users || []);
      } else {
        setError(userData.error || "Unable to load customer directory.");
      }
      if (orgRes.ok && orgData.success) {
        setOrgs(
          (orgData.organizations || []).map((o: { id: string; name: string }) => ({
            id: o.id,
            name: o.name,
          }))
        );
      }
    } catch {
      setError("Network error while loading customer directory.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    Promise.resolve().then(() => {
      if (active) loadDirectory();
    });
    return () => {
      active = false;
    };
  }, [loadDirectory]);

  const filteredUsers = useMemo(() => {
    return users.filter((u) => {
      if (search.trim()) {
        const q = search.trim().toLowerCase();
        if (
          !(u.name || "").toLowerCase().includes(q) &&
          !(u.email || "").toLowerCase().includes(q) &&
          !(u.organization?.name || "").toLowerCase().includes(q)
        ) {
          return false;
        }
      }
      if (roleFilter !== "all" && u.role !== roleFilter) return false;
      if (statusFilter !== "all" && (u.status || "active") !== statusFilter) return false;
      return true;
    });
  }, [users, search, roleFilter, statusFilter]);

  const paginatedUsers = useMemo(() => {
    const start = (page - 1) * PAGE_SIZE;
    return filteredUsers.slice(start, start + PAGE_SIZE);
  }, [filteredUsers, page]);

  const openDossier = async (user: UserItem) => {
    setDossierOpen(true);
    setLoadingDossier(true);
    setDossier(null);
    try {
      const res = await fetch(`/api/admin/users/${user.id}`, { cache: "no-store" });
      const data = await res.json();
      if (res.ok && data.success) {
        setDossier(data.customer);
      }
    } finally {
      setLoadingDossier(false);
    }
  };

  const openEditModal = (user: UserItem) => {
    setEditingUser(user);
    setEditName(user.name || "");
    setEditEmail(user.email || "");
    setEditRole(user.role || "customer");
    setEditOrgId(user.organizationId || "");
    setEditStatus(user.status === "suspended" ? "suspended" : "active");
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingUser) return;
    setSavingEdit(true);
    setError(null);
    try {
      const res = await fetch(`/api/admin/users/${editingUser.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: editName,
          email: editEmail,
          role: editRole,
          organizationId: editOrgId || null,
          status: editStatus,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setError(data.error || "Unable to update customer profile.");
      } else {
        setSuccess(data.message || "Customer profile updated.");
        setEditingUser(null);
        await loadDirectory();
      }
    } catch {
      setError("Network error while saving customer changes.");
    } finally {
      setSavingEdit(false);
    }
  };

  const openResetModal = (user: UserItem) => {
    setResetUser(user);
    setResetMode("token");
    setTempPassword("");
    setGeneratedResetUrl(null);
    setCopiedReset(false);
  };

  const handlePasswordReset = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resetUser) return;
    setResetting(true);
    setError(null);
    try {
      const res = await fetch(`/api/admin/users/${resetUser.id}/reset-password`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          resetMode === "temporary_password"
            ? { mode: "temporary_password", temporaryPassword: tempPassword }
            : { mode: "token" }
        ),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setError(data.error || "Unable to reset password.");
      } else if (resetMode === "token" && data.resetUrl) {
        setGeneratedResetUrl(`${window.location.origin}${data.resetUrl}`);
        setSuccess("Single-use 1-hour password reset link generated.");
      } else {
        setSuccess(
          data.message || "Temporary password set securely and active sessions revoked."
        );
        setResetUser(null);
      }
    } catch {
      setError("Network error while resetting password.");
    } finally {
      setResetting(false);
    }
  };

  const handleConfirmStatusToggle = async () => {
    if (!confirmStatusUser) return;
    setTogglingStatus(true);
    setError(null);
    const nextStatus = confirmStatusUser.status === "active" ? "suspended" : "active";
    try {
      const res = await fetch(`/api/admin/users/${confirmStatusUser.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: nextStatus }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setError(data.error || "Unable to change user status.");
      } else {
        setSuccess(
          `User "${confirmStatusUser.email}" is now ${nextStatus}. Existing sessions have been revoked.`
        );
        setConfirmStatusUser(null);
        await loadDirectory();
      }
    } catch {
      setError("Network error while updating account status.");
    } finally {
      setTogglingStatus(false);
    }
  };

  return (
    <AdminLayout
      title="Customers & Accounts"
      subtitle="Search accounts, edit profile details, inspect workspace trials & usage, reset passwords securely, and manage account access"
      action={
        <button
          type="button"
          onClick={loadDirectory}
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
            placeholder="Search by customer name, email, or organization..."
            className="w-full pl-9 pr-3 py-2 rounded-lg text-xs bg-white border border-slate-300 text-slate-900 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-orange-500/20 focus:border-orange-600"
          />
        </div>
        <select
          value={roleFilter}
          onChange={(e) => {
            setRoleFilter(e.target.value);
            setPage(1);
          }}
          className="px-3 py-2 rounded-lg text-xs bg-white border border-slate-300 text-slate-700"
        >
          <option value="all">All Roles</option>
          <option value="customer">Customer</option>
          <option value="admin">Workspace Admin</option>
          <option value="super_admin">Platform Owner</option>
        </select>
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
      </div>

      {/* Directory Table */}
      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        {loading ? (
          <AdminSkeletonRows rows={6} />
        ) : paginatedUsers.length === 0 ? (
          <AdminEmptyState
            icon={<Users className="w-5 h-5" />}
            title="No customer accounts match your filters"
            description="Try clearing the search query or role/status filter."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/80 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  <th className="py-3 px-4">Customer</th>
                  <th className="py-3 px-4">Role & Status</th>
                  <th className="py-3 px-4">Organization</th>
                  <th className="py-3 px-4">Workspace Trial</th>
                  <th className="py-3 px-4">Joined</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {paginatedUsers.map((user) => (
                  <tr key={user.id} className="hover:bg-slate-50/60 transition-colors">
                    <td className="py-3.5 px-4">
                      <div className="font-semibold text-slate-900">
                        {user.name || "Unnamed User"}
                      </div>
                      <div className="text-[11px] text-slate-500">{user.email}</div>
                    </td>
                    <td className="py-3.5 px-4 space-x-1.5">
                      <AdminBadge
                        tone={user.role === "super_admin" ? "orange" : user.role === "admin" ? "indigo" : "slate"}
                      >
                        {user.role}
                      </AdminBadge>
                      <AdminBadge tone={user.status === "active" ? "emerald" : "rose"}>
                        {user.status}
                      </AdminBadge>
                    </td>
                    <td className="py-3.5 px-4">
                      {user.organization ? (
                        <>
                          <div className="font-medium text-slate-900">
                            {user.organization.name || "Workspace"}
                          </div>
                          <div className="text-[11px] text-slate-400 capitalize">
                            {user.organization.planTier || "starter"} plan
                          </div>
                        </>
                      ) : (
                        <span className="text-slate-400">Unassigned</span>
                      )}
                    </td>
                    <td className="py-3.5 px-4">
                      {user.trial?.isTrialing ? (
                        <AdminBadge
                          tone={
                            user.trial.daysRemaining <= 1
                              ? "rose"
                              : user.trial.daysRemaining <= 3
                              ? "amber"
                              : "orange"
                          }
                        >
                          {user.trial.daysRemaining}d left
                        </AdminBadge>
                      ) : user.trial?.isExpired ? (
                        <AdminBadge tone="rose">Expired</AdminBadge>
                      ) : user.trial?.status === "converted" ? (
                        <AdminBadge tone="emerald">Converted</AdminBadge>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                    </td>
                    <td className="py-3.5 px-4 text-slate-500 tabular-nums whitespace-nowrap">
                      {new Date(user.createdAt).toLocaleDateString("en-IN", {
                        day: "numeric",
                        month: "short",
                        year: "numeric",
                      })}
                    </td>
                    <td className="py-3.5 px-4 text-right">
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => openDossier(user)}
                          className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 cursor-pointer"
                          title="Inspect Customer Dossier"
                        >
                          <Eye className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => openEditModal(user)}
                          className="p-1.5 rounded-lg text-slate-500 hover:text-orange-700 hover:bg-orange-50 cursor-pointer"
                          title="Edit Profile & Workspace"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => openResetModal(user)}
                          className="p-1.5 rounded-lg text-slate-500 hover:text-amber-700 hover:bg-amber-50 cursor-pointer"
                          title="Secure Password Reset"
                        >
                          <KeyRound className="w-3.5 h-3.5" />
                        </button>
                        {user.role !== "super_admin" && (
                          <button
                            type="button"
                            onClick={() => setConfirmStatusUser(user)}
                            className={`p-1.5 rounded-lg cursor-pointer ${
                              user.status === "active"
                                ? "text-slate-500 hover:text-rose-600 hover:bg-rose-50"
                                : "text-emerald-600 hover:bg-emerald-50"
                            }`}
                            title={user.status === "active" ? "Suspend Account" : "Reactivate Account"}
                          >
                            {user.status === "active" ? (
                              <Ban className="w-3.5 h-3.5" />
                            ) : (
                              <CheckCircle2 className="w-3.5 h-3.5" />
                            )}
                          </button>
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
          total={filteredUsers.length}
          onPageChange={setPage}
        />
      </div>

      {/* Customer Dossier Modal */}
      <AdminModal
        open={dossierOpen}
        onClose={() => setDossierOpen(false)}
        title={dossier ? `Customer Dossier: ${dossier.user.name || dossier.user.email}` : "Customer Dossier"}
        maxWidth="max-w-2xl"
      >
        {loadingDossier ? (
          <AdminSkeletonRows rows={4} />
        ) : dossier ? (
          <div className="space-y-5 text-xs">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
                <div className="text-[11px] text-slate-500">Account Status</div>
                <div className="font-bold text-slate-900 capitalize mt-0.5">
                  {dossier.user.status} ({dossier.user.role})
                </div>
              </div>
              <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
                <div className="text-[11px] text-slate-500">Workspace Plan</div>
                <div className="font-bold text-slate-900 capitalize mt-0.5">
                  {dossier.organization?.planTier || "None"}
                </div>
              </div>
              <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
                <div className="text-[11px] text-slate-500">Trial Status</div>
                <div className="font-bold text-slate-900 mt-0.5">
                  {dossier.trial?.isTrialing
                    ? `${dossier.trial.daysRemaining}d remaining`
                    : dossier.trial?.status || "none"}
                </div>
              </div>
              <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
                <div className="text-[11px] text-slate-500">WhatsApp</div>
                <div className="font-bold text-slate-900 capitalize mt-0.5">
                  {dossier.whatsapp?.status || "disconnected"}
                </div>
              </div>
            </div>

            <div className="p-4 rounded-lg bg-slate-50 border border-slate-200 space-y-2 tabular-nums">
              <div className="flex justify-between">
                <span className="text-slate-500">Monthly Outbound Usage</span>
                <span className="font-semibold text-slate-900">
                  {dossier.usage.monthMessages.toLocaleString("en-IN")} /{" "}
                  {dossier.usage.monthlyLimit.toLocaleString("en-IN")} ({dossier.usage.percentageUsed}%)
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Total Contacts / Messages</span>
                <span className="font-semibold text-slate-900">
                  {dossier.usage.contacts.toLocaleString("en-IN")} contacts ·{" "}
                  {dossier.usage.totalMessages.toLocaleString("en-IN")} msgs
                </span>
              </div>
              {dossier.whatsapp?.displayPhoneNumber && (
                <div className="flex justify-between">
                  <span className="text-slate-500">Connected Phone</span>
                  <span className="font-mono text-slate-900">{dossier.whatsapp.displayPhoneNumber}</span>
                </div>
              )}
            </div>

            <div>
              <h4 className="font-bold text-slate-900 mb-2">Account & Workspace Audit Log</h4>
              {(dossier.auditLogs || []).length === 0 ? (
                <p className="text-slate-500">No recent administrative events recorded.</p>
              ) : (
                <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg overflow-hidden">
                  {dossier.auditLogs.map((log) => (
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
          <p className="text-xs text-slate-500">Customer details unavailable.</p>
        )}
      </AdminModal>

      {/* Edit Customer Modal */}
      <AdminModal
        open={Boolean(editingUser)}
        onClose={() => setEditingUser(null)}
        title={`Edit Customer: ${editingUser?.email || ""}`}
        subtitle="Email, role, workspace, or status changes automatically revoke active user sessions"
      >
        <form onSubmit={handleSaveEdit} className="space-y-4">
          <div>
            <label className="text-xs font-semibold text-slate-700 block mb-1">Full Name</label>
            <input
              type="text"
              value={editName}
              onChange={(e) => setEditName(e.target.value)}
              className="w-full px-3 py-2 rounded-lg text-xs bg-white border border-slate-300 text-slate-900"
            />
          </div>
          <div>
            <label className="text-xs font-semibold text-slate-700 block mb-1">Email Address</label>
            <input
              type="email"
              required
              value={editEmail}
              onChange={(e) => setEditEmail(e.target.value)}
              className="w-full px-3 py-2 rounded-lg text-xs bg-white border border-slate-300 text-slate-900"
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-xs font-semibold text-slate-700 block mb-1">Role</label>
              <select
                value={editRole}
                disabled={editingUser?.role === "super_admin"}
                onChange={(e) => setEditRole(e.target.value)}
                className="w-full px-3 py-2 rounded-lg text-xs bg-white border border-slate-300 text-slate-900 disabled:bg-slate-100"
              >
                <option value="customer">Customer</option>
                <option value="admin">Workspace Admin</option>
                {editingUser?.role === "super_admin" && (
                  <option value="super_admin">Platform Owner</option>
                )}
              </select>
            </div>
            <div>
              <label className="text-xs font-semibold text-slate-700 block mb-1">Status</label>
              <select
                value={editStatus}
                disabled={editingUser?.role === "super_admin"}
                onChange={(e) => setEditStatus(e.target.value as "active" | "suspended")}
                className="w-full px-3 py-2 rounded-lg text-xs bg-white border border-slate-300 text-slate-900 disabled:bg-slate-100"
              >
                <option value="active">Active</option>
                <option value="suspended">Suspended</option>
              </select>
            </div>
          </div>
          <div>
            <label className="text-xs font-semibold text-slate-700 block mb-1">
              Assigned Organization Workspace
            </label>
            <select
              value={editOrgId}
              onChange={(e) => setEditOrgId(e.target.value)}
              className="w-full px-3 py-2 rounded-lg text-xs bg-white border border-slate-300 text-slate-900"
            >
              <option value="">Unassigned</option>
              {orgs.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </select>
          </div>
          <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
            <button
              type="button"
              onClick={() => setEditingUser(null)}
              className="px-4 py-2 rounded-lg text-xs font-semibold border border-slate-200 text-slate-700 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={savingEdit}
              className="px-4 py-2 rounded-lg text-xs font-semibold bg-orange-600 hover:bg-orange-700 text-white cursor-pointer disabled:opacity-50"
            >
              {savingEdit ? "Saving..." : "Save Profile"}
            </button>
          </div>
        </form>
      </AdminModal>

      {/* Secure Password Reset Modal */}
      <AdminModal
        open={Boolean(resetUser)}
        onClose={() => setResetUser(null)}
        title={`Secure Password Reset: ${resetUser?.email || ""}`}
        subtitle="Existing passwords are hashed with bcrypt and can never be viewed"
      >
        <form onSubmit={handlePasswordReset} className="space-y-4">
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => {
                setResetMode("token");
                setGeneratedResetUrl(null);
              }}
              className={`py-2 px-3 rounded-lg text-xs font-semibold border cursor-pointer ${
                resetMode === "token"
                  ? "bg-orange-50 border-orange-300 text-orange-700"
                  : "bg-white border-slate-200 text-slate-600"
              }`}
            >
              Single-Use Reset Link
            </button>
            <button
              type="button"
              onClick={() => {
                setResetMode("temporary_password");
                setGeneratedResetUrl(null);
              }}
              className={`py-2 px-3 rounded-lg text-xs font-semibold border cursor-pointer ${
                resetMode === "temporary_password"
                  ? "bg-orange-50 border-orange-300 text-orange-700"
                  : "bg-white border-slate-200 text-slate-600"
              }`}
            >
              Set Temporary Password
            </button>
          </div>

          {resetMode === "temporary_password" ? (
            <div>
              <label className="text-xs font-semibold text-slate-700 block mb-1">
                New Temporary Password (min 8 chars)
              </label>
              <input
                type="password"
                required
                minLength={8}
                value={tempPassword}
                onChange={(e) => setTempPassword(e.target.value)}
                placeholder="Enter a strong temporary password"
                className="w-full px-3 py-2 rounded-lg text-xs bg-white border border-slate-300 text-slate-900"
              />
            </div>
          ) : (
            <p className="text-xs text-slate-500 leading-relaxed">
              Generates a cryptographically random 1-hour single-use password reset link stored as a SHA-256 hash.
            </p>
          )}

          {generatedResetUrl && (
            <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 space-y-2">
              <div className="text-[11px] font-semibold text-emerald-800">
                One-Time Reset URL (Expires in 1 Hour)
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  readOnly
                  value={generatedResetUrl}
                  className="flex-1 px-2.5 py-1.5 rounded bg-white border border-emerald-200 text-[11px] font-mono text-slate-800"
                />
                <button
                  type="button"
                  onClick={() => {
                    navigator.clipboard.writeText(generatedResetUrl);
                    setCopiedReset(true);
                    setTimeout(() => setCopiedReset(false), 2000);
                  }}
                  className="px-2.5 py-1.5 rounded bg-emerald-600 text-white text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
                >
                  {copiedReset ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  {copiedReset ? "Copied" : "Copy"}
                </button>
              </div>
            </div>
          )}

          <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
            <button
              type="button"
              onClick={() => setResetUser(null)}
              className="px-4 py-2 rounded-lg text-xs font-semibold border border-slate-200 text-slate-700 cursor-pointer"
            >
              Close
            </button>
            <button
              type="submit"
              disabled={resetting}
              className="px-4 py-2 rounded-lg text-xs font-semibold bg-orange-600 hover:bg-orange-700 text-white cursor-pointer disabled:opacity-50"
            >
              {resetting
                ? "Processing..."
                : resetMode === "token"
                ? "Generate Reset Link"
                : "Set Password & Revoke Sessions"}
            </button>
          </div>
        </form>
      </AdminModal>

      {/* Confirm Suspend / Reactivate User */}
      <AdminConfirmModal
        open={Boolean(confirmStatusUser)}
        onClose={() => setConfirmStatusUser(null)}
        onConfirm={handleConfirmStatusToggle}
        title={
          confirmStatusUser?.status === "active"
            ? "Suspend Customer Account?"
            : "Reactivate Customer Account?"
        }
        description={
          confirmStatusUser?.status === "active"
            ? `Suspending "${confirmStatusUser.email}" immediately invalidates all active sessions and prevents sign-in until reactivated.`
            : `Reactivating "${confirmStatusUser?.email}" restores login access to their assigned organization workspace.`
        }
        confirmLabel={confirmStatusUser?.status === "active" ? "Suspend Account" : "Reactivate Account"}
        confirmVariant={confirmStatusUser?.status === "active" ? "danger" : "primary"}
        loading={togglingStatus}
      />
    </AdminLayout>
  );
}
