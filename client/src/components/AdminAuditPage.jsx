import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { apiRequest } from "../api";

const ROLE_OPTIONS = ["ALL", "doctor", "patient", "system"];
const SSE_EVENTS = ["connected", "subtitle", "soapGenerated", "dataPurged", "sessionEnded"];

function formatClock(ts) {
  if (!ts) return "—";
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return String(ts);
  return d.toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function actionPillClass(action = "") {
  const act = String(action).toUpperCase();
  if (act.includes("REVOKED") || act.includes("PURGED")) {
    return "bg-rose-100 text-rose-700 border-rose-200";
  }
  if (act.includes("APPROVED") || act.includes("GRANTED")) {
    return "bg-emerald-100 text-emerald-700 border-emerald-200";
  }
  if (act.includes("SOAP") || act.includes("FALLBACK")) {
    return "bg-violet-100 text-violet-700 border-violet-200";
  }
  return "bg-slate-100 text-slate-700 border-slate-200";
}

export default function AdminAuditPage({ onSwitchToDoctor, onOpenVisit }) {
  const [overview, setOverview] = useState(null);
  const [visits, setVisits] = useState([]);
  const [logs, setLogs] = useState([]);

  const [selectedVisitId, setSelectedVisitId] = useState("");
  const [visitPayload, setVisitPayload] = useState(null);

  const [activeTab, setActiveTab] = useState("matrix"); // "matrix" | "consent" | "soap" | "sse"
  const [search, setSearch] = useState("");
  const [roleFilter, setRoleFilter] = useState("ALL");
  const [actionFilter, setActionFilter] = useState("ALL");
  const [onlySelectedVisit, setOnlySelectedVisit] = useState(false);

  const [expandedId, setExpandedId] = useState(null);
  const [copiedId, setCopiedId] = useState("");
  const [autoPoll, setAutoPoll] = useState(false);
  const [loading, setLoading] = useState(false);
  const [busyKey, setBusyKey] = useState("");
  const [toast, setToast] = useState(null);

  // Consent sandbox state
  const [docConsentDraft, setDocConsentDraft] = useState("GRANTED");
  const [patConsentDraft, setPatConsentDraft] = useState("PENDING");

  // SOAP editor state
  const [soapDraft, setSoapDraft] = useState({
    subjective: "",
    objective: "",
    assessment: "",
    plan: "",
  });
  const [summaryDraft, setSummaryDraft] = useState("");
  const [verifiedFlags, setVerifiedFlags] = useState({});

  // SSE stream state
  const [sseItems, setSseItems] = useState([]);
  const [ssePaused, setSsePaused] = useState(false);
  const [sseFilter, setSseFilter] = useState("ALL");

  const esRef = useRef(null);
  const pausedRef = useRef(false);
  pausedRef.current = ssePaused;

  const showToast = useCallback((kind, text) => {
    setToast({ kind, text });
  }, []);

  const syncTelemetry = useCallback(async () => {
    setLoading(true);
    try {
      const [adminRes, visitsRes, auditRes] = await Promise.all([
        apiRequest("/admin"),
        apiRequest("/visits"),
        apiRequest("/admin/audit?limit=200"),
      ]);

      setOverview(adminRes || null);

      const vList = Array.isArray(visitsRes?.visits)
        ? visitsRes.visits
        : Array.isArray(adminRes?.recentVisits)
          ? adminRes.recentVisits
          : [];
      setVisits(vList);

      const aList = Array.isArray(auditRes?.logs)
        ? auditRes.logs
        : Array.isArray(auditRes)
          ? auditRes
          : [];
      setLogs(aList);

      setSelectedVisitId((prev) => {
        if (prev && vList.some((v) => String(v._id) === String(prev))) return prev;
        return vList[0]?._id ? String(vList[0]._id) : "";
      });
    } catch (err) {
      showToast("err", err?.message || "Failed to load admin telemetry");
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  const syncVisitDetail = useCallback(async (visitId) => {
    if (!visitId) {
      setVisitPayload(null);
      return;
    }
    try {
      const res = await apiRequest(`/visits/${visitId}`);
      setVisitPayload(res || null);
      const v = res?.visit;
      if (v) {
        setDocConsentDraft(v.doctorConsent || "GRANTED");
        setPatConsentDraft(v.patientConsent || "PENDING");
        setSoapDraft({
          subjective: v.soapDraft?.subjective || "",
          objective: v.soapDraft?.objective || "",
          assessment: v.soapDraft?.assessment || "",
          plan: v.soapDraft?.plan || "",
        });
        setSummaryDraft(v.patientSummary || "");
        setVerifiedFlags({});
      }
    } catch {
      setVisitPayload(null);
    }
  }, []);

  useEffect(() => {
    syncTelemetry();
  }, [syncTelemetry]);

  useEffect(() => {
    if (selectedVisitId) syncVisitDetail(selectedVisitId);
  }, [selectedVisitId, syncVisitDetail]);

  useEffect(() => {
    if (!autoPoll) return undefined;
    const timer = setInterval(() => {
      syncTelemetry();
      if (selectedVisitId) syncVisitDetail(selectedVisitId);
    }, 10000);
    return () => clearInterval(timer);
  }, [autoPoll, syncTelemetry, syncVisitDetail, selectedVisitId]);

  useEffect(() => {
    if (esRef.current) {
      esRef.current.close();
      esRef.current = null;
    }
    setSseItems([]);
    if (!selectedVisitId) return undefined;

    const es = new EventSource(`/api/visits/${selectedVisitId}/stream`);
    esRef.current = es;

    const bindEvent = (eventName) => {
      es.addEventListener(eventName, (ev) => {
        if (pausedRef.current) return;
        let parsed = ev.data;
        try {
          parsed = JSON.parse(ev.data);
        } catch {}
        setSseItems((prev) => [
          {
            id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            eventName,
            time: new Date().toISOString(),
            data: parsed,
          },
          ...prev.slice(0, 99),
        ]);
        if (["subtitle", "soapGenerated", "dataPurged", "sessionEnded"].includes(eventName)) {
          syncVisitDetail(selectedVisitId);
          syncTelemetry();
        }
      });
    };

    SSE_EVENTS.forEach(bindEvent);

    return () => {
      es.close();
      esRef.current = null;
    };
  }, [selectedVisitId, syncVisitDetail, syncTelemetry]);

  const analytics = overview?.analytics || overview || {};
  const visit = visitPayload?.visit || null;
  const session = visitPayload?.liveSession || null;

  const actionChoices = useMemo(() => {
    const unique = new Set(logs.map((item) => item.action).filter(Boolean));
    return ["ALL", ...Array.from(unique)];
  }, [logs]);

  const visibleLogs = useMemo(() => {
    const q = search.trim().toLowerCase();
    return logs.filter((entry) => {
      if (onlySelectedVisit && selectedVisitId) {
        const vid = String(entry.visitId || entry.metadata?.visitIdString || "");
        if (vid && vid !== String(selectedVisitId)) return false;
      }
      if (roleFilter !== "ALL" && entry.actorRole !== roleFilter) return false;
      if (actionFilter !== "ALL" && entry.action !== actionFilter) return false;
      if (!q) return true;
      const blob = [
        entry.action,
        entry.details,
        entry.patientName,
        entry.actorId,
        entry.actorRole,
        String(entry.visitId || ""),
      ]
        .join(" ")
        .toLowerCase();
      return blob.includes(q);
    });
  }, [logs, onlySelectedVisit, selectedVisitId, roleFilter, actionFilter, search]);

  const visibleSse = useMemo(() => {
    if (sseFilter === "ALL") return sseItems;
    return sseItems.filter((item) => item.eventName === sseFilter);
  }, [sseItems, sseFilter]);

  const handleCopyJson = async (id, obj) => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(obj, null, 2));
      setCopiedId(id);
      setTimeout(() => setCopiedId(""), 1500);
    } catch {
      showToast("err", "Unable to copy JSON");
    }
  };

  const handleApplyConsent = async (overrideDoctor, overridePatient) => {
    if (!visit?._id) return;
    const nextDoc = overrideDoctor ?? docConsentDraft;
    const nextPat = overridePatient ?? patConsentDraft;
    setBusyKey("consent");
    try {
      await apiRequest(`/visits/${visit._id}/consent`, {
        method: "PATCH",
        body: JSON.stringify({
          doctorConsent: nextDoc,
          patientConsent: nextPat,
          actorRole: "doctor",
          actorId: "admin_command_deck",
        }),
      });
      showToast(
        "ok",
        nextDoc === "REVOKED" || nextPat === "REVOKED"
          ? "Consent revoked & zero-storage session purge triggered"
          : `Consent saved (Doctor: ${nextDoc}, Patient: ${nextPat})`
      );
      await Promise.all([syncVisitDetail(visit._id), syncTelemetry()]);
    } catch (err) {
      showToast("err", err?.message || "Failed to update consent");
    } finally {
      setBusyKey("");
    }
  };

  const handleRegenerateSoap = async () => {
    if (!visit?._id) return;
    setBusyKey("gen-soap");
    try {
      await apiRequest(`/visits/${visit._id}/generate-soap`, {
        method: "POST",
        body: JSON.stringify({ actorId: "admin_command_deck" }),
      });
      showToast("ok", "SOAP draft generated");
      await Promise.all([syncVisitDetail(visit._id), syncTelemetry()]);
    } catch (err) {
      showToast("err", err?.message || "SOAP generation failed");
    } finally {
      setBusyKey("");
    }
  };

  const handleSaveSoap = async (approve = false) => {
    if (!visit?._id) return;
    setBusyKey(approve ? "approve-soap" : "save-soap");
    try {
      await apiRequest(`/visits/${visit._id}/soap`, {
        method: "PATCH",
        body: JSON.stringify({
          soapDraft: {
            ...(visit.soapDraft || {}),
            ...soapDraft,
          },
          patientSummary: summaryDraft,
          approve,
          actorId: "admin_command_deck",
        }),
      });
      showToast("ok", approve ? "SOAP approved" : "SOAP draft updated");
      await Promise.all([syncVisitDetail(visit._id), syncTelemetry()]);
    } catch (err) {
      showToast("err", err?.message || "Failed to save SOAP");
    } finally {
      setBusyKey("");
    }
  };

  const resetAllFilters = () => {
    setSearch("");
    setRoleFilter("ALL");
    setActionFilter("ALL");
    setOnlySelectedVisit(false);
  };

  const flags = Array.isArray(visit?.soapDraft?.verifyFlags) ? visit.soapDraft.verifyFlags : [];

  return (
    <div className="min-h-screen bg-[#F8F7FC] text-slate-900 flex flex-col">
      {/* Top Bar Matching Doctor Portal Header */}
      <header className="sticky top-0 z-20 bg-white border-b border-slate-200/80 px-4 lg:px-8 py-3">
        <div className="max-w-[1380px] mx-auto flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <span className="h-9 w-9 rounded-xl bg-violet-100 border border-violet-200 text-violet-700 font-bold text-sm flex items-center justify-center">
              CA
            </span>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-sm sm:text-[15px] font-bold text-slate-900">
                  Convo Assistant · Audit &amp; Metrics
                </h1>
                <span className="rounded-full bg-violet-100 text-violet-700 px-2.5 py-0.5 text-[10px] font-bold tracking-wide">
                  ADMIN
                </span>
              </div>
              <p className="text-xs text-slate-500">
                Governance console, consent purges, SOAP verification &amp; live stream
              </p>
            </div>
          </div>

          {/* Segmented Switcher & Controls Matching Reference */}
          <div className="flex flex-wrap items-center gap-2">
            {typeof onSwitchToDoctor === "function" && (
              <button
                type="button"
                onClick={onSwitchToDoctor}
                className="rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold px-3.5 py-2 transition"
              >
                Consultation &amp; SOAP
              </button>
            )}

            <span className="rounded-lg bg-[#6D28D9] text-white text-xs font-semibold px-3.5 py-2 shadow-xs">
              Audit &amp; Metrics
            </span>

            <button
              type="button"
              onClick={() => setAutoPoll((p) => !p)}
              className={`rounded-lg border px-3 py-2 text-xs font-semibold transition ${
                autoPoll
                  ? "border-emerald-300 bg-emerald-50 text-emerald-700"
                  : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
              }`}
            >
              {autoPoll ? "Live: 10s" : "Live: Off"}
            </button>

            <button
              type="button"
              onClick={() => {
                syncTelemetry();
                if (selectedVisitId) syncVisitDetail(selectedVisitId);
              }}
              className="rounded-lg border border-violet-200 bg-violet-50/70 hover:bg-violet-100 text-violet-700 text-xs font-semibold px-3.5 py-2 transition"
            >
              {loading ? "Syncing..." : "Sync"}
            </button>
          </div>
        </div>
      </header>

      {toast && (
        <div className="max-w-[1380px] w-full mx-auto px-4 lg:px-8 pt-4">
          <div
            className={`rounded-2xl border px-4 py-3 text-xs font-medium flex items-center justify-between ${
              toast.kind === "err"
                ? "border-rose-200 bg-rose-50 text-rose-800"
                : "border-emerald-200 bg-emerald-50 text-emerald-800"
            }`}
          >
            <span>{toast.text}</span>
            <button type="button" onClick={() => setToast(null)} className="font-semibold underline ml-4">
              Dismiss
            </button>
          </div>
        </div>
      )}

      {/* Main Content */}
      <main className="flex-1 max-w-[1380px] w-full mx-auto px-4 lg:px-8 py-6 space-y-5">
        {/* Metric Summary Cards Row */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="rounded-2xl bg-white border border-slate-200/80 p-4">
            <div className="text-xs font-medium text-slate-500">Total Consultations</div>
            <div className="mt-1 text-2xl font-bold text-slate-900">
              {analytics.totalVisits ?? visits.length}
            </div>
            <div className="mt-1 text-[11px] text-slate-400">Tracked in workspace</div>
          </div>

          <div className="rounded-2xl bg-white border border-slate-200/80 p-4">
            <div className="text-xs font-medium text-slate-500">Dual Consent Granted</div>
            <div className="mt-1 text-2xl font-bold text-emerald-700">
              {analytics.dualConsentCount ?? 0}
            </div>
            <div className="mt-1 text-[11px] text-emerald-600/80">Doctor &amp; patient active</div>
          </div>

          <div className="rounded-2xl bg-white border border-slate-200/80 p-4">
            <div className="text-xs font-medium text-slate-500">Approved SOAP Notes</div>
            <div className="mt-1 text-2xl font-bold text-violet-700">
              {analytics.approvedSoapCount ?? 0}
            </div>
            <div className="mt-1 text-[11px] text-violet-600/80">Signed &amp; archived</div>
          </div>

          <div className="rounded-2xl bg-white border border-slate-200/80 p-4">
            <div className="text-xs font-medium text-slate-500">Zero-Storage Purges</div>
            <div className="mt-1 text-2xl font-bold text-rose-700">
              {analytics.revokedConsentCount ?? analytics.zeroStoragePurgedCount ?? 0}
            </div>
            <div className="mt-1 text-[11px] text-rose-600/80">Consent revoked &amp; cleared</div>
          </div>
        </div>

        {/* Two-Column Card Layout Matching Reference */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          {/* LEFT CARD (4 cols): Filter & Scope Controls */}
          <aside className="lg:col-span-4 rounded-2xl bg-white border border-slate-200/80 p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold text-slate-900">Audit Filters</h2>
              <button
                type="button"
                onClick={resetAllFilters}
                className="text-xs font-semibold text-violet-700 hover:text-violet-900"
              >
                Reset all
              </button>
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-slate-700">
                Consultation / Visit
              </label>
              <select
                value={selectedVisitId}
                onChange={(e) => setSelectedVisitId(e.target.value)}
                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-xs font-medium text-slate-900 focus:border-violet-500 focus:outline-none"
              >
                {visits.length === 0 ? (
                  <option value="">No visits found</option>
                ) : (
                  visits.map((v) => (
                    <option key={v._id} value={v._id}>
                      {v.patientName || "Patient"} · {v.status || "IN_PROGRESS"}
                    </option>
                  ))
                )}
              </select>
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-slate-700">Search Logs</label>
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Action, patient, actor, detail..."
                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-xs text-slate-900 focus:border-violet-500 focus:outline-none"
              />
            </div>

            <div className="space-y-1.5">
              <div className="text-xs font-semibold text-slate-700">Actor Role</div>
              <div className="grid grid-cols-2 gap-2">
                {ROLE_OPTIONS.map((role) => (
                  <button
                    key={role}
                    type="button"
                    onClick={() => setRoleFilter(role)}
                    className={`rounded-xl px-3 py-2 text-xs font-semibold border transition ${
                      roleFilter === role
                        ? "border-[#6D28D9] bg-[#6D28D9] text-white"
                        : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                    }`}
                  >
                    {role === "ALL" ? "All Roles" : role}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-slate-700">Event Action</label>
              <select
                value={actionFilter}
                onChange={(e) => setActionFilter(e.target.value)}
                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-xs font-medium text-slate-900 focus:border-violet-500 focus:outline-none"
              >
                {actionChoices.map((act) => (
                  <option key={act} value={act}>
                    {act === "ALL" ? "All Events" : act}
                  </option>
                ))}
              </select>
            </div>

            <label className="flex items-center justify-between rounded-xl border border-slate-200/90 bg-[#FAF9FF] px-3.5 py-2.5 text-xs cursor-pointer">
              <span className="font-semibold text-slate-700">Scope to selected visit</span>
              <input
                type="checkbox"
                checked={onlySelectedVisit}
                onChange={(e) => setOnlySelectedVisit(e.target.checked)}
                className="rounded border-slate-300 text-[#6D28D9] focus:ring-violet-500"
              />
            </label>

            <div className="pt-2 border-t border-slate-100 space-y-2">
              <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                Quick Views
              </div>
              <button
                type="button"
                onClick={() => {
                  setActionFilter("CONSENT_REVOKED_PURGED");
                  setActiveTab("matrix");
                }}
                className="w-full text-left rounded-xl border border-rose-200 bg-rose-50/60 hover:bg-rose-50 px-3.5 py-2.5 text-xs font-semibold text-rose-700 transition"
              >
                Consent Purges Only
              </button>
              <button
                type="button"
                onClick={() => {
                  setActionFilter("SOAP_APPROVED");
                  setActiveTab("matrix");
                }}
                className="w-full text-left rounded-xl border border-emerald-200 bg-emerald-50/60 hover:bg-emerald-50 px-3.5 py-2.5 text-xs font-semibold text-emerald-700 transition"
              >
                Approved SOAPs Only
              </button>
            </div>
          </aside>

          {/* RIGHT CARD (8 cols): Inspector & Workspace */}
          <section className="lg:col-span-8 rounded-2xl bg-white border border-slate-200/80 overflow-hidden">
            {/* Visit Header Strip */}
            <div className="px-5 py-4 border-b border-slate-200/80 bg-[#FAF9FF] flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-bold text-slate-900">
                    {visit ? visit.patientName || "Patient" : "Select or inspect a visit"}
                  </span>
                  {visit && (
                    <span className="rounded-full bg-violet-100 text-violet-700 px-2.5 py-0.5 text-[11px] font-semibold">
                      Consent: {visit.consentStatus || "PENDING"}
                    </span>
                  )}
                  {visit?.status && (
                    <span
                      className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                        visit.status === "APPROVED"
                          ? "bg-emerald-100 text-emerald-700"
                          : "bg-violet-100 text-violet-700"
                      }`}
                    >
                      {visit.status}
                    </span>
                  )}
                  {session && (
                    <span className="rounded-full bg-emerald-100 text-emerald-800 px-2.5 py-0.5 text-[11px] font-semibold">
                      Live Stream Active
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-500 mt-0.5">
                  {visit
                    ? `ID: ${visit._id} · Quality Score: ${visit.qualityScore ?? 0}/100`
                    : "Choose a consultation from the left card to manage consent, SOAP, or SSE."}
                </p>
              </div>

              {visit && typeof onOpenVisit === "function" && (
                <button
                  type="button"
                  onClick={() => onOpenVisit(visit._id)}
                  className="rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-800 text-xs font-semibold px-3.5 py-2 transition"
                >
                  Open in Doctor Portal
                </button>
              )}
            </div>

            {/* Tab Bar */}
            <div className="px-5 pt-2 border-b border-slate-200/80 flex flex-wrap gap-2 bg-white">
              {[
                { id: "matrix", label: `Audit Matrix (${visibleLogs.length})` },
                { id: "consent", label: "Consent & Zero-Storage" },
                { id: "soap", label: "SOAP & Flags Editor" },
                { id: "sse", label: `Live SSE (${visibleSse.length})` },
              ].map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`px-3.5 py-2.5 text-xs font-semibold border-b-2 transition ${
                    activeTab === tab.id
                      ? "border-[#6D28D9] text-[#6D28D9]"
                      : "border-transparent text-slate-500 hover:text-slate-800"
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <div className="p-5 space-y-4">
              {/* 1. AUDIT MATRIX */}
              {activeTab === "matrix" && (
                <div className="space-y-2.5">
                  {visibleLogs.length === 0 ? (
                    <div className="rounded-2xl border border-dashed border-slate-200 py-12 text-center">
                      <p className="text-sm font-semibold text-slate-700">No matching audit events</p>
                      <p className="text-xs text-slate-500 mt-1">
                        Adjust your role, event, or keyword filters on the left.
                      </p>
                    </div>
                  ) : (
                    visibleLogs.map((log, idx) => {
                      const rowKey = String(log._id || `${log.action}-${idx}`);
                      const expanded = expandedId === rowKey;
                      const rowVisitId = String(log.visitId || log.metadata?.visitIdString || "");

                      return (
                        <div
                          key={rowKey}
                          className="rounded-xl border border-slate-200/90 bg-white overflow-hidden"
                        >
                          <button
                            type="button"
                            onClick={() => setExpandedId(expanded ? null : rowKey)}
                            className="w-full px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-[#FAF9FF] transition"
                          >
                            <div className="flex items-center gap-2.5 min-w-0">
                              <span
                                className={`rounded-full border px-2.5 py-0.5 text-[10px] font-bold uppercase shrink-0 ${actionPillClass(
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
                              <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-700">
                                {log.actorRole || "system"}
                              </span>
                              <span>{formatClock(log.createdAt || log.timestamp)}</span>
                              <span className="text-[10px]">{expanded ? "▲" : "▼"}</span>
                            </div>
                          </button>

                          {expanded && (
                            <div className="border-t border-slate-200/80 bg-[#FAF9FF] px-4 py-3 text-xs space-y-2.5">
                              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600">
                                <div>
                                  Patient: <strong>{log.patientName || "—"}</strong> · Actor:{" "}
                                  <strong>{log.actorId || "—"}</strong> · Visit:{" "}
                                  <strong>{rowVisitId || "—"}</strong>
                                </div>
                                <div className="flex items-center gap-2">
                                  {rowVisitId && (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setSelectedVisitId(rowVisitId);
                                        setOnlySelectedVisit(true);
                                      }}
                                      className="rounded-lg bg-white border border-slate-200 px-2.5 py-1 text-[11px] font-semibold text-violet-700 hover:bg-violet-50"
                                    >
                                      Scope to visit
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() => handleCopyJson(rowKey, log)}
                                    className="rounded-lg bg-white border border-slate-200 px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-100"
                                  >
                                    {copiedId === rowKey ? "Copied" : "Copy JSON"}
                                  </button>
                                </div>
                              </div>

                              <pre className="rounded-xl bg-white border border-slate-200/90 p-3 text-[11px] text-slate-700 overflow-x-auto">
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

              {/* 2. CONSENT & ZERO-STORAGE */}
              {activeTab === "consent" && (
                <div className="space-y-4 text-xs">
                  {!visit ? (
                    <div className="rounded-2xl border border-dashed border-slate-200 py-10 text-center text-slate-500">
                      Select a consultation first.
                    </div>
                  ) : (
                    <>
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                        <div className="rounded-xl border border-slate-200/90 bg-[#FAF9FF] p-3.5">
                          <div className="text-[11px] font-medium text-slate-500">Doctor Consent</div>
                          <div className="mt-1 text-sm font-bold text-slate-900">
                            {visit.doctorConsent || "GRANTED"}
                          </div>
                        </div>
                        <div className="rounded-xl border border-slate-200/90 bg-[#FAF9FF] p-3.5">
                          <div className="text-[11px] font-medium text-slate-500">Patient Consent</div>
                          <div className="mt-1 text-sm font-bold text-slate-900">
                            {visit.patientConsent || "PENDING"}
                          </div>
                        </div>
                        <div className="rounded-xl border border-slate-200/90 bg-[#FAF9FF] p-3.5">
                          <div className="text-[11px] font-medium text-slate-500">Effective State</div>
                          <div className="mt-1 text-sm font-bold text-violet-700">
                            {visit.consentStatus || "PENDING"}
                          </div>
                        </div>
                      </div>

                      <div className="rounded-2xl border border-slate-200/90 p-4 space-y-3.5">
                        <div className="font-bold text-slate-900">Consent State Controls</div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <div className="space-y-1">
                            <label className="block text-[11px] font-semibold text-slate-600">
                              Doctor Consent
                            </label>
                            <select
                              value={docConsentDraft}
                              onChange={(e) => setDocConsentDraft(e.target.value)}
                              className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-medium"
                            >
                              <option value="GRANTED">GRANTED</option>
                              <option value="PENDING">PENDING</option>
                              <option value="REVOKED">REVOKED</option>
                            </select>
                          </div>
                          <div className="space-y-1">
                            <label className="block text-[11px] font-semibold text-slate-600">
                              Patient Consent
                            </label>
                            <select
                              value={patConsentDraft}
                              onChange={(e) => setPatConsentDraft(e.target.value)}
                              className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-medium"
                            >
                              <option value="GRANTED">GRANTED</option>
                              <option value="PENDING">PENDING</option>
                              <option value="REVOKED">REVOKED</option>
                            </select>
                          </div>
                        </div>

                        <div className="flex flex-wrap gap-2 pt-1">
                          <button
                            type="button"
                            disabled={busyKey === "consent"}
                            onClick={() => handleApplyConsent()}
                            className="rounded-xl bg-[#6D28D9] hover:bg-violet-800 text-white font-semibold px-4 py-2 text-xs disabled:opacity-50 transition"
                          >
                            {busyKey === "consent" ? "Saving..." : "Apply Selected Consent"}
                          </button>
                          <button
                            type="button"
                            disabled={busyKey === "consent"}
                            onClick={() => handleApplyConsent("GRANTED", "GRANTED")}
                            className="rounded-xl border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 font-semibold px-3.5 py-2 text-xs disabled:opacity-50 transition"
                          >
                            Grant Dual Consent
                          </button>
                          <button
                            type="button"
                            disabled={busyKey === "consent"}
                            onClick={() => handleApplyConsent("GRANTED", "REVOKED")}
                            className="rounded-xl border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700 font-semibold px-3.5 py-2 text-xs disabled:opacity-50 transition"
                          >
                            Revoke &amp; Purge Session
                          </button>
                        </div>
                      </div>
                    </>
                  )}
                </div>
              )}

              {/* 3. SOAP & FLAGS EDITOR */}
              {activeTab === "soap" && (
                <div className="space-y-4 text-xs">
                  {!visit ? (
                    <div className="rounded-2xl border border-dashed border-slate-200 py-10 text-center text-slate-500">
                      Select a consultation first.
                    </div>
                  ) : (
                    <>
                      {flags.length > 0 && (
                        <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-3.5 space-y-2">
                          <div className="font-bold text-amber-900">Verification Flags</div>
                          <div className="space-y-1.5">
                            {flags.map((flag, i) => {
                              const label = typeof flag === "string" ? flag : flag.message || flag.field || `Flag ${i + 1}`;
                              const checked = Boolean(verifiedFlags[i]);
                              return (
                                <label key={i} className="flex items-center gap-2 text-amber-900 cursor-pointer">
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={(e) =>
                                      setVerifiedFlags((prev) => ({ ...prev, [i]: e.target.checked }))
                                    }
                                    className="rounded border-amber-300 text-[#6D28D9]"
                                  />
                                  <span>{label}</span>
                                </label>
                              );
                            })}
                          </div>
                        </div>
                      )}

                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        {["subjective", "objective", "assessment", "plan"].map((sec) => (
                          <div key={sec} className="space-y-1">
                            <label className="block text-[11px] font-bold uppercase tracking-wide text-slate-600">
                              {sec}
                            </label>
                            <textarea
                              rows={4}
                              value={soapDraft[sec]}
                              onChange={(e) =>
                                setSoapDraft((prev) => ({ ...prev, [sec]: e.target.value }))
                              }
                              className="w-full rounded-xl border border-slate-200 bg-white p-3 text-xs text-slate-900 focus:border-violet-500 focus:outline-none"
                            />
                          </div>
                        ))}
                      </div>

                      <div className="space-y-1">
                        <label className="block text-[11px] font-bold uppercase tracking-wide text-slate-600">
                          Patient Summary
                        </label>
                        <textarea
                          rows={2}
                          value={summaryDraft}
                          onChange={(e) => setSummaryDraft(e.target.value)}
                          className="w-full rounded-xl border border-slate-200 bg-white p-3 text-xs text-slate-900 focus:border-violet-500 focus:outline-none"
                        />
                      </div>

                      <div className="flex flex-wrap gap-2 pt-1">
                        <button
                          type="button"
                          disabled={busyKey === "gen-soap"}
                          onClick={handleRegenerateSoap}
                          className="rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-800 font-semibold px-3.5 py-2 text-xs disabled:opacity-50 transition"
                        >
                          {busyKey === "gen-soap" ? "Generating..." : "Regenerate Draft"}
                        </button>
                        <button
                          type="button"
                          disabled={busyKey === "save-soap"}
                          onClick={() => handleSaveSoap(false)}
                          className="rounded-xl border border-violet-200 bg-violet-50 hover:bg-violet-100 text-violet-700 font-semibold px-3.5 py-2 text-xs disabled:opacity-50 transition"
                        >
                          {busyKey === "save-soap" ? "Saving..." : "Save Draft"}
                        </button>
                        <button
                          type="button"
                          disabled={busyKey === "approve-soap"}
                          onClick={() => handleSaveSoap(true)}
                          className="rounded-xl bg-[#6D28D9] hover:bg-violet-800 text-white font-semibold px-4 py-2 text-xs disabled:opacity-50 transition"
                        >
                          {busyKey === "approve-soap" ? "Approving..." : "Approve SOAP"}
                        </button>
                      </div>
                    </>
                  )}
                </div>
              )}

              {/* 4. LIVE SSE */}
              {activeTab === "sse" && (
                <div className="space-y-3 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap gap-1.5">
                      {["ALL", ...SSE_EVENTS].map((evName) => (
                        <button
                          key={evName}
                          type="button"
                          onClick={() => setSseFilter(evName)}
                          className={`rounded-lg px-2.5 py-1 text-[11px] font-semibold border transition ${
                            sseFilter === evName
                              ? "border-[#6D28D9] bg-[#6D28D9] text-white"
                              : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                          }`}
                        >
                          {evName}
                        </button>
                      ))}
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setSsePaused((p) => !p)}
                        className="rounded-lg border border-slate-200 bg-white hover:bg-slate-50 px-3 py-1.5 text-[11px] font-semibold text-slate-700"
                      >
                        {ssePaused ? "Resume" : "Pause"}
                      </button>
                      <button
                        type="button"
                        onClick={() => setSseItems([])}
                        className="rounded-lg border border-slate-200 bg-white hover:bg-slate-50 px-3 py-1.5 text-[11px] font-semibold text-slate-700"
                      >
                        Clear
                      </button>
                    </div>
                  </div>

                  {visibleSse.length === 0 ? (
                    <div className="rounded-2xl border border-dashed border-slate-200 py-10 text-center text-slate-500">
                      No SSE stream events received yet for this visit.
                    </div>
                  ) : (
                    <div className="space-y-2 max-h-[420px] overflow-y-auto pr-1">
                      {visibleSse.map((item) => (
                        <div
                          key={item.id}
                          className="rounded-xl border border-slate-200/90 bg-[#FAF9FF] p-3 space-y-1.5"
                        >
                          <div className="flex items-center justify-between">
                            <span className="rounded-full bg-violet-100 text-violet-700 px-2.5 py-0.5 text-[10px] font-bold">
                              {item.eventName}
                            </span>
                            <span className="text-[11px] text-slate-500">{formatClock(item.time)}</span>
                          </div>
                          <pre className="rounded-lg bg-white border border-slate-200/80 p-2.5 text-[11px] text-slate-700 overflow-x-auto">
                            {typeof item.data === "string"
                              ? item.data
                              : JSON.stringify(item.data, null, 2)}
                          </pre>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          </section>
        </div>
      </main>
    </div>
  );
}