"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  X,
  Phone,
  Mail,
  Building2,
  Send,
  CalendarClock,
  Clock,
  StickyNote,
  Bot,
  CheckCircle2,
  AlertTriangle,
  Loader2,
  Trash2,
  Plus,
  Pause,
  Play,
  Ban,
  Save,
  Tag,
  MessageSquare,
} from "lucide-react";
import {
  COMMON_TIMEZONES,
  CONTACT_STATUS_OPTIONS,
  LEAD_STATUS_OPTIONS,
  REMINDER_TYPE_OPTIONS,
} from "@/lib/crm";

export type CrmPanelTab = "overview" | "notes" | "reminders" | "schedule" | "automations";

interface TeamMemberItem {
  id: string;
  name: string | null;
  email: string;
  role: string;
}

interface CustomFieldDef {
  id: string;
  key: string;
  label: string;
  fieldType: string;
  options: string[];
  required: boolean;
}

interface ContactNoteItem {
  id: string;
  content: string;
  authorName: string | null;
  createdAt: string;
}

interface ReminderItem {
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
  assignedUserId: string | null;
  assignedUser: { id: string; name: string | null; email: string } | null;
  lastError?: string | null;
}

interface ScheduledMessageItem {
  id: string;
  messageType: string;
  content: string;
  templateName: string | null;
  templateLanguage: string | null;
  scheduledAt: string;
  scheduledDate: string;
  scheduledTime: string;
  timezone: string;
  status: string;
  errorMessage: string | null;
}

interface EnrollmentItem {
  id: string;
  status: string;
  enrolledSource: string;
  lastExecutedAt: string | null;
  nextStepAt: string | null;
  automation: {
    id: string;
    name: string;
    triggerType: string;
    status: string;
  };
}

interface TemplateOption {
  id: string;
  name: string;
  language: string;
  status: string;
  category: string;
  body: string;
}

interface RecentMessageItem {
  id: string;
  direction: string;
  content: string;
  type: string;
  status: string;
  errorMessage: string | null;
  timestamp: string;
}

interface FullContactProfile {
  id: string;
  name: string;
  phone: string;
  rawPhone: string;
  email: string | null;
  company: string | null;
  photoUrl: string | null;
  source: string;
  assignedUserId: string | null;
  tags: string[];
  status: string;
  leadStatus: string;
  nextFollowUpAt: string | null;
  lastInteractionAt: string | null;
  customFields: Record<string, string>;
  createdAt: string;
}

interface CustomerWindowState {
  isOpen: boolean;
  remainingHours: number;
  remainingMinutes: number;
  expiresAt?: string | null;
}

interface ContactCrmPanelProps {
  contactId: string | null;
  environment: "production" | "sandbox";
  isOpen: boolean;
  onClose: () => void;
  onContactUpdated?: () => void;
  onQuickSendWhatsApp?: () => void;
  initialTab?: CrmPanelTab;
}

function getDefaultLocalDateTime() {
  const d = new Date(Date.now() + 60 * 60 * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return {
    date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
    time: `${pad(d.getHours())}:${pad(d.getMinutes())}`,
  };
}

function getBrowserTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

export default function ContactCrmPanel({
  contactId,
  environment,
  isOpen,
  onClose,
  onContactUpdated,
  onQuickSendWhatsApp,
  initialTab = "overview",
}: ContactCrmPanelProps) {
  const targetTabKey = `${contactId ?? ""}:${initialTab}`;
  const [prevTargetTabKey, setPrevTargetTabKey] = useState(targetTabKey);
  const [activeTab, setActiveTab] = useState<CrmPanelTab>(initialTab);
  if (targetTabKey !== prevTargetTabKey) {
    setPrevTargetTabKey(targetTabKey);
    setActiveTab(initialTab);
  }
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [profile, setProfile] = useState<FullContactProfile | null>(null);
  const [customerWindow, setCustomerWindow] = useState<CustomerWindowState | null>(null);
  const [notes, setNotes] = useState<ContactNoteItem[]>([]);
  const [reminders, setReminders] = useState<ReminderItem[]>([]);
  const [scheduledMessages, setScheduledMessages] = useState<ScheduledMessageItem[]>([]);
  const [recentMessages, setRecentMessages] = useState<RecentMessageItem[]>([]);
  const [enrollments, setEnrollments] = useState<EnrollmentItem[]>([]);
  const [availableAutomations, setAvailableAutomations] = useState<
    Array<{ id: string; name: string; triggerType: string; status: string }>
  >([]);
  const [customFieldDefs, setCustomFieldDefs] = useState<CustomFieldDef[]>([]);
  const [teamMembers, setTeamMembers] = useState<TeamMemberItem[]>([]);
  const [templates, setTemplates] = useState<TemplateOption[]>([]);

  // Overview edit state
  const [editName, setEditName] = useState("");
  const [editEmail, setEditEmail] = useState("");
  const [editCompany, setEditCompany] = useState("");
  const [editPhotoUrl, setEditPhotoUrl] = useState("");
  const [editSource, setEditSource] = useState("manual");
  const [editLeadStatus, setEditLeadStatus] = useState("new");
  const [editStatus, setEditStatus] = useState("active");
  const [editAssignedUserId, setEditAssignedUserId] = useState("");
  const [editTags, setEditTags] = useState("");
  const [editCustomFields, setEditCustomFields] = useState<Record<string, string>>({});
  const [savingProfile, setSavingProfile] = useState(false);

  // Notes state
  const [newNoteText, setNewNoteText] = useState("");
  const [savingNote, setSavingNote] = useState(false);

  // Reminder create state
  const defaults = getDefaultLocalDateTime();
  const [remTitle, setRemTitle] = useState("");
  const [remDesc, setRemDesc] = useState("");
  const [remType, setRemType] = useState("follow_up_lead");
  const [remDate, setRemDate] = useState(defaults.date);
  const [remTime, setRemTime] = useState(defaults.time);
  const [remTimezone, setRemTimezone] = useState(getBrowserTimezone);
  const [remAssignedUserId, setRemAssignedUserId] = useState("");
  const [remChannels, setRemChannels] = useState<string[]>(["in_app"]);
  const [creatingReminder, setCreatingReminder] = useState(false);

  // Scheduled WhatsApp message state
  const [schedMode, setSchedMode] = useState<"template" | "text">("template");
  const [schedTemplateName, setSchedTemplateName] = useState("hello_world");
  const [schedContent, setSchedContent] = useState("");
  const [schedDate, setSchedDate] = useState(defaults.date);
  const [schedTime, setSchedTime] = useState(defaults.time);
  const [schedTimezone, setSchedTimezone] = useState(getBrowserTimezone);
  const [creatingSchedule, setCreatingSchedule] = useState(false);

  // Automation enrollment state
  const [selectedAutomationId, setSelectedAutomationId] = useState("");
  const [enrolling, setEnrolling] = useState(false);

  const loadProfile = useCallback(async () => {
    if (!contactId || !isOpen) return;
    setLoading(true);
    setError(null);
    try {
      const [profileRes, tplRes] = await Promise.all([
        fetch(`/api/contacts/${encodeURIComponent(contactId)}?environment=${environment}`, {
          cache: "no-store",
        }),
        fetch(`/api/templates?environment=${environment}`, { cache: "no-store" }),
      ]);
      const data = await profileRes.json().catch(() => null);
      if (!profileRes.ok || !data?.success) {
        setError(data?.error || "Failed to load contact CRM profile.");
        return;
      }

      const c = data.contact as FullContactProfile;
      setProfile(c);
      setCustomerWindow(data.customerWindow || null);
      setNotes(Array.isArray(data.notes) ? data.notes : []);
      setReminders(Array.isArray(data.reminders) ? data.reminders : []);
      setScheduledMessages(Array.isArray(data.scheduledMessages) ? data.scheduledMessages : []);
      setRecentMessages(Array.isArray(data.recentMessages) ? data.recentMessages : []);
      setEnrollments(Array.isArray(data.enrollments) ? data.enrollments : []);
      setAvailableAutomations(Array.isArray(data.availableAutomations) ? data.availableAutomations : []);
      setCustomFieldDefs(Array.isArray(data.customFieldDefinitions) ? data.customFieldDefinitions : []);
      setTeamMembers(Array.isArray(data.teamMembers) ? data.teamMembers : []);

      setEditName(c.name || "");
      setEditEmail(c.email || "");
      setEditCompany(c.company || "");
      setEditPhotoUrl(c.photoUrl || "");
      setEditSource(c.source || "manual");
      setEditLeadStatus(c.leadStatus || "new");
      setEditStatus(c.status || "active");
      setEditAssignedUserId(c.assignedUserId || "");
      setEditTags((c.tags || []).join(", "));
      setEditCustomFields(c.customFields || {});
      setRemAssignedUserId(c.assignedUserId || "");

      if (data.customerWindow?.isOpen) {
        setSchedMode("text");
      } else {
        setSchedMode("template");
      }

      if (Array.isArray(data.availableAutomations) && data.availableAutomations.length > 0) {
        setSelectedAutomationId((prev) => prev || data.availableAutomations[0].id);
      }

      if (tplRes.ok) {
        const tplData = await tplRes.json().catch(() => null);
        if (tplData?.success && Array.isArray(tplData.templates)) {
          const approved = tplData.templates.filter((t: TemplateOption) => t.status === "APPROVED");
          setTemplates(approved);
          if (approved.length > 0) {
            setSchedTemplateName(approved[0].name);
          }
        }
      }
    } catch {
      setError("Network error while loading contact CRM profile.");
    } finally {
      setLoading(false);
    }
  }, [contactId, environment, isOpen]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadProfile();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [loadProfile]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [isOpen, onClose]);

  if (!isOpen || !contactId) return null;

  const flashNotice = (msg: string) => {
    setNotice(msg);
    setTimeout(() => setNotice(null), 3500);
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!profile) return;
    setSavingProfile(true);
    setError(null);
    try {
      const res = await fetch(`/api/contacts/${encodeURIComponent(profile.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: editName.trim(),
          email: editEmail.trim() || null,
          company: editCompany.trim() || null,
          photoUrl: editPhotoUrl.trim() || null,
          source: editSource.trim() || "manual",
          leadStatus: editLeadStatus,
          status: editStatus,
          assignedUserId: editAssignedUserId || null,
          tags: editTags,
          customFields: editCustomFields,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setError(data.error || "Failed to save contact updates.");
      } else {
        flashNotice("Contact profile saved.");
        onContactUpdated?.();
        await loadProfile();
      }
    } catch {
      setError("Network error saving contact.");
    } finally {
      setSavingProfile(false);
    }
  };

  const handleAddNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!profile || !newNoteText.trim()) return;
    setSavingNote(true);
    setError(null);
    try {
      const res = await fetch(`/api/contacts/${encodeURIComponent(profile.id)}/notes`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: newNoteText.trim() }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setError(data.error || "Failed to add note.");
      } else {
        setNewNoteText("");
        flashNotice("Internal note added.");
        await loadProfile();
      }
    } catch {
      setError("Network error adding note.");
    } finally {
      setSavingNote(false);
    }
  };

  const handleDeleteNote = async (noteId: string) => {
    if (!profile) return;
    try {
      const res = await fetch(
        `/api/contacts/${encodeURIComponent(profile.id)}/notes?noteId=${encodeURIComponent(noteId)}`,
        { method: "DELETE" }
      );
      if (res.ok) {
        setNotes((prev) => prev.filter((n) => n.id !== noteId));
      }
    } catch {
      // Ignore
    }
  };

  const handleCreateReminder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!profile || !remTitle.trim()) return;
    setCreatingReminder(true);
    setError(null);
    try {
      const res = await fetch("/api/reminders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          environment,
          contactId: profile.id,
          title: remTitle.trim(),
          description: remDesc.trim() || null,
          reminderType: remType,
          scheduledDate: remDate,
          scheduledTime: remTime,
          timezone: remTimezone,
          assignedUserId: remAssignedUserId || null,
          deliveryMethods: remChannels.length > 0 ? remChannels : ["in_app"],
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setError(data.error || "Failed to create reminder.");
      } else {
        setRemTitle("");
        setRemDesc("");
        flashNotice("Reminder scheduled.");
        onContactUpdated?.();
        await loadProfile();
      }
    } catch {
      setError("Network error creating reminder.");
    } finally {
      setCreatingReminder(false);
    }
  };

  const handleReminderAction = async (
    reminderId: string,
    action: "complete" | "snooze" | "cancel" | "reopen",
    snoozePreset?: "15m" | "1h" | "tomorrow"
  ) => {
    try {
      const res = await fetch(`/api/reminders/${encodeURIComponent(reminderId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, snoozePreset }),
      });
      if (res.ok) {
        flashNotice(
          action === "complete"
            ? "Reminder marked complete."
            : action === "snooze"
            ? `Reminder snoozed (${snoozePreset}).`
            : "Reminder updated."
        );
        await loadProfile();
      }
    } catch {
      setError("Failed to update reminder.");
    }
  };

  const handleScheduleMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!profile) return;
    setCreatingSchedule(true);
    setError(null);
    const tplObj = templates.find((t) => t.name === schedTemplateName);
    try {
      const res = await fetch("/api/whatsapp/scheduled", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          environment,
          contactId: profile.id,
          messageType: schedMode,
          content: schedMode === "text" ? schedContent.trim() : "",
          templateName: schedMode === "template" ? schedTemplateName : undefined,
          templateLanguage: schedMode === "template" ? tplObj?.language || "en_US" : undefined,
          scheduledDate: schedDate,
          scheduledTime: schedTime,
          timezone: schedTimezone,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setError(data.error || "Could not schedule WhatsApp follow-up.");
      } else {
        setSchedContent("");
        flashNotice("WhatsApp follow-up scheduled.");
        await loadProfile();
      }
    } catch {
      setError("Network error scheduling message.");
    } finally {
      setCreatingSchedule(false);
    }
  };

  const handleCancelScheduled = async (id: string) => {
    try {
      const res = await fetch(`/api/whatsapp/scheduled/${encodeURIComponent(id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "cancel" }),
      });
      if (res.ok) {
        flashNotice("Scheduled message cancelled.");
        await loadProfile();
      }
    } catch {
      setError("Failed to cancel scheduled message.");
    }
  };

  const handleEnrollAutomation = async () => {
    if (!profile || !selectedAutomationId) return;
    setEnrolling(true);
    setError(null);
    try {
      const res = await fetch("/api/automations/enrollments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contactId: profile.id,
          automationId: selectedAutomationId,
          environment,
          executeImmediately: true,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setError(data.error || "Failed to start automation.");
      } else {
        flashNotice("Contact enrolled in automation.");
        await loadProfile();
      }
    } catch {
      setError("Network error starting automation.");
    } finally {
      setEnrolling(false);
    }
  };

  const handleUpdateEnrollmentStatus = async (
    enrollmentId: string,
    status: "active" | "paused" | "cancelled"
  ) => {
    try {
      const res = await fetch("/api/automations/enrollments", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enrollmentId, status }),
      });
      if (res.ok) {
        await loadProfile();
      }
    } catch {
      setError("Failed to update enrollment.");
    }
  };

  const timezoneOptions = Array.from(new Set([getBrowserTimezone(), ...COMMON_TIMEZONES]));
  const isOptedOutOrBlocked = profile?.status === "opted_out" || profile?.status === "blocked";

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Contact CRM Profile"
      className="fixed inset-0 z-50 flex justify-end"
    >
      <div
        onClick={onClose}
        className="fixed inset-0 bg-slate-950/50 backdrop-blur-xs"
        aria-hidden="true"
      />
      <aside className="relative z-10 w-full max-w-2xl h-[100dvh] bg-white dark:bg-[#0c1220] border-l border-slate-200 dark:border-slate-800 shadow-2xl flex flex-col">
        {/* Top Header */}
        <div className="shrink-0 px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-start justify-between gap-3">
          {profile ? (
            <div className="flex items-center gap-3.5 min-w-0">
              <div className="w-12 h-12 rounded-xl overflow-hidden bg-slate-900 text-white font-bold flex items-center justify-center text-base shrink-0 border border-slate-200 dark:border-slate-700">
                {profile.photoUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={profile.photoUrl} alt={profile.name} className="w-full h-full object-cover" />
                ) : (
                  (profile.name?.[0] || "W").toUpperCase()
                )}
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <h2 className="text-base font-bold text-slate-950 dark:text-white truncate">
                    {profile.name}
                  </h2>
                  <span className="text-[11px] font-semibold uppercase tracking-wide px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200">
                    {profile.leadStatus.replace("_", " ")}
                  </span>
                </div>
                <div className="flex items-center gap-3 text-xs text-slate-500 dark:text-slate-400 mt-0.5 flex-wrap tabular-nums">
                  <span className="font-mono">{profile.phone}</span>
                  {profile.company && (
                    <span className="inline-flex items-center gap-1">
                      <Building2 className="w-3 h-3" />
                      {profile.company}
                    </span>
                  )}
                  {customerWindow && (
                    <span
                      className={`font-semibold ${
                        customerWindow.isOpen
                          ? "text-emerald-600 dark:text-emerald-400"
                          : "text-amber-600 dark:text-amber-400"
                      }`}
                    >
                      {customerWindow.isOpen
                        ? `24h Window Open (${customerWindow.remainingHours}h ${customerWindow.remainingMinutes}m)`
                        : "24h Window Closed (Template Required)"}
                    </span>
                  )}
                </div>
              </div>
            </div>
          ) : (
            <div className="text-sm font-bold text-slate-900 dark:text-white">
              Contact CRM Profile
            </div>
          )}

          <button
            type="button"
            onClick={onClose}
            aria-label="Close contact profile"
            className="min-w-[40px] min-h-[40px] rounded-xl flex items-center justify-center text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Quick Actions Strip */}
        {profile && (
          <div className="shrink-0 px-5 py-2.5 bg-slate-50/80 dark:bg-slate-900/50 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center gap-2">
            {onQuickSendWhatsApp ? (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onQuickSendWhatsApp();
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#5938F5] hover:bg-[#4d2ee0] text-white text-xs font-semibold cursor-pointer"
              >
                <MessageSquare className="w-3.5 h-3.5" />
                Send WhatsApp Now
              </button>
            ) : (
              <Link
                href={`/inbox?contactId=${profile.id}&environment=${environment}`}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#5938F5] hover:bg-[#4d2ee0] text-white text-xs font-semibold"
              >
                <MessageSquare className="w-3.5 h-3.5" />
                Open in Inbox
              </Link>
            )}

            <button
              type="button"
              onClick={() => setActiveTab("schedule")}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 text-xs font-semibold cursor-pointer"
            >
              <Send className="w-3.5 h-3.5 text-[#5938F5]" />
              Schedule Follow-up
            </button>

            <button
              type="button"
              onClick={() => setActiveTab("reminders")}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 text-xs font-semibold cursor-pointer"
            >
              <CalendarClock className="w-3.5 h-3.5 text-amber-600" />
              Add Reminder
            </button>

            <a
              href={`tel:${profile.rawPhone}`}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 text-xs font-semibold"
            >
              <Phone className="w-3.5 h-3.5" />
              Call
            </a>
          </div>
        )}

        {/* Section Tabs */}
        <div className="shrink-0 px-5 border-b border-slate-200 dark:border-slate-800 flex items-center gap-1 overflow-x-auto bg-white dark:bg-[#0c1220]">
          {(
            [
              ["overview", "Profile & Fields"],
              ["notes", `Notes & Chat (${notes.length})`],
              ["reminders", `Reminders (${reminders.length})`],
              ["schedule", `Follow-ups (${scheduledMessages.length})`],
              ["automations", `Automations (${enrollments.length})`],
            ] as const
          ).map(([tabId, label]) => (
            <button
              key={tabId}
              type="button"
              onClick={() => setActiveTab(tabId)}
              className={`px-3 py-3 text-xs font-semibold border-b-2 whitespace-nowrap transition-colors cursor-pointer ${
                activeTab === tabId
                  ? "border-[#5938F5] text-[#5938F5] dark:text-indigo-400"
                  : "border-transparent text-slate-500 hover:text-slate-900 dark:hover:text-white"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {/* Feedback banners */}
        {error && (
          <div className="mx-5 mt-3 p-3 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-rose-800 dark:text-rose-200 text-xs flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}
        {notice && (
          <div className="mx-5 mt-3 p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200 text-xs flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{notice}</span>
          </div>
        )}
        {isOptedOutOrBlocked && (
          <div className="mx-5 mt-3 p-3 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-amber-900 dark:text-amber-200 text-xs flex items-center gap-2">
            <Ban className="w-4 h-4 shrink-0" />
            <span>
              This contact is marked as <strong>{profile?.status.replace("_", " ")}</strong>. Outbound
              scheduled WhatsApp messages and automation sends are blocked.
            </span>
          </div>
        )}

        {/* Main Body */}
        <div className="flex-1 min-h-0 overflow-y-auto p-5 space-y-5">
          {loading ? (
            <div className="py-20 flex flex-col items-center justify-center text-slate-400 gap-2">
              <Loader2 className="w-6 h-6 animate-spin text-[#5938F5]" />
              <span className="text-xs">Loading CRM record...</span>
            </div>
          ) : !profile ? (
            <div className="py-16 text-center text-xs text-slate-500">
              Select a valid contact to view CRM details.
            </div>
          ) : (
            <>
              {/* TAB 1: OVERVIEW & CUSTOM FIELDS */}
              {activeTab === "overview" && (
                <form onSubmit={handleSaveProfile} className="space-y-4">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                        Full Name
                      </label>
                      <input
                        type="text"
                        required
                        value={editName}
                        onChange={(e) => setEditName(e.target.value)}
                        className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-slate-900 dark:text-white"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                        Email Address
                      </label>
                      <div className="relative">
                        <Mail className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5" />
                        <input
                          type="email"
                          value={editEmail}
                          onChange={(e) => setEditEmail(e.target.value)}
                          placeholder="customer@company.com"
                          className="w-full pl-8 pr-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-slate-900 dark:text-white"
                        />
                      </div>
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                        Company / Business
                      </label>
                      <input
                        type="text"
                        value={editCompany}
                        onChange={(e) => setEditCompany(e.target.value)}
                        placeholder="Acme Pvt Ltd"
                        className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-slate-900 dark:text-white"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                        Lead Source
                      </label>
                      <input
                        type="text"
                        value={editSource}
                        onChange={(e) => setEditSource(e.target.value)}
                        placeholder="whatsapp, csv_import, manual"
                        className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-slate-900 dark:text-white"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                        Lead Pipeline Stage
                      </label>
                      <select
                        value={editLeadStatus}
                        onChange={(e) => setEditLeadStatus(e.target.value)}
                        className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-slate-900 dark:text-white"
                      >
                        {LEAD_STATUS_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                        Customer Status
                      </label>
                      <select
                        value={editStatus}
                        onChange={(e) => setEditStatus(e.target.value)}
                        className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-slate-900 dark:text-white"
                      >
                        {CONTACT_STATUS_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                        Assigned Team Member
                      </label>
                      <select
                        value={editAssignedUserId}
                        onChange={(e) => setEditAssignedUserId(e.target.value)}
                        className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-slate-900 dark:text-white"
                      >
                        <option value="">Unassigned</option>
                        {teamMembers.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.name || m.email}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                        Avatar Photo URL (optional)
                      </label>
                      <input
                        type="url"
                        value={editPhotoUrl}
                        onChange={(e) => setEditPhotoUrl(e.target.value)}
                        placeholder="https://..."
                        className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-slate-900 dark:text-white"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      Tags (comma separated)
                    </label>
                    <div className="relative">
                      <Tag className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5" />
                      <input
                        type="text"
                        value={editTags}
                        onChange={(e) => setEditTags(e.target.value)}
                        placeholder="VIP, Demo Scheduled, Enterprise"
                        className="w-full pl-8 pr-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-slate-900 dark:text-white"
                      />
                    </div>
                  </div>

                  {customFieldDefs.length > 0 && (
                    <div className="pt-2 border-t border-slate-200 dark:border-slate-800 space-y-3">
                      <div className="text-xs font-bold text-slate-800 dark:text-slate-200">
                        Organization Custom Fields
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        {customFieldDefs.map((def) => (
                          <div key={def.id}>
                            <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                              {def.label}
                            </label>
                            {def.fieldType === "select" && def.options.length > 0 ? (
                              <select
                                value={editCustomFields[def.key] || ""}
                                onChange={(e) =>
                                  setEditCustomFields((prev) => ({
                                    ...prev,
                                    [def.key]: e.target.value,
                                  }))
                                }
                                className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-slate-900 dark:text-white"
                              >
                                <option value="">Select...</option>
                                {def.options.map((opt) => (
                                  <option key={opt} value={opt}>
                                    {opt}
                                  </option>
                                ))}
                              </select>
                            ) : (
                              <input
                                type={def.fieldType === "date" ? "date" : def.fieldType === "number" ? "number" : "text"}
                                value={editCustomFields[def.key] || ""}
                                onChange={(e) =>
                                  setEditCustomFields((prev) => ({
                                    ...prev,
                                    [def.key]: e.target.value,
                                  }))
                                }
                                className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-slate-900 dark:text-white"
                              />
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  <div className="pt-2 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between text-[11px] text-slate-500 tabular-nums">
                    <div>
                      Created: {new Date(profile.createdAt).toLocaleDateString()} · Last Interaction:{" "}
                      {profile.lastInteractionAt
                        ? new Date(profile.lastInteractionAt).toLocaleString([], {
                            month: "short",
                            day: "numeric",
                            hour: "2-digit",
                            minute: "2-digit",
                          })
                        : "None yet"}
                    </div>
                    <button
                      type="submit"
                      disabled={savingProfile}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#5938F5] hover:bg-[#4d2ee0] text-white text-xs font-semibold disabled:opacity-50 cursor-pointer"
                    >
                      {savingProfile ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Save className="w-3.5 h-3.5" />
                      )}
                      Save CRM Profile
                    </button>
                  </div>
                </form>
              )}

              {/* TAB 2: INTERNAL NOTES & RECENT MESSAGE TIMELINE */}
              {activeTab === "notes" && (
                <div className="space-y-5">
                  <form onSubmit={handleAddNote} className="space-y-2">
                    <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                      Add Internal Team Note
                    </label>
                    <textarea
                      rows={3}
                      value={newNoteText}
                      onChange={(e) => setNewNoteText(e.target.value)}
                      placeholder="Log call summary, pricing quote, or internal handoff context..."
                      className="w-full p-3 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-slate-900 dark:text-white"
                    />
                    <div className="flex justify-end">
                      <button
                        type="submit"
                        disabled={savingNote || !newNoteText.trim()}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#5938F5] hover:bg-[#4d2ee0] text-white text-xs font-semibold disabled:opacity-50 cursor-pointer"
                      >
                        <StickyNote className="w-3.5 h-3.5" />
                        {savingNote ? "Saving..." : "Add Note"}
                      </button>
                    </div>
                  </form>

                  <div className="space-y-2.5">
                    <div className="text-xs font-bold text-slate-800 dark:text-slate-200">
                      Internal Notes History
                    </div>
                    {notes.length === 0 ? (
                      <p className="text-xs text-slate-500 py-3">
                        No internal notes logged yet.
                      </p>
                    ) : (
                      notes.map((n) => (
                        <div
                          key={n.id}
                          className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 space-y-1.5"
                        >
                          <div className="flex items-center justify-between text-[11px] text-slate-500">
                            <span className="font-semibold text-slate-700 dark:text-slate-300">
                              {n.authorName || "Workspace Member"}
                            </span>
                            <div className="flex items-center gap-2 tabular-nums">
                              <span>{new Date(n.createdAt).toLocaleString()}</span>
                              <button
                                type="button"
                                onClick={() => void handleDeleteNote(n.id)}
                                className="text-slate-400 hover:text-rose-600 cursor-pointer"
                                title="Delete note"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>
                          <p className="text-xs text-slate-800 dark:text-slate-200 whitespace-pre-wrap">
                            {n.content}
                          </p>
                        </div>
                      ))
                    )}
                  </div>

                  <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2.5">
                    <div className="text-xs font-bold text-slate-800 dark:text-slate-200">
                      Recent WhatsApp Interactions ({recentMessages.length})
                    </div>
                    {recentMessages.length === 0 ? (
                      <p className="text-xs text-slate-500">No messages recorded yet.</p>
                    ) : (
                      <div className="space-y-2">
                        {recentMessages.slice(-8).map((m) => (
                          <div
                            key={m.id}
                            className="p-2.5 rounded-xl border border-slate-200 dark:border-slate-800 text-xs flex items-start justify-between gap-3"
                          >
                            <div className="min-w-0">
                              <span
                                className={`text-[10px] font-bold uppercase mr-2 ${
                                  m.direction === "inbound"
                                    ? "text-blue-600 dark:text-blue-400"
                                    : "text-emerald-600 dark:text-emerald-400"
                                }`}
                              >
                                {m.direction}
                              </span>
                              <span className="text-slate-800 dark:text-slate-200">{m.content}</span>
                            </div>
                            <span className="text-[10px] text-slate-400 shrink-0 tabular-nums">
                              {new Date(m.timestamp).toLocaleString([], {
                                month: "short",
                                day: "numeric",
                                hour: "2-digit",
                                minute: "2-digit",
                              })}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* TAB 3: REMINDERS */}
              {activeTab === "reminders" && (
                <div className="space-y-5">
                  <form
                    onSubmit={handleCreateReminder}
                    className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40 space-y-3"
                  >
                    <div className="text-xs font-bold text-slate-900 dark:text-white">
                      Create Reminder
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div className="sm:col-span-2">
                        <input
                          type="text"
                          required
                          value={remTitle}
                          onChange={(e) => setRemTitle(e.target.value)}
                          placeholder="Reminder title (e.g. Call back about Enterprise quote)"
                          className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                          Type
                        </label>
                        <select
                          value={remType}
                          onChange={(e) => setRemType(e.target.value)}
                          className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                        >
                          {REMINDER_TYPE_OPTIONS.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                          Assign To
                        </label>
                        <select
                          value={remAssignedUserId}
                          onChange={(e) => setRemAssignedUserId(e.target.value)}
                          className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                        >
                          <option value="">Workspace Team</option>
                          {teamMembers.map((m) => (
                            <option key={m.id} value={m.id}>
                              {m.name || m.email}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                          Date
                        </label>
                        <input
                          type="date"
                          required
                          value={remDate}
                          onChange={(e) => setRemDate(e.target.value)}
                          className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 tabular-nums"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                          Time
                        </label>
                        <input
                          type="time"
                          required
                          value={remTime}
                          onChange={(e) => setRemTime(e.target.value)}
                          className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 tabular-nums"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                          Timezone
                        </label>
                        <select
                          value={remTimezone}
                          onChange={(e) => setRemTimezone(e.target.value)}
                          className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                        >
                          {timezoneOptions.map((tz) => (
                            <option key={tz} value={tz}>
                              {tz}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                          Delivery Channels
                        </label>
                        <div className="flex items-center gap-3 pt-1.5 text-xs">
                          {(
                            [
                              ["in_app", "In-App"],
                              ["email", "Email"],
                              ["whatsapp", "WhatsApp"],
                            ] as const
                          ).map(([ch, lbl]) => (
                            <label key={ch} className="inline-flex items-center gap-1.5 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={remChannels.includes(ch)}
                                onChange={(e) =>
                                  setRemChannels((prev) =>
                                    e.target.checked
                                      ? Array.from(new Set([...prev, ch]))
                                      : prev.filter((x) => x !== ch)
                                  )
                                }
                              />
                              <span>{lbl}</span>
                            </label>
                          ))}
                        </div>
                      </div>
                    </div>
                    <textarea
                      rows={2}
                      value={remDesc}
                      onChange={(e) => setRemDesc(e.target.value)}
                      placeholder="Optional description or follow-up message..."
                      className="w-full p-2.5 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                    />
                    <div className="flex justify-end">
                      <button
                        type="submit"
                        disabled={creatingReminder || !remTitle.trim()}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#5938F5] hover:bg-[#4d2ee0] text-white text-xs font-semibold disabled:opacity-50 cursor-pointer"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        {creatingReminder ? "Scheduling..." : "Save Reminder"}
                      </button>
                    </div>
                  </form>

                  <div className="space-y-2.5">
                    <div className="text-xs font-bold text-slate-800 dark:text-slate-200">
                      Contact Reminders ({reminders.length})
                    </div>
                    {reminders.length === 0 ? (
                      <p className="text-xs text-slate-500">No reminders created for this contact yet.</p>
                    ) : (
                      reminders.map((r) => (
                        <div
                          key={r.id}
                          className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/40 space-y-2"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div>
                              <div className="text-xs font-bold text-slate-900 dark:text-white">
                                {r.title}
                              </div>
                              <div className="text-[11px] text-slate-500 tabular-nums mt-0.5">
                                {r.scheduledDate} {r.scheduledTime} ({r.timezone}) · {r.deliveryMethod}
                              </div>
                            </div>
                            <span className="text-[11px] font-semibold uppercase text-slate-600 dark:text-slate-300">
                              {r.status}
                            </span>
                          </div>
                          {r.status !== "completed" && r.status !== "cancelled" && (
                            <div className="flex flex-wrap items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => void handleReminderAction(r.id, "complete")}
                                className="px-2.5 py-1 rounded-lg bg-emerald-600 text-white text-[11px] font-semibold cursor-pointer"
                              >
                                Complete
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleReminderAction(r.id, "snooze", "1h")}
                                className="px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 text-[11px] font-semibold cursor-pointer"
                              >
                                Snooze 1h
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleReminderAction(r.id, "snooze", "tomorrow")}
                                className="px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 text-[11px] font-semibold cursor-pointer"
                              >
                                Tomorrow
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleReminderAction(r.id, "cancel")}
                                className="px-2.5 py-1 rounded-lg text-rose-600 hover:bg-rose-50 text-[11px] font-semibold cursor-pointer"
                              >
                                Cancel
                              </button>
                            </div>
                          )}
                        </div>
                      ))
                    )}
                  </div>
                </div>
              )}

              {/* TAB 4: SCHEDULED WHATSAPP FOLLOW-UPS */}
              {activeTab === "schedule" && (
                <div className="space-y-5">
                  <form
                    onSubmit={handleScheduleMessage}
                    className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40 space-y-3"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold text-slate-900 dark:text-white">
                        Schedule WhatsApp Follow-up
                      </span>
                      <div className="flex items-center gap-1 p-0.5 rounded-lg bg-slate-200/70 dark:bg-slate-800 text-[11px] font-semibold">
                        <button
                          type="button"
                          onClick={() => setSchedMode("template")}
                          className={`px-2.5 py-1 rounded-md cursor-pointer ${
                            schedMode === "template"
                              ? "bg-white dark:bg-slate-900 text-[#5938F5]"
                              : "text-slate-600 dark:text-slate-300"
                          }`}
                        >
                          Approved Template
                        </button>
                        <button
                          type="button"
                          onClick={() => setSchedMode("text")}
                          className={`px-2.5 py-1 rounded-md cursor-pointer ${
                            schedMode === "text"
                              ? "bg-white dark:bg-slate-900 text-[#5938F5]"
                              : "text-slate-600 dark:text-slate-300"
                          }`}
                        >
                          Free-Form Text
                        </button>
                      </div>
                    </div>

                    {schedMode === "text" && (!customerWindow || !customerWindow.isOpen) && (
                      <div className="p-2.5 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-[11px] text-amber-900 dark:text-amber-200">
                        The 24-hour customer service window is currently closed. Switch to an{" "}
                        <strong>Approved Template</strong> to send follow-ups outside the 24h window.
                      </div>
                    )}

                    {schedMode === "template" ? (
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                          Approved WhatsApp Template
                        </label>
                        <select
                          value={schedTemplateName}
                          onChange={(e) => setSchedTemplateName(e.target.value)}
                          className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                        >
                          {templates.length === 0 ? (
                            <option value="hello_world">hello_world (en_US)</option>
                          ) : (
                            templates.map((t) => (
                              <option key={t.id} value={t.name}>
                                {t.name} ({t.language}) — {t.category}
                              </option>
                            ))
                          )}
                        </select>
                      </div>
                    ) : (
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                          Follow-up Message Text
                        </label>
                        <textarea
                          rows={3}
                          required
                          value={schedContent}
                          onChange={(e) => setSchedContent(e.target.value)}
                          placeholder="Hi, checking in to see if you had any questions about our proposal..."
                          className="w-full p-2.5 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                        />
                      </div>
                    )}

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                          Date
                        </label>
                        <input
                          type="date"
                          required
                          value={schedDate}
                          onChange={(e) => setSchedDate(e.target.value)}
                          className="w-full px-2.5 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 tabular-nums"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                          Time
                        </label>
                        <input
                          type="time"
                          required
                          value={schedTime}
                          onChange={(e) => setSchedTime(e.target.value)}
                          className="w-full px-2.5 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 tabular-nums"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                          Timezone
                        </label>
                        <select
                          value={schedTimezone}
                          onChange={(e) => setSchedTimezone(e.target.value)}
                          className="w-full px-2.5 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                        >
                          {timezoneOptions.map((tz) => (
                            <option key={tz} value={tz}>
                              {tz}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>

                    <div className="flex justify-end">
                      <button
                        type="submit"
                        disabled={creatingSchedule || isOptedOutOrBlocked}
                        className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#5938F5] hover:bg-[#4d2ee0] text-white text-xs font-semibold disabled:opacity-50 cursor-pointer"
                      >
                        <Clock className="w-3.5 h-3.5" />
                        {creatingSchedule ? "Scheduling..." : "Schedule Follow-up"}
                      </button>
                    </div>
                  </form>

                  <div className="space-y-2.5">
                    <div className="text-xs font-bold text-slate-800 dark:text-slate-200">
                      Scheduled &amp; Sent Follow-ups ({scheduledMessages.length})
                    </div>
                    {scheduledMessages.length === 0 ? (
                      <p className="text-xs text-slate-500">No follow-ups scheduled for this contact.</p>
                    ) : (
                      scheduledMessages.map((sm) => (
                        <div
                          key={sm.id}
                          className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/40 space-y-1.5"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                                {sm.messageType === "template"
                                  ? `Template: ${sm.templateName}`
                                  : sm.content}
                              </div>
                              <div className="text-[11px] text-slate-500 tabular-nums mt-0.5">
                                {sm.scheduledDate} {sm.scheduledTime} ({sm.timezone})
                              </div>
                            </div>
                            <span className="text-[11px] font-semibold uppercase text-slate-700 dark:text-slate-300 shrink-0">
                              {sm.status}
                            </span>
                          </div>
                          {sm.errorMessage && (
                            <p className="text-[11px] text-rose-600 dark:text-rose-400">
                              {sm.errorMessage}
                            </p>
                          )}
                          {sm.status === "scheduled" && (
                            <div className="flex justify-end">
                              <button
                                type="button"
                                onClick={() => void handleCancelScheduled(sm.id)}
                                className="text-[11px] font-semibold text-rose-600 hover:underline cursor-pointer"
                              >
                                Cancel scheduled send
                              </button>
                            </div>
                          )}
                        </div>
                      ))
                    )}
                  </div>
                </div>
              )}

              {/* TAB 5: AUTOMATIONS */}
              {activeTab === "automations" && (
                <div className="space-y-5">
                  <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40 space-y-3">
                    <div className="text-xs font-bold text-slate-900 dark:text-white">
                      Start Automation for Contact
                    </div>
                    {availableAutomations.length === 0 ? (
                      <div className="text-xs text-slate-500 flex items-center justify-between gap-2">
                        <span>No workflows created yet.</span>
                        <Link href="/automations" className="text-[#5938F5] font-semibold hover:underline">
                          Build Automation →
                        </Link>
                      </div>
                    ) : (
                      <div className="flex flex-col sm:flex-row gap-2">
                        <select
                          value={selectedAutomationId}
                          onChange={(e) => setSelectedAutomationId(e.target.value)}
                          className="flex-1 px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                        >
                          {availableAutomations.map((a) => (
                            <option key={a.id} value={a.id}>
                              {a.name} ({a.status})
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          disabled={enrolling || !selectedAutomationId}
                          onClick={() => void handleEnrollAutomation()}
                          className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-[#5938F5] hover:bg-[#4d2ee0] text-white text-xs font-semibold disabled:opacity-50 cursor-pointer shrink-0"
                        >
                          <Bot className="w-3.5 h-3.5" />
                          {enrolling ? "Enrolling..." : "Enroll & Run"}
                        </button>
                      </div>
                    )}
                  </div>

                  <div className="space-y-2.5">
                    <div className="text-xs font-bold text-slate-800 dark:text-slate-200">
                      Workflow Enrollments ({enrollments.length})
                    </div>
                    {enrollments.length === 0 ? (
                      <p className="text-xs text-slate-500">
                        Contact has not been enrolled in any workflows yet.
                      </p>
                    ) : (
                      enrollments.map((enr) => (
                        <div
                          key={enr.id}
                          className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/40 flex items-center justify-between gap-3"
                        >
                          <div className="min-w-0">
                            <div className="text-xs font-bold text-slate-900 dark:text-white truncate">
                              {enr.automation?.name || "Workflow"}
                            </div>
                            <div className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
                              Status: <strong className="uppercase">{enr.status}</strong> · Source:{" "}
                              {enr.enrolledSource}
                            </div>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            {enr.status === "active" && (
                              <button
                                type="button"
                                onClick={() => void handleUpdateEnrollmentStatus(enr.id, "paused")}
                                className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 hover:bg-slate-100 cursor-pointer"
                                title="Pause enrollment"
                              >
                                <Pause className="w-3.5 h-3.5" />
                              </button>
                            )}
                            {enr.status === "paused" && (
                              <button
                                type="button"
                                onClick={() => void handleUpdateEnrollmentStatus(enr.id, "active")}
                                className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-emerald-600 hover:bg-emerald-50 cursor-pointer"
                                title="Resume enrollment"
                              >
                                <Play className="w-3.5 h-3.5" />
                              </button>
                            )}
                            {(enr.status === "active" || enr.status === "paused") && (
                              <button
                                type="button"
                                onClick={() => void handleUpdateEnrollmentStatus(enr.id, "cancelled")}
                                className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-rose-600 hover:bg-rose-50 cursor-pointer"
                                title="Cancel enrollment"
                              >
                                <X className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </aside>
    </div>
  );
}
