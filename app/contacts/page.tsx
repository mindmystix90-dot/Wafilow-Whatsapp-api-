"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import AppLayout from "@/components/AppLayout";
import ContactCrmPanel from "@/components/ContactCrmPanel";
import { COUNTRY_CALLING_CODES } from "@/lib/phone";
import { CONTACT_STATUS_OPTIONS, LEAD_STATUS_OPTIONS } from "@/lib/crm";
import {
  Search,
  UserPlus,
  Loader2,
  Plus,
  AlertCircle,
  Upload,
  SlidersHorizontal,
  X,
  Trash2,
  CheckCircle2,
  MessageSquare,
} from "lucide-react";

interface ContactItem {
  id: string;
  name: string;
  phone: string;
  email: string | null;
  company: string | null;
  leadStatus: string;
  status: string;
  assignedUserId: string | null;
  assignedUser: { id: string; name: string | null; email: string } | null;
  tags: string[];
  lastInteractionAt: string | null;
  updatedAt: string;
}

interface CustomFieldDef {
  id: string;
  key: string;
  label: string;
  fieldType: string;
  options: string[];
}

interface TeamMemberItem {
  id: string;
  name: string | null;
  email: string;
}

export default function ContactsPage() {
  const [contacts, setContacts] = useState<ContactItem[]>([]);
  const [teamMembers, setTeamMembers] = useState<TeamMemberItem[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [environment, setEnvironment] = useState<"production" | "sandbox">("production");

  // Filters
  const [search, setSearch] = useState("");
  const [leadStatusFilter, setLeadStatusFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [assigneeFilter, setAssigneeFilter] = useState("all");

  // CRM Drawer
  const [selectedContactId, setSelectedContactId] = useState<string | null>(null);

  // Add Contact Modal
  const [showAddModal, setShowAddModal] = useState(false);
  const [newName, setNewName] = useState("");
  const [newDialCode, setNewDialCode] = useState("+91");
  const [newPhone, setNewPhone] = useState("");
  const [newEmail, setNewEmail] = useState("");
  const [newCompany, setNewCompany] = useState("");
  const [newLeadStatus, setNewLeadStatus] = useState("new");
  const [newTags, setNewTags] = useState("");
  const [isAdding, setIsAdding] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);

  // CSV Import Modal
  const [showImportModal, setShowImportModal] = useState(false);
  const [csvText, setCsvText] = useState("");
  const [csvDialCode, setCsvDialCode] = useState("+91");
  const [csvDuplicateMode, setCsvDuplicateMode] = useState<"skip" | "update">("skip");
  const [importingCsv, setImportingCsv] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [importSummary, setImportSummary] = useState<{
    createdCount: number;
    updatedCount: number;
    skippedDuplicatesCount: number;
    errorCount: number;
    errors: Array<{ rowNumber: number; phone?: string; error: string }>;
  } | null>(null);

  // Custom Fields Manager Modal
  const [showFieldsModal, setShowFieldsModal] = useState(false);
  const [customFields, setCustomFields] = useState<CustomFieldDef[]>([]);
  const [fieldLabel, setFieldLabel] = useState("");
  const [fieldType, setFieldType] = useState<"text" | "number" | "date" | "select">("text");
  const [fieldOptionsText, setFieldOptionsText] = useState("");
  const [savingField, setSavingField] = useState(false);

  const fetchContacts = useCallback(async () => {
    setIsLoading(true);
    try {
      const params = new URLSearchParams({ environment });
      if (search.trim()) params.set("search", search.trim());
      if (leadStatusFilter !== "all") params.set("leadStatus", leadStatusFilter);
      if (statusFilter !== "all") params.set("status", statusFilter);
      if (assigneeFilter !== "all") params.set("assignedUserId", assigneeFilter);

      const [res, teamRes] = await Promise.all([
        fetch(`/api/contacts?${params.toString()}`, { cache: "no-store" }),
        fetch("/api/team", { cache: "no-store" }),
      ]);
      if (res.ok) {
        const data = await res.json();
        if (data.success) {
          setContacts(data.contacts || []);
        }
      }
      if (teamRes.ok) {
        const tData = await teamRes.json();
        if (tData.success && Array.isArray(tData.members)) {
          setTeamMembers(tData.members);
        }
      }
    } catch (err) {
      console.error("Error loading contacts:", err);
    } finally {
      setIsLoading(false);
    }
  }, [assigneeFilter, environment, leadStatusFilter, search, statusFilter]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void fetchContacts();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [fetchContacts]);

  const loadCustomFields = async () => {
    try {
      const res = await fetch("/api/crm/fields", { cache: "no-store" });
      if (res.ok) {
        const data = await res.json();
        if (data.success) setCustomFields(data.fields || []);
      }
    } catch {
      // Non-blocking
    }
  };

  const handleAddContact = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newPhone.trim()) return;

    setIsAdding(true);
    setAddError(null);

    try {
      const res = await fetch("/api/contacts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: newName,
          phone: newPhone,
          countryCallingCode: newDialCode,
          email: newEmail || null,
          company: newCompany || null,
          leadStatus: newLeadStatus,
          tags: newTags,
          environment,
        }),
      });

      const data = await res.json();
      if (!res.ok || !data.success) {
        setAddError(data.error || "Failed to add contact");
      } else {
        setShowAddModal(false);
        setNewName("");
        setNewPhone("");
        setNewEmail("");
        setNewCompany("");
        setNewLeadStatus("new");
        setNewTags("");
        await fetchContacts();
      }
    } catch (err: unknown) {
      setAddError(err instanceof Error ? err.message : "Network error");
    } finally {
      setIsAdding(false);
    }
  };

  const handleCsvFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        setCsvText(reader.result);
      }
    };
    reader.readAsText(file);
    e.target.value = "";
  };

  const handleImportCsv = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!csvText.trim()) return;
    setImportingCsv(true);
    setImportError(null);
    setImportSummary(null);
    try {
      const res = await fetch("/api/contacts/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          csv: csvText,
          defaultCountryDialCode: csvDialCode,
          duplicateMode: csvDuplicateMode,
          environment,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setImportError(data.error || "CSV import failed.");
      } else {
        setImportSummary(data.summary);
        await fetchContacts();
      }
    } catch {
      setImportError("Network error during CSV import.");
    } finally {
      setImportingCsv(false);
    }
  };

  const handleCreateCustomField = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!fieldLabel.trim()) return;
    setSavingField(true);
    try {
      const res = await fetch("/api/crm/fields", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          label: fieldLabel.trim(),
          fieldType,
          options:
            fieldType === "select"
              ? fieldOptionsText
                  .split(",")
                  .map((s) => s.trim())
                  .filter(Boolean)
              : [],
        }),
      });
      if (res.ok) {
        setFieldLabel("");
        setFieldOptionsText("");
        await loadCustomFields();
      }
    } finally {
      setSavingField(false);
    }
  };

  const handleDeleteCustomField = async (id: string) => {
    await fetch(`/api/crm/fields?id=${encodeURIComponent(id)}`, { method: "DELETE" });
    await loadCustomFields();
  };

  return (
    <AppLayout
      title="CRM & Contacts"
      subtitle={`Manage customer profiles, lead pipeline stages, custom fields, and CSV imports (${environment.toUpperCase()}).`}
      action={
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center p-1 rounded-xl bg-slate-100 dark:bg-slate-800 text-xs font-semibold">
            <button
              type="button"
              onClick={() => setEnvironment("production")}
              className={`py-1.5 px-3 rounded-lg transition-all flex items-center gap-1.5 cursor-pointer text-xs ${
                environment === "production"
                  ? "bg-white dark:bg-[#111827] text-[#5938F5] dark:text-violet-400 shadow-xs"
                  : "text-slate-600 dark:text-slate-400 hover:text-slate-900"
              }`}
            >
              <span className="w-2 h-2 rounded-full bg-emerald-500" />
              <span>Production</span>
            </button>
            <button
              type="button"
              onClick={() => setEnvironment("sandbox")}
              className={`py-1.5 px-3 rounded-lg transition-all flex items-center gap-1.5 cursor-pointer text-xs ${
                environment === "sandbox"
                  ? "bg-amber-500 text-white shadow-xs"
                  : "text-slate-600 dark:text-slate-400 hover:text-slate-900"
              }`}
            >
              <span>Sandbox</span>
            </button>
          </div>

          <button
            type="button"
            onClick={() => {
              setShowFieldsModal(true);
              void loadCustomFields();
            }}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0c1220] text-slate-700 dark:text-slate-200 hover:bg-slate-50 text-xs font-semibold cursor-pointer"
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            Custom Fields
          </button>

          <button
            type="button"
            onClick={() => {
              setImportSummary(null);
              setImportError(null);
              setShowImportModal(true);
            }}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0c1220] text-slate-700 dark:text-slate-200 hover:bg-slate-50 text-xs font-semibold cursor-pointer"
          >
            <Upload className="w-3.5 h-3.5" />
            Import CSV
          </button>

          <button
            type="button"
            onClick={() => setShowAddModal(true)}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#5938F5] hover:bg-[#4d2ee0] text-white text-xs font-semibold transition-all shadow-xs cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>Add Contact</span>
          </button>
        </div>
      }
    >
      <div className="space-y-4">
        {/* Search & CRM Filter Bar */}
        <div className="flex flex-col lg:flex-row gap-2.5">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-3" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search name, phone, email, or company..."
              className="w-full pl-9 pr-4 py-2.5 text-xs sm:text-sm rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0c1220] text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={leadStatusFilter}
              onChange={(e) => setLeadStatusFilter(e.target.value)}
              aria-label="Filter by lead stage"
              className="px-3 py-2.5 text-xs rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0c1220]"
            >
              <option value="all">All Lead Stages</option>
              {LEAD_STATUS_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>

            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              aria-label="Filter by customer status"
              className="px-3 py-2.5 text-xs rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0c1220]"
            >
              <option value="all">All Statuses</option>
              {CONTACT_STATUS_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>

            <select
              value={assigneeFilter}
              onChange={(e) => setAssigneeFilter(e.target.value)}
              aria-label="Filter by assignee"
              className="px-3 py-2.5 text-xs rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0c1220]"
            >
              <option value="all">All Owners</option>
              <option value="unassigned">Unassigned</option>
              {teamMembers.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name || m.email}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* CRM Contacts Table */}
        <div className="border border-slate-200 dark:border-slate-800 rounded-2xl bg-white dark:bg-[#0c1220] overflow-hidden">
          {isLoading ? (
            <div className="p-12 text-center text-slate-400 flex flex-col items-center justify-center">
              <Loader2 className="w-6 h-6 animate-spin text-indigo-600 mb-2" />
              <span className="text-xs">Loading contacts...</span>
            </div>
          ) : contacts.length === 0 ? (
            <div className="p-12 text-center text-slate-500 flex flex-col items-center justify-center">
              <div className="w-12 h-12 rounded-2xl bg-slate-100 dark:bg-slate-800 flex items-center justify-center mb-3 text-slate-400">
                <UserPlus className="w-6 h-6" />
              </div>
              <h4 className="text-sm font-bold text-slate-900 dark:text-white mb-1">
                No Contacts Found
              </h4>
              <p className="text-xs text-slate-500 max-w-sm mb-4">
                Add a contact manually, upload a CSV list, or wait for incoming WhatsApp conversations.
              </p>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowImportModal(true)}
                  className="px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold cursor-pointer"
                >
                  Import CSV
                </button>
                <button
                  type="button"
                  onClick={() => setShowAddModal(true)}
                  className="px-4 py-2 rounded-xl bg-[#5938F5] hover:bg-[#4d2ee0] text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                >
                  <Plus className="w-4 h-4" /> Add Contact
                </button>
              </div>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs sm:text-sm">
                <thead className="bg-slate-50/70 dark:bg-slate-800/40 border-b border-slate-200 dark:border-slate-800 text-slate-500 font-bold uppercase tracking-wider text-[10px]">
                  <tr>
                    <th className="py-3 px-4">Contact</th>
                    <th className="py-3 px-4">Phone</th>
                    <th className="py-3 px-4">Lead Stage</th>
                    <th className="py-3 px-4">Owner</th>
                    <th className="py-3 px-4">Tags</th>
                    <th className="py-3 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/60 text-slate-800 dark:text-slate-200">
                  {contacts.map((c) => (
                    <tr
                      key={c.id}
                      onClick={() => setSelectedContactId(c.id)}
                      className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition-colors cursor-pointer"
                    >
                      <td className="py-3.5 px-4">
                        <div className="flex items-center gap-3 min-w-0">
                          <div className="w-9 h-9 rounded-xl bg-slate-900 text-white font-bold flex items-center justify-center text-xs shrink-0">
                            {c.name ? c.name[0]?.toUpperCase() : "W"}
                          </div>
                          <div className="min-w-0">
                            <div className="font-bold text-slate-950 dark:text-white truncate">
                              {c.name}
                            </div>
                            <div className="text-[11px] text-slate-500 truncate">
                              {c.company || c.email || (c.status !== "active" ? c.status : "Active")}
                            </div>
                          </div>
                        </div>
                      </td>
                      <td className="py-3.5 px-4 font-mono text-xs text-slate-600 dark:text-slate-400 tabular-nums">
                        {c.phone}
                      </td>
                      <td className="py-3.5 px-4">
                        <span className="text-xs font-semibold capitalize text-slate-700 dark:text-slate-200">
                          {c.leadStatus.replace("_", " ")}
                        </span>
                      </td>
                      <td className="py-3.5 px-4 text-xs text-slate-600 dark:text-slate-400">
                        {c.assignedUser?.name || c.assignedUser?.email || "Unassigned"}
                      </td>
                      <td className="py-3.5 px-4">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          {c.tags.slice(0, 3).map((t, idx) => (
                            <span
                              key={idx}
                              className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-[11px] font-medium text-slate-700 dark:text-slate-300"
                            >
                              {t}
                            </span>
                          ))}
                          {c.tags.length > 3 && (
                            <span className="text-[11px] text-slate-400">+{c.tags.length - 3}</span>
                          )}
                        </div>
                      </td>
                      <td
                        className="py-3.5 px-4 text-right"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => setSelectedContactId(c.id)}
                            className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                          >
                            CRM
                          </button>
                          <Link
                            href={`/inbox?contactId=${c.id}&environment=${environment}`}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#5938F5] text-white text-xs font-semibold hover:bg-[#4d2ee0]"
                          >
                            <MessageSquare className="w-3 h-3" />
                            Chat
                          </Link>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      {/* Add Contact Modal */}
      {showAddModal && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white dark:bg-[#0c1220] rounded-2xl border border-slate-200 dark:border-slate-800 shadow-xl max-w-md w-full p-6">
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-base font-bold text-slate-900 dark:text-white">
                Add CRM Contact
              </h3>
              <button
                type="button"
                onClick={() => setShowAddModal(false)}
                className="text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleAddContact} className="space-y-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Full Name
                </label>
                <input
                  type="text"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="e.g. Priya Sharma"
                  className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Phone Number (E.164 Normalized)
                </label>
                <div className="flex gap-2">
                  <select
                    value={newDialCode}
                    onChange={(e) => setNewDialCode(e.target.value)}
                    className="w-32 px-2 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
                  >
                    {COUNTRY_CALLING_CODES.map((c) => (
                      <option key={c.iso2} value={c.dialCode}>
                        {c.iso2} {c.dialCode}
                      </option>
                    ))}
                  </select>
                  <input
                    type="tel"
                    required
                    value={newPhone}
                    onChange={(e) => setNewPhone(e.target.value)}
                    placeholder="9876543210"
                    className="flex-1 px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 font-mono"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Email
                  </label>
                  <input
                    type="email"
                    value={newEmail}
                    onChange={(e) => setNewEmail(e.target.value)}
                    placeholder="priya@acme.com"
                    className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Company
                  </label>
                  <input
                    type="text"
                    value={newCompany}
                    onChange={(e) => setNewCompany(e.target.value)}
                    placeholder="Acme Corp"
                    className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Lead Stage
                  </label>
                  <select
                    value={newLeadStatus}
                    onChange={(e) => setNewLeadStatus(e.target.value)}
                    className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
                  >
                    {LEAD_STATUS_OPTIONS.map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Tags
                  </label>
                  <input
                    type="text"
                    value={newTags}
                    onChange={(e) => setNewTags(e.target.value)}
                    placeholder="VIP, Demo"
                    className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
                  />
                </div>
              </div>

              {addError && (
                <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/60 border border-rose-200 text-rose-900 dark:text-rose-200 text-xs flex items-start gap-1.5">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{addError}</span>
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowAddModal(false)}
                  className="px-3.5 py-2 rounded-xl text-xs font-semibold text-slate-600 hover:bg-slate-100 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isAdding}
                  className="px-4 py-2 rounded-xl bg-[#5938F5] hover:bg-[#4d2ee0] text-white text-xs font-semibold disabled:opacity-50 cursor-pointer"
                >
                  {isAdding ? "Saving..." : "Add Contact"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* CSV Import Modal */}
      {showImportModal && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white dark:bg-[#0c1220] rounded-2xl border border-slate-200 dark:border-slate-800 shadow-2xl max-w-xl w-full p-6 space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-slate-800">
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-white">
                  Import Contacts from CSV
                </h3>
                <p className="text-xs text-slate-500">
                  Columns supported: name, phone, email, company, tags, lead_status, status.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowImportModal(false)}
                className="text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleImportCsv} className="space-y-3.5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold mb-1">
                    Default Country Calling Code
                  </label>
                  <select
                    value={csvDialCode}
                    onChange={(e) => setCsvDialCode(e.target.value)}
                    className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
                  >
                    {COUNTRY_CALLING_CODES.map((c) => (
                      <option key={c.iso2} value={c.dialCode}>
                        {c.name} ({c.dialCode})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold mb-1">
                    Duplicate Phone Handling
                  </label>
                  <select
                    value={csvDuplicateMode}
                    onChange={(e) => setCsvDuplicateMode(e.target.value as "skip" | "update")}
                    className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
                  >
                    <option value="skip">Skip existing contacts</option>
                    <option value="update">Update &amp; merge fields on match</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold mb-1">
                  Upload .csv file or paste CSV rows below
                </label>
                <input
                  type="file"
                  accept=".csv,text/csv"
                  onChange={handleCsvFileUpload}
                  className="block w-full text-xs text-slate-500 file:mr-3 file:py-1.5 file:px-3 file:rounded-lg file:border file:border-slate-200 file:text-xs file:font-semibold file:bg-slate-50 hover:file:bg-slate-100 mb-2"
                />
                <textarea
                  rows={6}
                  required
                  value={csvText}
                  onChange={(e) => setCsvText(e.target.value)}
                  placeholder={"name,phone,email,company,tags,lead_status\nPriya Sharma,+919876543210,priya@acme.com,Acme,VIP,interested"}
                  className="w-full p-3 text-xs font-mono rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
                />
              </div>

              {importError && (
                <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 text-xs text-rose-800 dark:text-rose-200">
                  {importError}
                </div>
              )}

              {importSummary && (
                <div className="p-3.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-xs space-y-1.5">
                  <div className="font-bold text-emerald-900 dark:text-emerald-200 flex items-center gap-1.5">
                    <CheckCircle2 className="w-4 h-4" />
                    Import Complete
                  </div>
                  <div className="text-emerald-800 dark:text-emerald-300 tabular-nums">
                    Created: <strong>{importSummary.createdCount}</strong> · Updated:{" "}
                    <strong>{importSummary.updatedCount}</strong> · Skipped duplicates:{" "}
                    <strong>{importSummary.skippedDuplicatesCount}</strong> · Row errors:{" "}
                    <strong>{importSummary.errorCount}</strong>
                  </div>
                  {importSummary.errors.length > 0 && (
                    <ul className="list-disc pl-5 text-[11px] text-rose-700 dark:text-rose-300 max-h-24 overflow-y-auto">
                      {importSummary.errors.slice(0, 10).map((err, i) => (
                        <li key={i}>
                          Row {err.rowNumber} ({err.phone || "missing"}): {err.error}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowImportModal(false)}
                  className="px-3.5 py-2 rounded-xl text-xs font-semibold text-slate-600 hover:bg-slate-100 cursor-pointer"
                >
                  Close
                </button>
                <button
                  type="submit"
                  disabled={importingCsv || !csvText.trim()}
                  className="px-4 py-2 rounded-xl bg-[#5938F5] hover:bg-[#4d2ee0] text-white text-xs font-semibold disabled:opacity-50 cursor-pointer"
                >
                  {importingCsv ? "Importing..." : "Run CSV Import"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Custom Fields Modal */}
      {showFieldsModal && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white dark:bg-[#0c1220] rounded-2xl border border-slate-200 dark:border-slate-800 shadow-2xl max-w-lg w-full p-6 space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-slate-800">
              <h3 className="text-base font-bold text-slate-900 dark:text-white">
                Workspace CRM Custom Fields
              </h3>
              <button
                type="button"
                onClick={() => setShowFieldsModal(false)}
                className="text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleCreateCustomField} className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <input
                  type="text"
                  required
                  value={fieldLabel}
                  onChange={(e) => setFieldLabel(e.target.value)}
                  placeholder="Field label (e.g. Monthly Budget)"
                  className="px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
                />
                <select
                  value={fieldType}
                  onChange={(e) => setFieldType(e.target.value as "text" | "number" | "date" | "select")}
                  className="px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
                >
                  <option value="text">Text</option>
                  <option value="number">Number</option>
                  <option value="date">Date</option>
                  <option value="select">Dropdown Select</option>
                </select>
              </div>
              {fieldType === "select" && (
                <input
                  type="text"
                  value={fieldOptionsText}
                  onChange={(e) => setFieldOptionsText(e.target.value)}
                  placeholder="Dropdown options (comma separated: Low, Medium, High)"
                  className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
                />
              )}
              <button
                type="submit"
                disabled={savingField || !fieldLabel.trim()}
                className="px-4 py-2 rounded-xl bg-[#5938F5] text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
              >
                {savingField ? "Adding..." : "Add Custom Field"}
              </button>
            </form>

            <div className="space-y-2 max-h-60 overflow-y-auto pt-2 border-t border-slate-100 dark:border-slate-800">
              {customFields.length === 0 ? (
                <p className="text-xs text-slate-500">No custom fields defined yet.</p>
              ) : (
                customFields.map((f) => (
                  <div
                    key={f.id}
                    className="flex items-center justify-between p-2.5 rounded-xl border border-slate-200 dark:border-slate-800 text-xs"
                  >
                    <div>
                      <span className="font-semibold">{f.label}</span>{" "}
                      <span className="text-slate-400 font-mono">({f.fieldType})</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleDeleteCustomField(f.id)}
                      className="text-slate-400 hover:text-rose-600 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      <ContactCrmPanel
        contactId={selectedContactId}
        environment={environment}
        isOpen={Boolean(selectedContactId)}
        onClose={() => setSelectedContactId(null)}
        onContactUpdated={() => void fetchContacts()}
      />
    </AppLayout>
  );
}
