import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { apiRequest } from "../api";

const ROLE_FILTERS = ["ALL", "doctor", "patient", "system"];
const TABS = [
  { id: "overview", label: "Overview & Blocks" },
  { id: "audit", label: "Audit Explorer" },
  { id: "soap", label: "SOAP & Quality Lab" },
  { id: "consent", label: "Consent & Purge Lab" },
  { id: "stream", label: "Live Stream" },
];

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

function getConsentStyle(status = "PENDING") {
  switch (String(status).toUpperCase()) {
    case "GRANTED":
      return "bg-emerald-500/15 text-emerald-300 border-emerald-500/35";
    case "REVOKED":
      return "bg-rose-500/15 text-rose-300 border-rose-500/35";
    default:
      return "bg-amber-500/15 text-amber-300 border-amber-500/35";
  }
}

function getStatusStyle(status = "") {
  switch (String(status).toUpperCase()) {
    case "APPROVED":
      return "bg-indigo-500/15 text-indigo-300 border-indigo-500/35";
    case "PENDING_REVIEW":
      return "bg-sky-500/15 text-sky-300 border-sky-500/35";
    case "IN_PROGRESS":
      return "bg-emerald-500/15 text-emerald-300 border-emerald-500/35";
    default:
      return "bg-slate-700/40 text-slate-300 border-slate-600/40";
  }
}

function MetricBlock({ title, value, subtitle, accent = "slate", onClick, active = false }) {
  const palette = {
    slate: "border-slate-800 hover:border-slate-600 text-white",
    emerald: "border-emerald-500/30 hover:border-emerald-400/60 text-emerald-200",
    indigo: "border-indigo-500/30 hover:border-indigo-400/60 text-indigo-200",
    rose: "border-rose-500/30 hover:border-rose-400/60 text-rose-200",
    amber: "border-amber-500/30 hover:border-amber-400/60 text-amber-200",
  };

  return (
    <button
      type="button"
      onClick={onClick}
      className={`text-left rounded-2xl border bg-slate-900/80 p-4 transition-all ${
        palette[accent] || palette.slate
      } ${active ? "ring-2 ring-indigo-500/60 bg-slate-900" : ""}`}
    >
      <div className="text-[11px] uppercase tracking-wider text-slate-400">{title}</div>
      <div className="mt-1.5 text-2xl font-bold">{value}</div>
      {subtitle && <div className="mt-1 text-xs text-slate-400">{subtitle}</div>}
    </button>
  );
}

export default function AdminAuditPage({ onOpenVisit }) {
  const [activeTab, setActiveTab] = useState("overview");
  const [overview, setOverview] = useState(null);
  const [visits, setVisits] = useState([]);
  const [auditLogs, setAuditLogs] = useState([]);

  const [selectedVisitId, setSelectedVisitId] = useState("");
  const [selectedVisitBundle, setSelectedVisitBundle] = useState(null);

  // Filters & UI toggles
  const [visitQuery, setVisitQuery] = useState("");
  const [visitConsentFilter, setVisitConsentFilter] = useState("ALL");
  const [roleFilter, setRoleFilter] = useState("ALL");
  const [actionFilter, setActionFilter] = useState("ALL");
  const [logQuery, setLogQuery] = useState("");
  const [scopeToVisit, setScopeToVisit] = useState(true);
  const [expandedLogIds, setExpandedLogIds] = useState({});
  const [copiedId, setCopiedId] = useState("");

  // Live SSE stream state
  const [streamEvents, setStreamEvents] = useState([]);
  const [streamPaused, setStreamPaused] = useState(false);
  const [streamEventFilter, setStreamEventFilter] = useState("ALL");
  const [autoSync, setAutoSync] = useState(true);

  // SOAP interactive editor state
  const [editableSoap, setEditableSoap] = useState({
    subjective: "",
    objective: "",
    assessment: "",
    plan: "",
  });
  const [editablePatientSummary, setEditablePatientSummary] = useState("");
  const [checkedFlags, setCheckedFlags] = useState({});

  const [loading, setLoading] = useState(false);
  const [busyAction, setBusyAction] = useState("");
  const [toast, setToast] = useState(null); // { kind: "ok" | "err", msg: string }

  const esRef = useRef(null);
  const pausedRef = useRef(false);
  pausedRef.current = streamPaused;

  const notify = useCallback((kind, msg) => {
    setToast({ kind, msg });
  }, []);

  const fetchAll = useCallback(async () => {
    setLoading(true);
    try {
      const [adminData, visitsData, auditData] = await Promise.all([
        apiRequest("/admin"),
        apiRequest("/visits"),
        apiRequest("/admin/audit?limit=200"),
      ]);

      setOverview(adminData || null);

      const list = Array.isArray(visitsData?.visits)
        ? visitsData.visits
        : Array.isArray(adminData?.recentVisits)
          ? adminData.recentVisits
          : [];
      setVisits(list);

      const logs = Array.isArray(auditData?.logs)
        ? auditData.logs
        : Array.isArray(auditData)
          ? auditData
          : [];
      setAuditLogs(logs);

      setSelectedVisitId((curr) => {
        if (curr && list.some((v) => String(v._id) === String(curr))) return curr;
        return list[0]?._id ? String(list[0]._id) : "";
      });
    } catch (err) {
      notify("err", err?.message || "Could not refresh admin data");
    } finally {
      setLoading(false);
    }
  }, [notify]);

  const fetchVisitDetail = useCallback(async (visitId) => {
    if (!visitId) {
      setSelectedVisitBundle(null);
      return;
    }
    try {
      const data = await apiRequest(`/visits/${visitId}`);
      setSelectedVisitBundle(data || null);
      const v = data?.visit;
      if (v) {
        setEditableSoap({
          subjective: v.soapDraft?.subjective || "",
          objective: v.soapDraft?.objective || "",
          assessment: v.soapDraft?.assessment || "",
          plan: v.soapDraft?.plan || "",
        });
        setEditablePatientSummary(v.patientSummary || "");
        setCheckedFlags({});
      }
    } catch {
      setSelectedVisitBundle(null);
    }
  }, []);

  useEffect(() => {
    fetchAll();
  }, [fetchAll]);

  useEffect(() => {
    if (selectedVisitId) fetchVisitDetail(selectedVisitId);
  }, [selectedVisitId, fetchVisitDetail]);

  // Optional periodic refresh
  useEffect(() => {
    if (!autoSync) return undefined;
    const id = setInterval(() => {
      fetchAll();
      if (selectedVisitId) fetchVisitDetail(selectedVisitId);
    }, 12000);
    return () => clearInterval(id);
  }, [autoSync, fetchAll, fetchVisitDetail, selectedVisitId]);

  // Attach SSE stream for selected visit
  useEffect(() => {
    if (esRef.current) {
      esRef.current.close();
      esRef.current = null;
    }
    setStreamEvents([]);

    if (!selectedVisitId) return undefined;

    const es = new EventSource(`/api/visits/${selectedVisitId}/stream`);
    esRef.current = es;

    const recordEvent = (type, raw) => {
      if (pausedRef.current) return;
      let parsed = raw;
      try {
        parsed = JSON.parse(raw);
      } catch {}
      setStreamEvents((prev) => [
        {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          type,
          timestamp: new Date().toISOString(),
          data: parsed,
        },
        ...prev.slice(0, 99),
      ]);
    };

    const eventNames = ["connected", "sessionCreated", "subtitle", "soapGenerated", "dataPurged", "sessionEnded"];
    eventNames.forEach((name) => {
      es.addEventListener(name, (ev) => {
        recordEvent(name, ev.data);
        if (["subtitle", "soapGenerated", "dataPurged", "sessionEnded"].includes(name)) {
          fetchVisitDetail(selectedVisitId);
          fetchAll();
        }
      });
    });

    return () => {
      es.close();
      esRef.current = null;
    };
  }, [selectedVisitId, fetchVisitDetail, fetchAll]);

  const analytics = overview?.analytics || overview || {};
  const activeVisit = selectedVisitBundle?.visit || null;
  const liveSession = selectedVisitBundle?.liveSession || null;

  const filteredVisits = useMemo(() => {
    const q = visitQuery.trim().toLowerCase();
    return visits.filter((v) => {
      if (visitConsentFilter !== "ALL" && String(v.consentStatus) !== visitConsentFilter) {
        return false;
      }
      if (!q) return true;
      return [v.patientName, v.visitType, v.status, v.consentStatus, String(v._id)]
        .join(" ")
        .toLowerCase()
        .includes(q);
    });
  }, [visits, visitQuery, visitConsentFilter]);

  const actionOptions = useMemo(() => {
    const s = new Set(auditLogs.map((l) => l.action).filter(Boolean));
    return ["ALL", ...Array.from(s)];
  }, [auditLogs]);

  const filteredLogs = useMemo(() => {
    const q = logQuery.trim().toLowerCase();
    return auditLogs.filter((entry) => {
      if (scopeToVisit && selectedVisitId) {
        const entryVid = String(entry.visitId || entry.metadata?.visitIdString || "");
        if (entryVid && entryVid !== String(selectedVisitId)) return false;
      }
      if (roleFilter !== "ALL" && entry.actorRole !== roleFilter) return false;
      if (actionFilter !== "ALL" && entry.action !== actionFilter) return false;
      if (!q) return true;
      return [
        entry.action,
        entry.details,
        entry.patientName,
        entry.actorId,
        entry.actorRole,
        String(entry.visitId || ""),
      ]
        .join(" ")
        .toLowerCase()
        .includes(q);
    });
  }, [auditLogs, scopeToVisit, selectedVisitId, roleFilter, actionFilter, logQuery]);

  const filteredStreamEvents = useMemo(() => {
    if (streamEventFilter === "ALL") return streamEvents;
    return streamEvents.filter((ev) => ev.type === streamEventFilter);
  }, [streamEvents, streamEventFilter]);

  const toggleLogRow = (key) => {
    setExpandedLogIds((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const copyPayload = async (key, obj) => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(obj, null, 2));
      setCopiedId(key);
      setTimeout(() => setCopiedId(""), 1600);
    } catch {
      notify("err", "Clipboard copy failed");
    }
  };

  const handleGenerateSoap = async () => {
    if (!activeVisit?._id) return;
    setBusyAction("gen-soap");
    try {
      await apiRequest(`/visits/${activeVisit._id}/generate-soap`, {
        method: "POST",
        body: JSON.stringify({ actorId: "admin_lab" }),
      });
      notify("ok", "SOAP draft generated from visit/session context");
      await Promise.all([fetchVisitDetail(activeVisit._id), fetchAll()]);
    } catch (err) {
      notify("err", err?.message || "Failed to generate SOAP");
    } finally {
      setBusyAction("");
    }
  };

  const handleSaveOrApproveSoap = async (approve = false) => {
    if (!activeVisit?._id) return;
    setBusyAction(approve ? "approve-soap" : "save-soap");
    try {
      await apiRequest(`/visits/${activeVisit._id}/soap`, {
        method: "PATCH",
        body: JSON.stringify({
          soapDraft: {
            ...(activeVisit.soapDraft || {}),
            ...editableSoap,
          },
          patientSummary: editablePatientSummary,
          approve,
          actorId: "admin_lab",
        }),
      });
      notify("ok", approve ? "SOAP note approved and locked" : "SOAP draft saved");
      await Promise.all([fetchVisitDetail(activeVisit._id), fetchAll()]);
    } catch (err) {
      notify("err", err?.message || "Failed to update SOAP note");
    } finally {
      setBusyAction("");
    }
  };

  const handleConsentChange = async (doctorConsent, patientConsent) => {
    if (!activeVisit?._id) return;
    setBusyAction("consent");
    try {
      await apiRequest(`/visits/${activeVisit._id}/consent`, {
        method: "PATCH",
        body: JSON.stringify({
          doctorConsent,
          patientConsent,
          actorRole: "doctor",
          actorId: "admin_consent_lab",
        }),
      });
      notify(
        "ok",
        doctorConsent === "REVOKED" || patientConsent === "REVOKED"
          ? "Consent revoked & zero-storage session/visit purge executed"
          : `Consent updated (Doctor: ${doctorConsent}, Patient: ${patientConsent})`
      );
      await Promise.all([fetchVisitDetail(activeVisit._id), fetchAll()]);
    } catch (err) {
      notify("err", err?.message || "Consent update failed");
    } finally {
      setBusyAction("");
    }
  };

  const verifyFlags = Array.isArray(activeVisit?.soapDraft?.verifyFlags)
    ? activeVisit.soapDraft.verifyFlags
    : [];

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col">
      {/* Top Interactive Command Bar */}
      <div className="border-b border-slate-800 bg-slate-900/90 px-4 lg:px-6 py-3.5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2.5">
            <h1 className="text-lg font-semibold tracking-tight text-white">
              Admin & Clinical Governance Workspace
            </h1>
            <span className="rounded-full border border-indigo-500/35 bg-indigo-500/15 px-2.5 py-0.5 text-[11px] font-medium text-indigo-300">
              Interactive Inspector
            </span>
          </div>
          <p className="text-xs text-slate-400">
            Switch tabs, inspect live consultation streams, test consent purges, and audit events
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setAutoSync((s) => !s)}
            className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition ${
              autoSync
                ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                : "border-slate-700 bg-slate-950 text-slate-400 hover:text-slate-200"
            }`}
          >
            {autoSync ? "Auto-Sync: 12s" : "Auto-Sync: Off"}
          </button>

          <button
            type="button"
            onClick={() => {
              fetchAll();
              if (selectedVisitId) fetchVisitDetail(selectedVisitId);
            }}
            className="rounded-lg bg-indigo-600 hover:bg-indigo-500 px-3.5 py-1.5 text-xs font-medium text-white transition"
          >
            {loading ? "Refreshing..." : "Refresh Now"}
          </button>
        </div>
      </div>

      {/* Feedback Banner */}
      {toast && (
        <div
          className={`mx-4 lg:mx-6 mt-3 rounded-xl border px-4 py-2.5 text-xs flex items-center justify-between ${
            toast.kind === "err"
              ? "border-rose-500/40 bg-rose-500/10 text-rose-200"
              : "border-emerald-500/40 bg-emerald-500/10 text-emerald-200"
          }`}
        >
          <span>{toast.msg}</span>
          <button
            type="button"
            onClick={() => setToast(null)}
            className="ml-4 text-[11px] opacity-80 hover:opacity-100"
          >
            Close
          </button>
        </div>
      )}

      {/* Workspace Split Body */}
      <div className="flex-1 grid grid-cols-1 lg:grid-cols-12 gap-4 p-4 lg:p-6">
        {/* Left Sidebar Block: Visit Selector & Quick State */}
        <aside className="lg:col-span-4 rounded-2xl border border-slate-800 bg-slate-900/70 flex flex-col overflow-hidden">
          <div className="p-3.5 border-b border-slate-800 space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                Visits ({filteredVisits.length})
              </span>
              <span className="text-[11px] text-slate-400">
                Active Sessions: <strong className="text-slate-200">{overview?.activeSessionsCount ?? 0}</strong>
              </span>
            </div>

            <input
              type="text"
              value={visitQuery}
              onChange={(e) => setVisitQuery(e.target.value)}
              placeholder="Filter visits by patient, type, or ID..."
              className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white placeholder:text-slate-500 focus:border-indigo-500 focus:outline-none"
            />

            <div className="flex flex-wrap gap-1.5">
              {["ALL", "GRANTED", "PENDING", "REVOKED"].map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => setVisitConsentFilter(c)}
                  className={`rounded-lg px-2.5 py-1 text-[11px] font-medium transition ${
                    visitConsentFilter === c
                      ? "bg-indigo-600 text-white"
                      : "bg-slate-800/80 text-slate-400 hover:text-slate-200"
                  }`}
                >
                  {c}
                </button>
              ))}
            </div>
          </div>

          <div className="flex-1 overflow-y-auto divide-y divide-slate-800/70 max-h-[680px]">
            {filteredVisits.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-400">No visits match filter.</div>
            ) : (
              filteredVisits.map((visit) => {
                const selected = String(visit._id) === String(selectedVisitId);
                return (
                  <button
                    key={visit._id}
                    type="button"
                    onClick={() => setSelectedVisitId(String(visit._id))}
                    className={`w-full text-left p-3.5 transition space-y-1.5 ${
                      selected
                        ? "bg-indigo-600/15 border-l-2 border-l-indigo-400"
                        : "hover:bg-slate-800/50"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-semibold text-white truncate">
                        {visit.patientName || "Patient"}
                      </span>
                      <span
                        className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${getStatusStyle(
                          visit.status
                        )}`}
                      >
                        {visit.status || "IN_PROGRESS"}
                      </span>
                    </div>

                    <div className="text-xs text-slate-400 truncate">
                      {visit.visitType || "Primary Care Follow-up"} · {visit.targetLanguage || "en-IN"}
                    </div>

                    <div className="flex items-center justify-between pt-0.5">
                      <span
                        className={`rounded border px-2 py-0.5 text-[10px] font-medium ${getConsentStyle(
                          visit.consentStatus
                        )}`}
                      >
                        {visit.consentStatus || "PENDING"}
                      </span>
                      <span className="text-[11px] text-slate-400">
                        SOAP Score: <strong className="text-slate-200">{visit.qualityScore ?? 0}</strong>
                      </span>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </aside>

        {/* Right Main Panel: Active Visit Context + Interactive Tabs */}
        <main className="lg:col-span-8 rounded-2xl border border-slate-800 bg-slate-900/70 flex flex-col overflow-hidden">
          {/* Active Consultation Header Block */}
          <div className="p-4 border-b border-slate-800 bg-slate-900 flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-base font-semibold text-white">
                  {activeVisit ? activeVisit.patientName || "Patient" : "No Consultation Selected"}
                </h2>
                {activeVisit && (
                  <span
                    className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${getConsentStyle(
                      activeVisit.consentStatus
                    )}`}
                  >
                    Consent: {activeVisit.consentStatus}
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-400 mt-0.5">
                {activeVisit
                  ? `ID: ${activeVisit._id} · Call: ${activeVisit.callId || "—"} · Session: ${
                      liveSession ? "Live in Memory" : "Persisted / Idle"
                    }`
                  : "Select a consultation from the left list."}
              </p>
            </div>

            {activeVisit && typeof onOpenVisit === "function" && (
              <button
                type="button"
                onClick={() => onOpenVisit(activeVisit._id)}
                className="rounded-lg border border-slate-700 bg-slate-800 hover:bg-slate-700 px-3 py-1.5 text-xs font-medium text-white transition"
              >
                Open Doctor Workspace →
              </button>
            )}
          </div>

          {/* Interactive Tab Strip */}
          <div className="px-4 pt-2 border-b border-slate-800 bg-slate-950/50 flex flex-wrap gap-1.5">
            {TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setActiveTab(t.id)}
                className={`px-3.5 py-2 text-xs font-medium rounded-t-lg border-b-2 transition ${
                  activeTab === t.id
                    ? "border-indigo-400 bg-slate-900 text-white"
                    : "border-transparent text-slate-400 hover:text-slate-200"
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          {/* Tab Content Blocks */}
          <div className="p-4 flex-1 overflow-y-auto max-h-[630px] space-y-4">
            {/* TAB 1: OVERVIEW & BLOCKS */}
            {activeTab === "overview" && (
              <div className="space-y-4">
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  <MetricBlock
                    title="Total Visits"
                    value={analytics.totalVisits ?? visits.length}
                    subtitle="Jump to audit logs"
                    accent="slate"
                    onClick={() => {
                      setScopeToVisit(false);
                      setActiveTab("audit");
                    }}
                  />
                  <MetricBlock
                    title="Dual Consent"
                    value={analytics.dualConsentCount ?? 0}
                    subtitle="Granted consultations"
                    accent="emerald"
                    onClick={() => {
                      setVisitConsentFilter("GRANTED");
                      setActiveTab("consent");
                    }}
                  />
                  <MetricBlock
                    title="Approved SOAP"
                    value={analytics.approvedSoapCount ?? 0}
                    subtitle={`Avg score: ${analytics.avgQualityScore ?? 0}`}
                    accent="indigo"
                    onClick={() => setActiveTab("soap")}
                  />
                  <MetricBlock
                    title="Purged / Revoked"
                    value={analytics.revokedConsentCount ?? analytics.zeroStoragePurgedCount ?? 0}
                    subtitle="Zero-storage actions"
                    accent="rose"
                    onClick={() => setActiveTab("consent")}
                  />
                </div>

                {/* Modular Status Blocks */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                  <div className="rounded-2xl border border-slate-800 bg-slate-950/75 p-4 space-y-2.5">
                    <div className="font-semibold text-white">Selected Consultation Block</div>
                    {activeVisit ? (
                      <>
                        <div className="flex justify-between text-slate-400">
                          <span>Workflow Status</span>
                          <span className="text-slate-100 font-medium">{activeVisit.status}</span>
                        </div>
                        <div className="flex justify-between text-slate-400">
                          <span>AI Fallback Triggered</span>
                          <span className="text-slate-100 font-medium">
                            {activeVisit.aiFallbackUsed ? "Yes" : "No"}
                          </span>
                        </div>
                        <div className="flex justify-between text-slate-400">
                          <span>Subtitles / Turns</span>
                          <span className="text-slate-100 font-medium">
                            {(activeVisit.subtitles || []).length} / {(activeVisit.dialogues || []).length}
                          </span>
                        </div>
                        <div className="pt-2 flex flex-wrap gap-2">
                          <button
                            type="button"
                            onClick={() => setActiveTab("soap")}
                            className="rounded-lg bg-indigo-600/20 border border-indigo-500/40 px-3 py-1.5 text-indigo-200 hover:bg-indigo-600/30"
                          >
                            Inspect SOAP
                          </button>
                          <button
                            type="button"
                            onClick={() => setActiveTab("stream")}
                            className="rounded-lg bg-slate-800 border border-slate-700 px-3 py-1.5 text-slate-200 hover:bg-slate-700"
                          >
                            Watch Live Stream
                          </button>
                        </div>
                      </>
                    ) : (
                      <p className="text-slate-400">Select a visit to view details.</p>
                    )}
                  </div>

                  <div className="rounded-2xl border border-slate-800 bg-slate-950/75 p-4 space-y-2.5">
                    <div className="font-semibold text-white">Live Transcript Snippet</div>
                    <pre className="rounded-xl bg-slate-900 p-3 text-[11px] text-slate-300 whitespace-pre-wrap max-h-36 overflow-y-auto">
                      {activeVisit?.transcript ||
                        activeVisit?.dialogueSummary ||
                        "No transcript stored (either pending audio or purged under zero-storage consent)."}
                    </pre>
                  </div>
                </div>
              </div>
            )}

            {/* TAB 2: AUDIT EXPLORER */}
            {activeTab === "audit" && (
              <div className="space-y-3 text-xs">
                <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-slate-800 bg-slate-950/70 p-3">
                  <input
                    type="text"
                    value={logQuery}
                    onChange={(e) => setLogQuery(e.target.value)}
                    placeholder="Search audit events, actor ID, or details..."
                    className="flex-1 min-w-[180px] rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-white placeholder:text-slate-500 focus:border-indigo-500 focus:outline-none"
                  />

                  <select
                    value={actionFilter}
                    onChange={(e) => setActionFilter(e.target.value)}
                    className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-slate-200"
                  >
                    {actionOptions.map((opt) => (
                      <option key={opt} value={opt}>
                        {opt === "ALL" ? "All Actions" : opt}
                      </option>
                    ))}
                  </select>

                  <button
                    type="button"
                    onClick={() => setScopeToVisit((s) => !s)}
                    className={`rounded-lg border px-2.5 py-1.5 font-medium transition ${
                      scopeToVisit
                        ? "border-indigo-500/40 bg-indigo-500/15 text-indigo-200"
                        : "border-slate-700 bg-slate-900 text-slate-400"
                    }`}
                  >
                    {scopeToVisit ? "Scoped: Selected Visit" : "Scoped: All Visits"}
                  </button>
                </div>

                <div className="flex flex-wrap gap-1.5">
                  {ROLE_FILTERS.map((r) => (
                    <button
                      key={r}
                      type="button"
                      onClick={() => setRoleFilter(r)}
                      className={`rounded-full px-3 py-1 text-[11px] font-medium ${
                        roleFilter === r
                          ? "bg-indigo-600 text-white"
                          : "bg-slate-800 text-slate-400 hover:text-slate-200"
                      }`}
                    >
                      Role: {r}
                    </button>
                  ))}
                </div>

                {filteredLogs.length === 0 ? (
                  <div className="rounded-2xl border border-dashed border-slate-800 p-8 text-center text-slate-400">
                    No matching audit events.
                  </div>
                ) : (
                  <div className="space-y-2">
                    {filteredLogs.map((log, idx) => {
                      const key = String(log._id || `${log.action}-${idx}`);
                      const isOpen = Boolean(expandedLogIds[key]);
                      return (
                        <div
                          key={key}
                          className="rounded-xl border border-slate-800 bg-slate-950/80 overflow-hidden"
                        >
                          <button
                            type="button"
                            onClick={() => toggleLogRow(key)}
                            className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-left hover:bg-slate-900/60"
                          >
                            <div className="min-w-0 flex flex-wrap items-center gap-2">
                              <span className="rounded-md bg-indigo-500/15 border border-indigo-500/30 px-2 py-0.5 text-[11px] font-medium text-indigo-200">
                                {log.action}
                              </span>
                              <span className="text-slate-200 truncate">{log.details || "—"}</span>
                            </div>
                            <div className="flex items-center gap-2 text-[11px] text-slate-400 shrink-0">
                              <span className="uppercase rounded bg-slate-800 px-1.5 py-0.5 text-[10px]">
                                {log.actorRole || "system"}
                              </span>
                              <span>{formatClock(log.createdAt || log.timestamp)}</span>
                              <span>{isOpen ? "▲" : "▼"}</span>
                            </div>
                          </button>

                          {isOpen && (
                            <div className="border-t border-slate-800 bg-slate-900/60 p-3 space-y-2">
                              <div className="flex items-center justify-between text-[11px] text-slate-400">
                                <span>
                                  Actor: <strong className="text-slate-200">{log.actorId || "—"}</strong> ·
                                  Patient: <strong className="text-slate-200">{log.patientName || "—"}</strong>
                                </span>
                                <button
                                  type="button"
                                  onClick={() => copyPayload(key, log)}
                                  className="rounded bg-slate-800 hover:bg-slate-700 px-2 py-1 text-[11px] text-slate-200"
                                >
                                  {copiedId === key ? "Copied!" : "Copy JSON"}
                                </button>
                              </div>
                              <pre className="rounded-lg bg-slate-950 p-2.5 text-[11px] text-slate-300 overflow-x-auto">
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

            {/* TAB 3: SOAP & QUALITY LAB */}
            {activeTab === "soap" && activeVisit && (
              <div className="space-y-4 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-slate-800 bg-slate-950/75 p-3.5">
                  <div className="flex flex-wrap items-center gap-4">
                    <div>
                      Quality Score:{" "}
                      <strong className="text-emerald-300 text-sm">
                        {activeVisit.qualityScore ?? 0}/100
                      </strong>
                    </div>
                    <div>
                      Status: <strong className="text-white">{activeVisit.status}</strong>
                    </div>
                    <div>
                      Fallback:{" "}
                      <strong className="text-amber-300">
                        {activeVisit.aiFallbackUsed ? "Yes" : "No"}
                      </strong>
                    </div>
                  </div>

                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={busyAction === "gen-soap"}
                      onClick={handleGenerateSoap}
                      className="rounded-lg border border-indigo-500/40 bg-indigo-600/20 hover:bg-indigo-600/30 px-3 py-1.5 font-medium text-indigo-200 disabled:opacity-50"
                    >
                      {busyAction === "gen-soap" ? "Generating..." : "Generate Grounded SOAP"}
                    </button>
                    <button
                      type="button"
                      disabled={busyAction === "save-soap"}
                      onClick={() => handleSaveOrApproveSoap(false)}
                      className="rounded-lg border border-slate-700 bg-slate-800 hover:bg-slate-700 px-3 py-1.5 font-medium text-white disabled:opacity-50"
                    >
                      {busyAction === "save-soap" ? "Saving..." : "Save Draft"}
                    </button>
                    <button
                      type="button"
                      disabled={busyAction === "approve-soap"}
                      onClick={() => handleSaveOrApproveSoap(true)}
                      className="rounded-lg bg-emerald-600 hover:bg-emerald-500 px-3 py-1.5 font-medium text-white disabled:opacity-50"
                    >
                      {busyAction === "approve-soap" ? "Approving..." : "Approve SOAP"}
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {[
                    ["subjective", "Subjective (S)"],
                    ["objective", "Objective (O)"],
                    ["assessment", "Assessment (A)"],
                    ["plan", "Plan (P)"],
                  ].map(([field, label]) => (
                    <div
                      key={field}
                      className="rounded-2xl border border-slate-800 bg-slate-950/75 p-3 space-y-1.5"
                    >
                      <label className="block font-semibold text-indigo-300">{label}</label>
                      <textarea
                        rows={4}
                        value={editableSoap[field]}
                        onChange={(e) =>
                          setEditableSoap((prev) => ({ ...prev, [field]: e.target.value }))
                        }
                        className="w-full rounded-lg border border-slate-800 bg-slate-900 p-2 text-xs text-slate-200 focus:border-indigo-500 focus:outline-none"
                      />
                    </div>
                  ))}
                </div>

                <div className="rounded-2xl border border-slate-800 bg-slate-950/75 p-3 space-y-1.5">
                  <label className="block font-semibold text-sky-300">Patient Summary</label>
                  <textarea
                    rows={2}
                    value={editablePatientSummary}
                    onChange={(e) => setEditablePatientSummary(e.target.value)}
                    className="w-full rounded-lg border border-slate-800 bg-slate-900 p-2 text-xs text-slate-200 focus:border-indigo-500 focus:outline-none"
                  />
                </div>

                {/* Interactive Clinician Verification Flags Checklist */}
                <div className="rounded-2xl border border-amber-500/30 bg-amber-500/10 p-3.5 space-y-2">
                  <div className="font-semibold text-amber-200">
                    Clinician Verification Flags ({verifyFlags.length})
                  </div>
                  {verifyFlags.length === 0 ? (
                    <p className="text-amber-100/75">No uncertainty flags detected on this draft.</p>
                  ) : (
                    <div className="space-y-1.5">
                      {verifyFlags.map((flag, idx) => {
                        const text = typeof flag === "string" ? flag : JSON.stringify(flag);
                        const checked = Boolean(checkedFlags[idx]);
                        return (
                          <label
                            key={idx}
                            className="flex items-start gap-2 rounded-lg bg-slate-950/60 p-2 text-amber-100 cursor-pointer"
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() =>
                                setCheckedFlags((prev) => ({ ...prev, [idx]: !prev[idx] }))
                              }
                              className="mt-0.5 rounded border-amber-400"
                            />
                            <span className={checked ? "line-through opacity-60" : ""}>{text}</span>
                          </label>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* TAB 4: CONSENT & PURGE LAB */}
            {activeTab === "consent" && activeVisit && (
              <div className="space-y-4 text-xs">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="rounded-2xl border border-slate-800 bg-slate-950/75 p-3.5">
                    <div className="text-slate-400">Doctor Consent</div>
                    <div className="mt-1 text-sm font-bold text-white">
                      {activeVisit.doctorConsent || "GRANTED"}
                    </div>
                  </div>
                  <div className="rounded-2xl border border-slate-800 bg-slate-950/75 p-3.5">
                    <div className="text-slate-400">Patient Consent</div>
                    <div className="mt-1 text-sm font-bold text-white">
                      {activeVisit.patientConsent || "PENDING"}
                    </div>
                  </div>
                  <div className="rounded-2xl border border-slate-800 bg-slate-950/75 p-3.5">
                    <div className="text-slate-400">Combined State</div>
                    <div className="mt-1 text-sm font-bold text-indigo-300">
                      {activeVisit.consentStatus || "PENDING"}
                    </div>
                  </div>
                </div>

                <div className="rounded-2xl border border-slate-800 bg-slate-950/75 p-4 space-y-3">
                  <div className="font-semibold text-white">Interactive Consent & Purge Controls</div>
                  <p className="text-slate-400">
                    Granting dual consent enables audio chunk processing and SOAP generation.
                    Revoking either party&apos;s consent calls{" "}
                    <code className="text-slate-200">purgeSessionData</code>, wipes persisted
                    transcript/SOAP fields, and broadcasts <code className="text-slate-200">dataPurged</code>.
                  </p>

                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={busyAction === "consent"}
                      onClick={() => handleConsentChange("GRANTED", "GRANTED")}
                      className="rounded-lg bg-emerald-600 hover:bg-emerald-500 px-3.5 py-2 font-medium text-white disabled:opacity-50"
                    >
                      Grant Dual Consent
                    </button>
                    <button
                      type="button"
                      disabled={busyAction === "consent"}
                      onClick={() => handleConsentChange("GRANTED", "PENDING")}
                      className="rounded-lg border border-amber-500/40 bg-amber-500/15 hover:bg-amber-500/25 px-3.5 py-2 font-medium text-amber-200 disabled:opacity-50"
                    >
                      Set Patient Pending
                    </button>
                    <button
                      type="button"
                      disabled={busyAction === "consent"}
                      onClick={() => handleConsentChange("REVOKED", "REVOKED")}
                      className="rounded-lg bg-rose-600 hover:bg-rose-500 px-3.5 py-2 font-medium text-white disabled:opacity-50"
                    >
                      Revoke & Zero-Storage Purge
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* TAB 5: LIVE STREAM */}
            {activeTab === "stream" && (
              <div className="space-y-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-slate-800 bg-slate-950/75 p-3">
                  <div className="flex flex-wrap gap-1.5">
                    {["ALL", "connected", "subtitle", "soapGenerated", "dataPurged", "sessionEnded"].map(
                      (evType) => (
                        <button
                          key={evType}
                          type="button"
                          onClick={() => setStreamEventFilter(evType)}
                          className={`rounded-lg px-2.5 py-1 text-[11px] font-medium ${
                            streamEventFilter === evType
                              ? "bg-indigo-600 text-white"
                              : "bg-slate-800 text-slate-400 hover:text-slate-200"
                          }`}
                        >
                          {evType}
                        </button>
                      )
                    )}
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setStreamPaused((p) => !p)}
                      className="rounded-lg border border-slate-700 bg-slate-800 hover:bg-slate-700 px-3 py-1 text-[11px] font-medium text-white"
                    >
                      {streamPaused ? "Resume Stream" : "Pause Stream"}
                    </button>
                    <button
                      type="button"
                      onClick={() => setStreamEvents([])}
                      className="rounded-lg border border-slate-700 bg-slate-900 hover:bg-slate-800 px-3 py-1 text-[11px] text-slate-300"
                    >
                      Clear
                    </button>
                  </div>
                </div>

                {filteredStreamEvents.length === 0 ? (
                  <div className="rounded-2xl border border-dashed border-slate-800 p-8 text-center text-slate-400">
                    Listening on <code>/api/visits/{selectedVisitId || ":id"}/stream</code>. Events will
                    stream here live.
                  </div>
                ) : (
                  <div className="space-y-2">
                    {filteredStreamEvents.map((ev) => (
                      <div
                        key={ev.id}
                        className="rounded-xl border border-slate-800 bg-slate-950/80 p-3 space-y-1"
                      >
                        <div className="flex items-center justify-between">
                          <span className="font-semibold text-emerald-300">{ev.type}</span>
                          <span className="text-[11px] text-slate-400">{formatClock(ev.timestamp)}</span>
                        </div>
                        <pre className="rounded-lg bg-slate-900 p-2 text-[11px] text-slate-300 overflow-x-auto">
                          {JSON.stringify(ev.data, null, 2)}
                        </pre>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </main>
      </div>
    </div>
  );
}