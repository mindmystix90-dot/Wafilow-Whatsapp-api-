"use client";

import { useState, useEffect, useCallback } from "react";
import AppLayout from "@/components/AppLayout";
import Link from "next/link";
import {
  Users,
  UserPlus,
  Copy,
  Check,
  Trash2,
  Loader2,
  AlertCircle,
  MessageSquare,
  Shield,
  Mail,
  X,
  Clock,
  Info,
} from "lucide-react";

interface TeamMember {
  id: string;
  name: string | null;
  email: string;
  role: string;
  workspaceRole: "owner" | "admin" | "agent" | "super_admin";
  status: string;
  createdAt: string;
  assignedConversations: number;
}

interface TeamInvite {
  id: string;
  email: string;
  role: string;
  status: string;
  expiresAt: string;
  createdAt: string;
  invitedByEmail: string | null;
}

interface TeamState {
  organizationName: string;
  planTier: string;
  seatLimit: number;
  usedSeats: number;
  pendingSeats: number;
  canInviteMore: boolean;
  emailDeliveryConfigured: boolean;
  members: TeamMember[];
  invites: TeamInvite[];
  migrationNotice: string | null;
  currentUser: {
    id: string;
    email: string;
    role: string;
    workspaceRole: string;
    canManageTeam: boolean;
  };
}

const ROLE_LABELS: Record<string, string> = {
  owner: "Owner",
  admin: "Admin",
  agent: "Agent",
  super_admin: "Super Admin",
};

export default function TeamPage() {
  const [team, setTeam] = useState<TeamState | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  // Invite modal state
  const [showInviteModal, setShowInviteModal] = useState(false);
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<"agent" | "admin">("agent");
  const [isCreatingInvite, setIsCreatingInvite] = useState(false);
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [createdInviteLink, setCreatedInviteLink] = useState<string | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);

  // Busy states for member/invite actions
  const [busyMemberId, setBusyMemberId] = useState<string | null>(null);
  const [busyInviteId, setBusyInviteId] = useState<string | null>(null);

  const loadTeam = useCallback(async () => {
    try {
      setError(null);
      const res = await fetch("/api/team", { cache: "no-store" });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setError(data.error || "Unable to load workspace team.");
        return;
      }
      setTeam(data);
    } catch {
      setError("Network error while loading team data.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => {
      if (active) void loadTeam();
    });
    return () => {
      active = false;
    };
  }, [loadTeam]);

  const handleCreateInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    setInviteError(null);
    setCreatedInviteLink(null);
    setIsCreatingInvite(true);
    try {
      const res = await fetch("/api/team", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: inviteEmail.trim(), role: inviteRole }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setInviteError(data.error || "Could not create invitation.");
        return;
      }
      const fullLink =
        data.inviteUrl?.startsWith("http")
          ? data.inviteUrl
          : `${window.location.origin}${data.invitePath}`;
      setCreatedInviteLink(fullLink);
      setInviteEmail("");
      await loadTeam();
    } catch {
      setInviteError("Network error while creating invitation.");
    } finally {
      setIsCreatingInvite(false);
    }
  };

  const handleCopyLink = async () => {
    if (!createdInviteLink) return;
    try {
      await navigator.clipboard.writeText(createdInviteLink);
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 2000);
    } catch {
      // Clipboard API fallback ignored cleanly
    }
  };

  const handleRoleChange = async (memberId: string, newRole: string) => {
    setBusyMemberId(memberId);
    setFeedback(null);
    setError(null);
    try {
      const res = await fetch(`/api/team/${encodeURIComponent(memberId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ role: newRole }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setError(data.error || "Could not update member role.");
        return;
      }
      setFeedback("Member role updated.");
      await loadTeam();
    } catch {
      setError("Network error updating role.");
    } finally {
      setBusyMemberId(null);
    }
  };

  const handleRemoveMember = async (member: TeamMember) => {
    setBusyMemberId(member.id);
    setFeedback(null);
    setError(null);
    try {
      const res = await fetch(`/api/team/${encodeURIComponent(member.id)}`, {
        method: "DELETE",
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setError(data.error || "Could not remove member.");
        return;
      }
      setFeedback(`${member.name || member.email} has been removed and their chats unassigned.`);
      await loadTeam();
    } catch {
      setError("Network error removing member.");
    } finally {
      setBusyMemberId(null);
    }
  };

  const handleRevokeInvite = async (inviteId: string) => {
    setBusyInviteId(inviteId);
    setFeedback(null);
    setError(null);
    try {
      const res = await fetch(`/api/team/invites/${encodeURIComponent(inviteId)}`, {
        method: "DELETE",
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setError(data.error || "Could not revoke invitation.");
        return;
      }
      setFeedback("Invitation revoked.");
      await loadTeam();
    } catch {
      setError("Network error revoking invitation.");
    } finally {
      setBusyInviteId(null);
    }
  };

  const totalReserved = (team?.usedSeats || 0) + (team?.pendingSeats || 0);
  const seatPercent = team?.seatLimit
    ? Math.min(100, Math.round((totalReserved / team.seatLimit) * 100))
    : 0;

  return (
    <AppLayout
      title="Team & Agents"
      subtitle="Manage workspace roles, agent seats, and conversation routing"
      action={
        <div className="flex items-center gap-2">
          <Link
            href="/inbox"
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold transition-colors"
          >
            <MessageSquare className="w-3.5 h-3.5" />
            <span>Live Inbox</span>
          </Link>
          {team?.currentUser?.canManageTeam && (
            <button
              type="button"
              onClick={() => {
                setInviteError(null);
                setCreatedInviteLink(null);
                setShowInviteModal(true);
              }}
              disabled={!team.canInviteMore || Boolean(team.migrationNotice)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#5938F5] hover:bg-[#4d2ee0] disabled:opacity-45 text-white text-xs font-semibold shadow-xs transition-colors cursor-pointer"
            >
              <UserPlus className="w-3.5 h-3.5" />
              <span>Invite Member</span>
            </button>
          )}
        </div>
      }
    >
      <div className="space-y-6 max-w-5xl mx-auto">
        {loading ? (
          <div className="py-20 flex flex-col items-center justify-center text-slate-400 gap-2">
            <Loader2 className="w-6 h-6 animate-spin text-[#5938F5]" />
            <span className="text-xs font-medium">Loading workspace team...</span>
          </div>
        ) : (
          <>
            {error && (
              <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 text-rose-600" />
                <span>{error}</span>
              </div>
            )}

            {feedback && (
              <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Check className="w-4 h-4 shrink-0 text-emerald-600" />
                  <span>{feedback}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setFeedback(null)}
                  className="text-emerald-700 hover:text-emerald-900"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {team?.migrationNotice && (
              <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs flex items-start gap-2">
                <Info className="w-4 h-4 shrink-0 mt-0.5 text-amber-600" />
                <span>{team.migrationNotice}</span>
              </div>
            )}

            {/* Seat Allocation & Workspace Overview */}
            {team && (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div className="p-5 rounded-xl border border-slate-200 bg-white shadow-xs">
                  <div className="text-xs font-semibold text-slate-500 uppercase tracking-wider">
                    Workspace
                  </div>
                  <div className="mt-1.5 text-lg font-bold text-slate-900 truncate">
                    {team.organizationName}
                  </div>
                  <div className="mt-1 text-xs text-slate-500 capitalize">
                    Plan: <span className="font-semibold text-slate-700">{team.planTier}</span>
                  </div>
                </div>

                <div className="p-5 rounded-xl border border-slate-200 bg-white shadow-xs">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-slate-500 uppercase tracking-wider">
                      Seats Used
                    </span>
                    <span className="text-xs font-semibold text-slate-700 tabular-nums">
                      {totalReserved} / {team.seatLimit}
                    </span>
                  </div>
                  <div className="mt-2 h-2 rounded-full bg-slate-100 overflow-hidden">
                    <div
                      className={`h-full rounded-full transition-all ${
                        seatPercent >= 90 ? "bg-amber-500" : "bg-[#5938F5]"
                      }`}
                      style={{ width: `${seatPercent}%` }}
                    />
                  </div>
                  <div className="mt-2 text-xs text-slate-500 tabular-nums">
                    {team.usedSeats} active · {team.pendingSeats} pending invite{team.pendingSeats === 1 ? "" : "s"}
                  </div>
                </div>

                <div className="p-5 rounded-xl border border-slate-200 bg-white shadow-xs">
                  <div className="text-xs font-semibold text-slate-500 uppercase tracking-wider">
                    Invite Delivery
                  </div>
                  <div className="mt-1.5 text-sm font-bold text-slate-900">
                    {team.emailDeliveryConfigured
                      ? "Email + Shareable Link"
                      : "Shareable Invite Links"}
                  </div>
                  <div className="mt-1 text-xs text-slate-500 leading-relaxed">
                    {team.emailDeliveryConfigured
                      ? "Invites generate single-use expiring links."
                      : "Automated email delivery is not configured. Copy and share generated invite links directly with your teammates."}
                  </div>
                </div>
              </div>
            )}

            {/* Team Members Table */}
            {team && (
              <div className="rounded-xl border border-slate-200 bg-white shadow-xs overflow-hidden">
                <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Users className="w-4 h-4 text-[#5938F5]" />
                    <h3 className="text-sm font-bold text-slate-900">
                      Workspace Members ({team.members.length})
                    </h3>
                  </div>
                  <span className="text-xs text-slate-500">
                    Assign chats to active agents directly from Live Inbox
                  </span>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-100 bg-slate-50/80 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                        <th className="px-5 py-3">Member</th>
                        <th className="px-5 py-3">Role</th>
                        <th className="px-5 py-3">Status</th>
                        <th className="px-5 py-3 text-right">Assigned Chats</th>
                        {team.currentUser.canManageTeam && (
                          <th className="px-5 py-3 text-right">Actions</th>
                        )}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-xs">
                      {team.members.map((member) => {
                        const isSelf = member.id === team.currentUser.id;
                        const isOwner =
                          member.workspaceRole === "owner" ||
                          member.workspaceRole === "super_admin";
                        const canEditRow =
                          team.currentUser.canManageTeam &&
                          !isSelf &&
                          !isOwner &&
                          member.status !== "suspended";
                        const initial = (member.name || member.email || "U")
                          .charAt(0)
                          .toUpperCase();

                        return (
                          <tr key={member.id} className="hover:bg-slate-50/70 transition-colors">
                            <td className="px-5 py-3.5">
                              <div className="flex items-center gap-3 min-w-0">
                                <div className="w-8 h-8 rounded-full bg-[#5938F5]/10 text-[#5938F5] font-bold flex items-center justify-center text-xs shrink-0">
                                  {initial}
                                </div>
                                <div className="min-w-0">
                                  <div className="font-semibold text-slate-900 truncate flex items-center gap-1.5">
                                    <span>{member.name || "Unnamed User"}</span>
                                    {isSelf && (
                                      <span className="text-[10px] font-semibold text-slate-500">
                                        (You)
                                      </span>
                                    )}
                                  </div>
                                  <div className="text-[11px] font-mono text-slate-500 truncate">
                                    {member.email}
                                  </div>
                                </div>
                              </div>
                            </td>

                            <td className="px-5 py-3.5">
                              {canEditRow ? (
                                <select
                                  value={member.workspaceRole === "admin" ? "admin" : "agent"}
                                  disabled={busyMemberId === member.id}
                                  onChange={(e) => handleRoleChange(member.id, e.target.value)}
                                  className="px-2.5 py-1 rounded-lg border border-slate-200 bg-white text-slate-800 text-xs font-medium focus:outline-none focus:ring-2 focus:ring-[#5938F5]/20 focus:border-[#5938F5]"
                                >
                                  <option value="agent">Agent</option>
                                  <option value="admin">Admin</option>
                                </select>
                              ) : (
                                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-slate-100 text-slate-700 font-semibold text-[11px]">
                                  <Shield className="w-3 h-3 text-slate-500" />
                                  {ROLE_LABELS[member.workspaceRole] || member.role}
                                </span>
                              )}
                            </td>

                            <td className="px-5 py-3.5">
                              <span
                                className={`inline-flex items-center gap-1.5 text-[11px] font-semibold ${
                                  member.status === "suspended"
                                    ? "text-rose-600"
                                    : "text-emerald-700"
                                }`}
                              >
                                <span
                                  className={`w-1.5 h-1.5 rounded-full ${
                                    member.status === "suspended"
                                      ? "bg-rose-500"
                                      : "bg-emerald-500"
                                  }`}
                                />
                                {member.status === "suspended" ? "Removed" : "Active"}
                              </span>
                            </td>

                            <td className="px-5 py-3.5 text-right font-semibold text-slate-700 tabular-nums">
                              {member.assignedConversations}
                            </td>

                            {team.currentUser.canManageTeam && (
                              <td className="px-5 py-3.5 text-right">
                                {canEditRow ? (
                                  <button
                                    type="button"
                                    disabled={busyMemberId === member.id}
                                    onClick={() => handleRemoveMember(member)}
                                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700 font-semibold text-[11px] transition-colors cursor-pointer disabled:opacity-50"
                                  >
                                    {busyMemberId === member.id ? (
                                      <Loader2 className="w-3 h-3 animate-spin" />
                                    ) : (
                                      <Trash2 className="w-3 h-3" />
                                    )}
                                    <span>Remove</span>
                                  </button>
                                ) : (
                                  <span className="text-[11px] text-slate-400">—</span>
                                )}
                              </td>
                            )}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* Pending Invitations */}
            {team && (
              <div className="rounded-xl border border-slate-200 bg-white shadow-xs overflow-hidden">
                <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Mail className="w-4 h-4 text-[#5938F5]" />
                    <h3 className="text-sm font-bold text-slate-900">
                      Pending Invitations ({team.invites.length})
                    </h3>
                  </div>
                </div>

                {team.invites.length === 0 ? (
                  <div className="p-8 text-center text-xs text-slate-500">
                    No pending invitations. Click <strong>Invite Member</strong> to add an admin or support agent to your workspace.
                  </div>
                ) : (
                  <div className="divide-y divide-slate-100">
                    {team.invites.map((inv) => (
                      <div
                        key={inv.id}
                        className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
                      >
                        <div className="min-w-0">
                          <div className="font-semibold text-slate-900 font-mono truncate">
                            {inv.email}
                          </div>
                          <div className="text-[11px] text-slate-500 flex items-center gap-2 mt-0.5 flex-wrap">
                            <span className="capitalize font-medium text-slate-700">
                              Role: {inv.role}
                            </span>
                            <span>·</span>
                            <span className="inline-flex items-center gap-1">
                              <Clock className="w-3 h-3" />
                              Expires {new Date(inv.expiresAt).toLocaleDateString()}
                            </span>
                          </div>
                        </div>

                        {team.currentUser.canManageTeam && (
                          <button
                            type="button"
                            disabled={busyInviteId === inv.id}
                            onClick={() => handleRevokeInvite(inv.id)}
                            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-rose-50 hover:border-rose-200 hover:text-rose-700 text-slate-600 font-semibold text-[11px] transition-colors cursor-pointer shrink-0"
                          >
                            {busyInviteId === inv.id ? (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            ) : (
                              <Trash2 className="w-3 h-3" />
                            )}
                            <span>Revoke</span>
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </div>

      {/* Invite Modal */}
      {showInviteModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white rounded-2xl border border-slate-200 shadow-xl p-6 space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <h3 className="text-sm font-bold text-slate-900">Invite Workspace Member</h3>
              <button
                type="button"
                onClick={() => setShowInviteModal(false)}
                className="p-1 rounded-lg text-slate-400 hover:text-slate-600"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {inviteError && (
              <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs flex items-start gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600" />
                <span>{inviteError}</span>
              </div>
            )}

            {createdInviteLink ? (
              <div className="space-y-4">
                <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs leading-relaxed">
                  Invitation created! Share this single-use link with your teammate (valid for 7 days).
                  {!team?.emailDeliveryConfigured && (
                    <span className="block mt-1 text-emerald-800">
                      Automated email sending is not configured on this server, so please copy and send the link directly.
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    readOnly
                    value={createdInviteLink}
                    className="flex-1 px-3 py-2 text-xs font-mono rounded-xl border border-slate-200 bg-slate-50 text-slate-800"
                  />
                  <button
                    type="button"
                    onClick={handleCopyLink}
                    className="px-3.5 py-2 rounded-xl bg-[#5938F5] hover:bg-[#4d2ee0] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer shrink-0"
                  >
                    {copiedLink ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copiedLink ? "Copied" : "Copy"}</span>
                  </button>
                </div>

                <div className="flex justify-end pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      setCreatedInviteLink(null);
                      setShowInviteModal(false);
                    }}
                    className="px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold cursor-pointer"
                  >
                    Done
                  </button>
                </div>
              </div>
            ) : (
              <form onSubmit={handleCreateInvite} className="space-y-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                    Teammate Email Address
                  </label>
                  <input
                    type="email"
                    required
                    value={inviteEmail}
                    onChange={(e) => setInviteEmail(e.target.value)}
                    placeholder="agent@company.com"
                    className="w-full px-3.5 py-2.5 text-sm rounded-xl border border-slate-200 bg-white text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#5938F5]/20 focus:border-[#5938F5]"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                    Workspace Role
                  </label>
                  <select
                    value={inviteRole}
                    onChange={(e) => setInviteRole(e.target.value as "agent" | "admin")}
                    className="w-full px-3.5 py-2.5 text-sm rounded-xl border border-slate-200 bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#5938F5]/20 focus:border-[#5938F5]"
                  >
                    <option value="agent">Agent — Reply in Live Inbox &amp; use Media Library</option>
                    <option value="admin">Admin — Full workspace, automations &amp; team invites</option>
                  </select>
                </div>

                <div className="flex justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setShowInviteModal(false)}
                    className="px-3.5 py-2 rounded-xl text-xs font-semibold text-slate-600 hover:bg-slate-100 cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={isCreatingInvite || !inviteEmail.trim()}
                    className="px-4 py-2 rounded-xl bg-[#5938F5] hover:bg-[#4d2ee0] disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    {isCreatingInvite ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span>Creating Link...</span>
                      </>
                    ) : (
                      <>
                        <UserPlus className="w-3.5 h-3.5" />
                        <span>Create Invite Link</span>
                      </>
                    )}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}
    </AppLayout>
  );
}
