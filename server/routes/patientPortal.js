import express from "express";
import multer from "multer";
import mongoose from "mongoose";
import Visit from "../models/Visit.js";
import Patient from "../models/Patient.js";
import AuditLog from "../models/AuditLog.js";
import { callSessionManager } from "../services/aiService.js";

const router = express.Router();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
});

async function writePatientAudit({ visit, actorId = "", action, details = "", metadata = {} }) {
  await AuditLog.create({
    visitId: visit?._id || null,
    patientId: visit?.patientId || null,
    patientName: visit?.patientName || "",
    actorId: String(actorId || ""),
    actorRole: "patient",
    action,
    details,
    metadata: {
      visitIdString: visit?._id ? String(visit._id) : "",
      ...metadata,
    },
  }).catch((err) => {
    console.warn("Patient AuditLog write failed:", err.message);
  });
}

function getCallIdForVisit(visit) {
  return visit?.callId || `call_${String(visit._id)}`;
}

// Get visit context, consent state, signaling, and live subtitles for patient portal
router.get("/visits/:visitId", async (req, res, next) => {
  try {
    const visit = await Visit.findById(req.params.visitId).lean();
    if (!visit) {
      return res.status(404).json({ error: "Visit not found" });
    }

    const session = callSessionManager.getSessionByCallId(getCallIdForVisit(visit));
    res.json({
      visit: {
        _id: visit._id,
        callId: getCallIdForVisit(visit),
        patientId: visit.patientId,
        patientName: visit.patientName,
        visitType: visit.visitType,
        targetLanguage: visit.targetLanguage,
        consentStatus: visit.consentStatus,
        doctorConsent: visit.doctorConsent,
        patientConsent: visit.patientConsent,
        status: visit.status,
        patientSummary: visit.status === "APPROVED" ? visit.patientSummary : "",
        nextAppointment: visit.nextAppointment || "",
        signaling: visit.signaling || { offer: null, answer: null, iceCandidates: [] },
      },
      liveSubtitles: session ? session.subtitles : [],
    });
  } catch (err) {
    next(err);
  }
});

// Patient grants or revokes consent (revoking purges active CallSession & stored visit data)
router.post("/visits/:visitId/consent", async (req, res, next) => {
  try {
    const visit = await Visit.findById(req.params.visitId);
    if (!visit) {
      return res.status(404).json({ error: "Visit not found" });
    }

    const nextConsent = String(req.body?.patientConsent || req.body?.consent || "GRANTED")
      .trim()
      .toUpperCase();

    if (!["GRANTED", "REVOKED", "PENDING"].includes(nextConsent)) {
      return res.status(400).json({ error: "Invalid consent value" });
    }

    visit.patientConsent = nextConsent;

    if (nextConsent === "REVOKED") {
      visit.consentStatus = "REVOKED";
      visit.transcript = "";
      visit.dialogueSummary = "";
      visit.subtitles = [];
      visit.dialogues = [];
      visit.soapDraft = {
        subjective: "",
        objective: "",
        assessment: "",
        plan: "",
        verifyFlags: [],
      };
      visit.patientSummary = "";
      callSessionManager.purgeSessionData(getCallIdForVisit(visit), "patient_consent_revoked");
      await visit.save();

      await writePatientAudit({
        visit,
        actorId: req.body?.actorId || "",
        action: "PATIENT_CONSENT_REVOKED",
        details: "Patient revoked consent; session and visit transcript data purged",
      });
    } else {
      visit.consentStatus =
        visit.doctorConsent === "GRANTED" && visit.patientConsent === "GRANTED"
          ? "GRANTED"
          : "PENDING";
      await visit.save();

      await writePatientAudit({
        visit,
        actorId: req.body?.actorId || "",
        action: "PATIENT_CONSENT_GRANTED",
        details: `Patient consent set to ${nextConsent}`,
      });
    }

    res.json({
      visitId: visit._id,
      consentStatus: visit.consentStatus,
      doctorConsent: visit.doctorConsent,
      patientConsent: visit.patientConsent,
    });
  } catch (err) {
    next(err);
  }
});

// Patient WebRTC signaling (answer, ice-candidate, hangup)
router.post("/visits/:visitId/signal", async (req, res, next) => {
  try {
    const visit = await Visit.findById(req.params.visitId);
    if (!visit) {
      return res.status(404).json({ error: "Visit not found" });
    }

    const { type, payload, actorId = "" } = req.body || {};
    const normalizedType = String(type || "").trim().toLowerCase();
    visit.signaling = visit.signaling || { offer: null, answer: null, iceCandidates: [] };

    if (normalizedType === "answer") {
      visit.signaling.answer = payload;
    } else if (normalizedType === "ice-candidate" || normalizedType === "candidate") {
      if (payload) {
        visit.signaling.iceCandidates.push({
          role: "patient",
          candidate: payload,
          createdAt: new Date(),
        });
      }
    } else if (normalizedType === "hangup" || normalizedType === "end") {
      const session = callSessionManager.getSessionByCallId(getCallIdForVisit(visit));
      if (session) {
        callSessionManager.endSession(session.sessionId, "patient_hangup");
      }
    } else {
      return res.status(400).json({ error: `Unsupported patient signaling type: ${type}` });
    }

    await visit.save();

    await writePatientAudit({
      visit,
      actorId,
      action: `PATIENT_SIGNAL_${normalizedType.toUpperCase()}`,
      details: `Patient signaling event ${normalizedType}`,
    });

    res.json({ ok: true, signaling: visit.signaling });
  } catch (err) {
    next(err);
  }
});

// Patient audio chunk upload -> tagged as speaker: "Patient", portalRole: "patient"
router.post("/visits/:visitId/audio-chunk", upload.single("audio"), async (req, res, next) => {
  try {
    const visit = await Visit.findById(req.params.visitId);
    if (!visit) {
      return res.status(404).json({ error: "Visit not found" });
    }

    const dualConsented =
      visit.consentStatus === "GRANTED" &&
      visit.doctorConsent === "GRANTED" &&
      visit.patientConsent === "GRANTED";

    if (!dualConsented) {
      return res.status(403).json({
        error: "Dual consent must be granted before streaming patient audio",
      });
    }

    if (!req.file?.buffer?.length) {
      return res.status(400).json({ error: "Audio file is required" });
    }

    const patient =
      visit.patientId && mongoose.Types.ObjectId.isValid(String(visit.patientId))
        ? await Patient.findById(visit.patientId).lean()
        : {};

    const targetLanguage = req.body?.targetLanguage || visit.targetLanguage || "en-IN";
    const session = callSessionManager.getOrCreateSession({
      sessionId: `sess_${String(visit._id)}`,
      callId: getCallIdForVisit(visit),
      patient: patient || {},
      visitType: visit.visitType || "Primary Care Follow-up",
      targetLanguage,
      metadata: { visitId: String(visit._id) },
    });

    const chunkResult = await session.addAudioChunk({
      buffer: req.file.buffer,
      mimeType: req.file.mimetype || "audio/webm",
      filename: req.file.originalname || "patient-chunk.webm",
      speaker: "Patient",
      portalRole: "patient",
      targetLanguage,
      timestampMs: Number(req.body?.timestampMs || Date.now()),
      audioSeconds: Number(req.body?.audioSeconds || 3.5),
    });

    visit.transcript = chunkResult.transcript;
    visit.dialogueSummary = chunkResult.dialogueSummary;
    visit.subtitles = session.subtitles;
    visit.dialogues = session.dialogues;
    visit.detectedLanguages = session.detectedLanguages;
    await visit.save();

    await writePatientAudit({
      visit,
      actorId: req.body?.actorId || "",
      action: "PATIENT_AUDIO_CHUNK_PROCESSED",
      details: `Processed Patient chunk (${chunkResult.detectedLanguage})`,
    });

    res.json({
      ok: true,
      ...chunkResult,
    });
  } catch (err) {
    next(err);
  }
});

export default router;