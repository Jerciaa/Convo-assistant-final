import React, { useCallback, useEffect, useState } from "react";
import {
  ShieldCheck,
  Activity,
  FileCheck2,
  Trash2,
  RefreshCw,
  Filter,
} from "lucide-react";
import { apiRequest } from "../api.js";

const AUDIT_ACTIONS = [
  "ALL",
  "CONSENT_GRANTED",
  "CONSENT_REVOKED_PURGED",
  "CONSENT_WITHDRAWN_PURGED",
  "DIALOGUE_SUMMARY_GENERATED",
  "TRANSCRIPT_GENERATED",
  "SOAP_DRAFT_GENERATED",
  "SOAP_EDITED",
  "SOAP_APPROVED",
  "SOAP_REJECTED",
  "AI_FALLBACK_TRIGGERED",
  "ARCHIVE_EXPORTED",
];

const ACTOR_ROLES = ["ALL", "doctor", "patient", "admin", "system"];

const verticalStackStyle = {
  display: "flex",
  flexDirection: "column",
  gap: "16px",
};

const verticalFieldStyle = {
  display: "flex",
  flexDirection: "column",
  gap: "6px",
};

export default function AdminAuditPage() {
  const [analytics, setAnalytics] = useState({
    totalAuditLogs: 0,
    totalPatients: 0,
    totalVisits: 0,
    dualConsentVisits: 0,
    zeroStorageVisits: 0,
    approvedSoapCount: 0,
    pendingReviewCount: 0,
    fallbackCount: 0,
    avgQualityScore: 0,
    byAction: {},
  });
  const [logs, setLogs] = useState([]);
  const [actionFilter, setActionFilter] = useState("ALL");
  const [roleFilter, setRoleFilter] = useState("ALL");
  const [visitIdFilter, setVisitIdFilter] = useState("");
  const [loading, setLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState("");

  const loadAuditAndAnalytics = useCallback(async () => {
    setLoading(true);
    setErrorMessage("");

    try {
      const params = new URLSearchParams();
      if (actionFilter !== "ALL") params.set("action", actionFilter);
      if (roleFilter !== "ALL") params.set("actorRole", roleFilter);
      if (visitIdFilter.trim()) params.set("visitId", visitIdFilter.trim());
      params.set("limit", "100");

      const queryStr = params.toString();
      const combinedUrl = queryStr ? `/admin?${queryStr}` : "/admin";

      try {
        const res = await apiRequest(combinedUrl);
        if (res?.analytics) {
          setAnalytics((prev) => ({ ...prev, ...res.analytics }));
        }
        if (Array.isArray(res?.logs)) {
          setLogs(res.logs);
          return;
        }
      } catch {
        // Fallback to separate analytics and audit endpoints
      }

      const [statsRes, logsRes] = await Promise.all([
        apiRequest("/admin/analytics"),
        apiRequest(queryStr ? `/admin/audit?${queryStr}` : "/admin/audit"),
      ]);

      if (statsRes) {
        setAnalytics((prev) => ({ ...prev, ...statsRes }));
      }
      setLogs(Array.isArray(logsRes?.logs) ? logsRes.logs : []);
    } catch (err) {
      setErrorMessage(err.message || "Failed to load audit logs and analytics");
    } finally {
      setLoading(false);
    }
  }, [actionFilter, roleFilter, visitIdFilter]);

  useEffect(() => {
    loadAuditAndAnalytics();
  }, [loadAuditAndAnalytics]);

  function handleResetFilters() {
    setActionFilter("ALL");
    setRoleFilter("ALL");
    setVisitIdFilter("");
  }

  return (
    <div style={verticalStackStyle}>
      <div className="card" style={verticalStackStyle}>
        <div style={verticalStackStyle}>
          <h2>
            <ShieldCheck size={20} /> Admin Compliance, Audit & Analytics
          </h2>
          <p className="muted">
            Zero-storage consent enforcement, SOAP review status, and immutable audit events.
          </p>
          <div>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={loadAuditAndAnalytics}
              disabled={loading}
            >
              <RefreshCw size={15} />
              {loading ? "Refreshing..." : "Refresh"}
            </button>
          </div>
        </div>

        {errorMessage && <div className="alert-error">{errorMessage}</div>}

        <div style={verticalStackStyle}>
          <div className="info-tile">
            <div className="muted">Total Visits</div>
            <strong>{analytics.totalVisits ?? 0}</strong>
          </div>
          <div className="info-tile">
            <div className="muted">Dual Consent Active</div>
            <strong>{analytics.dualConsentVisits ?? 0}</strong>
          </div>
          <div className="info-tile">
            <div className="muted">
              <Trash2 size={14} /> Zero-Storage Visits
            </div>
            <strong>{analytics.zeroStorageVisits ?? 0}</strong>
          </div>
          <div className="info-tile">
            <div className="muted">
              <FileCheck2 size={14} /> Approved SOAP Notes
            </div>
            <strong>{analytics.approvedSoapCount ?? 0}</strong>
          </div>
          <div className="info-tile">
            <div className="muted">Pending Clinician Review</div>
            <strong>{analytics.pendingReviewCount ?? 0}</strong>
          </div>
          <div className="info-tile">
            <div className="muted">
              <Activity size={14} /> Avg Quality Score
            </div>
            <strong>{analytics.avgQualityScore ?? 0}/100</strong>
          </div>
        </div>
      </div>

      <div className="card" style={verticalStackStyle}>
        <h3>
          <Filter size={18} /> Audit Log Filters
        </h3>

        <div style={verticalStackStyle}>
          <label className="field-label" style={verticalFieldStyle}>
            <span>Action</span>
            <select
              aria-label="Filter by audit action"
              value={actionFilter}
              onChange={(e) => setActionFilter(e.target.value)}
            >
              {AUDIT_ACTIONS.map((act) => (
                <option key={act} value={act}>
                  {act}
                </option>
              ))}
            </select>
          </label>

          <label className="field-label" style={verticalFieldStyle}>
            <span>Actor Role</span>
            <select
              aria-label="Filter by actor role"
              value={roleFilter}
              onChange={(e) => setRoleFilter(e.target.value)}
            >
              {ACTOR_ROLES.map((role) => (
                <option key={role} value={role}>
                  {role}
                </option>
              ))}
            </select>
          </label>

          <label className="field-label" style={verticalFieldStyle}>
            <span>Visit ID</span>
            <input
              type="text"
              placeholder="Optional ObjectId"
              value={visitIdFilter}
              onChange={(e) => setVisitIdFilter(e.target.value)}
            />
          </label>

          <div>
            <button type="button" className="btn btn-sm btn-ghost" onClick={handleResetFilters}>
              Reset Filters
            </button>
          </div>
        </div>
      </div>

      <div className="card" style={verticalStackStyle}>
        <div style={verticalStackStyle}>
          <h3>Audit Events ({logs.length})</h3>
          <div>
            <span className="badge">Total Logged: {analytics.totalAuditLogs ?? logs.length}</span>
          </div>
        </div>

        {logs.length === 0 ? (
          <p className="muted">No audit log entries match the selected filters.</p>
        ) : (
          <div style={verticalStackStyle}>
            {logs.map((entry) => (
              <div key={entry.id || entry._id} className="info-tile" style={verticalStackStyle}>
                <div>
                  <span className="badge">{entry.action}</span>
                </div>
                <div>
                  <strong>Actor:</strong> {entry.actorRole}
                </div>
                <div>
                  <strong>Timestamp:</strong>{" "}
                  {entry.createdAt ? new Date(entry.createdAt).toLocaleString() : "—"}
                </div>
                <div>
                  <strong>Patient:</strong> {entry.patientName || "—"}
                </div>
                <div>
                  <strong>Visit ID:</strong> {entry.visitId || "—"}
                </div>
                <div>
                  <strong>Details:</strong> {entry.details || "—"}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}