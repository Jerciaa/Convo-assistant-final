import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { apiRequest } from "../api";

const ROLES = ["ALL", "doctor", "patient", "system"];

function formatTime(value) {
  if (!value) return "—";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  return d.toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function badgeStyle(action = "") {
  const upper = String(action).toUpperCase();
  if (upper.includes("REVOKED") || upper.includes("PURGED")) {
    return "bg-rose-100 text-rose-700 border-rose-200";
  }
  if (upper.includes("APPROVED") || upper.includes("GRANTED")) {
    return "bg-emerald-100 text-emerald-700 border-emerald-200";
  }
  if (upper.includes("SOAP")) {
    return "bg-violet-100 text-violet-700 border-violet-200";
  }
  return "bg-slate-100 text-slate-700 border-slate-200";
}

export default function AdminAuditPage({ onSwitchToDoctor, onOpenVisit }) {
  const [overview, setOverview] = useState(null);
  const [visits, setVisits] = useState([]);
  const [auditLogs, setAuditLogs] = useState([]);

  const [selectedVisitId, setSelectedVisitId] = useState("");
  const [selectedVisitDetail, setSelectedVisitDetail] = useState(null);

  const [viewMode, setViewMode] = useState("audit"); // "audit" | "soap" | "consent" | "stream"
  const [kpiFilter, setKpiFilter] = useState("ALL"); // "ALL" | "CONSENT" | "APPROVED" | "PURGED"
  const [roleFilter, setRoleFilter] = useState("ALL");
  const [actionFilter, setActionFilter] = useState("ALL");
  const [searchQuery, setSearchQuery] = useState("");
  const [expandedRow, setExpandedRow] = useState(null);

  const [streamEvents, setStreamEvents] = useState([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState(null);

  const esRef = useRef(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [adminRes, visitsRes, auditRes] = await Promise.all([
        apiRequest("/admin"),
        apiRequest("/visits"),
        apiRequest("/admin/audit?limit=200"),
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

      setSelectedVisitId((curr) => {
        if (curr && visitList.some((v) => String(v._id) === String(curr))) return curr;
        return visitList[0]?._id ? String(visitList[0]._id) : "";
      });
    } catch (err) {
      setNotice({ type: "err", text: err?.message || "Failed to load audit telemetry" });
    } finally {
      setLoading(false);
    }
  }, []);

  const loadVisitDetail = useCallback(async (visitId) => {
    if (!visitId) {
      setSelectedVisitDetail(null);
      return;
    }
    try {
      const res = await apiRequest(`/visits/${visitId}`);
      setSelectedVisitDetail(res || null);
    } catch {
      setSelectedVisitDetail(null);
    }
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  useEffect(() => {
    if (selectedVisitId) loadVisitDetail(selectedVisitId);
  }, [selectedVisitId, loadVisitDetail]);

  useEffect(() => {
    if (esRef.current) {
      esRef.current.close();
      esRef.current = null;
    }
    setStreamEvents([]);
    if (!selectedVisitId) return undefined;

    const es = new EventSource(`/api/visits/${selectedVisitId}/stream`);
    esRef.current = es;

    const pushEv = (name) => (ev) => {
      let data = ev.data;
      try {
        data = JSON.parse(ev.data);
      } catch {}
      setStreamEvents((prev) => [
        { id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, name, at: new Date().toISOString(), data },
        ...prev.slice(0, 49),
      ]);
      if (["subtitle", "soapGenerated", "dataPurged", "sessionEnded"].includes(name)) {
        loadVisitDetail(selectedVisitId);
        loadAll();
      }
    };

    ["connected", "subtitle", "soapGenerated", "dataPurged", "sessionEnded"].forEach((n) => {
      es.addEventListener(n, pushEv(n));
    });

    return () => {
      es.close();
      esRef.current = null;
    };
  }, [selectedVisitId, loadVisitDetail, loadAll]);

  const analytics = overview?.analytics || overview || {};
  const activeVisit = selectedVisitDetail?.visit || null;

  const actionsList = useMemo(() => {
    const s = new Set(auditLogs.map((l) => l.action).filter(Boolean));
    return ["ALL", ...Array.from(s)];
  }, [auditLogs]);

  const filteredLogs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return auditLogs.filter((entry) => {
      if (roleFilter !== "ALL" && entry.actorRole !== roleFilter) return false;
      if (actionFilter !== "ALL" && entry.action !== actionFilter) return false;

      if (kpiFilter === "CONSENT") {
        if (!String(entry.action || "").includes("CONSENT")) return false;
      } else if (kpiFilter === "APPROVED") {
        if (!String(entry.action || "").includes("APPROVED")) return false;
      } else if (kpiFilter === "PURGED") {
        const act = String(entry.action || "");
        if (!act.includes("REVOKED") && !act.includes("PURGED")) return false;
      }

      if (!q) return true;
      return [entry.action, entry.details, entry.patientName, entry.actorId, entry.actorRole, String(entry.visitId || "")]
        .join(" ")
        .toLowerCase()
        .includes(q);
    });
  }, [auditLogs, roleFilter, actionFilter, kpiFilter, searchQuery]);

  const handleRevokeAndPurge = async () => {
    if (!activeVisit?._id) return;
    setBusy("purge");
    try {
      await apiRequest(`/visits/${activeVisit._id}/consent`, {
        method: "PATCH",
        body: JSON.stringify({
          doctorConsent: "REVOKED",
          patientConsent: "REVOKED",
          actorRole: "doctor",
          actorId: "admin_console",
        }),
      });
      setNotice({
        type: "ok",
        text: `Consent revoked and zero-storage data purged for ${activeVisit.patientName || "Patient"}.`,
      });
      await Promise.all([loadVisitDetail(activeVisit._id), loadAll()]);
    } catch (err) {
      setNotice({ type: "err", text: err?.message || "Failed to purge consent data" });
    } finally {
      setBusy("");
    }
  };

  const handleGenerateSoap = async () => {
    if (!activeVisit?._id) return;
    setBusy("soap");
    try {
      await apiRequest(`/visits/${activeVisit._id}/generate-soap`, {
        method: "POST",
        body: JSON.stringify({ actorId: "admin_console" }),
      });
      setNotice({ type: "ok", text: "Grounded SOAP draft generated." });
      setViewMode("soap");
      await Promise.all([loadVisitDetail(activeVisit._id), loadAll()]);
    } catch (err) {
      setNotice({ type: "err", text: err?.message || "SOAP generation failed" });
    } finally {
      setBusy("");
    }
  };

  const kpis = [
    {
      key: "ALL",
      label: "Total Visits",
      value: analytics.totalVisits ?? visits.length,
      sub: "All recorded events",
    },
    {
      key: "CONSENT",
      label: "Dual Consent",
      value: analytics.dualConsentCount ?? 0,
      sub: "Consent activity",
    },
    {
      key: "APPROVED",
      label: "Approved SOAP",
      value: analytics.approvedSoapCount ?? 0,
      sub: `Avg score: ${analytics.avgQualityScore ?? 0}`,
    },
    {
      key: "PURGED",
      label: "Purged / Revoked",
      value: analytics.revokedConsentCount ?? analytics.zeroStoragePurgedCount ?? 0,
      sub: "Zero-storage purges",
    },
  ];

  return (
    <div className="min-h-screen bg-[#F8F7FC] text-slate-900">
      {/* Header Bar */}
      <header className="bg-white border-b border-slate-200/80 px-4 md:px-6 py-2.5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="h-8 w-8 rounded-lg bg-violet-50 border border-violet-200/80 flex items-center justify-center text-violet-700 font-bold text-sm">
            ✦
          </div>
          <div>
            <div className="text-sm font-bold text-slate-900 leading-tight">
              Convo Assistant · Audit &amp; Metrics
            </div>
            <div className="text-xs text-slate-500 leading-tight">
              Governance Telemetry · Zero-Storage Consent Logs
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {typeof onSwitchToDoctor === "function" && (
            <button
              type="button"
              onClick={onSwitchToDoctor}
              className="rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-medium px-3.5 py-2 transition"
            >
              Consultation &amp; SOAP
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              loadAll();
              if (selectedVisitId) loadVisitDetail(selectedVisitId);
            }}
            className="rounded-lg bg-[#6D28D9] hover:bg-[#5B21B6] text-white text-xs font-semibold px-3.5 py-2 transition"
          >
            {loading ? "Syncing..." : "Audit & Metrics"}
          </button>
        </div>
      </header>

      <main className="max-w-6xl mx-auto px-4 md:px-6 py-6 space-y-5">
        {notice && (
          <div
            className={`rounded-xl border px-4 py-2.5 text-xs font-medium flex items-center justify-between ${
              notice.type === "err"
                ? "border-rose-200 bg-rose-50 text-rose-700"
                : "border-violet-200 bg-violet-50 text-violet-800"
            }`}
          >
            <span>{notice.text}</span>
            <button type="button" onClick={() => setNotice(null)} className="underline ml-4">
              Dismiss
            </button>
          </div>
        )}

        {/* 1. Top Full-Width Interactive KPI Row */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
          {kpis.map((item) => {
            const active = kpiFilter === item.key;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => {
                  setKpiFilter(item.key);
                  setViewMode("audit");
                }}
                className={`text-left rounded-2xl bg-white border p-4 transition ${
                  active
                    ? "border-[#6D28D9] ring-2 ring-violet-200"
                    : "border-slate-200/80 hover:border-violet-300"
                }`}
              >
                <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  {item.label}
                </div>
                <div className="mt-1 text-2xl font-bold text-slate-900">{item.value}</div>
                <div className="mt-0.5 text-xs text-slate-500">{item.sub}</div>
              </button>
            );
          })}
        </div>

        {/* 2. Single Wide Filter & Consultation Control Card */}
        <div className="rounded-2xl bg-white border border-slate-200/80 p-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[240px]">
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search action, patient, actor, or details..."
              className="flex-1 min-w-[200px] rounded-lg border border-slate-200 bg-[#FAF9FF] px-3 py-2 text-xs text-slate-900 focus:border-violet-500 focus:bg-white focus:outline-none"
            />

            <select
              value={actionFilter}
              onChange={(e) => setActionFilter(e.target.value)}
              className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-800 focus:border-violet-500 focus:outline-none"
            >
              {actionsList.map((a) => (
                <option key={a} value={a}>
                  {a === "ALL" ? "All Actions" : a}
                </option>
              ))}
            </select>

            <div className="flex items-center gap-1">
              {ROLES.map((r) => (
                <button
                  key={r}
                  type="button"
                  onClick={() => setRoleFilter(r)}
                  className={`rounded-lg px-2.5 py-2 text-xs font-medium transition ${
                    roleFilter === r
                      ? "bg-[#6D28D9] text-white"
                      : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                  }`}
                >
                  {r === "ALL" ? "All Roles" : r}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={selectedVisitId}
              onChange={(e) => setSelectedVisitId(e.target.value)}
              className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-800 focus:border-violet-500 focus:outline-none"
            >
              {visits.length === 0 ? (
                <option value="">No visits</option>
              ) : (
                visits.map((v) => (
                  <option key={v._id} value={v._id}>
                    {v.patientName || "Patient"} · {v.status || "IN_PROGRESS"}
                  </option>
                ))
              )}
            </select>

            {activeVisit && typeof onOpenVisit === "function" && (
              <button
                type="button"
                onClick={() => onOpenVisit(activeVisit._id)}
                className="rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-medium px-3 py-2 transition"
              >
                Open in Doctor Portal
              </button>
            )}
          </div>
        </div>

        {/* 3. Main Full-Width Tabbed Inspector Card */}
        <div className="rounded-2xl bg-white border border-slate-200/80 p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3.5">
            <div className="flex flex-wrap items-center gap-1.5">
              {[
                { id: "audit", label: `Audit Trail (${filteredLogs.length})` },
                { id: "soap", label: "SOAP & Transcript" },
                { id: "consent", label: "Consent & Zero-Storage" },
                { id: "stream", label: `Live Stream (${streamEvents.length})` },
              ].map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setViewMode(tab.id)}
                  className={`rounded-lg px-3.5 py-1.5 text-xs font-semibold transition ${
                    viewMode === tab.id
                      ? "bg-[#6D28D9] text-white"
                      : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {activeVisit && (
              <div className="text-xs text-slate-500">
                Active Visit: <strong className="text-slate-900">{activeVisit.patientName || "Patient"}</strong> ·
                Consent: <strong className="text-slate-900">{activeVisit.consentStatus}</strong>
              </div>
            )}
          </div>

          {viewMode === "audit" && (
            <div className="space-y-2">
              {filteredLogs.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-200 py-10 text-center text-xs text-slate-500">
                  No audit events match the active filters.
                </div>
              ) : (
                filteredLogs.map((log, i) => {
                  const key = String(log._id || `${log.action}-${i}`);
                  const open = expandedRow === key;
                  return (
                    <div
                      key={key}
                      className="rounded-xl border border-slate-200/80 bg-[#FAF9FF]/50 overflow-hidden"
                    >
                      <button
                        type="button"
                        onClick={() => setExpandedRow(open ? null : key)}
                        className="w-full px-4 py-2.5 flex items-center justify-between gap-3 text-left hover:bg-violet-50/50 transition"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <span
                            className={`rounded-md border px-2 py-0.5 text-[10px] font-semibold uppercase shrink-0 ${badgeStyle(
                              log.action
                            )}`}
                          >
                            {log.action}
                          </span>
                          <span className="text-xs font-medium text-slate-800 truncate">
                            {log.details || "—"}
                          </span>
                        </div>

                        <div className="flex items-center gap-3 text-xs text-slate-500 shrink-0">
                          <span className="uppercase text-[10px] font-semibold text-slate-600">
                            {log.actorRole || "system"}
                          </span>
                          <span>{formatTime(log.createdAt || log.timestamp)}</span>
                          <span>{open ? "▲" : "▼"}</span>
                        </div>
                      </button>

                      {open && (
                        <div className="border-t border-slate-200/80 bg-white px-4 py-3 text-xs">
                          <div className="text-[11px] text-slate-500 mb-1.5">
                            Patient: <strong className="text-slate-800">{log.patientName || "—"}</strong> ·
                            Actor ID: <strong className="text-slate-800">{log.actorId || "—"}</strong> ·
                            Visit ID: <strong className="text-slate-800">{String(log.visitId || "—")}</strong>
                          </div>
                          <pre className="rounded-lg bg-slate-50 p-2.5 text-[11px] text-slate-700 overflow-x-auto">
                            {JSON.stringify(log.metadata || log, null, 2)}
                          </pre>
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          )}

          {viewMode === "soap" && activeVisit && (
            <div className="space-y-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200/80 bg-[#FAF9FF] px-4 py-3">
                <div className="flex flex-wrap gap-4">
                  <span>
                    Status: <strong className="text-slate-900">{activeVisit.status}</strong>
                  </span>
                  <span>
                    Quality Score:{" "}
                    <strong className="text-violet-700">{activeVisit.qualityScore ?? 0}/100</strong>
                  </span>
                  <span>
                    Fallback:{" "}
                    <strong className="text-slate-900">
                      {activeVisit.aiFallbackUsed ? "Yes" : "No"}
                    </strong>
                  </span>
                </div>
                <button
                  type="button"
                  disabled={busy === "soap"}
                  onClick={handleGenerateSoap}
                  className="rounded-lg bg-[#6D28D9] hover:bg-[#5B21B6] text-white font-semibold px-3.5 py-1.5 text-xs disabled:opacity-50"
                >
                  {busy === "soap" ? "Generating..." : "Regenerate SOAP"}
                </button>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {[
                  ["Subjective", activeVisit.soapDraft?.subjective],
                  ["Objective", activeVisit.soapDraft?.objective],
                  ["Assessment", activeVisit.soapDraft?.assessment],
                  ["Plan", activeVisit.soapDraft?.plan],
                ].map(([label, text]) => (
                  <div key={label} className="rounded-xl border border-slate-200/80 p-3.5 space-y-1">
                    <div className="font-semibold text-violet-700">{label}</div>
                    <p className="text-slate-700 whitespace-pre-wrap">
                      {text || "No SOAP content recorded."}
                    </p>
                  </div>
                ))}
              </div>
            </div>
          )}

          {viewMode === "consent" && activeVisit && (
            <div className="rounded-xl border border-slate-200/80 bg-[#FAF9FF]/60 p-4 space-y-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="font-bold text-slate-900 text-sm">
                    Consent Status: {activeVisit.consentStatus}
                  </div>
                  <div className="text-slate-500 mt-0.5">
                    Doctor: {activeVisit.doctorConsent} · Patient: {activeVisit.patientConsent}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={busy === "purge"}
                  onClick={handleRevokeAndPurge}
                  className="rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-semibold px-4 py-2 text-xs disabled:opacity-50"
                >
                  {busy === "purge" ? "Purging..." : "Revoke & Purge Session Data"}
                </button>
              </div>
              <p className="text-slate-600">
                Revoking consent calls <code>callSessionManager.purgeSessionData</code>, clears stored
                transcripts, subtitles, dialogues, and SOAP drafts, and emits{" "}
                <code>dataPurged</code>.
              </p>
            </div>
          )}

          {viewMode === "stream" && (
            <div className="space-y-2 text-xs">
              {streamEvents.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-200 py-8 text-center text-slate-500">
                  Listening on SSE stream for visit {selectedVisitId || "—"}.
                </div>
              ) : (
                streamEvents.map((ev) => (
                  <div key={ev.id} className="rounded-xl border border-slate-200/80 p-3 space-y-1">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-violet-700">{ev.name}</span>
                      <span className="text-slate-400">{formatTime(ev.at)}</span>
                    </div>
                    <pre className="rounded-lg bg-slate-50 p-2.5 text-[11px] text-slate-700 overflow-x-auto">
                      {JSON.stringify(ev.data, null, 2)}
                    </pre>
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      </main>
    </div>
  );
}