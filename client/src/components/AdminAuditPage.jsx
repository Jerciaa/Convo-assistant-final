import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { apiRequest } from "../api";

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

function SegmentedDonut({ slices, selectedKey, hoveredKey, onHover, onSelect, centerLabel, centerValue }) {
  const size = 210;
  const strokeWidth = 26;
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const total = slices.reduce((acc, s) => acc + Math.max(0, Number(s.count || 0)), 0);

  let cumulative = 0;

  return (
    <div className="relative flex items-center justify-center w-[220px] h-[220px] mx-auto select-none">
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="-rotate-90">
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke="#F3F0FF"
          strokeWidth={strokeWidth}
        />

        {total > 0 &&
          slices.map((slice) => {
            const val = Math.max(0, Number(slice.count || 0));
            if (val === 0) return null;
            const fraction = val / total;
            const gap = slices.filter((x) => x.count > 0).length > 1 ? 5 : 0;
            const dashLength = Math.max(2, fraction * circumference - gap);
            const dashOffset = -(cumulative * circumference);
            cumulative += fraction;

            const isActive = selectedKey === slice.key || hoveredKey === slice.key;

            return (
              <circle
                key={slice.key}
                cx={size / 2}
                cy={size / 2}
                r={radius}
                fill="none"
                stroke={slice.color}
                strokeWidth={isActive ? strokeWidth + 4 : strokeWidth}
                strokeDasharray={`${dashLength} ${circumference}`}
                strokeDashoffset={dashOffset}
                className="cursor-pointer transition-all duration-200"
                opacity={selectedKey && selectedKey !== slice.key && hoveredKey !== slice.key ? 0.55 : 1}
                onMouseEnter={() => onHover(slice.key)}
                onMouseLeave={() => onHover(null)}
                onClick={() => onSelect(selectedKey === slice.key ? null : slice.key)}
              />
            );
          })}
      </svg>

      <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center px-6">
        <span className="text-[10px] font-semibold uppercase tracking-[0.12em] text-slate-400">
          {centerLabel}
        </span>
        <span className="mt-0.5 text-2xl font-bold text-slate-900">{centerValue}</span>
      </div>
    </div>
  );
}

export default function AdminAuditPage({ onOpenVisit }) {
  const [overview, setOverview] = useState(null);
  const [visits, setVisits] = useState([]);
  const [auditLogs, setAuditLogs] = useState([]);
  const [selectedVisitId, setSelectedVisitId] = useState("");
  const [selectedVisitBundle, setSelectedVisitBundle] = useState(null);

  const [selectedCategory, setSelectedCategory] = useState(null);
  const [hoveredCategory, setHoveredCategory] = useState(null);
  const [activeSection, setActiveSection] = useState("audit"); // "audit" | "soap" | "consent" | "stream"

  const [searchText, setSearchText] = useState("");
  const [roleFilter, setRoleFilter] = useState("ALL");
  const [expandedLogId, setExpandedLogId] = useState(null);
  const [liveEvents, setLiveEvents] = useState([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState("");
  const [statusBanner, setStatusBanner] = useState(null);

  const esRef = useRef(null);

  const loadData = useCallback(async () => {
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
      setStatusBanner({ type: "err", message: err?.message || "Failed to load admin data" });
    } finally {
      setLoading(false);
    }
  }, []);

  const loadVisitBundle = useCallback(async (visitId) => {
    if (!visitId) {
      setSelectedVisitBundle(null);
      return;
    }
    try {
      const res = await apiRequest(`/visits/${visitId}`);
      setSelectedVisitBundle(res || null);
    } catch {
      setSelectedVisitBundle(null);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  useEffect(() => {
    if (selectedVisitId) loadVisitBundle(selectedVisitId);
  }, [selectedVisitId, loadVisitBundle]);

  useEffect(() => {
    if (esRef.current) {
      esRef.current.close();
      esRef.current = null;
    }
    setLiveEvents([]);
    if (!selectedVisitId) return undefined;

    const es = new EventSource(`/api/visits/${selectedVisitId}/stream`);
    esRef.current = es;

    const onEvent = (name) => (ev) => {
      let data = ev.data;
      try {
        data = JSON.parse(ev.data);
      } catch {}
      setLiveEvents((prev) => [
        { id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, name, at: new Date().toISOString(), data },
        ...prev.slice(0, 49),
      ]);
      if (["subtitle", "soapGenerated", "dataPurged", "sessionEnded"].includes(name)) {
        loadVisitBundle(selectedVisitId);
        loadData();
      }
    };

    ["connected", "subtitle", "soapGenerated", "dataPurged", "sessionEnded"].forEach((n) => {
      es.addEventListener(n, onEvent(n));
    });

    return () => {
      es.close();
      esRef.current = null;
    };
  }, [selectedVisitId, loadVisitBundle, loadData]);

  const analytics = overview?.analytics || overview || {};
  const activeVisit = selectedVisitBundle?.visit || null;

  // Breakdown rows matching the right-side card stack in the screenshot
  const breakdownItems = useMemo(() => {
    const dualConsent = Number(analytics.dualConsentCount ?? visits.filter((v) => v.consentStatus === "GRANTED").length ?? 0);
    const approvedSoap = Number(analytics.approvedSoapCount ?? visits.filter((v) => v.status === "APPROVED").length ?? 0);
    const pendingReview = Number(analytics.pendingReviewCount ?? visits.filter((v) => v.status === "PENDING_REVIEW").length ?? 0);
    const audioChunks = Number(auditLogs.filter((l) => String(l.action || "").includes("AUDIO")).length ?? 0);
    const purgedRevoked = Number(
      analytics.revokedConsentCount ??
        analytics.zeroStoragePurgedCount ??
        auditLogs.filter((l) => String(l.action || "").includes("REVOKED") || String(l.action || "").includes("PURGED")).length ??
        0
    );
    const fallbacks = Number(analytics.fallbackCount ?? visits.filter((v) => v.aiFallbackUsed).length ?? 0);

    const raw = [
      {
        key: "CONSENT",
        label: "Dual Consent Visits",
        count: dualConsent,
        color: "#7C3AED",
        filterFn: (log) => String(log.action || "").includes("CONSENT"),
      },
      {
        key: "SOAP",
        label: "Approved & Signed SOAP",
        count: approvedSoap,
        color: "#8B5CF6",
        filterFn: (log) => String(log.action || "").includes("SOAP"),
      },
      {
        key: "AUDIO",
        label: "Speaker Audio Chunks",
        count: audioChunks,
        color: "#A78BFA",
        filterFn: (log) => String(log.action || "").includes("AUDIO"),
      },
      {
        key: "REVIEW",
        label: "Pending Clinician Review",
        count: pendingReview,
        color: "#6366F1",
        filterFn: (log) => String(log.action || "").includes("VISIT") || String(log.action || "").includes("SIGNAL"),
      },
      {
        key: "PURGED",
        label: "Zero-Storage Consent Purges",
        count: purgedRevoked,
        color: "#9333EA",
        filterFn: (log) => String(log.action || "").includes("REVOKED") || String(log.action || "").includes("PURGED"),
      },
      {
        key: "FALLBACK",
        label: "AI Fallback Events",
        count: fallbacks,
        color: "#C4B5FD",
        filterFn: (log) => Boolean(log.metadata?.aiFallbackUsed),
      },
    ];

    const sum = raw.reduce((acc, item) => acc + Math.max(0, item.count), 0);
    return raw.map((item) => ({
      ...item,
      percent: sum > 0 ? Math.round((item.count / sum) * 100) : 0,
    }));
  }, [analytics, visits, auditLogs]);

  const totalAllocation = useMemo(() => {
    const explicitTotal = Number(analytics.totalVisits ?? 0);
    if (explicitTotal > 0) return explicitTotal;
    return visits.length;
  }, [analytics, visits]);

  const activeSlice = useMemo(() => {
    const targetKey = hoveredCategory || selectedCategory;
    return breakdownItems.find((b) => b.key === targetKey) || null;
  }, [breakdownItems, hoveredCategory, selectedCategory]);

  const filteredLogs = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return auditLogs.filter((log) => {
      if (roleFilter !== "ALL" && log.actorRole !== roleFilter) return false;
      if (selectedCategory) {
        const cat = breakdownItems.find((b) => b.key === selectedCategory);
        if (cat?.filterFn && !cat.filterFn(log)) return false;
      }
      if (!q) return true;
      return [log.action, log.details, log.patientName, log.actorId, log.actorRole]
        .join(" ")
        .toLowerCase()
        .includes(q);
    });
  }, [auditLogs, roleFilter, selectedCategory, breakdownItems, searchText]);

  const handleRevokePurge = async () => {
    if (!activeVisit?._id) return;
    setBusy("purge");
    try {
      await apiRequest(`/visits/${activeVisit._id}/consent`, {
        method: "PATCH",
        body: JSON.stringify({
          doctorConsent: "REVOKED",
          patientConsent: "REVOKED",
          actorRole: "doctor",
          actorId: "admin_portal",
        }),
      });
      setStatusBanner({
        type: "ok",
        message: `Consent revoked and zero-storage data purged for ${activeVisit.patientName || "visit"}.`,
      });
      await Promise.all([loadVisitBundle(activeVisit._id), loadData()]);
    } catch (err) {
      setStatusBanner({ type: "err", message: err?.message || "Purge failed" });
    } finally {
      setBusy("");
    }
  };

  const handleRegenerateSoap = async () => {
    if (!activeVisit?._id) return;
    setBusy("soap");
    try {
      await apiRequest(`/visits/${activeVisit._id}/generate-soap`, {
        method: "POST",
        body: JSON.stringify({ actorId: "admin_portal" }),
      });
      setStatusBanner({ type: "ok", message: "Grounded SOAP draft generated." });
      setActiveSection("soap");
      await Promise.all([loadVisitBundle(activeVisit._id), loadData()]);
    } catch (err) {
      setStatusBanner({ type: "err", message: err?.message || "SOAP generation failed" });
    } finally {
      setBusy("");
    }
  };

  const avgScore = analytics.avgQualityScore != null ? `${analytics.avgQualityScore}/100` : "—";

  return (
    <div className="min-h-screen bg-[#FAF9FF] text-slate-900">
      {/* Top Light Navigation Strip */}
      <header className="bg-white border-b border-violet-100 px-4 md:px-8 py-3.5 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="h-9 w-9 rounded-full bg-violet-600 text-white flex items-center justify-center text-sm font-bold shadow-sm">
            CA
          </div>
          <div>
            <div className="text-sm font-bold text-violet-950 leading-tight">ClinicalAudit</div>
            <div className="text-[10px] font-semibold tracking-wider uppercase text-violet-500">
              Governance & Telemetry
            </div>
          </div>
        </div>

        <nav className="flex flex-wrap items-center gap-2 text-xs font-medium">
          {[
            { id: "audit", label: "Audit Trail" },
            { id: "soap", label: "SOAP Notes" },
            { id: "consent", label: "Consent & Purge" },
            { id: "stream", label: `Live Stream (${liveEvents.length})` },
          ].map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setActiveSection(item.id)}
              className={`rounded-full px-3.5 py-1.5 transition ${
                activeSection === item.id
                  ? "bg-violet-50 text-violet-700 font-semibold"
                  : "text-slate-600 hover:bg-slate-100"
              }`}
            >
              {item.label}
            </button>
          ))}
        </nav>

        <div className="flex items-center gap-2.5">
          {visits.length > 0 && (
            <select
              value={selectedVisitId}
              onChange={(e) => setSelectedVisitId(e.target.value)}
              className="rounded-full border border-violet-200 bg-violet-50/60 px-3.5 py-1.5 text-xs font-medium text-slate-800 focus:outline-none"
            >
              {visits.map((v) => (
                <option key={v._id} value={v._id}>
                  {v.patientName || "Patient"} · {v.status || "IN_PROGRESS"}
                </option>
              ))}
            </select>
          )}

          <button
            type="button"
            onClick={() => {
              loadData();
              if (selectedVisitId) loadVisitBundle(selectedVisitId);
            }}
            className="rounded-full bg-violet-600 hover:bg-violet-700 text-white text-xs font-semibold px-4 py-1.5 transition"
          >
            {loading ? "Syncing..." : "Refresh"}
          </button>
        </div>
      </header>

      <main className="max-w-6xl mx-auto px-4 md:px-8 py-6 space-y-6">
        {statusBanner && (
          <div
            className={`rounded-2xl border px-4 py-3 text-xs font-medium flex items-center justify-between ${
              statusBanner.type === "err"
                ? "border-rose-200 bg-rose-50 text-rose-700"
                : "border-violet-200 bg-violet-50 text-violet-800"
            }`}
          >
            <span>{statusBanner.message}</span>
            <button
              type="button"
              onClick={() => setStatusBanner(null)}
              className="text-xs underline ml-4"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* PRIMARY CARD: Donut + Stacked Breakdown Rows (Matches Reference Layout) */}
        <section className="rounded-3xl bg-white border border-violet-100/90 shadow-[0_8px_30px_rgba(124,58,237,0.05)] p-6 md:p-8 space-y-6">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="space-y-1.5">
              <span className="inline-block rounded-full bg-violet-100/90 px-3 py-1 text-[11px] font-semibold uppercase tracking-wider text-violet-700">
                Audit Intelligence
              </span>
              <h1 className="text-2xl md:text-3xl font-bold tracking-tight text-slate-900">
                Clinical Audit &amp; Consent Breakdown
              </h1>
              <p className="text-sm text-slate-500">
                Click any category row or donut segment to filter audit records below.
              </p>
            </div>

            <div className="text-left sm:text-right">
              <div className="text-xs text-slate-400">Avg SOAP Quality Score</div>
              <div className="text-2xl font-bold text-slate-900">{avgScore}</div>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-12 gap-8 items-center">
            {/* Left: Segmented Donut */}
            <div className="md:col-span-5 flex flex-col items-center justify-center">
              <SegmentedDonut
                slices={breakdownItems}
                selectedKey={selectedCategory}
                hoveredKey={hoveredCategory}
                onHover={setHoveredCategory}
                onSelect={(key) => {
                  setSelectedCategory(key);
                  setActiveSection("audit");
                }}
                centerLabel={activeSlice ? activeSlice.label.toUpperCase() : "TOTAL VISITS"}
                centerValue={activeSlice ? activeSlice.count : totalAllocation}
              />
            </div>

            {/* Right: Stacked Category Rows */}
            <div className="md:col-span-7 space-y-2.5">
              {breakdownItems.map((row) => {
                const isSelected = selectedCategory === row.key;
                return (
                  <button
                    key={row.key}
                    type="button"
                    onMouseEnter={() => setHoveredCategory(row.key)}
                    onMouseLeave={() => setHoveredCategory(null)}
                    onClick={() => {
                      setSelectedCategory(isSelected ? null : row.key);
                      setActiveSection("audit");
                    }}
                    className={`w-full rounded-2xl border px-4 py-3 flex items-center justify-between gap-3 text-left transition ${
                      isSelected
                        ? "border-violet-400 bg-violet-50/70 shadow-xs"
                        : "border-slate-200/80 bg-white hover:border-violet-200 hover:bg-violet-50/30"
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <span
                        className="h-2.5 w-2.5 rounded-full shrink-0"
                        style={{ backgroundColor: row.color }}
                      />
                      <span className="text-sm font-medium text-slate-800 truncate">
                        {row.label}
                      </span>
                    </div>

                    <div className="flex items-center gap-4 shrink-0">
                      <span className="text-xs text-slate-400 tabular-nums">{row.percent}%</span>
                      <span className="text-sm font-bold text-slate-900 tabular-nums w-12 text-right">
                        {row.count}
                      </span>
                    </div>
                  </button>
                );
              })}

              <div className="pt-2 px-2 flex items-center justify-between text-sm">
                <div className="flex items-center gap-3">
                  <span className="font-semibold text-slate-800">Total Recorded Consultations</span>
                  {selectedCategory && (
                    <button
                      type="button"
                      onClick={() => setSelectedCategory(null)}
                      className="rounded-full bg-violet-100 px-2.5 py-0.5 text-xs font-medium text-violet-700 hover:bg-violet-200"
                    >
                      Clear filter ({selectedCategory})
                    </button>
                  )}
                </div>
                <span className="text-base font-bold text-violet-700 tabular-nums">
                  {totalAllocation}
                </span>
              </div>
            </div>
          </div>
        </section>

        {/* SECONDARY CARD: Interactive Drill-Down Panel */}
        <section className="rounded-3xl bg-white border border-violet-100/90 shadow-[0_8px_30px_rgba(124,58,237,0.04)] p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-4">
            <div className="flex flex-wrap gap-1.5">
              {[
                { id: "audit", label: `Audit Logs (${filteredLogs.length})` },
                { id: "soap", label: "SOAP Draft" },
                { id: "consent", label: "Consent & Purge" },
                { id: "stream", label: `Live SSE (${liveEvents.length})` },
              ].map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveSection(tab.id)}
                  className={`rounded-full px-3.5 py-1.5 text-xs font-semibold transition ${
                    activeSection === tab.id
                      ? "bg-violet-600 text-white"
                      : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {activeVisit && typeof onOpenVisit === "function" && (
              <button
                type="button"
                onClick={() => onOpenVisit(activeVisit._id)}
                className="rounded-full border border-violet-200 bg-violet-50 hover:bg-violet-100 text-violet-700 text-xs font-semibold px-3.5 py-1.5 transition"
              >
                Open {activeVisit.patientName || "Visit"} in Workspace →
              </button>
            )}
          </div>

          {activeSection === "audit" && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  value={searchText}
                  onChange={(e) => setSearchText(e.target.value)}
                  placeholder="Search audit events, patient, or actor..."
                  className="flex-1 min-w-[200px] rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-violet-400 focus:bg-white focus:outline-none"
                />
                {["ALL", "doctor", "patient", "system"].map((r) => (
                  <button
                    key={r}
                    type="button"
                    onClick={() => setRoleFilter(r)}
                    className={`rounded-xl px-3 py-2 text-xs font-medium transition ${
                      roleFilter === r
                        ? "bg-violet-100 text-violet-800 border border-violet-300"
                        : "bg-slate-50 text-slate-600 border border-slate-200 hover:bg-slate-100"
                    }`}
                  >
                    {r === "ALL" ? "All Roles" : r}
                  </button>
                ))}
              </div>

              {filteredLogs.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-slate-200 py-8 text-center text-xs text-slate-500">
                  No audit entries match the current selection.
                </div>
              ) : (
                <div className="space-y-2">
                  {filteredLogs.map((log, i) => {
                    const rowId = String(log._id || `${log.action}-${i}`);
                    const open = expandedLogId === rowId;
                    return (
                      <div
                        key={rowId}
                        className="rounded-2xl border border-slate-200/80 bg-slate-50/40 overflow-hidden"
                      >
                        <button
                          type="button"
                          onClick={() => setExpandedLogId(open ? null : rowId)}
                          className="w-full px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-violet-50/40 transition"
                        >
                          <div className="flex flex-wrap items-center gap-2.5 min-w-0">
                            <span className="rounded-full bg-violet-100 text-violet-700 px-2.5 py-0.5 text-[11px] font-semibold">
                              {log.action}
                            </span>
                            <span className="text-xs font-medium text-slate-800 truncate">
                              {log.details || "—"}
                            </span>
                          </div>
                          <div className="flex items-center gap-3 text-xs text-slate-500 shrink-0">
                            <span className="uppercase text-[10px] font-semibold text-violet-600">
                              {log.actorRole || "system"}
                            </span>
                            <span>{formatClock(log.createdAt || log.timestamp)}</span>
                            <span>{open ? "▲" : "▼"}</span>
                          </div>
                        </button>
                        {open && (
                          <div className="border-t border-slate-200/80 bg-white px-4 py-3 text-xs text-slate-700">
                            <pre className="rounded-xl bg-slate-50 p-3 text-[11px] text-slate-700 overflow-x-auto">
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

          {activeSection === "soap" && activeVisit && (
            <div className="space-y-4 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-violet-50/60 border border-violet-100 px-4 py-3">
                <div className="flex flex-wrap gap-4">
                  <span>
                    Status: <strong className="text-slate-900">{activeVisit.status}</strong>
                  </span>
                  <span>
                    Score: <strong className="text-violet-700">{activeVisit.qualityScore ?? 0}/100</strong>
                  </span>
                  <span>
                    Fallback: <strong className="text-slate-900">{activeVisit.aiFallbackUsed ? "Yes" : "No"}</strong>
                  </span>
                </div>
                <button
                  type="button"
                  disabled={busy === "soap"}
                  onClick={handleRegenerateSoap}
                  className="rounded-full bg-violet-600 hover:bg-violet-700 text-white font-semibold px-4 py-1.5 text-xs disabled:opacity-50"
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
                  <div key={label} className="rounded-2xl border border-slate-200 p-4 space-y-1">
                    <div className="font-semibold text-violet-700">{label}</div>
                    <p className="text-slate-700 whitespace-pre-wrap">{text || "No entry recorded."}</p>
                  </div>
                ))}
              </div>
            </div>
          )}

          {activeSection === "consent" && activeVisit && (
            <div className="rounded-2xl border border-slate-200 p-4 space-y-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="font-semibold text-slate-900 text-sm">
                    Consent Status: {activeVisit.consentStatus}
                  </div>
                  <div className="text-slate-500 mt-0.5">
                    Doctor: {activeVisit.doctorConsent} · Patient: {activeVisit.patientConsent}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={busy === "purge"}
                  onClick={handleRevokePurge}
                  className="rounded-full bg-rose-600 hover:bg-rose-700 text-white font-semibold px-4 py-2 text-xs disabled:opacity-50"
                >
                  {busy === "purge" ? "Purging..." : "Revoke & Purge Session Data"}
                </button>
              </div>
            </div>
          )}

          {activeSection === "stream" && (
            <div className="space-y-2 text-xs">
              {liveEvents.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-slate-200 py-8 text-center text-slate-500">
                  Connected to SSE stream for visit {selectedVisitId || "—"}. Events will appear here live.
                </div>
              ) : (
                liveEvents.map((ev) => (
                  <div key={ev.id} className="rounded-2xl border border-slate-200 p-3 space-y-1">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-violet-700">{ev.name}</span>
                      <span className="text-slate-400">{formatClock(ev.at)}</span>
                    </div>
                    <pre className="rounded-xl bg-slate-50 p-2.5 text-[11px] text-slate-700 overflow-x-auto">
                      {JSON.stringify(ev.data, null, 2)}
                    </pre>
                  </div>
                ))
              )}
            </div>
          )}
        </section>
      </main>
    </div>
  );
}