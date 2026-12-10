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
      const combinedUrl = queryStr ? `/api/admin?${queryStr}` : "/api/admin";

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
        // Fallback to separate analytics & audit routes if needed
      }

      const [statsRes, logsRes] = await Promise.all([
        apiRequest("/api/admin/analytics"),
        apiRequest(queryStr ? `/api/admin/audit?${queryStr}` : "/api/admin/audit"),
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
    <div className="workspace-grid">
      <section className="main-panel full-width">
        <div className="card">
          <div className="card-head-row">
            <div>
              <h2>
                <ShieldCheck size={20} /> Admin Compliance, Audit & Analytics
              </h2>
              <p className="muted">
                Zero-storage consent enforcement, SOAP review status, and immutable audit events.
              </p>
            </div>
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

          {errorMessage && <div className="alert-error">{errorMessage}</div>}

          <div className="stats-grid">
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

        <div className="card">
          <div className="card-head-row">
            <h3>
              <Filter size={18} /> Audit Log Filters
            </h3>
            <button type="button" className="btn btn-sm btn-ghost" onClick={handleResetFilters}>
              Reset Filters
            </button>
          </div>

          <div className="inline-controls">
            <label className="field-label">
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

            <label className="field-label">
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

            <label className="field-label">
              <span>Visit ID</span>
              <input
                type="text"
                placeholder="Optional ObjectId"
                value={visitIdFilter}
                onChange={(e) => setVisitIdFilter(e.target.value)}
              />
            </label>
          </div>
        </div>

        <div className="card">
          <div className="card-head-row">
            <h3>Audit Events ({logs.length})</h3>
            <span className="badge">Total Logged: {analytics.totalAuditLogs ?? logs.length}</span>
          </div>

          {logs.length === 0 ? (
            <p className="muted">No audit log entries match the selected filters.</p>
          ) : (
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Timestamp</th>
                    <th>Action</th>
                    <th>Actor</th>
                    <th>Patient</th>
                    <th>Visit ID</th>
                    <th>Details</th>
                  </tr>
                </thead>
                <tbody>
                  {logs.map((entry) => (
                    <tr key={entry.id || entry._id}>
                      <td>
                        {entry.createdAt
                          ? new Date(entry.createdAt).toLocaleString()
                          : "—"}
                      </td>
                      <td>
                        <span className="badge">{entry.action}</span>
                      </td>
                      <td>{entry.actorRole}</td>
                      <td>{entry.patientName || "—"}</td>
                      <td>{entry.visitId || "—"}</td>
                      <td>{entry.details || "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}