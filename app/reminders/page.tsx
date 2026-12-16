"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import AppLayout from "@/components/AppLayout";
import ContactCrmPanel from "@/components/ContactCrmPanel";
import { COMMON_TIMEZONES, REMINDER_TYPE_OPTIONS } from "@/lib/crm";
import {
  CalendarClock,
  CheckCircle2,
  Clock,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  AlertTriangle,
  MessageSquare,
  X,
  RotateCcw,
  UserCheck,
  Calendar,
} from "lucide-react";

type ReminderTab = "overdue" | "today" | "upcoming" | "all" | "completed" | "agenda";

interface ReminderRow {
  id: string;
  title: string;
  description: string | null;
  reminderType: string;
  status: string;
  dueAt: string;
  scheduledDate: string;
  scheduledTime: string;
  timezone: string;
  deliveryMethod: string;
  deliveryMethods: string[];
  isOverdue: boolean;
  isDueToday: boolean;
  isUpcoming: boolean;
  lastError: string | null;
  contactId: string | null;
  contact: {
    id: string;
    name: string;
    phoneNumber: string;
    leadStatus: string;
    status: string;
  } | null;
  phoneNumber: string | null;
  assignedUserId: string | null;
  assignedUser: { id: string; name: string | null; email: string } | null;
  attempts: Array<{
    id: string;
    channel: string;
    status: string;
    errorMessage: string | null;
    createdAt: string;
  }>;
}

interface ContactOption {
  id: string;
  name: string;
  phone: string;
}

interface TeamMemberOption {
  id: string;
  name: string | null;
  email: string;
}

function getBrowserTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

function getDefaultDateTime() {
  const d = new Date(Date.now() + 60 * 60 * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return {
    date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
    time: `${pad(d.getHours())}:${pad(d.getMinutes())}`,
  };
}

export default function RemindersPage() {
  const [environment, setEnvironment] = useState<"production" | "sandbox">("production");
  const [activeTab, setActiveTab] = useState<ReminderTab>("today");
  const [search, setSearch] = useState("");
  const [assignedFilter, setAssignedFilter] = useState("all");
  const [typeFilter, setTypeFilter] = useState("all");

  const [reminders, setReminders] = useState<ReminderRow[]>([]);
  const [counts, setCounts] = useState({
    all: 0,
    overdue: 0,
    today: 0,
    upcoming: 0,
    completed: 0,
  });
  const [teamMembers, setTeamMembers] = useState<TeamMemberOption[]>([]);
  const [contacts, setContacts] = useState<ContactOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionBusyId, setActionBusyId] = useState<string | null>(null);

  // CRM Contact Drawer
  const [crmContactId, setCrmContactId] = useState<string | null>(null);

  // Create Modal
  const [showCreate, setShowCreate] = useState(false);
  const defaults = getDefaultDateTime();
  const [newContactId, setNewContactId] = useState("");
  const [newPhone, setNewPhone] = useState("");
  const [newTitle, setNewTitle] = useState("");
  const [newDescription, setNewDescription] = useState("");
  const [newType, setNewType] = useState("follow_up_lead");
  const [newDate, setNewDate] = useState(defaults.date);
  const [newTime, setNewTime] = useState(defaults.time);
  const [newTimezone, setNewTimezone] = useState(getBrowserTimezone);
  const [newAssigneeId, setNewAssigneeId] = useState("");
  const [newChannels, setNewChannels] = useState<string[]>(["in_app"]);
  const [newMessageText, setNewMessageText] = useState("");
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  // Reschedule Modal
  const [rescheduleTarget, setRescheduleTarget] = useState<ReminderRow | null>(null);
  const [resDate, setResDate] = useState(defaults.date);
  const [resTime, setResTime] = useState(defaults.time);
  const [resTimezone, setResTimezone] = useState(getBrowserTimezone);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    const apiTab = activeTab === "agenda" ? "all" : activeTab;
    const params = new URLSearchParams({
      environment,
      tab: apiTab,
    });
    if (assignedFilter !== "all") params.set("assignedUserId", assignedFilter);
    if (typeFilter !== "all") params.set("reminderType", typeFilter);
    if (search.trim()) params.set("search", search.trim());

    try {
      const [remRes, contactRes] = await Promise.all([
        fetch(`/api/reminders?${params.toString()}`, { cache: "no-store" }),
        fetch(`/api/contacts?environment=${environment}`, { cache: "no-store" }),
      ]);
      const remData = await remRes.json().catch(() => null);
      if (!remRes.ok || !remData?.success) {
        setError(remData?.error || "Failed to load reminders.");
      } else {
        setReminders(Array.isArray(remData.reminders) ? remData.reminders : []);
        if (remData.counts) setCounts(remData.counts);
        setTeamMembers(Array.isArray(remData.teamMembers) ? remData.teamMembers : []);
      }

      if (contactRes.ok) {
        const cData = await contactRes.json().catch(() => null);
        if (cData?.success && Array.isArray(cData.contacts)) {
          setContacts(
            cData.contacts.map((c: { id: string; name: string; phone: string }) => ({
              id: c.id,
              name: c.name,
              phone: c.phone,
            }))
          );
        }
      }
    } catch {
      setError("Network error while loading reminders.");
    } finally {
      setLoading(false);
    }
  }, [activeTab, assignedFilter, environment, search, typeFilter]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadData();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [loadData]);

  const handleAction = async (
    reminderId: string,
    payload: {
      action: "complete" | "snooze" | "reschedule" | "assign" | "cancel" | "reopen";
      snoozePreset?: "15m" | "1h" | "tomorrow";
      scheduledDate?: string;
      scheduledTime?: string;
      timezone?: string;
      assignedUserId?: string | null;
    }
  ) => {
    setActionBusyId(reminderId);
    try {
      const res = await fetch(`/api/reminders/${encodeURIComponent(reminderId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.success) {
        setError(data?.error || "Failed to update reminder.");
      } else {
        setRescheduleTarget(null);
        await loadData();
      }
    } catch {
      setError("Network error updating reminder.");
    } finally {
      setActionBusyId(null);
    }
  };

  const handleCreateReminder = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreating(true);
    setCreateError(null);
    try {
      const res = await fetch("/api/reminders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          environment,
          contactId: newContactId || null,
          phoneNumber: !newContactId && newPhone.trim() ? newPhone.trim() : null,
          title: newTitle.trim(),
          description: newDescription.trim() || null,
          reminderType: newType,
          scheduledDate: newDate,
          scheduledTime: newTime,
          timezone: newTimezone,
          assignedUserId: newAssigneeId || null,
          deliveryMethods: newChannels.length > 0 ? newChannels : ["in_app"],
          messageText: newMessageText.trim() || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setCreateError(data.error || "Could not create reminder.");
      } else {
        setShowCreate(false);
        setNewTitle("");
        setNewDescription("");
        setNewMessageText("");
        setNewPhone("");
        await loadData();
      }
    } catch {
      setCreateError("Network error while creating reminder.");
    } finally {
      setCreating(false);
    }
  };

  const agendaGrouped = useMemo(() => {
    const groups = new Map<string, ReminderRow[]>();
    for (const r of reminders) {
      const dateKey = r.scheduledDate || new Date(r.dueAt).toISOString().slice(0, 10);
      const list = groups.get(dateKey) || [];
      list.push(r);
      groups.set(dateKey, list);
    }
    return Array.from(groups.entries()).sort((a, b) => a[0].localeCompare(b[0]));
  }, [reminders]);

  const timezoneOptions = Array.from(new Set([getBrowserTimezone(), ...COMMON_TIMEZONES]));

  const renderReminderCard = (r: ReminderRow) => {
    const typeLabel =
      REMINDER_TYPE_OPTIONS.find((t) => t.value === r.reminderType)?.label || r.reminderType;
    const isBusy = actionBusyId === r.id;

    return (
      <div
        key={r.id}
        className="p-4 sm:p-5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0c1220] flex flex-col lg:flex-row lg:items-center justify-between gap-4"
      >
        <div className="space-y-1.5 min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-bold text-slate-950 dark:text-white">{r.title}</span>
            {r.isOverdue && (
              <span className="text-[11px] font-bold uppercase tracking-wide text-rose-600 dark:text-rose-400">
                Overdue
              </span>
            )}
            <span className="text-[11px] font-medium px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
              {typeLabel}
            </span>
            <span className="text-[11px] font-semibold uppercase text-slate-500">{r.status}</span>
          </div>

          {r.description && (
            <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
              {r.description}
            </p>
          )}

          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-500 dark:text-slate-400 tabular-nums pt-0.5">
            <span className="inline-flex items-center gap-1 font-medium text-slate-700 dark:text-slate-300">
              <Clock className="w-3.5 h-3.5 text-[#5938F5]" />
              {r.scheduledDate} {r.scheduledTime} ({r.timezone})
            </span>

            {r.contact ? (
              <button
                type="button"
                onClick={() => setCrmContactId(r.contact!.id)}
                className="font-semibold text-[#5938F5] dark:text-indigo-400 hover:underline cursor-pointer"
              >
                {r.contact.name} ({r.contact.phoneNumber})
              </button>
            ) : r.phoneNumber ? (
              <span className="font-mono">{r.phoneNumber}</span>
            ) : null}

            <span>
              Assignee: <strong>{r.assignedUser?.name || r.assignedUser?.email || "Team"}</strong>
            </span>

            <span>Channels: {r.deliveryMethods.join(", ")}</span>
          </div>

          {r.lastError && (
            <div className="text-[11px] text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 px-2.5 py-1 rounded-lg inline-block">
              Delivery notice: {r.lastError}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {r.contact && (
            <Link
              href={`/inbox?contactId=${r.contact.id}&environment=${environment}`}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              <MessageSquare className="w-3.5 h-3.5" />
              Chat
            </Link>
          )}

          {r.status !== "completed" && r.status !== "cancelled" ? (
            <>
              <button
                type="button"
                disabled={isBusy}
                onClick={() => void handleAction(r.id, { action: "complete" })}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                Complete
              </button>

              <button
                type="button"
                disabled={isBusy}
                onClick={() => void handleAction(r.id, { action: "snooze", snoozePreset: "15m" })}
                className="px-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                +15m
              </button>

              <button
                type="button"
                disabled={isBusy}
                onClick={() => void handleAction(r.id, { action: "snooze", snoozePreset: "1h" })}
                className="px-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                +1h
              </button>

              <button
                type="button"
                disabled={isBusy}
                onClick={() => {
                  setRescheduleTarget(r);
                  setResDate(r.scheduledDate);
                  setResTime(r.scheduledTime);
                  setResTimezone(r.timezone || getBrowserTimezone());
                }}
                className="px-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                Reschedule
              </button>

              <select
                aria-label="Reassign reminder"
                value={r.assignedUserId || ""}
                disabled={isBusy}
                onChange={(e) =>
                  void handleAction(r.id, {
                    action: "assign",
                    assignedUserId: e.target.value || null,
                  })
                }
                className="px-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium"
              >
                <option value="">Assign...</option>
                {teamMembers.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name || m.email}
                  </option>
                ))}
              </select>

              <button
                type="button"
                disabled={isBusy}
                onClick={() => void handleAction(r.id, { action: "cancel" })}
                className="px-2.5 py-1.5 rounded-xl text-xs font-semibold text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer"
              >
                Cancel
              </button>
            </>
          ) : (
            <button
              type="button"
              disabled={isBusy}
              onClick={() => void handleAction(r.id, { action: "reopen" })}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Reopen
            </button>
          )}
        </div>
      </div>
    );
  };

  return (
    <AppLayout
      title="Reminders & Follow-ups"
      subtitle="Timezone-accurate customer follow-ups, call tasks, payment reminders, and scheduled alerts."
      action={
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center p-1 rounded-xl bg-slate-100 dark:bg-slate-800 text-xs font-semibold">
            <button
              type="button"
              onClick={() => setEnvironment("production")}
              className={`py-1.5 px-3 rounded-lg transition-all cursor-pointer ${
                environment === "production"
                  ? "bg-white dark:bg-[#0c1220] text-[#5938F5] shadow-xs"
                  : "text-slate-600 dark:text-slate-400"
              }`}
            >
              Production
            </button>
            <button
              type="button"
              onClick={() => setEnvironment("sandbox")}
              className={`py-1.5 px-3 rounded-lg transition-all cursor-pointer ${
                environment === "sandbox"
                  ? "bg-amber-500 text-white shadow-xs"
                  : "text-slate-600 dark:text-slate-400"
              }`}
            >
              Sandbox
            </button>
          </div>

          <button
            type="button"
            onClick={() => void loadData()}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0c1220] text-xs font-semibold cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </button>

          <button
            type="button"
            onClick={() => setShowCreate(true)}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#5938F5] hover:bg-[#4d2ee0] text-white text-xs font-semibold shadow-xs cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            New Reminder
          </button>
        </div>
      }
    >
      <div className="space-y-5">
        {/* Tabs & Summary Strip */}
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5 p-1 rounded-xl bg-white dark:bg-[#0c1220] border border-slate-200 dark:border-slate-800">
            {(
              [
                ["overdue", `Overdue (${counts.overdue})`],
                ["today", `Today (${counts.today})`],
                ["upcoming", `Upcoming (${counts.upcoming})`],
                ["all", `All Active (${counts.all})`],
                ["agenda", "Calendar Agenda"],
                ["completed", `Completed (${counts.completed})`],
              ] as const
            ).map(([tabKey, label]) => (
              <button
                key={tabKey}
                type="button"
                onClick={() => setActiveTab(tabKey)}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer tabular-nums ${
                  activeTab === tabKey
                    ? "bg-[#5938F5] text-white"
                    : "text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search reminders or contacts..."
                className="pl-8 pr-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0c1220]"
              />
            </div>

            <div className="flex items-center gap-1.5">
              <UserCheck className="w-3.5 h-3.5 text-slate-400" />
              <select
                value={assignedFilter}
                onChange={(e) => setAssignedFilter(e.target.value)}
                className="px-2.5 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0c1220]"
              >
                <option value="all">All Assignees</option>
                {teamMembers.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name || m.email}
                  </option>
                ))}
              </select>
            </div>

            <select
              value={typeFilter}
              onChange={(e) => setTypeFilter(e.target.value)}
              className="px-2.5 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0c1220]"
            >
              <option value="all">All Types</option>
              {REMINDER_TYPE_OPTIONS.map((t) => (
                <option key={t.value} value={t.value}>
                  {t.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        {error && (
          <div className="p-4 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-800 dark:text-rose-200 text-xs flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {/* List or Calendar Agenda */}
        {loading ? (
          <div className="py-16 flex flex-col items-center justify-center text-slate-400 gap-2">
            <Loader2 className="w-6 h-6 animate-spin text-[#5938F5]" />
            <span className="text-xs">Loading reminders...</span>
          </div>
        ) : reminders.length === 0 ? (
          <div className="p-12 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0c1220] text-center space-y-3">
            <div className="w-12 h-12 rounded-2xl bg-slate-100 dark:bg-slate-800 text-slate-400 flex items-center justify-center mx-auto">
              <CalendarClock className="w-6 h-6" />
            </div>
            <h3 className="text-sm font-bold text-slate-900 dark:text-white">
              No reminders in this view
            </h3>
            <p className="text-xs text-slate-500 max-w-sm mx-auto">
              Schedule follow-up calls, WhatsApp templates, payment check-ins, or appointments for any contact.
            </p>
            <button
              type="button"
              onClick={() => setShowCreate(true)}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#5938F5] text-white text-xs font-semibold cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              Create Reminder
            </button>
          </div>
        ) : activeTab === "agenda" ? (
          <div className="space-y-6">
            {agendaGrouped.map(([dateKey, items]) => (
              <div key={dateKey} className="space-y-2.5">
                <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300 tabular-nums">
                  <Calendar className="w-4 h-4 text-[#5938F5]" />
                  <span>{dateKey}</span>
                  <span className="text-slate-400">({items.length})</span>
                </div>
                <div className="space-y-2.5">{items.map(renderReminderCard)}</div>
              </div>
            ))}
          </div>
        ) : (
          <div className="space-y-2.5">{reminders.map(renderReminderCard)}</div>
        )}
      </div>

      {/* Create Reminder Modal */}
      {showCreate && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white dark:bg-[#0c1220] border border-slate-200 dark:border-slate-800 rounded-2xl p-6 max-w-lg w-full shadow-2xl space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-slate-800">
              <h3 className="text-base font-bold text-slate-900 dark:text-white">
                Create New Reminder
              </h3>
              <button
                type="button"
                onClick={() => setShowCreate(false)}
                className="text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleCreateReminder} className="space-y-3.5">
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Title
                </label>
                <input
                  type="text"
                  required
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  placeholder="e.g. Follow up with quote approval"
                  className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Linked Contact (optional)
                  </label>
                  <select
                    value={newContactId}
                    onChange={(e) => setNewContactId(e.target.value)}
                    className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
                  >
                    <option value="">-- Select Contact or Enter Phone --</option>
                    {contacts.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name} ({c.phone})
                      </option>
                    ))}
                  </select>
                </div>

                {!newContactId && (
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      Or Phone Number (E.164)
                    </label>
                    <input
                      type="text"
                      value={newPhone}
                      onChange={(e) => setNewPhone(e.target.value)}
                      placeholder="+919876543210"
                      className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 font-mono"
                    />
                  </div>
                )}

                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Reminder Type
                  </label>
                  <select
                    value={newType}
                    onChange={(e) => setNewType(e.target.value)}
                    className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
                  >
                    {REMINDER_TYPE_OPTIONS.map((t) => (
                      <option key={t.value} value={t.value}>
                        {t.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Assign Team Member
                  </label>
                  <select
                    value={newAssigneeId}
                    onChange={(e) => setNewAssigneeId(e.target.value)}
                    className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
                  >
                    <option value="">Myself / Workspace</option>
                    {teamMembers.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name || m.email}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Date
                  </label>
                  <input
                    type="date"
                    required
                    value={newDate}
                    onChange={(e) => setNewDate(e.target.value)}
                    className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 tabular-nums"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Time
                  </label>
                  <input
                    type="time"
                    required
                    value={newTime}
                    onChange={(e) => setNewTime(e.target.value)}
                    className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 tabular-nums"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Timezone
                </label>
                <select
                  value={newTimezone}
                  onChange={(e) => setNewTimezone(e.target.value)}
                  className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
                >
                  {timezoneOptions.map((tz) => (
                    <option key={tz} value={tz}>
                      {tz}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Notification Channels
                </label>
                <div className="flex items-center gap-4 text-xs">
                  {(
                    [
                      ["in_app", "In-App Notification"],
                      ["email", "Email"],
                      ["whatsapp", "WhatsApp"],
                    ] as const
                  ).map(([key, label]) => (
                    <label key={key} className="inline-flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={newChannels.includes(key)}
                        onChange={(e) =>
                          setNewChannels((prev) =>
                            e.target.checked
                              ? Array.from(new Set([...prev, key]))
                              : prev.filter((x) => x !== key)
                          )
                        }
                      />
                      <span>{label}</span>
                    </label>
                  ))}
                </div>
              </div>

              {newChannels.includes("whatsapp") && (
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    WhatsApp Follow-up Message (optional; falls back to approved template outside 24h)
                  </label>
                  <input
                    type="text"
                    value={newMessageText}
                    onChange={(e) => setNewMessageText(e.target.value)}
                    placeholder="Hi, friendly reminder regarding our upcoming call!"
                    className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
                  />
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Notes / Description (optional)
                </label>
                <textarea
                  rows={2}
                  value={newDescription}
                  onChange={(e) => setNewDescription(e.target.value)}
                  className="w-full p-2.5 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
                />
              </div>

              {createError && (
                <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-xs text-rose-700 dark:text-rose-200">
                  {createError}
                </div>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowCreate(false)}
                  className="px-3.5 py-2 rounded-xl text-xs font-semibold text-slate-600 hover:bg-slate-100 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={creating}
                  className="px-4 py-2 rounded-xl bg-[#5938F5] hover:bg-[#4d2ee0] text-white text-xs font-semibold disabled:opacity-50 cursor-pointer"
                >
                  {creating ? "Creating..." : "Create Reminder"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Reschedule Modal */}
      {rescheduleTarget && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white dark:bg-[#0c1220] border border-slate-200 dark:border-slate-800 rounded-2xl p-6 max-w-md w-full shadow-2xl space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-slate-800">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                Reschedule Reminder
              </h3>
              <button
                type="button"
                onClick={() => setRescheduleTarget(null)}
                className="text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-400">{rescheduleTarget.title}</p>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold mb-1">Date</label>
                <input
                  type="date"
                  value={resDate}
                  onChange={(e) => setResDate(e.target.value)}
                  className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 tabular-nums"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold mb-1">Time</label>
                <input
                  type="time"
                  value={resTime}
                  onChange={(e) => setResTime(e.target.value)}
                  className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 tabular-nums"
                />
              </div>
            </div>
            <div>
              <label className="block text-xs font-semibold mb-1">Timezone</label>
              <select
                value={resTimezone}
                onChange={(e) => setResTimezone(e.target.value)}
                className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
              >
                {timezoneOptions.map((tz) => (
                  <option key={tz} value={tz}>
                    {tz}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setRescheduleTarget(null)}
                className="px-3.5 py-2 rounded-xl text-xs font-semibold text-slate-600 hover:bg-slate-100 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() =>
                  void handleAction(rescheduleTarget.id, {
                    action: "reschedule",
                    scheduledDate: resDate,
                    scheduledTime: resTime,
                    timezone: resTimezone,
                  })
                }
                className="px-4 py-2 rounded-xl bg-[#5938F5] hover:bg-[#4d2ee0] text-white text-xs font-semibold cursor-pointer"
              >
                Save Schedule
              </button>
            </div>
          </div>
        </div>
      )}

      <ContactCrmPanel
        contactId={crmContactId}
        environment={environment}
        isOpen={Boolean(crmContactId)}
        onClose={() => setCrmContactId(null)}
        onContactUpdated={() => void loadData()}
      />
    </AppLayout>
  );
}
