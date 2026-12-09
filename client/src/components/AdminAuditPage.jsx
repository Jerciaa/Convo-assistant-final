import React, { useEffect, useState } from "react";
import { Search, ShieldAlert, BarChart3 } from "lucide-react";
import { apiRequest } from "../api.js";

const ACTION_OPTIONS = [
  "",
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
];

export default function AdminDashboard() {
  const [logs, setLogs] = useState([]);
  const [metrics, setMetrics] = useState({
    totalVisits: 0,
    reviewedTotal: 0,
    approvedCount: 0,
    editedCount: 0,
    rejectedCount: 0,
    fallbackCount: 0,
    acceptanceRate: 0,
    editRate: 0,
    rejectionRate: 0,
    avgLatencyMs: 0,
    maxLatencyMs: 0,
    latencySlaRate: 100,
    avgQualityScore: 0,
    totalCostUsd: 0,
    avgCostPerNoteUsd: 0,
  });
  const [actionFilter, setActionFilter] = useState("");
  const [roleFilter, setRoleFilter] = useState("");
  const [search, setSearch] = useState("");
  const [errorMessage, setErrorMessage] = useState("");

  async function loadAuditAndMetrics() {
    try {
      const params = new URLSearchParams();
      if (actionFilter) params.set("action", actionFilter);
      if (roleFilter) params.set("actorRole", roleFilter);
      if (search.trim()) params.set("search", search.trim());

      const [logRes, metricsRes] = await Promise.all([
        apiRequest(`/admin/audit-logs?${params.toString()}`),
        apiRequest("/admin/metrics"),
      ]);
      setLogs(logRes.logs || []);
      if (metricsRes) setMetrics(metricsRes);
    } catch (err) {
      setErrorMessage(err.message);
    }
  }

  useEffect(() => {
    loadAuditAndMetrics();
  }, [actionFilter, roleFilter]);

  function handleSearchSubmit(e) {
    e.preventDefault();
    loadAuditAndMetrics();
  }

  return (
    <div className="admin-layout">
      {errorMessage && <div className="alert-error">{errorMessage}</div>}

      <div className="card">
        <h3>
          <BarChart3 size={18} /> Team Note & Pipeline Metrics (Acceptance, Edits, Rejections, Latency & Cost)
        </h3>
        <div className="metrics-grid">
          <div className="metric-card">
            <span className="metric-label">Acceptance Rate</span>
            <strong className="metric-value">{metrics.acceptanceRate}%</strong>
            <span className="muted">
              {metrics.approvedCount} approved / {metrics.reviewedTotal} reviewed
            </span>
          </div>

          <div className="metric-card">
            <span className="metric-label">Edit Rate</span>
            <strong className="metric-value">{metrics.editRate}%</strong>
            <span className="muted">{metrics.editedCount} notes edited prior to decision</span>
          </div>

          <div className="metric-card">
            <span className="metric-label">Rejection Rate</span>
            <strong className="metric-value">{metrics.rejectionRate}%</strong>
            <span className="muted">{metrics.rejectedCount} notes rejected</span>
          </div>

          <div className="metric-card">
            <span className="metric-label">Avg Latency (SLA &le; 90s)</span>
            <strong className="metric-value">
              {(Number(metrics.avgLatencyMs || 0) / 1000).toFixed(1)}s
            </strong>
            <span className="muted">
              Max {(Number(metrics.maxLatencyMs || 0) / 1000).toFixed(1)}s · SLA {metrics.latencySlaRate}%
            </span>
          </div>

          <div className="metric-card">
            <span className="metric-label">Avg Quality & Cost / Note</span>
            <strong className="metric-value">{metrics.avgQualityScore}/100</strong>
            <span className="muted">
              Avg ${Number(metrics.avgCostPerNoteUsd || 0).toFixed(5)} · Fallbacks {metrics.fallbackCount}
            </span>
          </div>
        </div>
      </div>

      <div className="card">
        <h3>
          <ShieldAlert size={18} /> Searchable Compliance & Audit Trail
        </h3>

        <form onSubmit={handleSearchSubmit} className="filter-bar">
          <div className="input-wrap compact">
            <Search size={15} />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search patient name, action, or event details..."
            />
          </div>

          <select value={actionFilter} onChange={(e) => setActionFilter(e.target.value)}>
            {ACTION_OPTIONS.map((act) => (
              <option key={act || "ALL"} value={act}>
                {act || "All Audit Actions"}
              </option>
            ))}
          </select>

          <select value={roleFilter} onChange={(e) => setRoleFilter(e.target.value)}>
            <option value="">All Roles</option>
            <option value="doctor">doctor</option>
            <option value="patient">patient</option>
            <option value="admin">admin</option>
            <option value="system">system</option>
          </select>

          <button type="submit" className="btn btn-primary">
            Filter
          </button>
        </form>

        <div className="table-wrap">
          <table className="audit-table">
            <thead>
              <tr>
                <th>Timestamp</th>
                <th>Action</th>
                <th>Actor</th>
                <th>Patient</th>
                <th>Details</th>
              </tr>
            </thead>
            <tbody>
              {logs.length === 0 ? (
                <tr>
                  <td colSpan={5} className="muted">
                    No audit records match the current filter.
                  </td>
                </tr>
              ) : (
                logs.map((log) => (
                  <tr key={log._id}>
                    <td>{new Date(log.createdAt).toLocaleString()}</td>
                    <td>
                      <span className="badge">{log.action}</span>
                    </td>
                    <td>{log.actorRole}</td>
                    <td>{log.patientName || "—"}</td>
                    <td>{log.details}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}