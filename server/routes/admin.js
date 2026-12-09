import express from "express";
import AuditLog from "../models/AuditLog.js";
import Visit from "../models/Visit.js";
import { authenticate, authorizeRoles } from "../middleware/auth.js";

const router = express.Router();

router.use(authenticate, authorizeRoles("admin", "doctor"));

router.get("/audit-logs", async (req, res) => {
  try {
    const { action = "", actorRole = "", search = "" } = req.query || {};
    const query = {};

    if (action) query.action = action;
    if (actorRole) query.actorRole = actorRole;
    if (search && String(search).trim()) {
      const rx = new RegExp(String(search).trim(), "i");
      query.$or = [{ patientName: rx }, { details: rx }, { action: rx }];
    }

    const logs = await AuditLog.find(query).sort({ createdAt: -1 }).limit(250);
    return res.json({ logs });
  } catch (err) {
    return res.status(500).json({ error: err.message || "Failed to load audit logs" });
  }
});

router.get("/metrics", async (_req, res) => {
  try {
    const visits = await Visit.find().lean();

    const approvedCount = visits.filter((v) => v.status === "APPROVED").length;
    const rejectedCount = visits.filter((v) => v.status === "REJECTED").length;
    const editedCount = visits.filter((v) => Boolean(v.soapEdited)).length;
    const reviewedTotal = approvedCount + rejectedCount;

    const notesWithLatency = visits.filter((v) => Number(v.generationTimeMs || 0) > 0);
    const avgLatencyMs =
      notesWithLatency.length > 0
        ? Math.round(
            notesWithLatency.reduce((sum, v) => sum + Number(v.generationTimeMs || 0), 0) /
              notesWithLatency.length
          )
        : 0;
    const maxLatencyMs =
      notesWithLatency.length > 0
        ? Math.max(...notesWithLatency.map((v) => Number(v.generationTimeMs || 0)))
        : 0;

    const slaCompliantNotes = notesWithLatency.filter(
      (v) => Number(v.generationTimeMs || 0) <= 90000
    ).length;
    const latencySlaRate =
      notesWithLatency.length > 0
        ? Number(((slaCompliantNotes / notesWithLatency.length) * 100).toFixed(1))
        : 100;

    const scoredNotes = visits.filter((v) => Number(v.qualityScore || 0) > 0);
    const avgQualityScore =
      scoredNotes.length > 0
        ? Number(
            (
              scoredNotes.reduce((sum, v) => sum + Number(v.qualityScore || 0), 0) /
              scoredNotes.length
            ).toFixed(1)
          )
        : 0;

    const totalCostUsd = Number(
      visits.reduce((sum, v) => sum + Number(v.estimatedCostUsd || 0), 0).toFixed(6)
    );
    const avgCostPerNoteUsd =
      notesWithLatency.length > 0
        ? Number((totalCostUsd / notesWithLatency.length).toFixed(6))
        : 0;

    const fallbackCount = visits.filter((v) => Boolean(v.aiFallbackUsed)).length;

    const acceptanceRate =
      reviewedTotal > 0 ? Number(((approvedCount / reviewedTotal) * 100).toFixed(1)) : 0;
    const rejectionRate =
      reviewedTotal > 0 ? Number(((rejectedCount / reviewedTotal) * 100).toFixed(1)) : 0;
    const editRate =
      reviewedTotal > 0 ? Number(((editedCount / reviewedTotal) * 100).toFixed(1)) : 0;

    return res.json({
      totalVisits: visits.length,
      reviewedTotal,
      approvedCount,
      editedCount,
      rejectedCount,
      fallbackCount,
      acceptanceRate,
      editRate,
      rejectionRate,
      avgLatencyMs,
      maxLatencyMs,
      latencySlaRate,
      avgQualityScore,
      totalCostUsd,
      avgCostPerNoteUsd,
    });
  } catch (err) {
    return res.status(500).json({ error: err.message || "Failed to load team metrics" });
  }
});

export default router;