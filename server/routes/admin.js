import express from "express";
import mongoose from "mongoose";
import AuditLog from "../models/AuditLog.js";
import Patient from "../models/Patient.js";
import Visit from "../models/Visit.js";

const router = express.Router();

function buildAuditFilter(query = {}) {
  const filter = {};

  if (query.action && String(query.action).toUpperCase() !== "ALL") {
    filter.action = String(query.action).trim();
  }

  if (query.actorRole && String(query.actorRole).toLowerCase() !== "all") {
    filter.actorRole = String(query.actorRole).trim().toLowerCase();
  }

  if (query.visitId && String(query.visitId).trim()) {
    const rawVisitId = String(query.visitId).trim();
    if (mongoose.Types.ObjectId.isValid(rawVisitId)) {
      filter.$or = [
        { visitId: new mongoose.Types.ObjectId(rawVisitId) },
        { "metadata.visitIdString": rawVisitId },
      ];
    } else {
      filter["metadata.visitIdString"] = rawVisitId;
    }
  }

  return filter;
}

async function computeAnalytics(totalAuditLogsOverride = null) {
  const [
    totalAuditLogs,
    totalPatients,
    visits,
    actionBreakdownDocs,
  ] = await Promise.all([
    typeof totalAuditLogsOverride === "number"
      ? Promise.resolve(totalAuditLogsOverride)
      : AuditLog.countDocuments({}),
    Patient.countDocuments({}),
    Visit.find({})
      .select(
        "consentStatus doctorConsent patientConsent status qualityScore aiFallbackUsed"
      )
      .lean(),
    AuditLog.aggregate([
      { $group: { _id: "$action", count: { $sum: 1 } } },
    ]),
  ]);

  const byAction = {};
  for (const item of actionBreakdownDocs) {
    if (item._id) {
      byAction[item._id] = item.count;
    }
  }

  const totalVisits = visits.length;
  const dualConsentVisits = visits.filter(
    (v) =>
      v.consentStatus === "GRANTED" &&
      v.doctorConsent === "GRANTED" &&
      v.patientConsent === "GRANTED"
  ).length;
  const zeroStorageVisits = Math.max(0, totalVisits - dualConsentVisits);
  const approvedSoapCount = visits.filter((v) => v.status === "APPROVED").length;
  const pendingReviewCount = visits.filter(
    (v) => v.status === "DRAFT" || v.status === "PENDING_REVIEW" || v.status === "IN_PROGRESS"
  ).length;
  const fallbackCount = visits.filter((v) => Boolean(v.aiFallbackUsed)).length;

  const scoredVisits = visits.filter(
    (v) => typeof v.qualityScore === "number" && v.qualityScore > 0
  );
  const avgQualityScore =
    scoredVisits.length > 0
      ? Math.round(
          scoredVisits.reduce((sum, v) => sum + v.qualityScore, 0) / scoredVisits.length
        )
      : 0;

  return {
    totalAuditLogs,
    totalPatients,
    totalVisits,
    dualConsentVisits,
    zeroStorageVisits,
    approvedSoapCount,
    pendingReviewCount,
    fallbackCount,
    avgQualityScore,
    byAction,
  };
}

async function queryAuditLogs(query = {}) {
  const filter = buildAuditFilter(query);
  const parsedLimit = Number.parseInt(query.limit, 10);
  const limit =
    Number.isFinite(parsedLimit) && parsedLimit > 0 ? Math.min(parsedLimit, 500) : 100;

  const docs = await AuditLog.find(filter)
    .sort({ createdAt: -1 })
    .limit(limit)
    .lean();

  return docs.map((doc) => ({
    id: String(doc._id),
    _id: String(doc._id),
    visitId: doc.visitId ? String(doc.visitId) : doc.metadata?.visitIdString || "",
    patientId: doc.patientId ? String(doc.patientId) : "",
    patientName: doc.patientName || "",
    actorId: doc.actorId || "",
    actorRole: doc.actorRole || "system",
    action: doc.action,
    details: doc.details || "",
    createdAt: doc.createdAt,
  }));
}

// Combined endpoint queried by AdminAuditPage first: GET /api/admin
router.get("/", async (req, res, next) => {
  try {
    const [logs, analytics] = await Promise.all([
      queryAuditLogs(req.query),
      computeAnalytics(),
    ]);
    res.json({ analytics, logs });
  } catch (err) {
    next(err);
  }
});

// Analytics endpoint: GET /api/admin/analytics
router.get("/analytics", async (_req, res, next) => {
  try {
    const analytics = await computeAnalytics();
    res.json({ analytics, ...analytics });
  } catch (err) {
    next(err);
  }
});

// Audit log query endpoint: GET /api/admin/audit
router.get("/audit", async (req, res, next) => {
  try {
    const logs = await queryAuditLogs(req.query);
    res.json({ logs });
  } catch (err) {
    next(err);
  }
});

export default router;