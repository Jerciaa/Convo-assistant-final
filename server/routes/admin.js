import express from "express";
import mongoose from "mongoose";
import AuditLog from "../models/AuditLog.js";

const router = express.Router();

function getVisitModel() {
  return mongoose.models.Visit || null;
}

function getPatientModel() {
  return mongoose.models.Patient || null;
}

async function getAuditEntries(req) {
  const filter = {};

  if (req.query.action && String(req.query.action) !== "ALL") {
    filter.action = String(req.query.action).trim();
  }
  if (req.query.actorRole && String(req.query.actorRole) !== "ALL") {
    filter.actorRole = String(req.query.actorRole).trim();
  }
  if (req.query.visitId && mongoose.isValidObjectId(String(req.query.visitId))) {
    filter.visitId = String(req.query.visitId);
  }
  if (req.query.patientId && mongoose.isValidObjectId(String(req.query.patientId))) {
    filter.patientId = String(req.query.patientId);
  }

  const limitRaw = Number(req.query.limit || 100);
  const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(limitRaw, 1), 500) : 100;

  const docs = await AuditLog.find(filter)
    .sort({ createdAt: -1 })
    .limit(limit)
    .lean();

  return docs.map((doc) => ({
    id: String(doc._id),
    _id: String(doc._id),
    action: doc.action,
    visitId: doc.visitId ? String(doc.visitId) : null,
    patientId: doc.patientId ? String(doc.patientId) : null,
    patientName: doc.patientName || "",
    actorRole: doc.actorRole,
    details: doc.details || "",
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  }));
}

async function getAnalyticsSummary() {
  const Visit = getVisitModel();
  const Patient = getPatientModel();

  const [actionRows, totalAuditLogs, visits, totalPatients] = await Promise.all([
    AuditLog.aggregate([
      { $group: { _id: "$action", count: { $sum: 1 } } },
      { $sort: { count: -1 } },
    ]),
    AuditLog.countDocuments(),
    Visit
      ? Visit.find({})
          .select("status consentStatus doctorConsent patientConsent qualityScore generationTimeMs aiFallbackUsed")
          .lean()
      : Promise.resolve([]),
    Patient ? Patient.countDocuments() : Promise.resolve(0),
  ]);

  const byAction = Object.fromEntries(actionRows.map((row) => [row._id, row.count]));

  const totalVisits = visits.length;
  const dualConsentVisits = visits.filter(
    (v) =>
      v.consentStatus === "GRANTED" &&
      v.doctorConsent === "GRANTED" &&
      v.patientConsent === "GRANTED"
  ).length;
  const zeroStorageVisits = Math.max(totalVisits - dualConsentVisits, 0);
  const approvedSoapCount = visits.filter((v) => v.status === "APPROVED").length;
  const pendingReviewCount = visits.filter((v) => v.status === "PENDING_REVIEW").length;
  const fallbackCount = visits.filter((v) => Boolean(v.aiFallbackUsed)).length;

  const qualityScores = visits
    .map((v) => Number(v.qualityScore || 0))
    .filter((n) => Number.isFinite(n) && n > 0);
  const avgQualityScore =
    qualityScores.length > 0
      ? Number(
          (qualityScores.reduce((acc, n) => acc + n, 0) / qualityScores.length).toFixed(1)
        )
      : 0;

  return {
    ok: true,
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
    actionBreakdown: actionRows.map((row) => ({
      action: row._id,
      count: row.count,
    })),
  };
}

// GET /api/admin/audit and /api/admin/logs
router.get(["/audit", "/logs"], async (req, res) => {
  try {
    const logs = await getAuditEntries(req);
    return res.json({ ok: true, logs });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});

// GET /api/admin/analytics and /api/admin/overview
router.get(["/analytics", "/overview", "/summary"], async (req, res) => {
  try {
    const analytics = await getAnalyticsSummary();
    return res.json(analytics);
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});

// GET /api/admin (combined overview + recent logs)
router.get("/", async (req, res) => {
  try {
    const [analytics, logs] = await Promise.all([
      getAnalyticsSummary(),
      getAuditEntries(req),
    ]);
    return res.json({
      ok: true,
      analytics,
      logs,
    });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});

export default router;