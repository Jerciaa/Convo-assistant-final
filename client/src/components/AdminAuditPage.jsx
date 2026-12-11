import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { apiRequest } from "../api";

const ROLE_FILTERS = ["ALL", "doctor", "patient", "system"];

function formatTime(value) {
  if (!value) return "—";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function getConsentPill(status = "PENDING") {
  switch (String(status).toUpperCase()) {
    case "GRANTED":
      return "bg-emerald-500/15 text-emerald-300 border-emerald-500/30";
    case "REVOKED":
      return "bg-rose-500/15 text-rose-300 border-rose-500/30";
    default:
      return "bg-amber-500/15 text-amber-300 border-amber-500/30";
  }
}

function getVisitStatusPill(status = "") {
  switch (String(status).toUpperCase()) {
    case "APPROVED":
      return "bg-indigo-500/15 text-indigo-300 border-indigo-500/30";
    case "PENDING_REVIEW":
      return "bg-sky-500/15 text-sky-300 border-sky-500/30";
    case "IN_PROGRESS":
      return "bg-emerald-500/15 text-emerald-300 border-emerald-500/30";
    default:
      return "bg-slate-700/40 text-slate-300 border-slate-600/40";
  }
}

export default function AdminAuditPage({ onOpenVisit }) {
  const [overview, setOverview] = useState(null);
  const [visits, setVisits] = useState([]);
  const [auditLogs, setAuditLogs] = useState([]);
  const [selectedVisitId, setSelectedVisitId] = useState("");
  const [selectedVisitDetail, setSelectedVisitDetail] = useState(null);
  const [liveFeed, setLiveFeed] = useState([]);

  const [inspectorTab, setInspectorTab] = useState("audit"); // "audit" | "soap" | "consent" | "stream"
  const [visitSearch, setVisitSearch] = useState("");
  const [consentFilter, setConsentFilter] = useState("ALL");
  const [roleFilter, setRoleFilter] = useState("ALL");
  const [actionFilter, setActionFilter] = useState("ALL");
  const [logSearch, setLogSearch] = useState("");
  const [expandedLogKey, setExpandedLogKey] = useState(null);

  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState("");
  const [banner, setBanner] = useState(null); // { type: "ok" | "err", text: string }
  const eventSourceRef = useRef(null);

  const loadWorkspaceData = useCallback(async () => {
    try {
      const [adminRes, visitsRes, auditRes] = await Promise.all([
        apiRequest("/admin"),
        apiRequest("/visits"),
        apiRequest("/admin/audit?limit=150"),
      ]);

      setOverview(adminRes || null);

      const visitList = Array.isArray(visitsRes?.visits)
        ? visitsRes.visits
        : Array.isArray(adminRes?.recentVisits)
          ? adminRes.recentVisits
          : [];
      setVisits(visitList);

      const logList = Array.isArray(auditRes?.logs)
        ? auditRes.logs
        : Array.isArray(auditRes)
          ? auditRes
          : [];
      setAuditLogs(logList);

      setSelectedVisitId((prev) => {
        if (prev && visitList.some((v) => String(v._id) === String(prev))) return prev;
        return visitList[0]?._id ? String(visitList[0]._id) : "";
      });
    } catch (err) {
      setBanner({ type: "err", text: err?.message || "Failed to load admin console" });
    } finally {
      setLoading(false);
    }
  }, []);

  const loadSelectedVisit = useCallback(async (visitId) => {
    if (!visitId) {
      setSelectedVisitDetail(null);
      return;
    }
    try {
      const detail = await apiRequest(`/visits/${visitId}`);
      setSelectedVisitDetail(detail || null);
    } catch {
      setSelectedVisitDetail(null);
    }
  }, []);

  useEffect(() => {
    loadWorkspaceData();
  }, [loadWorkspaceData]);

  useEffect(() => {
    if (!selectedVisitId) return undefined;
    loadSelectedVisit(selectedVisitId);
  }, [selectedVisitId, loadSelectedVisit]);

  // Live SSE attachment for selected visit
  useEffect(() => {
    if (eventSourceRef.current) {
      eventSourceRef.current.close();
      eventSourceRef.current = null;
    }
    setLiveFeed([]);

    if (!selectedVisitId) return undefined;

    const es = new EventSource(`/api/visits/${selectedVisitId}/stream`);
    eventSourceRef.current = es;

    const pushFeed = (eventName, payload) => {
      setLiveFeed((prev) => [
        {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          eventName,
          at: new Date().toISOString(),
          payload,
        },
        ...prev.slice(0, 49),
      ]);
    };

    es.addEventListener("connected", (e) => {
      try {
        pushFeed("connected", JSON.parse(e.data));
      } catch {}
    });

    es.addEventListener("subtitle", (e) => {
      try {
        const data = JSON.parse(e.data);
        pushFeed("subtitle", data);
        loadSelectedVisit(selectedVisitId);
      } catch {}
    });

    es.addEventListener("soapGenerated", (e) => {
      try {
        const data = JSON.parse(e.data);
        pushFeed("soapGenerated", data);
        loadSelectedVisit(selectedVisitId);
        loadWorkspaceData();
      } catch {}
    });

    es.addEventListener("dataPurged", (e) => {
      try {
        const data = JSON.parse(e.data);
        pushFeed("dataPurged", data);
        loadSelectedVisit(selectedVisitId);
        loadWorkspaceData();
      } catch {}
    });

    es.addEventListener("sessionEnded", (e) => {
      try {
        const data = JSON.parse(e.data);
        pushFeed("sessionEnded", data);
        loadSelectedVisit(selectedVisitId);
      } catch {}
    });

    return () => {
      es.close();
      eventSourceRef.current = null;
    };
  }, [selectedVisitId, loadSelectedVisit, loadWorkspaceData]);

  const analytics = overview?.analytics || overview || {};
  const activeVisit = selectedVisitDetail?.visit || null;
  const liveSession = selectedVisitDetail?.liveSession || null;

  const filteredVisits = useMemo(() => {
    const q = visitSearch.trim().toLowerCase();
    return visits.filter((v) => {
      if (consentFilter !== "ALL" && String(v.consentStatus) !== consentFilter) {
        return false;
      }
      if (!q) return true;
      const text = [v.patientName, v.visitType, v.status, v.consentStatus, String(v._id)]
        .join(" ")
        .toLowerCase();
      return text.includes(q);
    });
  }, [visits, visitSearch, consentFilter]);

  const visitScopedLogs = useMemo(() => {
    return auditLogs.filter((entry) => {
      const entryVisitId = String(entry.visitId || entry.metadata?.visitIdString || "");
      if (selectedVisitId && entryVisitId && entryVisitId !== String(selectedVisitId)) {
        return false;
      }
      if (roleFilter !== "ALL" && entry.actorRole !== roleFilter) return false;
      if (actionFilter !== "ALL" && entry.action !== actionFilter) return false;
      if (!logSearch.trim()) return true;
      const q = logSearch.trim().toLowerCase();
      return [entry.action, entry.details, entry.actorId, entry.actorRole]
        .join(" ")
        .toLowerCase()
        .includes(q);
    });
  }, [auditLogs, selectedVisitId, roleFilter, actionFilter, logSearch]);

  const availableActions = useMemo(() => {
    const set = new Set(auditLogs.map((l) => l.action).filter(Boolean));
    return ["ALL", ...Array.from(set)];
  }, [auditLogs]);

  const handleRevokeAndPurge = async () => {
    if (!activeVisit?._id) return;
    try {
      setBusyAction("purge");
      setBanner(null);
      await apiRequest(`/visits/${activeVisit._id}/consent`, {
        method: "PATCH",
        body: JSON.stringify({
          doctorConsent: "REVOKED",
          patientConsent: "REVOKED",
          actorRole: "doctor",
          actorId: "admin_console",
        }),
      });
      setBanner({
        type: "ok",
        text: `Consent revoked and live/stored session data purged for ${activeVisit.patientName || "visit"}.`,
      });
      await Promise.all([loadSelectedVisit(activeVisit._id), loadWorkspaceData()]);
    } catch (err) {
      setBanner({ type: "err", text: err?.message || "Failed to purge consent data" });
    } finally {
      setBusyAction("");
    }
  };

  const handleRegenerateSoap = async () => {
    if (!activeVisit?._id) return;
    try {
      setBusyAction("soap");
      setBanner(null);
      await apiRequest(`/visits/${activeVisit._id}/generate-soap`, {
        method: "POST",
        body: JSON.stringify({ actorId: "admin_console" }),
      });
      setBanner({ type: "ok", text: "SOAP draft regenerated and scored." });
      setInspectorTab("soap");
      await Promise.all([loadSelectedVisit(activeVisit._id), loadWorkspaceData()]);
    } catch (err) {
      setBanner({ type: "err", text: err?.message || "SOAP generation failed" });
    } finally {
      setBusyAction("");
    }
  };

  const soap = activeVisit?.soapDraft || {};
  const verifyFlags = Array.isArray(soap.verifyFlags) ? soap.verifyFlags : [];

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col">
      {/* Workspace Header Strip */}
      <header className="border-b border-slate-800 bg-slate-900/90 px-4 lg:px-6 py-3.5 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="h-9 w-9 rounded-xl bg-indigo-600/20 border border-indigo-500/40 flex items-center justify-center text-indigo-300 font-bold text-sm">
            AC
          </div>
          <div>
            <h1 className="text-base lg:text-lg font-semibold tracking-tight text-white">
              Admin & Clinical Audit Workspace
            </h1>
            <p className="text-xs text-slate-400">
              Live consultation inspector, zero-storage consent controls, and audit trail
            </p>
          </div>
        </div>

        {/* Compact Telemetry Strip */}
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <div className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-1.5">
            <span className="text-slate-400">Visits: </span>
            <strong className="text-white">{analytics.totalVisits ?? visits.length}</strong>
          </div>
          <div className="rounded-lg border border-emerald-500/25 bg-emerald-500/10 px-3 py-1.5">
            <span className="text-emerald-300/80">Dual Consent: </span>
            <strong className="text-emerald-200">{analytics.dualConsentCount ?? 0}</strong>
          </div>
          <div className="rounded-lg border border-indigo-500/25 bg-indigo-500/10 px-3 py-1.5">
            <span className="text-indigo-300/80">Approved SOAP: </span>
            <strong className="text-indigo-200">{analytics.approvedSoapCount ?? 0}</strong>
          </div>
          <div className="rounded-lg border border-rose-500/25 bg-rose-500/10 px-3 py-1.5">
            <span className="text-rose-300/80">Purged: </span>
            <strong className="text-rose-200">
              {analytics.revokedConsentCount ?? analytics.zeroStoragePurgedCount ?? 0}
            </strong>
          </div>
          <button
            type="button"
            onClick={() => {
              setLoading(true);
              loadWorkspaceData();
              if (selectedVisitId) loadSelectedVisit(selectedVisitId);
            }}
            className="rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-medium px-3 py-1.5 transition"
          >
            {loading ? "Syncing..." : "Sync All"}
          </button>
        </div>
      </header>

      {banner && (
        <div
          className={`mx-4 lg:mx-6 mt-3 rounded-xl border px-4 py-2.5 text-xs flex items-center justify-between ${
            banner.type === "err"
              ? "border-rose-500/40 bg-rose-500/10 text-rose-200"
              : "border-emerald-500/40 bg-emerald-500/10 text-emerald-200"
          }`}
        >
          <span>{banner.text}</span>
          <button
            type="button"
            onClick={() => setBanner(null)}
            className="ml-4 text-xs opacity-75 hover:opacity-100"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Main Split Workspace */}
      <div className="flex-1 grid grid-cols-1 lg:grid-cols-12 gap-4 p-4 lg:p-6">
        {/* LEFT PANE (4 cols): Consultations Queue */}
        <section className="lg:col-span-4 rounded-2xl border border-slate-800 bg-slate-900/70 flex flex-col overflow-hidden">
          <div className="p-3.5 border-b border-slate-800 space-y-2.5">
            <div className="flex items-center justify-between">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                Consultations ({filteredVisits.length})
              </h2>
              <span className="text-[11px] text-slate-400">
                Active sessions: {overview?.activeSessionsCount ?? 0}
              </span>
            </div>

            <input
              type="text"
              value={visitSearch}
              onChange={(e) => setVisitSearch(e.target.value)}
              placeholder="Search patient, visit type, or ID..."
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-white placeholder:text-slate-500 focus:border-indigo-500 focus:outline-none"
            />

            <div className="flex flex-wrap gap-1.5">
              {["ALL", "GRANTED", "PENDING", "REVOKED"].map((status) => (
                <button
                  key={status}
                  type="button"
                  onClick={() => setConsentFilter(status)}
                  className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition ${
                    consentFilter === status
                      ? "bg-indigo-600 text-white"
                      : "bg-slate-800/80 text-slate-400 hover:text-slate-200"
                  }`}
                >
                  {status === "ALL" ? "All Consent" : status}
                </button>
              ))}
            </div>
          </div>

          <div className="flex-1 overflow-y-auto divide-y divide-slate-800/70 max-h-[680px]">
            {filteredVisits.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-400">
                No consultations match the current filter.
              </div>
            ) : (
              filteredVisits.map((visit) => {
                const isSelected = String(visit._id) === String(selectedVisitId);
                return (
                  <button
                    key={visit._id}
                    type="button"
                    onClick={() => setSelectedVisitId(String(visit._id))}
                    className={`w-full text-left p-3.5 transition flex flex-col gap-1.5 ${
                      isSelected
                        ? "bg-indigo-600/15 border-l-2 border-l-indigo-400"
                        : "hover:bg-slate-800/50"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-semibold text-white truncate">
                        {visit.patientName || "Patient"}
                      </span>
                      <span
                        className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${getVisitStatusPill(
                          visit.status
                        )}`}
                      >
                        {visit.status || "IN_PROGRESS"}
                      </span>
                    </div>

                    <div className="text-xs text-slate-400 truncate">
                      {visit.visitType || "Primary Care Follow-up"} · Lang:{" "}
                      <span className="text-slate-300">{visit.targetLanguage || "en-IN"}</span>
                    </div>

                    <div className="flex items-center justify-between pt-0.5">
                      <span
                        className={`rounded border px-2 py-0.5 text-[10px] font-medium ${getConsentPill(
                          visit.consentStatus
                        )}`}
                      >
                        Consent: {visit.consentStatus || "PENDING"}
                      </span>
                      <span className="text-[11px] text-slate-400">
                        Quality: <strong className="text-slate-200">{visit.qualityScore ?? 0}</strong>
                      </span>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </section>

        {/* RIGHT PANE (8 cols): Interactive Visit & Audit Inspector */}
        <section className="lg:col-span-8 rounded-2xl border border-slate-800 bg-slate-900/70 flex flex-col overflow-hidden">
          {/* Selected Visit Context Bar */}
          <div className="p-4 border-b border-slate-800 flex flex-wrap items-center justify-between gap-3 bg-slate-900">
            <div>
              <div className="flex items-center gap-2.5">
                <h2 className="text-base font-semibold text-white">
                  {activeVisit ? activeVisit.patientName || "Patient" : "Select a Consultation"}
                </h2>
                {activeVisit && (
                  <span
                    className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${getConsentPill(
                      activeVisit.consentStatus
                    )}`}
                  >
                    {activeVisit.consentStatus}
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-400 mt-0.5">
                {activeVisit
                  ? `Visit ID: ${activeVisit._id} · Call ID: ${activeVisit.callId || "—"} · ${
                      liveSession ? "Live Session Active" : "Session Inactive / Persisted"
                    }`
                  : "Choose a consultation on the left to inspect logs, SOAP notes, and live events."}
              </p>
            </div>

            {activeVisit && (
              <div className="flex flex-wrap items-center gap-2">
                {typeof onOpenVisit === "function" && (
                  <button
                    type="button"
                    onClick={() => onOpenVisit(activeVisit._id)}
                    className="rounded-lg border border-slate-700 bg-slate-800 hover:bg-slate-700 px-3 py-1.5 text-xs font-medium text-white transition"
                  >
                    Open in Doctor Workspace
                  </button>
                )}
                <button
                  type="button"
                  disabled={busyAction === "soap"}
                  onClick={handleRegenerateSoap}
                  className="rounded-lg border border-indigo-500/40 bg-indigo-600/20 hover:bg-indigo-600/30 px-3 py-1.5 text-xs font-medium text-indigo-200 transition disabled:opacity-50"
                >
                  {busyAction === "soap" ? "Generating..." : "Regenerate SOAP"}
                </button>
                <button
                  type="button"
                  disabled={busyAction === "purge"}
                  onClick={handleRevokeAndPurge}
                  className="rounded-lg border border-rose-500/40 bg-rose-600/20 hover:bg-rose-600/30 px-3 py-1.5 text-xs font-medium text-rose-200 transition disabled:opacity-50"
                >
                  {busyAction === "purge" ? "Purging..." : "Revoke & Purge"}
                </button>
              </div>
            )}
          </div>

          {/* Inspector Sub-Tabs */}
          <div className="px-4 pt-3 border-b border-slate-800 flex flex-wrap gap-2 bg-slate-950/40">
            {[
              { id: "audit", label: `Audit Trail (${visitScopedLogs.length})` },
              { id: "soap", label: "SOAP & Transcript" },
              { id: "consent", label: "Consent & Zero-Storage" },
              { id: "stream", label: `Live SSE Feed (${liveFeed.length})` },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setInspectorTab(tab.id)}
                className={`px-3.5 py-2 text-xs font-medium border-b-2 transition ${
                  inspectorTab === tab.id
                    ? "border-indigo-400 text-white"
                    : "border-transparent text-slate-400 hover:text-slate-200"
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {/* Inspector Body */}
          <div className="p-4 flex-1 overflow-y-auto max-h-[600px] space-y-4">
            {/* TAB 1: AUDIT TRAIL */}
            {inspectorTab === "audit" && (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    value={logSearch}
                    onChange={(e) => setLogSearch(e.target.value)}
                    placeholder="Filter audit actions, actors, or details..."
                    className="flex-1 min-w-[190px] rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-white placeholder:text-slate-500 focus:border-indigo-500 focus:outline-none"
                  />
                  <select
                    value={actionFilter}
                    onChange={(e) => setActionFilter(e.target.value)}
                    className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-slate-200"
                  >
                    {availableActions.map((a) => (
                      <option key={a} value={a}>
                        {a === "ALL" ? "All Actions" : a}
                      </option>
                    ))}
                  </select>
                  <div className="flex gap-1">
                    {ROLE_FILTERS.map((r) => (
                      <button
                        key={r}
                        type="button"
                        onClick={() => setRoleFilter(r)}
                        className={`rounded-lg px-2.5 py-1.5 text-xs font-medium ${
                          roleFilter === r
                            ? "bg-indigo-600 text-white"
                            : "bg-slate-800 text-slate-400 hover:text-slate-200"
                        }`}
                      >
                        {r}
                      </button>
                    ))}
                  </div>
                </div>

                {visitScopedLogs.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-slate-800 p-8 text-center text-xs text-slate-400">
                    No audit events recorded for this filter.
                  </div>
                ) : (
                  <div className="space-y-2">
                    {visitScopedLogs.map((log, i) => {
                      const key = String(log._id || `${log.action}-${i}`);
                      const open = expandedLogKey === key;
                      return (
                        <div
                          key={key}
                          className="rounded-xl border border-slate-800 bg-slate-950/80 overflow-hidden"
                        >
                          <button
                            type="button"
                            onClick={() => setExpandedLogKey(open ? null : key)}
                            className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-left hover:bg-slate-900/70"
                          >
                            <div className="min-w-0 flex flex-wrap items-center gap-2">
                              <span className="rounded bg-indigo-500/15 border border-indigo-500/30 px-2 py-0.5 text-[11px] font-medium text-indigo-200">
                                {log.action}
                              </span>
                              <span className="text-xs text-slate-200 truncate">
                                {log.details || "—"}
                              </span>
                            </div>
                            <div className="flex items-center gap-2.5 text-[11px] text-slate-400 shrink-0">
                              <span className="uppercase rounded bg-slate-800 px-1.5 py-0.5 text-[10px]">
                                {log.actorRole || "system"}
                              </span>
                              <span>{formatTime(log.createdAt || log.timestamp)}</span>
                              <span>{open ? "▲" : "▼"}</span>
                            </div>
                          </button>
                          {open && (
                            <div className="border-t border-slate-800/80 bg-slate-900/50 px-3.5 py-2.5 text-xs space-y-1.5">
                              <div className="text-[11px] text-slate-400">
                                Actor: <strong className="text-slate-200">{log.actorId || "—"}</strong>{" "}
                                · Visit:{" "}
                                <strong className="text-slate-200">
                                  {String(log.visitId || log.metadata?.visitIdString || "—")}
                                </strong>
                              </div>
                              {log.metadata && (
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

            {/* TAB 2: SOAP & TRANSCRIPT */}
            {inspectorTab === "soap" && activeVisit && (
              <div className="space-y-4 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-950/70 p-3">
                  <div className="flex flex-wrap items-center gap-3">
                    <span>
                      Quality Score:{" "}
                      <strong className="text-emerald-300">{activeVisit.qualityScore ?? 0}/100</strong>
                    </span>
                    <span>
                      AI Fallback:{" "}
                      <strong className="text-amber-300">
                        {activeVisit.aiFallbackUsed ? "Yes" : "No"}
                      </strong>
                    </span>
                    <span>
                      Status: <strong className="text-white">{activeVisit.status}</strong>
                    </span>
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {[
                    ["Subjective (S)", soap.subjective],
                    ["Objective (O)", soap.objective],
                    ["Assessment (A)", soap.assessment],
                    ["Plan (P)", soap.plan],
                  ].map(([title, body]) => (
                    <div
                      key={title}
                      className="rounded-xl border border-slate-800 bg-slate-950/70 p-3 space-y-1"
                    >
                      <div className="font-semibold text-indigo-300">{title}</div>
                      <p className="text-slate-300 whitespace-pre-wrap leading-relaxed">
                        {body || "No content recorded."}
                      </p>
                    </div>
                  ))}
                </div>

                {verifyFlags.length > 0 && (
                  <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 space-y-1.5">
                    <div className="font-semibold text-amber-200">
                      Clinician Verification Flags ({verifyFlags.length})
                    </div>
                    <ul className="list-disc list-inside text-amber-100/90 space-y-0.5">
                      {verifyFlags.map((flag, i) => (
                        <li key={i}>{typeof flag === "string" ? flag : JSON.stringify(flag)}</li>
                      ))}
                    </ul>
                  </div>
                )}

                <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3 space-y-1">
                  <div className="font-semibold text-slate-200">Dialogue Transcript</div>
                  <pre className="text-[11px] text-slate-300 whitespace-pre-wrap max-h-48 overflow-y-auto">
                    {activeVisit.transcript ||
                      activeVisit.dialogueSummary ||
                      "Transcript empty or purged."}
                  </pre>
                </div>
              </div>
            )}

            {/* TAB 3: CONSENT & ZERO-STORAGE */}
            {inspectorTab === "consent" && activeVisit && (
              <div className="space-y-4 text-xs">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3.5">
                    <div className="text-slate-400">Doctor Consent</div>
                    <div className="mt-1 text-sm font-semibold text-white">
                      {activeVisit.doctorConsent || "GRANTED"}
                    </div>
                  </div>
                  <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3.5">
                    <div className="text-slate-400">Patient Consent</div>
                    <div className="mt-1 text-sm font-semibold text-white">
                      {activeVisit.patientConsent || "PENDING"}
                    </div>
                  </div>
                  <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3.5">
                    <div className="text-slate-400">Effective State</div>
                    <div className="mt-1 text-sm font-semibold text-indigo-300">
                      {activeVisit.consentStatus || "PENDING"}
                    </div>
                  </div>
                </div>

                <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-4 space-y-2">
                  <div className="font-semibold text-white">Zero-Storage Purge Guarantee</div>
                  <p className="text-slate-400 leading-relaxed">
                    Triggering <strong className="text-rose-300">Revoke & Purge</strong> sets
                    consent to <code className="text-slate-200">REVOKED</code>, calls{" "}
                    <code className="text-slate-200">callSessionManager.purgeSessionData</code>,
                    clears stored transcripts, subtitles, dialogues, and SOAP drafts on the visit,
                    and emits a <code className="text-slate-200">dataPurged</code> event to
                    connected clients.
                  </p>
                  <button
                    type="button"
                    disabled={busyAction === "purge"}
                    onClick={handleRevokeAndPurge}
                    className="mt-2 rounded-lg bg-rose-600 hover:bg-rose-500 text-white font-medium px-3.5 py-2 text-xs transition disabled:opacity-50"
                  >
                    {busyAction === "purge"
                      ? "Purging Session Data..."
                      : "Execute Zero-Storage Purge Now"}
                  </button>
                </div>
              </div>
            )}

            {/* TAB 4: LIVE SSE FEED */}
            {inspectorTab === "stream" && (
              <div className="space-y-2 text-xs">
                {liveFeed.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-slate-800 p-8 text-center text-slate-400">
                    Connected to visit SSE stream. Real-time subtitle, SOAP, and purge events will
                    appear here as they occur.
                  </div>
                ) : (
                  liveFeed.map((item) => (
                    <div
                      key={item.id}
                      className="rounded-xl border border-slate-800 bg-slate-950/80 p-3 space-y-1"
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-emerald-300">{item.eventName}</span>
                        <span className="text-[11px] text-slate-400">{formatTime(item.at)}</span>
                      </div>
                      <pre className="text-[11px] text-slate-300 overflow-x-auto">
                        {JSON.stringify(item.payload, null, 2)}
                      </pre>
                    </div>
                  ))
                )}
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}