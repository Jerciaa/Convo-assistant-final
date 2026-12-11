import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { apiRequest } from "../api";

const ROLE_FILTERS = ["ALL", "doctor", "patient", "system"];

function formatClock(value) {
  if (!value) return "—";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  return d.toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function getActionBadgeClass(action = "") {
  const upper = String(action).toUpperCase();
  if (upper.includes("REVOKED") || upper.includes("PURGED")) {
    return "bg-rose-100 text-rose-700";
  }
  if (upper.includes("APPROVED") || upper.includes("GRANTED")) {
    return "bg-emerald-100 text-emerald-700";
  }
  if (upper.includes("FALLBACK")) {
    return "bg-purple-100 text-purple-700";
  }
  return "bg-indigo-100 text-indigo-700";
}

export default function AdminAuditPage({ onSwitchToDoctor, onOpenVisit }) {
  const [overview, setOverview] = useState(null);
  const [visits, setVisits] = useState([]);
  const [auditLogs, setAuditLogs] = useState([]);

  const [selectedVisitId, setSelectedVisitId] = useState("");
  const [selectedVisitBundle, setSelectedVisitBundle] = useState(null);

  const [rightTab, setRightTab] = useState("audit"); // "audit" | "soap" | "consent" | "stream"
  const [roleFilter, setRoleFilter] = useState("ALL");
  const [actionFilter, setActionFilter] = useState("ALL");
  const [searchQuery, setSearchQuery] = useState("");
  const [expandedLogId, setExpandedLogId] = useState(null);

  const [liveEvents, setLiveEvents] = useState([]);
  const [loading, setLoading] = useState(false);
  const [busyAction, setBusyAction] = useState("");
  const [banner, setBanner] = useState(null);

  const esRef = useRef(null);

  const loadWorkspace = useCallback(async () => {
    setLoading(true);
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
      setBanner({ type: "err", text: err?.message || "Failed to load admin telemetry" });
    } finally {
      setLoading(false);
    }
  }, []);

  const loadVisitDetail = useCallback(async (visitId) => {
    if (!visitId) {
      setSelectedVisitBundle(null);
      return;
    }
    try {
      const data = await apiRequest(`/visits/${visitId}`);
      setSelectedVisitBundle(data || null);
    } catch {
      setSelectedVisitBundle(null);
    }
  }, []);

  useEffect(() => {
    loadWorkspace();
  }, [loadWorkspace]);

  useEffect(() => {
    if (selectedVisitId) loadVisitDetail(selectedVisitId);
  }, [selectedVisitId, loadVisitDetail]);

  useEffect(() => {
    if (esRef.current) {
      esRef.current.close();
      esRef.current = null;
    }
    setLiveEvents([]);
    if (!selectedVisitId) return undefined;

    const es = new EventSource(`/api/visits/${selectedVisitId}/stream`);
    esRef.current = es;

    const handleEvent = (type) => (ev) => {
      let payload = ev.data;
      try {
        payload = JSON.parse(ev.data);
      } catch {}
      setLiveEvents((prev) => [
        { id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, type, at: new Date().toISOString(), payload },
        ...prev.slice(0, 49),
      ]);
      if (["subtitle", "soapGenerated", "dataPurged", "sessionEnded"].includes(type)) {
        loadVisitDetail(selectedVisitId);
        loadWorkspace();
      }
    };

    ["connected", "subtitle", "soapGenerated", "dataPurged", "sessionEnded"].forEach((name) => {
      es.addEventListener(name, handleEvent(name));
    });

    return () => {
      es.close();
      esRef.current = null;
    };
  }, [selectedVisitId, loadVisitDetail, loadWorkspace]);

  const analytics = overview?.analytics || overview || {};
  const activeVisit = selectedVisitBundle?.visit || null;

  const actionOptions = useMemo(() => {
    const set = new Set(auditLogs.map((l) => l.action).filter(Boolean));
    return ["ALL", ...Array.from(set)];
  }, [auditLogs]);

  const filteredLogs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return auditLogs.filter((entry) => {
      const entryVid = String(entry.visitId || entry.metadata?.visitIdString || "");
      if (selectedVisitId && entryVid && entryVid !== String(selectedVisitId)) {
        return false;
      }
      if (roleFilter !== "ALL" && entry.actorRole !== roleFilter) return false;
      if (actionFilter !== "ALL" && entry.action !== actionFilter) return false;
      if (!q) return true;
      return [entry.action, entry.details, entry.patientName, entry.actorId, entry.actorRole]
        .join(" ")
        .toLowerCase()
        .includes(q);
    });
  }, [auditLogs, selectedVisitId, roleFilter, actionFilter, searchQuery]);

  const handleRevokeAndPurge = async () => {
    if (!activeVisit?._id) return;
    setBusyAction("purge");
    try {
      await apiRequest(`/visits/${activeVisit._id}/consent`, {
        method: "PATCH",
        body: JSON.stringify({
          doctorConsent: "REVOKED",
          patientConsent: "REVOKED",
          actorRole: "doctor",
          actorId: "admin_audit_ui",
        }),
      });
      setBanner({
        type: "ok",
        text: `Consent revoked and zero-storage session/visit data purged for ${activeVisit.patientName || "Patient"}.`,
      });
      await Promise.all([loadVisitDetail(activeVisit._id), loadWorkspace()]);
    } catch (err) {
      setBanner({ type: "err", text: err?.message || "Failed to purge consent data" });
    } finally {
      setBusyAction("");
    }
  };

  const handleGenerateSoap = async () => {
    if (!activeVisit?._id) return;
    setBusyAction("soap");
    try {
      await apiRequest(`/visits/${activeVisit._id}/generate-soap`, {
        method: "POST",
        body: JSON.stringify({ actorId: "admin_audit_ui" }),
      });
      setBanner({ type: "ok", text: "SOAP draft generated and scored." });
      setRightTab("soap");
      await Promise.all([loadVisitDetail(activeVisit._id), loadWorkspace()]);
    } catch (err) {
      setBanner({ type: "err", text: err?.message || "Failed to generate SOAP" });
    } finally {
      setBusyAction("");
    }
  };

  return (
    <div className="min-h-screen bg-[#F8F7FC] text-slate-900">
      {/* Top Bar (Aligned to Doctor Portal Header) */}
      <header className="bg-white border-b border-slate-200/80 px-4 md:px-6 py-2.5 flex items-center justify-between gap-4">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="h-8 w-8 rounded-lg bg-violet-50 border border-violet-200/80 flex items-center justify-center text-violet-700 font-bold text-sm shrink-0">
            ✦
          </div>
          <div className="truncate">
            <div className="text-sm font-bold text-slate-900 leading-tight truncate">
              Convo Assistant · Audit &amp; Metrics
            </div>
            <div className="text-xs text-slate-500 leading-tight truncate">
              Clinical Governance · Zero-Storage Telemetry
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => {
              if (typeof onSwitchToDoctor === "function") onSwitchToDoctor();
            }}
            className="rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-medium px-3.5 py-2 transition flex items-center gap-1.5"
          >
            <span>Consultation &amp; SOAP</span>
          </button>

          <button
            type="button"
            onClick={() => {
              loadWorkspace();
              if (selectedVisitId) loadVisitDetail(selectedVisitId);
            }}
            className="rounded-lg bg-[#6D28D9] hover:bg-[#5B21B6] text-white text-xs font-semibold px-3.5 py-2 transition flex items-center gap-1.5 shadow-xs"
          >
            <span>{loading ? "Syncing..." : "Audit & Metrics"}</span>
          </button>
        </div>
      </header>

      {banner && (
        <div className="max-w-[1380px] mx-auto px-4 md:px-6 pt-4">
          <div
            className={`rounded-xl border px-4 py-2.5 text-xs font-medium flex items-center justify-between ${
              banner.type === "err"
                ? "border-rose-200 bg-rose-50 text-rose-700"
                : "border-violet-200 bg-violet-50 text-violet-800"
            }`}
          >
            <span>{banner.text}</span>
            <button
              type="button"
              onClick={() => setBanner(null)}
              className="ml-4 text-xs underline"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {/* Main Aligned Two-Column Grid */}
      <div className="max-w-[1380px] mx-auto px-4 md:px-6 py-6 grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* LEFT COLUMN (4 cols): Filter Card + Recent/Audit Stack */}
        <div className="lg:col-span-4 space-y-5">
          {/* Card 1: Consultation & Log Filters */}
          <div className="rounded-2xl bg-white border border-slate-200/80 shadow-[0_2px_10px_rgba(15,23,42,0.03)] p-5 space-y-4">
            <h2 className="text-base font-bold text-slate-900">Audit Scope &amp; Filters</h2>

            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-slate-800">
                Consultation
              </label>
              <select
                value={selectedVisitId}
                onChange={(e) => setSelectedVisitId(e.target.value)}
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-800 focus:border-violet-500 focus:outline-none"
              >
                {visits.length === 0 ? (
                  <option value="">No visits available</option>
                ) : (
                  visits.map((v) => (
                    <option key={v._id} value={v._id}>
                      {v.patientName || "Patient"} · {v.visitType || "Primary Care Follow-up"} ·{" "}
                      {v.status || "IN_PROGRESS"}
                    </option>
                  ))
                )}
              </select>
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-slate-800">
                Action Event
              </label>
              <select
                value={actionFilter}
                onChange={(e) => setActionFilter(e.target.value)}
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-800 focus:border-violet-500 focus:outline-none"
              >
                {actionOptions.map((act) => (
                  <option key={act} value={act}>
                    {act === "ALL" ? "All Audit Actions" : act}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex items-center gap-2 pt-1">
              <button
                type="button"
                onClick={() => {
                  loadWorkspace();
                  if (selectedVisitId) loadVisitDetail(selectedVisitId);
                }}
                className="flex-1 rounded-lg bg-[#6D28D9] hover:bg-[#5B21B6] text-white text-xs font-semibold py-2.5 px-4 transition"
              >
                {loading ? "Refreshing..." : "Refresh Telemetry"}
              </button>
              {activeVisit && typeof onOpenVisit === "function" && (
                <button
                  type="button"
                  onClick={() => onOpenVisit(activeVisit._id)}
                  className="rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-medium py-2.5 px-3 transition"
                >
                  Open Visit
                </button>
              )}
            </div>
          </div>

          {/* Card 2: Telemetry Summary & Recent Audit Items (Matches Left Lower Card) */}
          <div className="rounded-2xl bg-white border border-slate-200/80 shadow-[0_2px_10px_rgba(15,23,42,0.03)] p-5 space-y-3.5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-base font-bold text-slate-900">Telemetry Summary</h2>
              <span className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700">
                Avg Score: {analytics.avgQualityScore ?? 0}
              </span>
            </div>

            <div className="grid grid-cols-2 gap-2.5 text-xs">
              <div className="rounded-xl border border-slate-200/80 bg-[#FAF9FF] px-3 py-2.5">
                <div className="text-[11px] text-slate-500">Total Visits</div>
                <div className="text-sm font-bold text-slate-900 mt-0.5">
                  {analytics.totalVisits ?? visits.length}
                </div>
              </div>
              <div className="rounded-xl border border-slate-200/80 bg-[#FAF9FF] px-3 py-2.5">
                <div className="text-[11px] text-slate-500">Dual Consent</div>
                <div className="text-sm font-bold text-emerald-700 mt-0.5">
                  {analytics.dualConsentCount ?? 0}
                </div>
              </div>
              <div className="rounded-xl border border-slate-200/80 bg-[#FAF9FF] px-3 py-2.5">
                <div className="text-[11px] text-slate-500">Approved SOAP</div>
                <div className="text-sm font-bold text-indigo-700 mt-0.5">
                  {analytics.approvedSoapCount ?? 0}
                </div>
              </div>
              <div className="rounded-xl border border-slate-200/80 bg-[#FAF9FF] px-3 py-2.5">
                <div className="text-[11px] text-slate-500">Purged / Revoked</div>
                <div className="text-sm font-bold text-rose-700 mt-0.5">
                  {analytics.revokedConsentCount ?? analytics.zeroStoragePurgedCount ?? 0}
                </div>
              </div>
            </div>

            <div className="space-y-2.5 pt-1">
              {visits.slice(0, 3).map((v) => {
                const isCurrent = String(v._id) === String(selectedVisitId);
                return (
                  <button
                    key={v._id}
                    type="button"
                    onClick={() => setSelectedVisitId(String(v._id))}
                    className={`w-full text-left rounded-xl border px-3.5 py-2.5 transition ${
                      isCurrent
                        ? "border-violet-400 bg-violet-50/50"
                        : "border-slate-200/80 bg-white hover:bg-slate-50"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold text-slate-900 truncate">
                        {v.patientName || "Patient"}
                      </span>
                      <span
                        className={`rounded-md px-2 py-0.5 text-[10px] font-semibold uppercase ${
                          v.status === "APPROVED"
                            ? "bg-emerald-100 text-emerald-700"
                            : v.aiFallbackUsed
                              ? "bg-purple-100 text-purple-700"
                              : "bg-indigo-100 text-indigo-700"
                        }`}
                      >
                        {v.status || "IN_PROGRESS"}
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-500 mt-1 truncate">
                      {v.visitType || "Primary Care Follow-up"} · Consent: {v.consentStatus || "PENDING"}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* RIGHT COLUMN (8 cols): Wide Inspector Card (Matches Right Card in Screenshot) */}
        <div className="lg:col-span-8 rounded-2xl bg-white border border-slate-200/80 shadow-[0_2px_10px_rgba(15,23,42,0.03)] p-6 min-h-[420px] flex flex-col justify-between space-y-5">
          {!activeVisit ? (
            <div className="flex-1 flex flex-col items-center justify-center text-center py-14 px-4">
              <div className="h-9 w-9 rounded-lg border border-slate-300 text-slate-500 flex items-center justify-center text-sm mb-3">
                📄
              </div>
              <h3 className="text-base font-bold text-slate-900">Select or create a visit</h3>
              <p className="text-xs text-slate-500 mt-1">
                Choose a consultation on the left to inspect its audit log, SOAP note, and consent state.
              </p>
            </div>
          ) : (
            <>
              <div className="space-y-4">
                {/* Inspector Header + Sub-tabs */}
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3.5">
                  <div>
                    <h3 className="text-base font-bold text-slate-900">
                      {activeVisit.patientName || "Patient"} ·{" "}
                      <span className="font-normal text-slate-500">
                        {activeVisit.visitType || "Primary Care Follow-up"}
                      </span>
                    </h3>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Consent: <strong>{activeVisit.consentStatus}</strong> · Status:{" "}
                      <strong>{activeVisit.status}</strong> · Score:{" "}
                      <strong>{activeVisit.qualityScore ?? 0}</strong>
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {[
                      { id: "audit", label: `Audit Logs (${filteredLogs.length})` },
                      { id: "soap", label: "SOAP Note" },
                      { id: "consent", label: "Consent & Purge" },
                      { id: "stream", label: `Live Stream (${liveEvents.length})` },
                    ].map((tab) => (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => setRightTab(tab.id)}
                        className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                          rightTab === tab.id
                            ? "bg-[#6D28D9] text-white font-semibold"
                            : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                        }`}
                      >
                        {tab.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* TAB 1: AUDIT LOGS */}
                {rightTab === "audit" && (
                  <div className="space-y-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        type="text"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        placeholder="Search audit events or details..."
                        className="flex-1 min-w-[180px] rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-800 focus:border-violet-500 focus:outline-none"
                      />
                      {ROLE_FILTERS.map((role) => (
                        <button
                          key={role}
                          type="button"
                          onClick={() => setRoleFilter(role)}
                          className={`rounded-lg px-2.5 py-1.5 text-xs font-medium transition ${
                            roleFilter === role
                              ? "bg-violet-100 text-violet-800 border border-violet-300"
                              : "bg-slate-50 text-slate-600 border border-slate-200 hover:bg-slate-100"
                          }`}
                        >
                          {role === "ALL" ? "All Roles" : role}
                        </button>
                      ))}
                    </div>

                    {filteredLogs.length === 0 ? (
                      <div className="rounded-xl border border-dashed border-slate-200 py-8 text-center text-xs text-slate-500">
                        No audit events recorded for this consultation.
                      </div>
                    ) : (
                      <div className="space-y-2 max-h-[360px] overflow-y-auto pr-1">
                        {filteredLogs.map((log, idx) => {
                          const rowId = String(log._id || `${log.action}-${idx}`);
                          const isOpen = expandedLogId === rowId;
                          return (
                            <div
                              key={rowId}
                              className="rounded-xl border border-slate-200/80 bg-[#FAF9FF]/60 overflow-hidden"
                            >
                              <button
                                type="button"
                                onClick={() => setExpandedLogId(isOpen ? null : rowId)}
                                className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-left hover:bg-violet-50/50 transition"
                              >
                                <div className="flex items-center gap-2 min-w-0">
                                  <span
                                    className={`rounded-md px-2 py-0.5 text-[10px] font-semibold uppercase shrink-0 ${getActionBadgeClass(
                                      log.action
                                    )}`}
                                  >
                                    {log.action}
                                  </span>
                                  <span className="text-xs text-slate-700 truncate">
                                    {log.details || "—"}
                                  </span>
                                </div>
                                <div className="flex items-center gap-2.5 text-[11px] text-slate-500 shrink-0">
                                  <span className="uppercase font-medium text-slate-600">
                                    {log.actorRole || "system"}
                                  </span>
                                  <span>{formatClock(log.createdAt || log.timestamp)}</span>
                                  <span>{isOpen ? "▲" : "▼"}</span>
                                </div>
                              </button>
                              {isOpen && (
                                <div className="border-t border-slate-200/80 bg-white px-3.5 py-2.5 text-xs">
                                  <pre className="rounded-lg bg-slate-50 p-2.5 text-[11px] text-slate-700 overflow-x-auto">
                                    {JSON.stringify(log.metadata || log, null, 2)}
                                  </pre>
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}

                {/* TAB 2: SOAP NOTE */}
                {rightTab === "soap" && (
                  <div className="space-y-3 text-xs">
                    <div className="flex items-center justify-between rounded-xl border border-slate-200/80 bg-[#FAF9FF] px-3.5 py-2.5">
                      <span className="text-slate-600">
                        SOAP Status: <strong className="text-slate-900">{activeVisit.status}</strong> ·
                        Quality: <strong className="text-violet-700">{activeVisit.qualityScore ?? 0}/100</strong>
                      </span>
                      <button
                        type="button"
                        disabled={busyAction === "soap"}
                        onClick={handleGenerateSoap}
                        className="rounded-lg bg-[#6D28D9] hover:bg-[#5B21B6] text-white font-semibold px-3 py-1.5 text-xs disabled:opacity-50"
                      >
                        {busyAction === "soap" ? "Generating..." : "Generate Grounded SOAP"}
                      </button>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      {[
                        ["Subjective", activeVisit.soapDraft?.subjective],
                        ["Objective", activeVisit.soapDraft?.objective],
                        ["Assessment", activeVisit.soapDraft?.assessment],
                        ["Plan", activeVisit.soapDraft?.plan],
                      ].map(([label, val]) => (
                        <div key={label} className="rounded-xl border border-slate-200/80 p-3 space-y-1">
                          <div className="font-semibold text-violet-700">{label}</div>
                          <p className="text-slate-700 whitespace-pre-wrap">
                            {val || "No SOAP content recorded."}
                          </p>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* TAB 3: CONSENT & PURGE */}
                {rightTab === "consent" && (
                  <div className="rounded-xl border border-slate-200/80 bg-[#FAF9FF]/60 p-4 space-y-3 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <div className="font-bold text-slate-900 text-sm">
                          Consent State: {activeVisit.consentStatus}
                        </div>
                        <div className="text-slate-500 mt-0.5">
                          Doctor: {activeVisit.doctorConsent} · Patient: {activeVisit.patientConsent}
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={busyAction === "purge"}
                        onClick={handleRevokeAndPurge}
                        className="rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-semibold px-3.5 py-2 text-xs disabled:opacity-50"
                      >
                        {busyAction === "purge" ? "Purging..." : "Revoke & Purge Data"}
                      </button>
                    </div>
                    <p className="text-slate-600">
                      Revoking consent calls <code>callSessionManager.purgeSessionData</code>, clears
                      stored transcripts, subtitles, dialogues, and SOAP drafts, and broadcasts{" "}
                      <code>dataPurged</code>.
                    </p>
                  </div>
                )}

                {/* TAB 4: LIVE SSE STREAM */}
                {rightTab === "stream" && (
                  <div className="space-y-2 max-h-[360px] overflow-y-auto text-xs">
                    {liveEvents.length === 0 ? (
                      <div className="rounded-xl border border-dashed border-slate-200 py-8 text-center text-slate-500">
                        Listening to SSE stream for visit {activeVisit._id}.
                      </div>
                    ) : (
                      liveEvents.map((ev) => (
                        <div key={ev.id} className="rounded-xl border border-slate-200/80 p-3 space-y-1">
                          <div className="flex items-center justify-between">
                            <span className="font-semibold text-violet-700">{ev.type}</span>
                            <span className="text-slate-400">{formatClock(ev.at)}</span>
                          </div>
                          <pre className="rounded-lg bg-slate-50 p-2 text-[11px] text-slate-700 overflow-x-auto">
                            {JSON.stringify(ev.payload, null, 2)}
                          </pre>
                        </div>
                      ))
                    )}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}