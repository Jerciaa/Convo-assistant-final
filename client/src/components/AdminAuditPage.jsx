import React, { useCallback, useEffect, useMemo, useState } from "react";
import { apiRequest } from "../api";

const ROLE_FILTERS = ["ALL", "doctor", "patient", "system"];

function formatTimestamp(value) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function getBadgeTone(action = "", consentStatus = "") {
  const upper = String(action).toUpperCase();
  if (upper.includes("REVOKED") || upper.includes("PURGED") || consentStatus === "REVOKED") {
    return "bg-rose-500/15 text-rose-300 border-rose-500/30";
  }
  if (upper.includes("APPROVED") || upper.includes("GRANTED")) {
    return "bg-emerald-500/15 text-emerald-300 border-emerald-500/30";
  }
  if (upper.includes("SOAP") || upper.includes("AUDIO")) {
    return "bg-sky-500/15 text-sky-300 border-sky-500/30";
  }
  return "bg-slate-500/15 text-slate-300 border-slate-500/30";
}

export default function AdminAuditPage({ onOpenVisit }) {
  const [activeTab, setActiveTab] = useState("overview"); // "overview" | "audit" | "privacy"
  const [overview, setOverview] = useState(null);
  const [auditLogs, setAuditLogs] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [autoRefresh, setAutoRefresh] = useState(false);

  // Interactive filter states
  const [searchQuery, setSearchQuery] = useState("");
  const [roleFilter, setRoleFilter] = useState("ALL");
  const [actionFilter, setActionFilter] = useState("ALL");
  const [visitIdFilter, setVisitIdFilter] = useState("");
  const [expandedRowId, setExpandedRowId] = useState(null);

  const loadAdminData = useCallback(async () => {
    try {
      setError("");
      const params = new URLSearchParams();
      if (roleFilter !== "ALL") params.set("actorRole", roleFilter);
      if (actionFilter !== "ALL") params.set("action", actionFilter);
      if (visitIdFilter.trim()) params.set("visitId", visitIdFilter.trim());
      if (searchQuery.trim()) params.set("q", searchQuery.trim());

      const queryString = params.toString();
      const [summaryRes, auditRes] = await Promise.all([
        apiRequest("/admin"),
        apiRequest(`/admin/audit${queryString ? `?${queryString}` : ""}`),
      ]);

      setOverview(summaryRes || null);
      setAuditLogs(Array.isArray(auditRes?.logs) ? auditRes.logs : Array.isArray(auditRes) ? auditRes : []);
    } catch (err) {
      setError(err?.message || "Failed to load admin telemetry");
    } finally {
      setLoading(false);
    }
  }, [roleFilter, actionFilter, visitIdFilter, searchQuery]);

  useEffect(() => {
    loadAdminData();
  }, [loadAdminData]);

  useEffect(() => {
    if (!autoRefresh) return undefined;
    const timer = setInterval(() => {
      loadAdminData();
    }, 10000);
    return () => clearInterval(timer);
  }, [autoRefresh, loadAdminData]);

  const analytics = overview?.analytics || overview || {};
  const recentVisits = Array.isArray(overview?.recentVisits) ? overview.recentVisits : [];

  const availableActions = useMemo(() => {
    const set = new Set(auditLogs.map((item) => item.action).filter(Boolean));
    return ["ALL", ...Array.from(set)];
  }, [auditLogs]);

  const filteredLogs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return auditLogs.filter((entry) => {
      if (roleFilter !== "ALL" && entry.actorRole !== roleFilter) return false;
      if (actionFilter !== "ALL" && entry.action !== actionFilter) return false;
      if (visitIdFilter.trim()) {
        const targetVisit = String(entry.visitId || entry.metadata?.visitIdString || "").toLowerCase();
        if (!targetVisit.includes(visitIdFilter.trim().toLowerCase())) return false;
      }
      if (!q) return true;
      const haystack = [
        entry.action,
        entry.details,
        entry.patientName,
        entry.actorId,
        entry.actorRole,
        String(entry.visitId || ""),
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [auditLogs, roleFilter, actionFilter, visitIdFilter, searchQuery]);

  const handleKpiClick = (preset) => {
    setExpandedRowId(null);
    if (preset === "all") {
      setActionFilter("ALL");
      setActiveTab("audit");
    } else if (preset === "consent") {
      setActionFilter("CONSENT_UPDATED");
      setActiveTab("audit");
    } else if (preset === "approved") {
      setActionFilter("SOAP_APPROVED");
      setActiveTab("audit");
    } else if (preset === "revoked") {
      setActionFilter("CONSENT_REVOKED_PURGED");
      setActiveTab("audit");
    }
  };

  const resetFilters = () => {
    setSearchQuery("");
    setRoleFilter("ALL");
    setActionFilter("ALL");
    setVisitIdFilter("");
  };

  const hasActiveFilters =
    Boolean(searchQuery.trim()) ||
    roleFilter !== "ALL" ||
    actionFilter !== "ALL" ||
    Boolean(visitIdFilter.trim());

  const kpiCards = [
    {
      key: "all",
      label: "Total Visits",
      value: analytics.totalVisits ?? recentVisits.length ?? 0,
      hint: "View all visit events",
      accent: "border-slate-700 hover:border-slate-500",
    },
    {
      key: "consent",
      label: "Dual Consent",
      value: analytics.dualConsentCount ?? 0,
      hint: "Filter consent grants",
      accent: "border-emerald-500/30 hover:border-emerald-400",
    },
    {
      key: "approved",
      label: "Approved SOAP",
      value: analytics.approvedSoapCount ?? 0,
      hint: "Filter signed notes",
      accent: "border-sky-500/30 hover:border-sky-400",
    },
    {
      key: "revoked",
      label: "Purged / Revoked",
      value: analytics.revokedConsentCount ?? analytics.zeroStoragePurgedCount ?? 0,
      hint: "Inspect data purges",
      accent: "border-rose-500/30 hover:border-rose-400",
    },
  ];

  return (
    <div className="space-y-5 p-4 md:p-6 text-slate-100">
      {/* Top Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Admin & Audit Console</h1>
          <p className="text-xs text-slate-400">
            Interactive telemetry, consent revocation purges, and clinical event logs
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setAutoRefresh((prev) => !prev)}
            className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition ${
              autoRefresh
                ? "border-emerald-500/50 bg-emerald-500/15 text-emerald-300"
                : "border-slate-700 bg-slate-900 text-slate-300 hover:bg-slate-800"
            }`}
          >
            {autoRefresh ? "Live Sync: ON (10s)" : "Live Sync: OFF"}
          </button>

          <button
            type="button"
            onClick={() => {
              setLoading(true);
              loadAdminData();
            }}
            className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 transition"
          >
            {loading ? "Refreshing..." : "Refresh"}
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-sm text-rose-200 flex items-center justify-between">
          <span>{error}</span>
          <button
            type="button"
            onClick={loadAdminData}
            className="ml-4 rounded bg-rose-500/20 px-2.5 py-1 text-xs hover:bg-rose-500/30"
          >
            Retry
          </button>
        </div>
      )}

      {/* Clickable KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {kpiCards.map((card) => (
          <button
            key={card.key}
            type="button"
            onClick={() => handleKpiClick(card.key)}
            className={`text-left rounded-xl border bg-slate-900/80 p-4 transition ${card.accent}`}
          >
            <div className="text-xs text-slate-400">{card.label}</div>
            <div className="mt-1 text-2xl font-bold text-white">{card.value}</div>
            <div className="mt-1.5 text-[11px] text-indigo-300">{card.hint} →</div>
          </button>
        ))}
      </div>

      {/* Mode Switcher Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-xl border border-slate-800 bg-slate-900 p-1">
          {[
            { id: "overview", label: "Overview" },
            { id: "audit", label: `Audit Trail (${filteredLogs.length})` },
            { id: "privacy", label: "Consent & Zero-Storage" },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`rounded-lg px-3.5 py-1.5 text-xs font-medium transition ${
                activeTab === tab.id
                  ? "bg-slate-800 text-white shadow-sm"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-3 text-xs text-slate-400">
          <span>
            Active Sessions:{" "}
            <strong className="text-slate-200">{overview?.activeSessionsCount ?? 0}</strong>
          </span>
          <span>
            Avg SOAP Score:{" "}
            <strong className="text-slate-200">
              {analytics.avgQualityScore != null ? `${analytics.avgQualityScore}/100` : "—"}
            </strong>
          </span>
          <span>
            Fallbacks:{" "}
            <strong className="text-slate-200">{analytics.fallbackCount ?? 0}</strong>
          </span>
        </div>
      </div>

      {/* TAB 1: OVERVIEW */}
      {activeTab === "overview" && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          {/* Interactive Recent Visits Feed */}
          <div className="lg:col-span-2 rounded-xl border border-slate-800 bg-slate-900/70 p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-white">Recent Consultations</h2>
              <button
                type="button"
                onClick={() => setActiveTab("audit")}
                className="text-xs text-indigo-400 hover:text-indigo-300"
              >
                Open full audit log →
              </button>
            </div>

            {recentVisits.length === 0 ? (
              <p className="text-xs text-slate-400 py-6 text-center">
                No recent visits recorded yet.
              </p>
            ) : (
              <div className="divide-y divide-slate-800/80">
                {recentVisits.slice(0, 8).map((visit) => (
                  <div
                    key={visit._id}
                    className="py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs"
                  >
                    <div className="space-y-0.5">
                      <div className="font-medium text-slate-100">
                        {visit.patientName || "Patient"}{" "}
                        <span className="text-slate-500 font-normal">
                          · {visit.visitType || "Visit"}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-400">
                        Status: <span className="text-slate-200">{visit.status || "—"}</span> ·
                        Consent:{" "}
                        <span
                          className={
                            visit.consentStatus === "REVOKED"
                              ? "text-rose-300"
                              : visit.consentStatus === "GRANTED"
                                ? "text-emerald-300"
                                : "text-amber-300"
                          }
                        >
                          {visit.consentStatus || "PENDING"}
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setVisitIdFilter(String(visit._id));
                          setActiveTab("audit");
                        }}
                        className="rounded-lg border border-slate-700 px-2.5 py-1 text-[11px] text-slate-300 hover:bg-slate-800"
                      >
                        Audit Events
                      </button>
                      {typeof onOpenVisit === "function" && (
                        <button
                          type="button"
                          onClick={() => onOpenVisit(visit._id)}
                          className="rounded-lg bg-indigo-600/20 border border-indigo-500/40 px-2.5 py-1 text-[11px] text-indigo-200 hover:bg-indigo-600/30"
                        >
                          Open Visit
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Quick Privacy & System Status Card */}
          <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4 space-y-3">
            <h2 className="text-sm font-semibold text-white">Governance Snapshot</h2>
            <div className="space-y-2 text-xs">
              <div className="flex items-center justify-between rounded-lg bg-slate-950/70 px-3 py-2">
                <span className="text-slate-400">Dual Consent Required</span>
                <span className="font-medium text-emerald-300">Enforced</span>
              </div>
              <div className="flex items-center justify-between rounded-lg bg-slate-950/70 px-3 py-2">
                <span className="text-slate-400">Revocation Behavior</span>
                <span className="font-medium text-rose-300">Immediate Purge</span>
              </div>
              <div className="flex items-center justify-between rounded-lg bg-slate-950/70 px-3 py-2">
                <span className="text-slate-400">SOAP Quality Avg</span>
                <span className="font-medium text-slate-200">
                  {analytics.avgQualityScore != null ? `${analytics.avgQualityScore} pts` : "N/A"}
                </span>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setActiveTab("privacy")}
              className="w-full rounded-lg border border-slate-700 py-2 text-xs font-medium text-slate-200 hover:bg-slate-800 transition"
            >
              Inspect Consent & Zero-Storage Rules
            </button>
          </div>
        </div>
      )}

      {/* TAB 2: INTERACTIVE AUDIT TRAIL */}
      {activeTab === "audit" && (
        <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4 space-y-4">
          {/* Search + Filters */}
          <div className="flex flex-wrap items-center gap-2.5">
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search patient, action, actor, or details..."
              className="flex-1 min-w-[200px] rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-white placeholder:text-slate-500 focus:border-indigo-500 focus:outline-none"
            />

            <input
              type="text"
              value={visitIdFilter}
              onChange={(e) => setVisitIdFilter(e.target.value)}
              placeholder="Filter by Visit ID"
              className="w-44 rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-white placeholder:text-slate-500 focus:border-indigo-500 focus:outline-none"
            />

            <select
              value={actionFilter}
              onChange={(e) => setActionFilter(e.target.value)}
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-slate-200 focus:border-indigo-500 focus:outline-none"
            >
              {availableActions.map((act) => (
                <option key={act} value={act}>
                  {act === "ALL" ? "All Actions" : act}
                </option>
              ))}
            </select>

            {hasActiveFilters && (
              <button
                type="button"
                onClick={resetFilters}
                className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-700"
              >
                Reset
              </button>
            )}
          </div>

          {/* Role Filter Pills */}
          <div className="flex flex-wrap items-center gap-1.5">
            {ROLE_FILTERS.map((role) => (
              <button
                key={role}
                type="button"
                onClick={() => setRoleFilter(role)}
                className={`rounded-full px-3 py-1 text-[11px] font-medium transition ${
                  roleFilter === role
                    ? "bg-indigo-600 text-white"
                    : "bg-slate-800/80 text-slate-400 hover:text-slate-200"
                }`}
              >
                {role === "ALL" ? "All Roles" : role}
              </button>
            ))}
          </div>

          {/* Expandable Audit Rows */}
          {filteredLogs.length === 0 ? (
            <div className="rounded-lg border border-dashed border-slate-800 py-8 text-center text-xs text-slate-400">
              No matching audit entries found.
            </div>
          ) : (
            <div className="space-y-2">
              {filteredLogs.map((log, idx) => {
                const rowKey = String(log._id || `${log.action}-${idx}`);
                const isExpanded = expandedRowId === rowKey;
                const linkedVisitId = String(log.visitId || log.metadata?.visitIdString || "");

                return (
                  <div
                    key={rowKey}
                    className="rounded-xl border border-slate-800 bg-slate-950/75 overflow-hidden"
                  >
                    <button
                      type="button"
                      onClick={() => setExpandedRowId(isExpanded ? null : rowKey)}
                      className="w-full px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-left hover:bg-slate-900/70 transition"
                    >
                      <div className="flex flex-wrap items-center gap-2 min-w-0">
                        <span
                          className={`rounded-md border px-2 py-0.5 text-[11px] font-medium ${getBadgeTone(
                            log.action
                          )}`}
                        >
                          {log.action || "EVENT"}
                        </span>
                        <span className="text-xs font-medium text-slate-200 truncate">
                          {log.patientName || "System / Visit"}
                        </span>
                        <span className="text-[11px] text-slate-400 truncate">
                          {log.details}
                        </span>
                      </div>

                      <div className="flex items-center gap-3 text-[11px] text-slate-400 shrink-0">
                        <span className="uppercase rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300">
                          {log.actorRole || "system"}
                        </span>
                        <span>{formatTimestamp(log.createdAt || log.timestamp)}</span>
                        <span className="text-slate-300">{isExpanded ? "▲" : "▼"}</span>
                      </div>
                    </button>

                    {isExpanded && (
                      <div className="border-t border-slate-800/80 bg-slate-900/60 px-4 py-3 text-xs space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
                          <div>
                            Actor ID: <span className="text-slate-200">{log.actorId || "—"}</span> ·
                            Visit ID: <span className="text-slate-200">{linkedVisitId || "—"}</span>
                          </div>
                          {linkedVisitId && (
                            <button
                              type="button"
                              onClick={() => setVisitIdFilter(linkedVisitId)}
                              className="text-indigo-400 hover:text-indigo-300"
                            >
                              Filter this visit
                            </button>
                          )}
                        </div>

                        {log.metadata && Object.keys(log.metadata).length > 0 && (
                          <pre className="rounded-lg bg-slate-950 p-2.5 text-[11px] text-slate-300 overflow-x-auto">
                            {JSON.stringify(log.metadata, null, 2)}
                          </pre>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* TAB 3: CONSENT & ZERO-STORAGE */}
      {activeTab === "privacy" && (
        <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4 space-y-4 text-xs">
          <div>
            <h2 className="text-sm font-semibold text-white">
              Consent & Zero-Storage Purge Lifecycle
            </h2>
            <p className="text-slate-400 mt-0.5">
              Audio chunks and SOAP generation require dual doctor and patient consent. Revoking
              consent immediately purges active session memory and clears stored transcript/SOAP
              fields while keeping an immutable audit entry.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3.5 space-y-1">
              <div className="font-semibold text-emerald-300">1. Dual Consent Gate</div>
              <p className="text-slate-400">
                Both doctor and patient consent must be GRANTED before audio chunks enter{" "}
                <code>CallSession</code> or generate SOAP notes.
              </p>
            </div>
            <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3.5 space-y-1">
              <div className="font-semibold text-rose-300">2. Immediate Purge</div>
              <p className="text-slate-400">
                Revoking consent triggers <code>purgeSessionData</code>, wipes transcripts,
                subtitles, dialogues, and SOAP drafts, and broadcasts <code>dataPurged</code>.
              </p>
            </div>
            <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3.5 space-y-1">
              <div className="font-semibold text-sky-300">3. Audit Accountability</div>
              <p className="text-slate-400">
                Every consent grant, revocation purge, audio chunk, and SOAP sign-off writes a
                structured record to <code>AuditLog</code>.
              </p>
            </div>
          </div>

          <div className="flex items-center justify-between pt-1">
            <span className="text-slate-400">
              Recorded revocation/purge events:{" "}
              <strong className="text-rose-300">
                {analytics.revokedConsentCount ?? analytics.zeroStoragePurgedCount ?? 0}
              </strong>
            </span>
            <button
              type="button"
              onClick={() => handleKpiClick("revoked")}
              className="rounded-lg bg-rose-500/20 border border-rose-500/40 px-3 py-1.5 text-xs font-medium text-rose-200 hover:bg-rose-500/30"
            >
              Inspect Purge Events in Audit Trail →
            </button>
          </div>
        </div>
      )}
    </div>
  );
}