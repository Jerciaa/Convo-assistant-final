// server/routes/auditAnalytics.js
import express from "express";
import mongoose from "mongoose";
import AuditLog from "../models/AuditLog.js";

const router = express.Router();

function getVisitModel() {
  return mongoose.models.Visit || null;
}

async function buildAuditPayload(req) {
  const query = {};
  if (req.query.action) query.action = String(req.query.action);
  if (req.query.actorRole) query.actorRole = String(req.query.actorRole);
  if (req.query.visitId && mongoose.isValidObjectId(req.query.visitId)) {
    query.visitId = req.query.visitId;
  }

  const rawLogs = await AuditLog.find(query)
    .sort({ createdAt: -1 })
    .limit(100)
    .lean();

  const logs = rawLogs.map((entry) => ({
    id: String(entry._id),
    _id: String(entry._id),
    action: entry.action,
    visitId: entry.visitId ? String(entry.visitId) : null,
    patientId: entry.patientId ? String(entry.patientId) : null,
    patientName: entry.patientName || "",
    actorRole: entry.actorRole,
    details: entry.details || "",
    createdAt: entry.createdAt,
  }));

  return { ok: true, logs };
}

async function buildAnalyticsPayload() {
  const Visit = getVisitModel();

  const [actionCounts, totalAuditEvents, visits] = await Promise.all([
    AuditLog.aggregate([
      { $group: { _id: "$action", count: { $sum: 1 } } },
      { $sort: { count: -1 } },
    ]),
    AuditLog.countDocuments(),
    Visit
      ? Visit.find({})
          .select("status consentStatus doctorConsent patientConsent qualityScore")
          .lean()
      : Promise.resolve([]),
  ]);

  const byAction = Object.fromEntries(actionCounts.map((row) => [row._id, row.count]));

  const totalVisits = visits.length;
  const dualConsentVisits = visits.filter(
    (v) =>
      v.consentStatus === "GRANTED" &&
      v.doctorConsent === "GRANTED" &&
      v.patientConsent === "GRANTED"
  ).length;
  const approvedSoapCount = visits.filter((v) => v.status === "APPROVED").length;
  const scored = visits.map((v) => Number(v.qualityScore || 0)).filter((n) => n > 0);
  const avgQualityScore =
    scored.length > 0
      ? Number((scored.reduce((sum, val) => sum + val, 0) / scored.length).toFixed(1))
      : 0;

  return {
    ok: true,
    totalAuditEvents,
    byAction,
    actionCounts,
    totalVisits,
    dualConsentVisits,
    zeroStorageVisits: totalVisits - dualConsentVisits,
    approvedSoapCount,
    avgQualityScore,
  };
}

router.get(["/", "/logs", "/visits"], async (req, res) => {
  try {
    const payload = await buildAuditPayload(req);
    return res.json(payload);
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});

router.get(["/overview", "/summary", "/metrics"], async (req, res) => {
  try {
    const payload = await buildAnalyticsPayload();
    return res.json(payload);
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});

export default router;