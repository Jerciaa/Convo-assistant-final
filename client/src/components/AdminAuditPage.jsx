import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { apiRequest } from "../api";

const ROLE_OPTIONS = ["ALL", "doctor", "patient", "system"];
const SSE_EVENTS = ["connected", "subtitle", "soapGenerated", "dataPurged", "sessionEnded"];

const UI = {
  pageBg: "#F6F5FB",
  cardBg: "#FFFFFF",
  softBg: "#FAF9FF",
  border: "#E5E7EB",
  borderSoft: "#ECE9F6",
  text: "#0F172A",
  muted: "#64748B",
  purple: "#7C3AED",
  purpleDark: "#6D28D9",
  purpleSoft: "#EDE9FE",
  purpleText: "#5B21B6",
  greenBg: "#DCFCE7",
  greenText: "#15803D",
  roseBg: "#FFE4E6",
  roseText: "#BE123C",
  amberBg: "#FEF3C7",
  amberText: "#92400E",
};

const cardStyle = {
  background: UI.cardBg,
  border: `1px solid ${UI.border}`,
  borderRadius: "16px",
  boxShadow: "0 1px 3px rgba(15, 23, 42, 0.04)",
};

const inputStyle = {
  width: "100%",
  boxSizing: "border-box",
  padding: "10px 12px",
  borderRadius: "10px",
  border: `1px solid ${UI.border}`,
  background: "#FFFFFF",
  color: UI.text,
  fontSize: "13px",
  outline: "none",
};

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

function getActionBadgeStyle(action = "") {
  const act = String(action).toUpperCase();
  if (act.includes("REVOKED") || act.includes("PURGED")) {
    return { background: UI.roseBg, color: UI.roseText, border: "1px solid #FECDD3" };
  }
  if (act.includes("APPROVED") || act.includes("GRANTED")) {
    return { background: UI.greenBg, color: UI.greenText, border: "1px solid #BBF7D0" };
  }
  if (act.includes("SOAP") || act.includes("FALLBACK")) {
    return { background: UI.purpleSoft, color: UI.purpleText, border: "1px solid #DDD6FE" };
  }
  return { background: "#F1F5F9", color: "#334155", border: "1px solid #E2E8F0" };
}

export default function AdminAuditPage({ onSwitchToDoctor, onOpenVisit }) {
  const [overview, setOverview] = useState(null);
  const [visits, setVisits] = useState([]);
  const [logs, setLogs] = useState([]);

  const [selectedVisitId, setSelectedVisitId] = useState("");
  const [visitPayload, setVisitPayload] = useState(null);

  const [activeTab, setActiveTab] = useState("matrix");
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

  const [docConsentDraft, setDocConsentDraft] = useState("GRANTED");
  const [patConsentDraft, setPatConsentDraft] = useState("PENDING");

  const [soapDraft, setSoapDraft] = useState({
    subjective: "",
    objective: "",
    assessment: "",
    plan: "",
  });
  const [summaryDraft, setSummaryDraft] = useState("");
  const [verifiedFlags, setVerifiedFlags] = useState({});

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

  const metrics = [
    {
      label: "Total Consultations",
      value: analytics.totalVisits ?? visits.length,
      sub: "Tracked in workspace",
      color: UI.text,
    },
    {
      label: "Dual Consent Granted",
      value: analytics.dualConsentCount ?? 0,
      sub: "Doctor & patient active",
      color: UI.greenText,
    },
    {
      label: "Approved SOAP Notes",
      value: analytics.approvedSoapCount ?? 0,
      sub: "Signed & archived",
      color: UI.purpleDark,
    },
    {
      label: "Zero-Storage Purges",
      value: analytics.revokedConsentCount ?? analytics.zeroStoragePurgedCount ?? 0,
      sub: "Consent revoked & cleared",
      color: UI.roseText,
    },
  ];

  return (
    <div
      style={{
        minHeight: "100vh",
        background: UI.pageBg,
        color: UI.text,
        fontFamily: "Inter, system-ui, -apple-system, BlinkMacSystemFont, sans-serif",
      }}
    >
      {/* Top Bar */}
      <header
        style={{
          position: "sticky",
          top: 0,
          zIndex: 20,
          background: "#FFFFFF",
          borderBottom: `1px solid ${UI.border}`,
          padding: "12px 24px",
        }}
      >
        <div
          style={{
            maxWidth: "1360px",
            margin: "0 auto",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: "12px",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
            <div
              style={{
                width: "36px",
                height: "36px",
                borderRadius: "10px",
                background: UI.purpleSoft,
                color: UI.purpleDark,
                fontWeight: 700,
                fontSize: "13px",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                flexShrink: 0,
              }}
            >
              CA
            </div>
            <div>
              <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                <span style={{ fontWeight: 700, fontSize: "15px", color: UI.text }}>
                  Convo Assistant · Audit &amp; Metrics
                </span>
                <span
                  style={{
                    background: UI.purpleSoft,
                    color: UI.purpleDark,
                    fontSize: "10px",
                    fontWeight: 700,
                    padding: "2px 8px",
                    borderRadius: "999px",
                    letterSpacing: "0.04em",
                  }}
                >
                  ADMIN
                </span>
              </div>
              <div style={{ fontSize: "12px", color: UI.muted }}>
                Governance console, consent purges, SOAP verification &amp; live stream
              </div>
            </div>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
            {typeof onSwitchToDoctor === "function" && (
              <button
                type="button"
                onClick={onSwitchToDoctor}
                style={{
                  padding: "8px 14px",
                  borderRadius: "9px",
                  border: `1px solid ${UI.border}`,
                  background: "#FFFFFF",
                  color: UI.text,
                  fontSize: "12px",
                  fontWeight: 600,
                  cursor: "pointer",
                }}
              >
                Consultation &amp; SOAP
              </button>
            )}

            <span
              style={{
                padding: "8px 14px",
                borderRadius: "9px",
                background: UI.purpleDark,
                color: "#FFFFFF",
                fontSize: "12px",
                fontWeight: 600,
              }}
            >
              Audit &amp; Metrics
            </span>

            <button
              type="button"
              onClick={() => setAutoPoll((p) => !p)}
              style={{
                padding: "8px 12px",
                borderRadius: "9px",
                border: `1px solid ${autoPoll ? "#86EFAC" : UI.border}`,
                background: autoPoll ? "#F0FDF4" : "#FFFFFF",
                color: autoPoll ? UI.greenText : "#334155",
                fontSize: "12px",
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              {autoPoll ? "Live: 10s" : "Live: Off"}
            </button>

            <button
              type="button"
              onClick={() => {
                syncTelemetry();
                if (selectedVisitId) syncVisitDetail(selectedVisitId);
              }}
              style={{
                padding: "8px 14px",
                borderRadius: "9px",
                border: "1px solid #DDD6FE",
                background: UI.softBg,
                color: UI.purpleDark,
                fontSize: "12px",
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              {loading ? "Syncing..." : "Sync"}
            </button>
          </div>
        </div>
      </header>

      <div style={{ maxWidth: "1360px", margin: "0 auto", padding: "24px" }}>
        {toast && (
          <div
            style={{
              ...cardStyle,
              marginBottom: "18px",
              padding: "12px 16px",
              background: toast.kind === "err" ? "#FFF1F2" : "#F0FDF4",
              borderColor: toast.kind === "err" ? "#FECDD3" : "#BBF7D0",
              color: toast.kind === "err" ? UI.roseText : UI.greenText,
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              fontSize: "12px",
              fontWeight: 600,
            }}
          >
            <span>{toast.text}</span>
            <button
              type="button"
              onClick={() => setToast(null)}
              style={{
                background: "transparent",
                border: "none",
                color: "inherit",
                fontWeight: 700,
                textDecoration: "underline",
                cursor: "pointer",
              }}
            >
              Dismiss
            </button>
          </div>
        )}

        {/* 4 Metric Cards Row */}
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
            gap: "16px",
            marginBottom: "20px",
          }}
        >
          {metrics.map((m) => (
            <div key={m.label} style={{ ...cardStyle, padding: "18px 20px" }}>
              <div style={{ fontSize: "12px", fontWeight: 600, color: UI.muted }}>{m.label}</div>
              <div
                style={{
                  fontSize: "26px",
                  fontWeight: 700,
                  color: m.color,
                  marginTop: "6px",
                  lineHeight: 1.15,
                }}
              >
                {m.value}
              </div>
              <div style={{ fontSize: "11px", color: UI.muted, marginTop: "6px" }}>{m.sub}</div>
            </div>
          ))}
        </div>

        {/* Main 2-Column Workspace */}
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(320px, 1fr))",
            gap: "20px",
            alignItems: "start",
          }}
        >
          {/* Left Filter Card */}
          <aside
            style={{
              ...cardStyle,
              padding: "20px",
              display: "flex",
              flexDirection: "column",
              gap: "16px",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
              <h2 style={{ margin: 0, fontSize: "15px", fontWeight: 700, color: UI.text }}>
                Audit Filters
              </h2>
              <button
                type="button"
                onClick={resetAllFilters}
                style={{
                  background: "transparent",
                  border: "none",
                  color: UI.purpleDark,
                  fontSize: "12px",
                  fontWeight: 600,
                  cursor: "pointer",
                }}
              >
                Reset all
              </button>
            </div>

            <div>
              <label
                style={{
                  display: "block",
                  fontSize: "12px",
                  fontWeight: 600,
                  color: "#334155",
                  marginBottom: "6px",
                }}
              >
                Consultation / Visit
              </label>
              <select
                value={selectedVisitId}
                onChange={(e) => setSelectedVisitId(e.target.value)}
                style={inputStyle}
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

            <div>
              <label
                style={{
                  display: "block",
                  fontSize: "12px",
                  fontWeight: 600,
                  color: "#334155",
                  marginBottom: "6px",
                }}
              >
                Search Logs
              </label>
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Action, patient, actor, detail..."
                style={inputStyle}
              />
            </div>

            <div>
              <div
                style={{
                  fontSize: "12px",
                  fontWeight: 600,
                  color: "#334155",
                  marginBottom: "8px",
                }}
              >
                Actor Role
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px" }}>
                {ROLE_OPTIONS.map((role) => {
                  const active = roleFilter === role;
                  return (
                    <button
                      key={role}
                      type="button"
                      onClick={() => setRoleFilter(role)}
                      style={{
                        padding: "9px 10px",
                        borderRadius: "10px",
                        border: `1px solid ${active ? UI.purpleDark : UI.border}`,
                        background: active ? UI.purpleDark : "#FFFFFF",
                        color: active ? "#FFFFFF" : "#334155",
                        fontSize: "12px",
                        fontWeight: 600,
                        cursor: "pointer",
                      }}
                    >
                      {role === "ALL" ? "All Roles" : role}
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <label
                style={{
                  display: "block",
                  fontSize: "12px",
                  fontWeight: 600,
                  color: "#334155",
                  marginBottom: "6px",
                }}
              >
                Event Action
              </label>
              <select
                value={actionFilter}
                onChange={(e) => setActionFilter(e.target.value)}
                style={inputStyle}
              >
                {actionChoices.map((act) => (
                  <option key={act} value={act}>
                    {act === "ALL" ? "All Events" : act}
                  </option>
                ))}
              </select>
            </div>

            <label
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                padding: "11px 12px",
                borderRadius: "10px",
                background: UI.softBg,
                border: `1px solid ${UI.borderSoft}`,
                fontSize: "12px",
                fontWeight: 600,
                color: "#334155",
                cursor: "pointer",
              }}
            >
              <span>Scope to selected visit</span>
              <input
                type="checkbox"
                checked={onlySelectedVisit}
                onChange={(e) => setOnlySelectedVisit(e.target.checked)}
              />
            </label>

            <div
              style={{
                borderTop: `1px solid ${UI.border}`,
                paddingTop: "14px",
                display: "flex",
                flexDirection: "column",
                gap: "8px",
              }}
            >
              <div
                style={{
                  fontSize: "11px",
                  fontWeight: 700,
                  color: UI.muted,
                  textTransform: "uppercase",
                  letterSpacing: "0.05em",
                }}
              >
                Quick Views
              </div>
              <button
                type="button"
                onClick={() => {
                  setActionFilter("CONSENT_REVOKED_PURGED");
                  setActiveTab("matrix");
                }}
                style={{
                  textAlign: "left",
                  padding: "10px 12px",
                  borderRadius: "10px",
                  border: "1px solid #FECDD3",
                  background: "#FFF1F2",
                  color: UI.roseText,
                  fontSize: "12px",
                  fontWeight: 600,
                  cursor: "pointer",
                }}
              >
                Consent Purges Only
              </button>
              <button
                type="button"
                onClick={() => {
                  setActionFilter("SOAP_APPROVED");
                  setActiveTab("matrix");
                }}
                style={{
                  textAlign: "left",
                  padding: "10px 12px",
                  borderRadius: "10px",
                  border: "1px solid #BBF7D0",
                  background: "#F0FDF4",
                  color: UI.greenText,
                  fontSize: "12px",
                  fontWeight: 600,
                  cursor: "pointer",
                }}
              >
                Approved SOAPs Only
              </button>
            </div>
          </aside>

          {/* Right Inspector Card */}
          <section style={{ ...cardStyle, overflow: "hidden" }}>
            <div
              style={{
                padding: "16px 20px",
                background: UI.softBg,
                borderBottom: `1px solid ${UI.border}`,
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                flexWrap: "wrap",
                gap: "12px",
              }}
            >
              <div>
                <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                  <span style={{ fontWeight: 700, fontSize: "14px", color: UI.text }}>
                    {visit ? visit.patientName || "Patient" : "Select or inspect a visit"}
                  </span>
                  {visit && (
                    <span
                      style={{
                        background: UI.purpleSoft,
                        color: UI.purpleText,
                        fontSize: "11px",
                        fontWeight: 600,
                        padding: "2px 10px",
                        borderRadius: "999px",
                      }}
                    >
                      Consent: {visit.consentStatus || "PENDING"}
                    </span>
                  )}
                  {visit?.status && (
                    <span
                      style={{
                        background: visit.status === "APPROVED" ? UI.greenBg : UI.purpleSoft,
                        color: visit.status === "APPROVED" ? UI.greenText : UI.purpleText,
                        fontSize: "11px",
                        fontWeight: 600,
                        padding: "2px 10px",
                        borderRadius: "999px",
                      }}
                    >
                      {visit.status}
                    </span>
                  )}
                  {session && (
                    <span
                      style={{
                        background: UI.greenBg,
                        color: UI.greenText,
                        fontSize: "11px",
                        fontWeight: 600,
                        padding: "2px 10px",
                        borderRadius: "999px",
                      }}
                    >
                      Live Stream Active
                    </span>
                  )}
                </div>
                <div style={{ fontSize: "12px", color: UI.muted, marginTop: "4px" }}>
                  {visit
                    ? `Visit ID: ${visit._id} · Quality Score: ${visit.qualityScore ?? 0}/100`
                    : "Choose a consultation on the left to inspect consent, SOAP drafts, or SSE events."}
                </div>
              </div>

              {visit && typeof onOpenVisit === "function" && (
                <button
                  type="button"
                  onClick={() => onOpenVisit(visit._id)}
                  style={{
                    padding: "8px 14px",
                    borderRadius: "9px",
                    border: `1px solid ${UI.border}`,
                    background: "#FFFFFF",
                    color: UI.text,
                    fontSize: "12px",
                    fontWeight: 600,
                    cursor: "pointer",
                  }}
                >
                  Open in Doctor Portal →
                </button>
              )}
            </div>

            {/* Tabs */}
            <div
              style={{
                display: "flex",
                gap: "6px",
                padding: "8px 20px 0",
                borderBottom: `1px solid ${UI.border}`,
                background: "#FFFFFF",
                flexWrap: "wrap",
              }}
            >
              {[
                { id: "matrix", label: `Audit Matrix (${visibleLogs.length})` },
                { id: "consent", label: "Consent & Zero-Storage" },
                { id: "soap", label: "SOAP & Flags Editor" },
                { id: "sse", label: `Live SSE (${visibleSse.length})` },
              ].map((t) => {
                const isActive = activeTab === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setActiveTab(t.id)}
                    style={{
                      padding: "10px 14px",
                      border: "none",
                      borderBottom: `2px solid ${isActive ? UI.purpleDark : "transparent"}`,
                      background: "transparent",
                      color: isActive ? UI.purpleDark : UI.muted,
                      fontSize: "12px",
                      fontWeight: 700,
                      cursor: "pointer",
                    }}
                  >
                    {t.label}
                  </button>
                );
              })}
            </div>

            <div style={{ padding: "20px" }}>
              {/* TAB 1: AUDIT MATRIX */}
              {activeTab === "matrix" && (
                <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
                  {visibleLogs.length === 0 ? (
                    <div
                      style={{
                        border: `1px dashed ${UI.border}`,
                        borderRadius: "14px",
                        padding: "44px 16px",
                        textAlign: "center",
                      }}
                    >
                      <div style={{ fontWeight: 700, fontSize: "14px", color: UI.text }}>
                        No audit entries match your current filters
                      </div>
                      <div style={{ fontSize: "12px", color: UI.muted, marginTop: "4px" }}>
                        Try resetting filters or switching to another consultation.
                      </div>
                    </div>
                  ) : (
                    visibleLogs.map((log, idx) => {
                      const rowKey = String(log._id || `${log.action}-${idx}`);
                      const expanded = expandedId === rowKey;
                      const rowVisitId = String(log.visitId || log.metadata?.visitIdString || "");

                      return (
                        <div
                          key={rowKey}
                          style={{
                            border: `1px solid ${UI.border}`,
                            borderRadius: "12px",
                            background: "#FFFFFF",
                            overflow: "hidden",
                          }}
                        >
                          <button
                            type="button"
                            onClick={() => setExpandedId(expanded ? null : rowKey)}
                            style={{
                              width: "100%",
                              padding: "12px 14px",
                              border: "none",
                              background: expanded ? UI.softBg : "#FFFFFF",
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "space-between",
                              gap: "12px",
                              textAlign: "left",
                              cursor: "pointer",
                            }}
                          >
                            <div
                              style={{
                                display: "flex",
                                alignItems: "center",
                                gap: "10px",
                                minWidth: 0,
                                flex: 1,
                              }}
                            >
                              <span
                                style={{
                                  ...getActionBadgeStyle(log.action),
                                  fontSize: "10px",
                                  fontWeight: 700,
                                  padding: "3px 9px",
                                  borderRadius: "999px",
                                  whiteSpace: "nowrap",
                                }}
                              >
                                {log.action}
                              </span>
                              <span
                                style={{
                                  fontSize: "12px",
                                  fontWeight: 600,
                                  color: UI.text,
                                  overflow: "hidden",
                                  textOverflow: "ellipsis",
                                  whiteSpace: "nowrap",
                                }}
                              >
                                {log.details || "—"}
                              </span>
                            </div>

                            <div
                              style={{
                                display: "flex",
                                alignItems: "center",
                                gap: "10px",
                                fontSize: "11px",
                                color: UI.muted,
                                flexShrink: 0,
                              }}
                            >
                              <span
                                style={{
                                  background: "#F1F5F9",
                                  color: "#334155",
                                  fontWeight: 600,
                                  padding: "2px 8px",
                                  borderRadius: "6px",
                                }}
                              >
                                {log.actorRole || "system"}
                              </span>
                              <span>{formatClock(log.createdAt || log.timestamp)}</span>
                              <span>{expanded ? "▲" : "▼"}</span>
                            </div>
                          </button>

                          {expanded && (
                            <div
                              style={{
                                borderTop: `1px solid ${UI.border}`,
                                background: UI.softBg,
                                padding: "12px 14px",
                                fontSize: "12px",
                              }}
                            >
                              <div
                                style={{
                                  display: "flex",
                                  alignItems: "center",
                                  justifyContent: "space-between",
                                  flexWrap: "wrap",
                                  gap: "8px",
                                  marginBottom: "10px",
                                  color: "#475569",
                                  fontSize: "11px",
                                }}
                              >
                                <div>
                                  Patient: <strong>{log.patientName || "—"}</strong> · Actor:{" "}
                                  <strong>{log.actorId || "—"}</strong> · Visit:{" "}
                                  <strong>{rowVisitId || "—"}</strong>
                                </div>
                                <div style={{ display: "flex", gap: "8px" }}>
                                  {rowVisitId && (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setSelectedVisitId(rowVisitId);
                                        setOnlySelectedVisit(true);
                                      }}
                                      style={{
                                        padding: "4px 10px",
                                        borderRadius: "7px",
                                        border: `1px solid ${UI.border}`,
                                        background: "#FFFFFF",
                                        color: UI.purpleDark,
                                        fontSize: "11px",
                                        fontWeight: 600,
                                        cursor: "pointer",
                                      }}
                                    >
                                      Scope to visit
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() => handleCopyJson(rowKey, log)}
                                    style={{
                                      padding: "4px 10px",
                                      borderRadius: "7px",
                                      border: `1px solid ${UI.border}`,
                                      background: "#FFFFFF",
                                      color: UI.text,
                                      fontSize: "11px",
                                      fontWeight: 600,
                                      cursor: "pointer",
                                    }}
                                  >
                                    {copiedId === rowKey ? "Copied" : "Copy JSON"}
                                  </button>
                                </div>
                              </div>

                              <pre
                                style={{
                                  margin: 0,
                                  background: "#FFFFFF",
                                  border: `1px solid ${UI.border}`,
                                  borderRadius: "10px",
                                  padding: "10px 12px",
                                  fontSize: "11px",
                                  color: "#334155",
                                  overflowX: "auto",
                                }}
                              >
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

              {/* TAB 2: CONSENT & ZERO-STORAGE */}
              {activeTab === "consent" && (
                <div style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
                  {!visit ? (
                    <div
                      style={{
                        border: `1px dashed ${UI.border}`,
                        borderRadius: "14px",
                        padding: "40px 16px",
                        textAlign: "center",
                        fontSize: "13px",
                        color: UI.muted,
                      }}
                    >
                      Select a consultation first.
                    </div>
                  ) : (
                    <>
                      <div
                        style={{
                          display: "grid",
                          gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))",
                          gap: "12px",
                        }}
                      >
                        <div
                          style={{
                            padding: "14px",
                            borderRadius: "12px",
                            background: UI.softBg,
                            border: `1px solid ${UI.borderSoft}`,
                          }}
                        >
                          <div style={{ fontSize: "11px", color: UI.muted }}>Doctor Consent</div>
                          <div style={{ fontSize: "15px", fontWeight: 700, marginTop: "4px" }}>
                            {visit.doctorConsent || "GRANTED"}
                          </div>
                        </div>
                        <div
                          style={{
                            padding: "14px",
                            borderRadius: "12px",
                            background: UI.softBg,
                            border: `1px solid ${UI.borderSoft}`,
                          }}
                        >
                          <div style={{ fontSize: "11px", color: UI.muted }}>Patient Consent</div>
                          <div style={{ fontSize: "15px", fontWeight: 700, marginTop: "4px" }}>
                            {visit.patientConsent || "PENDING"}
                          </div>
                        </div>
                        <div
                          style={{
                            padding: "14px",
                            borderRadius: "12px",
                            background: UI.softBg,
                            border: `1px solid ${UI.borderSoft}`,
                          }}
                        >
                          <div style={{ fontSize: "11px", color: UI.muted }}>Effective State</div>
                          <div
                            style={{
                              fontSize: "15px",
                              fontWeight: 700,
                              color: UI.purpleDark,
                              marginTop: "4px",
                            }}
                          >
                            {visit.consentStatus || "PENDING"}
                          </div>
                        </div>
                      </div>

                      <div
                        style={{
                          padding: "16px",
                          borderRadius: "14px",
                          border: `1px solid ${UI.border}`,
                          display: "flex",
                          flexDirection: "column",
                          gap: "14px",
                        }}
                      >
                        <div style={{ fontSize: "13px", fontWeight: 700, color: UI.text }}>
                          Consent State Controls
                        </div>
                        <div
                          style={{
                            display: "grid",
                            gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))",
                            gap: "12px",
                          }}
                        >
                          <div>
                            <label
                              style={{
                                display: "block",
                                fontSize: "11px",
                                fontWeight: 600,
                                color: "#475569",
                                marginBottom: "6px",
                              }}
                            >
                              Doctor Consent
                            </label>
                            <select
                              value={docConsentDraft}
                              onChange={(e) => setDocConsentDraft(e.target.value)}
                              style={inputStyle}
                            >
                              <option value="GRANTED">GRANTED</option>
                              <option value="PENDING">PENDING</option>
                              <option value="REVOKED">REVOKED</option>
                            </select>
                          </div>
                          <div>
                            <label
                              style={{
                                display: "block",
                                fontSize: "11px",
                                fontWeight: 600,
                                color: "#475569",
                                marginBottom: "6px",
                              }}
                            >
                              Patient Consent
                            </label>
                            <select
                              value={patConsentDraft}
                              onChange={(e) => setPatConsentDraft(e.target.value)}
                              style={inputStyle}
                            >
                              <option value="GRANTED">GRANTED</option>
                              <option value="PENDING">PENDING</option>
                              <option value="REVOKED">REVOKED</option>
                            </select>
                          </div>
                        </div>

                        <div style={{ display: "flex", flexWrap: "wrap", gap: "10px" }}>
                          <button
                            type="button"
                            disabled={busyKey === "consent"}
                            onClick={() => handleApplyConsent()}
                            style={{
                              padding: "9px 16px",
                              borderRadius: "10px",
                              border: "none",
                              background: UI.purpleDark,
                              color: "#FFFFFF",
                              fontSize: "12px",
                              fontWeight: 600,
                              cursor: "pointer",
                            }}
                          >
                            {busyKey === "consent" ? "Saving..." : "Apply Selected Consent"}
                          </button>
                          <button
                            type="button"
                            disabled={busyKey === "consent"}
                            onClick={() => handleApplyConsent("GRANTED", "GRANTED")}
                            style={{
                              padding: "9px 14px",
                              borderRadius: "10px",
                              border: "1px solid #BBF7D0",
                              background: "#F0FDF4",
                              color: UI.greenText,
                              fontSize: "12px",
                              fontWeight: 600,
                              cursor: "pointer",
                            }}
                          >
                            Grant Dual Consent
                          </button>
                          <button
                            type="button"
                            disabled={busyKey === "consent"}
                            onClick={() => handleApplyConsent("GRANTED", "REVOKED")}
                            style={{
                              padding: "9px 14px",
                              borderRadius: "10px",
                              border: "1px solid #FECDD3",
                              background: "#FFF1F2",
                              color: UI.roseText,
                              fontSize: "12px",
                              fontWeight: 600,
                              cursor: "pointer",
                            }}
                          >
                            Revoke &amp; Purge Session
                          </button>
                        </div>
                      </div>
                    </>
                  )}
                </div>
              )}

              {/* TAB 3: SOAP & FLAGS */}
              {activeTab === "soap" && (
                <div style={{ display: "flex", flexDirection: "column", gap: "14px" }}>
                  {!visit ? (
                    <div
                      style={{
                        border: `1px dashed ${UI.border}`,
                        borderRadius: "14px",
                        padding: "40px 16px",
                        textAlign: "center",
                        fontSize: "13px",
                        color: UI.muted,
                      }}
                    >
                      Select a consultation first.
                    </div>
                  ) : (
                    <>
                      {flags.length > 0 && (
                        <div
                          style={{
                            padding: "14px",
                            borderRadius: "12px",
                            background: UI.amberBg,
                            border: "1px solid #FDE68A",
                            color: UI.amberText,
                            fontSize: "12px",
                          }}
                        >
                          <div style={{ fontWeight: 700, marginBottom: "8px" }}>
                            Verification Flags
                          </div>
                          <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                            {flags.map((flag, i) => {
                              const label =
                                typeof flag === "string"
                                  ? flag
                                  : flag.message || flag.field || `Flag ${i + 1}`;
                              return (
                                <label
                                  key={i}
                                  style={{ display: "flex", alignItems: "center", gap: "8px" }}
                                >
                                  <input
                                    type="checkbox"
                                    checked={Boolean(verifiedFlags[i])}
                                    onChange={(e) =>
                                      setVerifiedFlags((prev) => ({
                                        ...prev,
                                        [i]: e.target.checked,
                                      }))
                                    }
                                  />
                                  <span>{label}</span>
                                </label>
                              );
                            })}
                          </div>
                        </div>
                      )}

                      <div
                        style={{
                          display: "grid",
                          gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))",
                          gap: "12px",
                        }}
                      >
                        {["subjective", "objective", "assessment", "plan"].map((sec) => (
                          <div key={sec}>
                            <label
                              style={{
                                display: "block",
                                fontSize: "11px",
                                fontWeight: 700,
                                textTransform: "uppercase",
                                color: "#475569",
                                marginBottom: "6px",
                              }}
                            >
                              {sec}
                            </label>
                            <textarea
                              rows={4}
                              value={soapDraft[sec]}
                              onChange={(e) =>
                                setSoapDraft((prev) => ({ ...prev, [sec]: e.target.value }))
                              }
                              style={{ ...inputStyle, resize: "vertical" }}
                            />
                          </div>
                        ))}
                      </div>

                      <div>
                        <label
                          style={{
                            display: "block",
                            fontSize: "11px",
                            fontWeight: 700,
                            textTransform: "uppercase",
                            color: "#475569",
                            marginBottom: "6px",
                          }}
                        >
                          Patient Summary
                        </label>
                        <textarea
                          rows={2}
                          value={summaryDraft}
                          onChange={(e) => setSummaryDraft(e.target.value)}
                          style={{ ...inputStyle, resize: "vertical" }}
                        />
                      </div>

                      <div style={{ display: "flex", flexWrap: "wrap", gap: "10px" }}>
                        <button
                          type="button"
                          disabled={busyKey === "gen-soap"}
                          onClick={handleRegenerateSoap}
                          style={{
                            padding: "9px 14px",
                            borderRadius: "10px",
                            border: `1px solid ${UI.border}`,
                            background: "#FFFFFF",
                            color: UI.text,
                            fontSize: "12px",
                            fontWeight: 600,
                            cursor: "pointer",
                          }}
                        >
                          {busyKey === "gen-soap" ? "Generating..." : "Regenerate Draft"}
                        </button>
                        <button
                          type="button"
                          disabled={busyKey === "save-soap"}
                          onClick={() => handleSaveSoap(false)}
                          style={{
                            padding: "9px 14px",
                            borderRadius: "10px",
                            border: "1px solid #DDD6FE",
                            background: UI.softBg,
                            color: UI.purpleDark,
                            fontSize: "12px",
                            fontWeight: 600,
                            cursor: "pointer",
                          }}
                        >
                          {busyKey === "save-soap" ? "Saving..." : "Save Draft"}
                        </button>
                        <button
                          type="button"
                          disabled={busyKey === "approve-soap"}
                          onClick={() => handleSaveSoap(true)}
                          style={{
                            padding: "9px 16px",
                            borderRadius: "10px",
                            border: "none",
                            background: UI.purpleDark,
                            color: "#FFFFFF",
                            fontSize: "12px",
                            fontWeight: 600,
                            cursor: "pointer",
                          }}
                        >
                          {busyKey === "approve-soap" ? "Approving..." : "Approve SOAP"}
                        </button>
                      </div>
                    </>
                  )}
                </div>
              )}

              {/* TAB 4: LIVE SSE */}
              {activeTab === "sse" && (
                <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      flexWrap: "wrap",
                      gap: "8px",
                    }}
                  >
                    <div style={{ display: "flex", flexWrap: "wrap", gap: "6px" }}>
                      {["ALL", ...SSE_EVENTS].map((evName) => {
                        const active = sseFilter === evName;
                        return (
                          <button
                            key={evName}
                            type="button"
                            onClick={() => setSseFilter(evName)}
                            style={{
                              padding: "6px 10px",
                              borderRadius: "8px",
                              border: `1px solid ${active ? UI.purpleDark : UI.border}`,
                              background: active ? UI.purpleDark : "#FFFFFF",
                              color: active ? "#FFFFFF" : "#475569",
                              fontSize: "11px",
                              fontWeight: 600,
                              cursor: "pointer",
                            }}
                          >
                            {evName}
                          </button>
                        );
                      })}
                    </div>

                    <div style={{ display: "flex", gap: "8px" }}>
                      <button
                        type="button"
                        onClick={() => setSsePaused((p) => !p)}
                        style={{
                          padding: "6px 12px",
                          borderRadius: "8px",
                          border: `1px solid ${UI.border}`,
                          background: "#FFFFFF",
                          color: UI.text,
                          fontSize: "11px",
                          fontWeight: 600,
                          cursor: "pointer",
                        }}
                      >
                        {ssePaused ? "Resume" : "Pause"}
                      </button>
                      <button
                        type="button"
                        onClick={() => setSseItems([])}
                        style={{
                          padding: "6px 12px",
                          borderRadius: "8px",
                          border: `1px solid ${UI.border}`,
                          background: "#FFFFFF",
                          color: UI.text,
                          fontSize: "11px",
                          fontWeight: 600,
                          cursor: "pointer",
                        }}
                      >
                        Clear
                      </button>
                    </div>
                  </div>

                  {visibleSse.length === 0 ? (
                    <div
                      style={{
                        border: `1px dashed ${UI.border}`,
                        borderRadius: "14px",
                        padding: "40px 16px",
                        textAlign: "center",
                        fontSize: "13px",
                        color: UI.muted,
                      }}
                    >
                      No SSE stream events received yet for this visit.
                    </div>
                  ) : (
                    <div
                      style={{
                        display: "flex",
                        flexDirection: "column",
                        gap: "8px",
                        maxHeight: "420px",
                        overflowY: "auto",
                      }}
                    >
                      {visibleSse.map((item) => (
                        <div
                          key={item.id}
                          style={{
                            padding: "12px",
                            borderRadius: "12px",
                            border: `1px solid ${UI.border}`,
                            background: UI.softBg,
                          }}
                        >
                          <div
                            style={{
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "space-between",
                              marginBottom: "8px",
                            }}
                          >
                            <span
                              style={{
                                background: UI.purpleSoft,
                                color: UI.purpleText,
                                fontSize: "10px",
                                fontWeight: 700,
                                padding: "2px 9px",
                                borderRadius: "999px",
                              }}
                            >
                              {item.eventName}
                            </span>
                            <span style={{ fontSize: "11px", color: UI.muted }}>
                              {formatClock(item.time)}
                            </span>
                          </div>
                          <pre
                            style={{
                              margin: 0,
                              background: "#FFFFFF",
                              border: `1px solid ${UI.border}`,
                              borderRadius: "8px",
                              padding: "10px",
                              fontSize: "11px",
                              color: "#334155",
                              overflowX: "auto",
                            }}
                          >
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
      </div>
    </div>
  );
}