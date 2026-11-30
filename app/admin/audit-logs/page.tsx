"use client";

import { useEffect, useState, useCallback } from "react";
import AdminLayout from "@/components/AdminLayout";
import {
  AdminAlert,
  AdminBadge,
  AdminEmptyState,
  AdminModal,
  AdminPagination,
  AdminSkeletonRows,
} from "@/components/admin/AdminUI";
import { Search, RefreshCw, Shield, Eye, FileClock } from "lucide-react";

interface AuditLogItem {
  id: string;
  actorId: string;
  actorEmail: string;
  action: string;
  targetType: string;
  targetId: string;
  details?: Record<string, unknown> | string;
  ipAddress?: string;
  timestamp: string;
}

export default function AdminAuditLogsPage() {
  const [logs, setLogs] = useState<AuditLogItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Filters & Pagination
  const [actionFilter, setActionFilter] = useState("");
  const [actorFilter, setActorFilter] = useState("");
  const [targetTypeFilter, setTargetTypeFilter] = useState("all");
  const [page, setPage] = useState(1);
  const limit = 20;

  // Selected Log Details Modal
  const [selectedLog, setSelectedLog] = useState<AuditLogItem | null>(null);

  const fetchAuditLogs = useCallback(async () => {
    try {
      const offset = (page - 1) * limit;
      const params = new URLSearchParams();
      if (actionFilter) params.set("action", actionFilter);
      if (actorFilter) params.set("actorEmail", actorFilter);
      if (targetTypeFilter !== "all")
        params.set("targetType", targetTypeFilter);
      params.set("limit", String(limit));
      params.set("offset", String(offset));

      const res = await fetch(`/api/admin/audit-logs?${params.toString()}`);
      if (!res.ok) throw new Error("Failed to load audit logs.");
      const data = await res.json();
      setLogs(data.logs || []);
      setTotal(data.total || 0);
      setError(null);
    } catch (err: unknown) {
      setError(
        err instanceof Error ? err.message : "Error loading audit logs"
      );
    } finally {
      setLoading(false);
    }
  }, [page, targetTypeFilter, actionFilter, actorFilter]);

  useEffect(() => {
    let active = true;
    Promise.resolve().then(() => {
      if (active) fetchAuditLogs();
    });
    return () => {
      active = false;
    };
  }, [fetchAuditLogs]);

  const handleFilterSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setPage(1);
    fetchAuditLogs();
  };

  return (
    <AdminLayout
      title="Immutable Audit Trail"
      subtitle="Tracked administrative mutations, trial changes, plan catalog updates, billing edits, and security events"
    >
      {error && (
        <AdminAlert
          variant="error"
          message={error}
          onDismiss={() => setError(null)}
        />
      )}

      {/* Filter and Search Bar */}
      <form
        onSubmit={handleFilterSubmit}
        className="flex flex-col lg:flex-row gap-3"
      >
        <div className="flex-1 flex flex-col sm:flex-row gap-2">
          <div className="relative flex-1 min-w-0">
            <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={actionFilter}
              onChange={(e) => setActionFilter(e.target.value)}
              placeholder="Filter by action (e.g. TRIAL_EXTENDED, PLAN_UPDATED)..."
              className="w-full pl-9 pr-3 py-2.5 rounded-xl text-xs bg-white border border-slate-300 text-slate-900 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-orange-500/20 focus:border-orange-500"
            />
          </div>

          <input
            type="text"
            value={actorFilter}
            onChange={(e) => setActorFilter(e.target.value)}
            placeholder="Actor email..."
            className="w-full sm:w-48 px-3.5 py-2.5 rounded-xl text-xs bg-white border border-slate-300 text-slate-900 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-orange-500/20 focus:border-orange-500"
          />

          <button
            type="submit"
            className="px-4 py-2.5 rounded-xl text-xs font-semibold bg-orange-600 hover:bg-orange-700 text-white shadow-xs transition-colors shrink-0 cursor-pointer"
          >
            Filter
          </button>
        </div>

        <div className="flex gap-2">
          <select
            value={targetTypeFilter}
            onChange={(e) => {
              setTargetTypeFilter(e.target.value);
              setPage(1);
            }}
            className="flex-1 sm:flex-none px-3.5 py-2.5 rounded-xl text-xs bg-white border border-slate-300 text-slate-800 focus:outline-none focus:ring-2 focus:ring-orange-500/20 focus:border-orange-500"
          >
            <option value="all">All Targets</option>
            <option value="ORGANIZATION">Organization</option>
            <option value="USER">User</option>
            <option value="SUBSCRIPTION">Subscription</option>
            <option value="PLAN">Subscription Plan</option>
            <option value="SYSTEM">System</option>
          </select>

          <button
            type="button"
            onClick={fetchAuditLogs}
            className="p-2.5 rounded-xl text-slate-600 hover:text-slate-900 hover:bg-slate-50 bg-white border border-slate-300 shrink-0 cursor-pointer"
            title="Refresh"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} />
          </button>
        </div>
      </form>

      {/* Mobile Card View */}
      <div className="md:hidden space-y-3">
        {loading && logs.length === 0 ? (
          <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
            <AdminSkeletonRows rows={5} />
          </div>
        ) : logs.length === 0 ? (
          <div className="bg-white border border-slate-200 rounded-2xl">
            <AdminEmptyState
              icon={<FileClock className="w-5 h-5" />}
              title="No audit records found"
              description="Adjust your action, actor, or target type filters."
            />
          </div>
        ) : (
          logs.map((log) => (
            <div
              key={log.id}
              className="p-4 rounded-2xl bg-white border border-slate-200 shadow-xs space-y-2.5"
            >
              <div className="flex items-start justify-between gap-2">
                <AdminBadge tone="orange">{log.action}</AdminBadge>
                <span className="text-[10px] font-mono text-slate-500 tabular-nums">
                  {new Date(log.timestamp).toLocaleString()}
                </span>
              </div>
              <div className="text-xs font-medium text-slate-900 break-all">
                {log.actorEmail}
              </div>
              <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500 font-mono">
                <span className="truncate">
                  {log.targetType}: {log.targetId}
                </span>
                <button
                  type="button"
                  onClick={() => setSelectedLog(log)}
                  className="px-2.5 py-1 rounded-lg text-xs font-sans font-semibold bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 inline-flex items-center gap-1 shrink-0 cursor-pointer"
                >
                  <Eye className="w-3 h-3" />
                  <span>Inspect</span>
                </button>
              </div>
            </div>
          ))
        )}

        {total > limit && (
          <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
            <AdminPagination
              page={page}
              pageSize={limit}
              total={total}
              onPageChange={setPage}
            />
          </div>
        )}
      </div>

      {/* Desktop Table View */}
      <div className="hidden md:block bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-xs">
        {loading && logs.length === 0 ? (
          <AdminSkeletonRows rows={6} />
        ) : logs.length === 0 ? (
          <AdminEmptyState
            icon={<FileClock className="w-5 h-5" />}
            title="No audit records found"
            description="No administrative audit records match your current criteria."
          />
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 font-semibold uppercase tracking-wider text-[10px]">
                  <tr>
                    <th className="p-4">Timestamp</th>
                    <th className="p-4">Action</th>
                    <th className="p-4">Actor</th>
                    <th className="p-4">Target Type</th>
                    <th className="p-4">Target ID</th>
                    <th className="p-4">IP Address</th>
                    <th className="p-4 text-right">Details</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-slate-700 font-mono text-[11px]">
                  {logs.map((log) => (
                    <tr
                      key={log.id}
                      className="hover:bg-slate-50/80 transition-colors"
                    >
                      <td className="p-4 text-slate-500 whitespace-nowrap tabular-nums">
                        {new Date(log.timestamp).toLocaleString()}
                      </td>
                      <td className="p-4 font-sans">
                        <AdminBadge tone="orange">{log.action}</AdminBadge>
                      </td>
                      <td className="p-4 text-slate-900 font-sans font-medium">
                        {log.actorEmail}
                      </td>
                      <td className="p-4">
                        <span className="text-slate-600 uppercase text-[10px] font-semibold">
                          {log.targetType}
                        </span>
                      </td>
                      <td
                        className="p-4 text-slate-500 truncate max-w-[140px]"
                        title={log.targetId}
                      >
                        {log.targetId}
                      </td>
                      <td className="p-4 text-slate-500 tabular-nums">
                        {log.ipAddress || "127.0.0.1"}
                      </td>
                      <td className="p-4 text-right font-sans">
                        <button
                          type="button"
                          onClick={() => setSelectedLog(log)}
                          className="px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 transition-colors inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Eye className="w-3 h-3" />
                          <span>Inspect</span>
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <AdminPagination
              page={page}
              pageSize={limit}
              total={total}
              onPageChange={setPage}
            />
          </>
        )}
      </div>

      {/* Detailed Inspection Modal */}
      <AdminModal
        open={Boolean(selectedLog)}
        onClose={() => setSelectedLog(null)}
        title="Audit Entry Inspection"
        subtitle={selectedLog?.action}
        icon={<Shield className="w-5 h-5 text-orange-600" />}
        maxWidth="max-w-lg"
      >
        {selectedLog && (
          <div className="space-y-4 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-3.5 rounded-xl bg-slate-50 border border-slate-200">
              <div>
                <span className="block text-[10px] uppercase font-semibold text-slate-500">
                  Log ID
                </span>
                <span className="font-mono text-slate-900 break-all">
                  {selectedLog.id}
                </span>
              </div>
              <div>
                <span className="block text-[10px] uppercase font-semibold text-slate-500">
                  Timestamp
                </span>
                <span className="font-mono text-slate-900 tabular-nums">
                  {selectedLog.timestamp}
                </span>
              </div>
              <div>
                <span className="block text-[10px] uppercase font-semibold text-slate-500">
                  Actor
                </span>
                <span className="text-slate-900 font-medium break-all">
                  {selectedLog.actorEmail}
                </span>
              </div>
              <div>
                <span className="block text-[10px] uppercase font-semibold text-slate-500">
                  IP Address
                </span>
                <span className="font-mono text-slate-900">
                  {selectedLog.ipAddress || "127.0.0.1"}
                </span>
              </div>
            </div>

            <div>
              <span className="block text-[10px] uppercase font-semibold text-slate-500 mb-1.5">
                Payload Details
              </span>
              <pre className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 text-slate-800 font-mono text-[11px] overflow-x-auto max-h-64 whitespace-pre-wrap break-words">
                {typeof selectedLog.details === "object"
                  ? JSON.stringify(selectedLog.details, null, 2)
                  : selectedLog.details || "No metadata recorded."}
              </pre>
            </div>

            <div className="pt-2 flex justify-end border-t border-slate-100">
              <button
                type="button"
                onClick={() => setSelectedLog(null)}
                className="w-full sm:w-auto px-4 py-2 rounded-lg text-xs font-semibold bg-slate-900 text-white hover:bg-slate-800 cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        )}
      </AdminModal>
    </AdminLayout>
  );
}
