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

function isValidObjectId(id) {
  return typeof id === "string" && mongoose.Types.ObjectId.isValid(id);
}

async function writePatientAudit({ visit, actorId = "", action, details = "", metadata = {} }) {
  const visitObjectId =
    visit?._id && isValidObjectId(String(visit._id))
      ? new mongoose.Types.ObjectId(String(visit._id))
      : null;

  await AuditLog.create({
    visitId: visitObjectId,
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

// Live Server-Sent Events (SSE) stream for patient portal
router.get("/visits/:visitId/stream", async (req, res, next) => {
  try {
    if (!isValidObjectId(req.params.visitId)) {
      return res.status(400).json({ error: "Invalid visit ID" });
    }

    const visit = await Visit.findById(req.params.visitId).lean();
    if (!visit) {
      return res.status(404).json({ error: "Visit not found" });
    }

    const callId = getCallIdForVisit(visit);

    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.flushHeaders?.();

    const sendEvent = (eventName, payload) => {
      res.write(`event: ${eventName}\n`);
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
    };

    const currentSession = callSessionManager.getSessionByCallId(callId);
    sendEvent("connected", {
      visitId: String(visit._id),
      callId,
      consentStatus: visit.consentStatus,
      doctorConsent: visit.doctorConsent,
      patientConsent: visit.patientConsent,
      status: visit.status,
      subtitles: currentSession ? currentSession.subtitles : [],
      patientSummary: visit.status === "APPROVED" ? visit.patientSummary : "",
    });

    const onSubtitle = (payload) => {
      if (payload?.callId !== callId) return;
      sendEvent("subtitle", {
        visitId: String(visit._id),
        callId,
        subtitle: payload.subtitle,
        dialogueTurn: payload.dialogueTurn,
        detectedLanguages: payload.detectedLanguages,
      });
    };

    const onConsentRevoked = (payload) => {
      if (payload?.callId !== callId) return;
      sendEvent("dataPurged", {
        visitId: String(visit._id),
        callId,
        reason: payload.reason || "consent_revoked",
        purgedAt: payload.purgedAt || Date.now(),
      });
    };

    const onSessionEnded = (snapshot) => {
      if (snapshot?.callId !== callId) return;
      sendEvent("sessionEnded", {
        visitId: String(visit._id),
        callId,
        endReason: snapshot.endReason || "ended",
      });
    };

    callSessionManager.on("subtitle", onSubtitle);
    callSessionManager.on("consentRevoked", onConsentRevoked);
    callSessionManager.on("sessionEnded", onSessionEnded);

    const heartbeat = setInterval(() => {
      res.write(": keepalive\n\n");
    }, 25000);

    req.on("close", () => {
      clearInterval(heartbeat);
      callSessionManager.off("subtitle", onSubtitle);
      callSessionManager.off("consentRevoked", onConsentRevoked);
      callSessionManager.off("sessionEnded", onSessionEnded);
      res.end();
    });
  } catch (err) {
    next(err);
  }
});

// Get visit context, consent state, signaling, and live subtitles for patient portal
router.get("/visits/:visitId", async (req, res, next) => {
  try {
    if (!isValidObjectId(req.params.visitId)) {
      return res.status(400).json({ error: "Invalid visit ID" });
    }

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
    if (!isValidObjectId(req.params.visitId)) {
      return res.status(400).json({ error: "Invalid visit ID" });
    }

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

      const callId = getCallIdForVisit(visit);
      callSessionManager.purgeSessionData(callId, "patient_consent_revoked");
      callSessionManager.emit("consentRevoked", {
        visitId: String(visit._id),
        callId,
        reason: "patient_consent_revoked",
        purgedAt: Date.now(),
      });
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
    if (!isValidObjectId(req.params.visitId)) {
      return res.status(400).json({ error: "Invalid visit ID" });
    }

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
    if (!isValidObjectId(req.params.visitId)) {
      return res.status(400).json({ error: "Invalid visit ID" });
    }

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
      visit.patientId && isValidObjectId(String(visit.patientId))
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