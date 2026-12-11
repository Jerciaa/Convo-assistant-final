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
    return "bg-rose-50 text-rose-700 border-rose-200";
  }
  if (act.includes("APPROVED") || act.includes("GRANTED")) {
    return "bg-emerald-50 text-emerald-700 border-emerald-200";
  }
  if (act.includes("SOAP")) {
    return "bg-violet-50 text-violet-700 border-violet-200";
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
  const [toast, setToast] = useState(null); // { kind: "ok" | "err", text: string }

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
    <div className="min-h-screen bg-[#F6F5FB] text-slate-900 flex flex-col">
      {/* Top Command Ribbon */}
      <header className="sticky top-0 z-20 bg-white/95 backdrop-blur border-b border-slate-200/90 px-4 lg:px-6 py-3">
        <div className="max-w-[1440px] mx-auto flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <span className="h-9 w-9 rounded-xl bg-violet-600 text-white font-bold text-sm flex items-center justify-center">
              CA
            </span>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-sm sm:text-base font-bold text-slate-900">
                  Convo Assistant · Governance &amp; Audit Deck
                </h1>
                <span className="rounded-full bg-violet-100 text-violet-700 px-2 py-0.5 text-[10px] font-semibold">
                  ADMIN
                </span>
              </div>
              <p className="text-[11px] text-slate-500">
                Real-time audit explorer, zero-storage consent purges, and SOAP verification
              </p>
            </div>
          </div>

          {/* Live Metric Pills */}
          <div className="hidden xl:flex items-center gap-2 text-xs">
            <div className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1">
              <span className="text-slate-500">Visits: </span>
              <strong className="text-slate-900">{analytics.totalVisits ?? visits.length}</strong>
            </div>
            <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 px-2.5 py-1">
              <span className="text-emerald-700">Dual Consent: </span>
              <strong className="text-emerald-900">{analytics.dualConsentCount ?? 0}</strong>
            </div>
            <div className="rounded-lg border border-violet-200 bg-violet-50/70 px-2.5 py-1">
              <span className="text-violet-700">Approved SOAP: </span>
              <strong className="text-violet-900">{analytics.approvedSoapCount ?? 0}</strong>
            </div>
            <div className="rounded-lg border border-rose-200 bg-rose-50/70 px-2.5 py-1">
              <span className="text-rose-700">Purged: </span>
              <strong className="text-rose-900">
                {analytics.revokedConsentCount ?? analytics.zeroStoragePurgedCount ?? 0}
              </strong>
            </div>
          </div>

          {/* Action Controls */}
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setAutoPoll((p) => !p)}
              className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition ${
                autoPoll
                  ? "border-emerald-300 bg-emerald-50 text-emerald-700"
                  : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
              }`}
            >
              {autoPoll ? "Live Poll: 10s" : "Live Poll: Off"}
            </button>

            <button
              type="button"
              onClick={() => {
                syncTelemetry();
                if (selectedVisitId) syncVisitDetail(selectedVisitId);
              }}
              className="rounded-lg bg-violet-600 hover:bg-violet-700 text-white text-xs font-semibold px-3 py-1.5 transition"
            >
              {loading ? "Syncing..." : "Sync"}
            </button>

            {typeof onSwitchToDoctor === "function" && (
              <button
                type="button"
                onClick={onSwitchToDoctor}
                className="rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-800 text-xs font-semibold px-3 py-1.5 transition"
              >
                Doctor Portal
              </button>
            )}
          </div>
        </div>
      </header>

      {toast && (
        <div className="max-w-[1440px] w-full mx-auto px-4 lg:px-6 pt-3">
          <div
            className={`rounded-xl border px-4 py-2.5 text-xs font-medium flex items-center justify-between ${
              toast.kind === "err"
                ? "border-rose-200 bg-rose-50 text-rose-800"
                : "border-emerald-200 bg-emerald-50 text-emerald-800"
            }`}
          >
            <span>{toast.text}</span>
            <button type="button" onClick={() => setToast(null)} className="underline ml-4">
              Dismiss
            </button>
          </div>
        </div>
      )}

      {/* Main Layout: Left Filter Rail + Right Interactive Console */}
      <div className="flex-1 max-w-[1440px] w-full mx-auto px-4 lg:px-6 py-5 grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* LEFT RAIL (3 cols) */}
        <aside className="lg:col-span-3 rounded-2xl bg-white border border-slate-200/90 p-4 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-xs font-bold uppercase tracking-wider text-slate-500">
              Filter &amp; Scope Rail
            </h2>
            <button
              type="button"
              onClick={resetAllFilters}
              className="text-[11px] font-semibold text-violet-600 hover:text-violet-800"
            >
              Reset
            </button>
          </div>

          <div className="space-y-1">
            <label className="block text-xs font-semibold text-slate-700">Target Consultation</label>
            <select
              value={selectedVisitId}
              onChange={(e) => setSelectedVisitId(e.target.value)}
              className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-900 focus:border-violet-500 focus:bg-white focus:outline-none"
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

          <div className="space-y-1">
            <label className="block text-xs font-semibold text-slate-700">Keyword Search</label>
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Action, patient, actor, detail..."
              className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-900 focus:border-violet-500 focus:bg-white focus:outline-none"
            />
          </div>

          <div className="space-y-1.5">
            <div className="text-xs font-semibold text-slate-700">Actor Role</div>
            <div className="grid grid-cols-2 gap-1.5">
              {ROLE_OPTIONS.map((role) => (
                <button
                  key={role}
                  type="button"
                  onClick={() => setRoleFilter(role)}
                  className={`rounded-lg px-2.5 py-1.5 text-xs font-medium border transition ${
                    roleFilter === role
                      ? "border-violet-600 bg-violet-600 text-white"
                      : "border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100"
                  }`}
                >
                  {role === "ALL" ? "All Roles" : role}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-1">
            <label className="block text-xs font-semibold text-slate-700">Event Type</label>
            <select
              value={actionFilter}
              onChange={(e) => setActionFilter(e.target.value)}
              className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-900 focus:border-violet-500 focus:bg-white focus:outline-none"
            >
              {actionChoices.map((act) => (
                <option key={act} value={act}>
                  {act === "ALL" ? "All Events" : act}
                </option>
              ))}
            </select>
          </div>

          <label className="flex items-center justify-between rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2 text-xs cursor-pointer">
            <span className="font-medium text-slate-700">Only selected visit</span>
            <input
              type="checkbox"
              checked={onlySelectedVisit}
              onChange={(e) => setOnlySelectedVisit(e.target.checked)}
              className="rounded border-slate-300 text-violet-600 focus:ring-violet-500"
            />
          </label>

          {/* Quick Jump Presets */}
          <div className="pt-1 border-t border-slate-100 space-y-1.5">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              Quick Presets
            </div>
            <button
              type="button"
              onClick={() => {
                setActionFilter("CONSENT_REVOKED_PURGED");
                setActiveTab("matrix");
              }}
              className="w-full text-left rounded-lg border border-rose-200/80 bg-rose-50/50 hover:bg-rose-50 px-3 py-2 text-xs font-medium text-rose-700 transition"
            >
              Show Consent Purges
            </button>
            <button
              type="button"
              onClick={() => {
                setActionFilter("SOAP_APPROVED");
                setActiveTab("matrix");
              }}
              className="w-full text-left rounded-lg border border-emerald-200/80 bg-emerald-50/50 hover:bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-700 transition"
            >
              Show Approved SOAPs
            </button>
          </div>
        </aside>

        {/* RIGHT WORKSPACE (9 cols) */}
        <section className="lg:col-span-9 rounded-2xl bg-white border border-slate-200/90 overflow-hidden flex flex-col">
          {/* Selected Visit Summary Strip */}
          <div className="px-5 py-3.5 border-b border-slate-200/80 bg-[#FAF9FF] flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <span className="text-sm font-bold text-slate-900">
                  {visit ? visit.patientName || "Patient" : "No Consultation Selected"}
                </span>
                {visit && (
                  <span className="rounded-full border border-violet-200 bg-white px-2.5 py-0.5 text-[11px] font-semibold text-violet-700">
                    Consent: {visit.consentStatus || "PENDING"}
                  </span>
                )}
                {session && (
                  <span className="rounded-full bg-emerald-100 text-emerald-800 px-2 py-0.5 text-[10px] font-semibold">
                    Live Session
                  </span>
                )}
              </div>
              <p className="text-[11px] text-slate-500 mt-0.5">
                {visit
                  ? `Visit ID: ${visit._id} · Status: ${visit.status} · Quality: ${visit.qualityScore ?? 0}/100`
                  : "Choose a visit from the left rail to inspect SOAP and consent controls."}
              </p>
            </div>

            {visit && typeof onOpenVisit === "function" && (
              <button
                type="button"
                onClick={() => onOpenVisit(visit._id)}
                className="rounded-lg border border-violet-200 bg-white hover:bg-violet-50 text-violet-700 text-xs font-semibold px-3 py-1.5 transition"
              >
                Open in Doctor Portal →
              </button>
            )}
          </div>

          {/* Interactive Mode Tabs */}
          <div className="px-5 pt-2.5 border-b border-slate-200/80 flex flex-wrap gap-1.5 bg-white">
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
                className={`px-3.5 py-2 text-xs font-semibold border-b-2 transition ${
                  activeTab === tab.id
                    ? "border-violet-600 text-violet-700"
                    : "border-transparent text-slate-500 hover:text-slate-800"
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {/* Tab Panels */}
          <div className="p-5 space-y-4">
            {/* 1. AUDIT MATRIX */}
            {activeTab === "matrix" && (
              <div className="space-y-2">
                {visibleLogs.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-slate-200 py-10 text-center text-xs text-slate-500">
                    No audit entries match your filters.
                  </div>
                ) : (
                  visibleLogs.map((log, idx) => {
                    const rowKey = String(log._id || `${log.action}-${idx}`);
                    const expanded = expandedId === rowKey;
                    const rowVisitId = String(log.visitId || log.metadata?.visitIdString || "");

                    return (
                      <div
                        key={rowKey}
                        className="rounded-xl border border-slate-200/80 bg-white overflow-hidden"
                      >
                        <button
                          type="button"
                          onClick={() => setExpandedId(expanded ? null : rowKey)}
                          className="w-full px-4 py-2.5 flex items-center justify-between gap-3 text-left hover:bg-slate-50 transition"
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <span
                              className={`rounded-md border px-2 py-0.5 text-[10px] font-bold uppercase shrink-0 ${actionPillClass(
                                log.action
                              )}`}
                            >
                              {log.action}
                            </span>
                            <span className="text-xs font-medium text-slate-800 truncate">
                              {log.details || "—"}
                            </span>
                          </div>

                          <div className="flex items-center gap-3 text-[11px] text-slate-500 shrink-0">
                            <span className="font-semibold uppercase text-slate-600">
                              {log.actorRole || "system"}
                            </span>
                            <span>{formatClock(log.createdAt || log.timestamp)}</span>
                            <span>{expanded ? "▲" : "▼"}</span>
                          </div>
                        </button>

                        {expanded && (
                          <div className="border-t border-slate-200/80 bg-slate-50/70 px-4 py-3 text-xs space-y-2">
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
                                    className="rounded bg-white border border-slate-200 px-2 py-1 text-[11px] font-medium text-violet-700 hover:bg-violet-50"
                                  >
                                    Scope to visit
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => handleCopyJson(rowKey, log)}
                                  className="rounded bg-white border border-slate-200 px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100"
                                >
                                  {copiedId === rowKey ? "Copied" : "Copy JSON"}
                                </button>
                              </div>
                            </div>

                            <pre className="rounded-lg bg-white border border-slate-200/80 p-2.5 text-[11px] text-slate-700 overflow-x-auto">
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
                  <div className="rounded-xl border border-dashed border-slate-200 py-8 text-center text-slate-500">
                    Select a consultation first.
                  </div>
                ) : (
                  <>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-3.5">
                        <div className="text-[11px] text-slate-500">Doctor Consent</div>
                        <div className="mt-1 text-sm font-bold text-slate-900">
                          {visit.doctorConsent || "GRANTED"}
                        </div>
                      </div>
                      <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-3.5">
                        <div className="text-[11px] text-slate-500">Patient Consent</div>
                        <div className="mt-1 text-sm font-bold text-slate-900">
                          {visit.patientConsent || "PENDING"}
                        </div>
                      </div>
                      <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-3.5">
                        <div className="text-[11px] text-slate-500">Effective State</div>
                        <div className="mt-1 text-sm font-bold text-violet-700">
                          {visit.consentStatus || "PENDING"}
                        </div>
                      </div>
                    </div>

                    <div className="rounded-xl border border-slate-200 p-4 space-y-3">
                      <div className="font-bold text-slate-900">Consent State Controls</div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div className="space-y-1">
                          <label className="block text-[11px] font-semibold text-slate-600">
                            Doctor Consent
                          </label>
                          <select
                            value={docConsentDraft}
                            onChange={(e) => setDocConsentDraft(e.target.value)}
                            className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs"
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
                            className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs"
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
                          className="rounded-lg bg-violet-600 hover:bg-violet-700 text-white font-semibold px-3.5 py-2 text-xs disabled:opacity-50"
                        >
                          {busyKey === "consent" ? "Saving..." : "Apply Selected Consent"}
                        </button>
                        <button
                          type="button"
                          disabled={busyKey === "consent"}
                          onClick={() => handleApplyConsent("GRANTED", "GRANTED")}
                          className="rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold px-3.5 py-2 text-xs disabled:opacity-50"
                        >
                          Grant Dual Consent
                        </button>
                        <button
                          type="button"
                          disabled={busyKey === "consent"}
                          onClick={() => handleApplyConsent("REVOKED", "REVOKED")}
                          className="rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-semibold px-3.5 py-2 text-xs disabled:opacity-50"
                        >
                          Revoke &amp; Purge Zero-Storage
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
                  <div className="rounded-xl border border-dashed border-slate-200 py-8 text-center text-slate-500">
                    Select a consultation first.
                  </div>
                ) : (
                  <>
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50/70 px-4 py-2.5">
                      <div className="flex flex-wrap gap-3">
                        <span>
                          Status: <strong>{visit.status}</strong>
                        </span>
                        <span>
                          Score: <strong className="text-violet-700">{visit.qualityScore ?? 0}/100</strong>
                        </span>
                        <span>
                          Fallback: <strong>{visit.aiFallbackUsed ? "Yes" : "No"}</strong>
                        </span>
                      </div>

                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          disabled={busyKey === "gen-soap"}
                          onClick={handleRegenerateSoap}
                          className="rounded-lg border border-violet-200 bg-white hover:bg-violet-50 text-violet-700 font-semibold px-3 py-1.5 text-xs disabled:opacity-50"
                        >
                          {busyKey === "gen-soap" ? "Generating..." : "Regenerate SOAP"}
                        </button>
                        <button
                          type="button"
                          disabled={busyKey === "save-soap"}
                          onClick={() => handleSaveSoap(false)}
                          className="rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-slate-800 font-semibold px-3 py-1.5 text-xs disabled:opacity-50"
                        >
                          {busyKey === "save-soap" ? "Saving..." : "Save Draft"}
                        </button>
                        <button
                          type="button"
                          disabled={busyKey === "approve-soap"}
                          onClick={() => handleSaveSoap(true)}
                          className="rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold px-3 py-1.5 text-xs disabled:opacity-50"
                        >
                          {busyKey === "approve-soap" ? "Approving..." : "Approve SOAP"}
                        </button>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      {[
                        ["subjective", "Subjective (S)"],
                        ["objective", "Objective (O)"],
                        ["assessment", "Assessment (A)"],
                        ["plan", "Plan (P)"],
                      ].map(([key, label]) => (
                        <div key={key} className="rounded-xl border border-slate-200 p-3 space-y-1">
                          <label className="block font-bold text-slate-800">{label}</label>
                          <textarea
                            rows={3}
                            value={soapDraft[key]}
                            onChange={(e) =>
                              setSoapDraft((prev) => ({ ...prev, [key]: e.target.value }))
                            }
                            className="w-full rounded-lg border border-slate-200 bg-slate-50 p-2 text-xs text-slate-800 focus:border-violet-500 focus:bg-white focus:outline-none"
                          />
                        </div>
                      ))}
                    </div>

                    <div className="rounded-xl border border-slate-200 p-3 space-y-1">
                      <label className="block font-bold text-slate-800">Patient Summary</label>
                      <textarea
                        rows={2}
                        value={summaryDraft}
                        onChange={(e) => setSummaryDraft(e.target.value)}
                        className="w-full rounded-lg border border-slate-200 bg-slate-50 p-2 text-xs text-slate-800 focus:border-violet-500 focus:bg-white focus:outline-none"
                      />
                    </div>

                    {flags.length > 0 && (
                      <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-3 space-y-1.5">
                        <div className="font-bold text-amber-900">
                          Clinician Verification Flags ({flags.length})
                        </div>
                        {flags.map((fl, i) => {
                          const label = typeof fl === "string" ? fl : JSON.stringify(fl);
                          const done = Boolean(verifiedFlags[i]);
                          return (
                            <label
                              key={i}
                              className="flex items-center gap-2 text-amber-900 cursor-pointer"
                            >
                              <input
                                type="checkbox"
                                checked={done}
                                onChange={() =>
                                  setVerifiedFlags((prev) => ({ ...prev, [i]: !prev[i] }))
                                }
                              />
                              <span className={done ? "line-through opacity-60" : ""}>{label}</span>
                            </label>
                          );
                        })}
                      </div>
                    )}
                  </>
                )}
              </div>
            )}

            {/* 4. LIVE SSE STREAM */}
            {activeTab === "sse" && (
              <div className="space-y-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap gap-1.5">
                    {["ALL", ...SSE_EVENTS].map((evName) => (
                      <button
                        key={evName}
                        type="button"
                        onClick={() => setSseFilter(evName)}
                        className={`rounded-lg px-2.5 py-1 text-[11px] font-medium border transition ${
                          sseFilter === evName
                            ? "border-violet-600 bg-violet-600 text-white"
                            : "border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100"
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
                      className="rounded-lg border border-slate-200 bg-white hover:bg-slate-50 px-3 py-1 text-[11px] font-semibold"
                    >
                      {ssePaused ? "Resume" : "Pause"}
                    </button>
                    <button
                      type="button"
                      onClick={() => setSseItems([])}
                      className="rounded-lg border border-slate-200 bg-white hover:bg-slate-50 px-3 py-1 text-[11px]"
                    >
                      Clear
                    </button>
                  </div>
                </div>

                {visibleSse.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-slate-200 py-8 text-center text-slate-500">
                    No SSE events captured yet for visit {selectedVisitId || "—"}.
                  </div>
                ) : (
                  <div className="space-y-2">
                    {visibleSse.map((item) => (
                      <div
                        key={item.id}
                        className="rounded-xl border border-slate-200 bg-slate-50/50 p-3 space-y-1"
                      >
                        <div className="flex items-center justify-between">
                          <span className="font-bold text-violet-700">{item.eventName}</span>
                          <span className="text-[11px] text-slate-400">{formatClock(item.time)}</span>
                        </div>
                        <pre className="rounded-lg bg-white border border-slate-200/80 p-2 text-[11px] text-slate-700 overflow-x-auto">
                          {JSON.stringify(item.data, null, 2)}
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
    </div>
  );
}