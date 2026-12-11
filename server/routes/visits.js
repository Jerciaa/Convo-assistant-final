import express from "express";
import multer from "multer";
import mongoose from "mongoose";
import Visit from "../models/Visit.js";
import Patient from "../models/Patient.js";
import AuditLog from "../models/AuditLog.js";
import { aiService, callSessionManager } from "../services/aiService.js";

const router = express.Router();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
});

const ALLOWED_LOGIN_PATIENTS = [
  {
    name: "Meera Krishnan",
    email: "meera.krishnan@patient.demo",
    language: "ta-IN",
  },
  {
    name: "Rahul Sharma",
    email: "rahul.sharma@patient.demo",
    language: "hi-IN",
  },
  {
    name: "Arjun Menon",
    email: "arjun.menon@patient.demo",
    language: "ml-IN",
  },
];

function isAllowedLoginPatient(patient) {
  const name = String(patient?.name || "").trim().toLowerCase();
  const email = String(patient?.email || "").trim().toLowerCase();
  return ALLOWED_LOGIN_PATIENTS.some(
    (allowed) =>
      allowed.name.toLowerCase() === name ||
      (email && allowed.email.toLowerCase() === email)
  );
}

function isValidObjectId(id) {
  return typeof id === "string" && mongoose.Types.ObjectId.isValid(id);
}

async function writeAuditLog({
  visit,
  actorId = "",
  actorRole = "doctor",
  action,
  details = "",
  metadata = {},
}) {
  if (!action) return;
  const visitObjectId =
    visit?._id && isValidObjectId(String(visit._id))
      ? new mongoose.Types.ObjectId(String(visit._id))
      : null;

  await AuditLog.create({
    visitId: visitObjectId,
    patientId: visit?.patientId || null,
    patientName: visit?.patientName || "",
    actorId: String(actorId || ""),
    actorRole,
    action,
    details,
    metadata: {
      visitIdString: visit?._id ? String(visit._id) : "",
      ...metadata,
    },
  }).catch((err) => {
    console.warn("AuditLog write failed:", err.message);
  });
}

function getCallIdForVisit(visit) {
  return visit?.callId || `call_${String(visit._id)}`;
}

function hasDualConsent(visit) {
  return (
    visit?.consentStatus === "GRANTED" &&
    visit?.doctorConsent === "GRANTED" &&
    visit?.patientConsent === "GRANTED"
  );
}

function deriveCallStatus(visit) {
  const sig = visit?.signaling || {};
  if (!visit?.callActive) return "IDLE";
  if (sig.answer) return "CONNECTED";
  if (sig.offer) return "RINGING";
  return "RINGING";
}

function serializeVisitForClient(visitDoc) {
  const v =
    visitDoc && typeof visitDoc.toObject === "function"
      ? visitDoc.toObject()
      : { ...(visitDoc || {}) };

  const sig = v.signaling || { offer: null, answer: null, iceCandidates: [] };
  const iceList = Array.isArray(sig.iceCandidates) ? sig.iceCandidates : [];

  const doctorIceCandidates = iceList
    .filter((item) => String(item?.role || "").toLowerCase() === "doctor")
    .map((item) => item.candidate)
    .filter(Boolean);

  const patientIceCandidates = iceList
    .filter((item) => String(item?.role || "").toLowerCase() === "patient")
    .map((item) => item.candidate)
    .filter(Boolean);

  const callActive = Boolean(v.callActive);

  return {
    ...v,
    callActive,
    callStatus: deriveCallStatus({ ...v, callActive, signaling: sig }),
    webrtcOffer: sig.offer || null,
    webrtcAnswer: sig.answer || null,
    doctorIceCandidates,
    patientIceCandidates,
  };
}

async function handleSignalingAction(visit, { type, payload, role = "doctor", actorId = "" }) {
  const normalizedType = String(type || "").trim().toLowerCase();
  const callId = getCallIdForVisit(visit);

  visit.signaling = visit.signaling || { offer: null, answer: null, iceCandidates: [] };

  if (normalizedType === "offer") {
    visit.signaling.offer = payload;
    visit.signaling.answer = null;
    visit.callActive = true;
    callSessionManager.getOrCreateSession({
      sessionId: `sess_${String(visit._id)}`,
      callId,
      visitType: visit.visitType,
      targetLanguage: visit.targetLanguage || "en-IN",
      metadata: { visitId: String(visit._id) },
    });
  } else if (normalizedType === "answer") {
    visit.signaling.answer = payload;
    visit.callActive = true;
  } else if (normalizedType === "ice-candidate" || normalizedType === "candidate") {
    if (payload) {
      visit.signaling.iceCandidates.push({
        role,
        candidate: payload,
        createdAt: new Date(),
      });
    }
  } else if (normalizedType === "hangup" || normalizedType === "end" || normalizedType === "decline") {
    visit.callActive = false;
    visit.signaling.offer = null;
    visit.signaling.answer = null;
    const session = callSessionManager.getSessionByCallId(callId);
    if (session) {
      callSessionManager.endSession(session.sessionId, `call_${normalizedType}`);
    }
    if (visit.status === "IN_PROGRESS") {
      visit.status = "PENDING_REVIEW";
    }
  } else {
    const err = new Error(`Unsupported signaling type: ${type}`);
    err.statusCode = 400;
    throw err;
  }

  await visit.save();

  await writeAuditLog({
    visit,
    actorId,
    actorRole: role === "patient" ? "patient" : "doctor",
    action: `WEBRTC_${normalizedType.toUpperCase()}`,
    details: `Signaling event ${normalizedType} from ${role}`,
  });

  return visit;
}

// List visits for doctor workspace
router.get("/", async (req, res, next) => {
  try {
    const filter = {};
    if (req.query.patientId && isValidObjectId(String(req.query.patientId))) {
      filter.patientId = req.query.patientId;
    }
    if (req.query.status) {
      filter.status = String(req.query.status).trim().toUpperCase();
    }

    const visits = await Visit.find(filter).sort({ updatedAt: -1 }).limit(100).lean();
    res.json({ visits: visits.map(serializeVisitForClient) });
  } catch (err) {
    next(err);
  }
});

// Must stay BEFORE router.get("/:id", ...) so "patients" is never cast as a Visit ObjectId
router.get("/patients", async (_req, res, next) => {
  try {
    const allPatients = await Patient.find({}).sort({ name: 1 }).limit(200).lean();
    const patients = allPatients.filter(isAllowedLoginPatient);
    res.json({ patients });
  } catch (err) {
    next(err);
  }
});

// Live Server-Sent Events (SSE) stream for a doctor's visit session
router.get("/:id/stream", async (req, res, next) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({ error: "Invalid visit ID" });
    }

    const visit = await Visit.findById(req.params.id).lean();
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
      session: currentSession ? currentSession.getSnapshot() : null,
      consentStatus: visit.consentStatus,
      status: visit.status,
    });

    const attachSessionPurgeListener = (session) => {
      if (!session || typeof session.on !== "function") return () => {};
      const onPurged = (purgePayload) => {
        sendEvent("dataPurged", {
          visitId: String(visit._id),
          callId,
          ...purgePayload,
        });
      };
      session.on("dataPurged", onPurged);
      return () => session.off("dataPurged", onPurged);
    };

    let detachPurge = attachSessionPurgeListener(currentSession);

    const onSessionCreated = (snapshot) => {
      if (snapshot?.callId !== callId) return;
      detachPurge();
      const createdSession = callSessionManager.getSessionByCallId(callId);
      detachPurge = attachSessionPurgeListener(createdSession);
      sendEvent("sessionCreated", { visitId: String(visit._id), session: snapshot });
    };

    const onSubtitle = (payload) => {
      if (payload?.callId !== callId) return;
      sendEvent("subtitle", { visitId: String(visit._id), ...payload });
    };

    const onSoapGenerated = (payload) => {
      if (payload?.callId !== callId) return;
      sendEvent("soapGenerated", { visitId: String(visit._id), ...payload });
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
      sendEvent("sessionEnded", { visitId: String(visit._id), session: snapshot });
    };

    callSessionManager.on("sessionCreated", onSessionCreated);
    callSessionManager.on("subtitle", onSubtitle);
    callSessionManager.on("soapGenerated", onSoapGenerated);
    callSessionManager.on("consentRevoked", onConsentRevoked);
    callSessionManager.on("sessionEnded", onSessionEnded);

    const heartbeat = setInterval(() => {
      res.write(": keepalive\n\n");
    }, 25000);

    req.on("close", () => {
      clearInterval(heartbeat);
      detachPurge();
      callSessionManager.off("sessionCreated", onSessionCreated);
      callSessionManager.off("subtitle", onSubtitle);
      callSessionManager.off("soapGenerated", onSoapGenerated);
      callSessionManager.off("consentRevoked", onConsentRevoked);
      callSessionManager.off("sessionEnded", onSessionEnded);
      res.end();
    });
  } catch (err) {
    next(err);
  }
});

// Get a single visit + live CallSession snapshot
router.get("/:id", async (req, res, next) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({ error: "Invalid visit ID" });
    }

    const visit = await Visit.findById(req.params.id);
    if (!visit) {
      return res.status(404).json({ error: "Visit not found" });
    }

    const session = callSessionManager.getSessionByCallId(getCallIdForVisit(visit));
    res.json({
      visit: serializeVisitForClient(visit),
      liveSession: session ? session.getSnapshot() : null,
    });
  } catch (err) {
    next(err);
  }
});

// Create a visit and initialize an active CallSession (consent starts PENDING unless explicitly granted)
router.post("/", async (req, res, next) => {
  try {
    const {
      patientId,
      visitType = "Primary Care Follow-up",
      targetLanguage = "en-IN",
      doctorConsent = "PENDING",
      patientConsent = "PENDING",
      actorId = "",
    } = req.body || {};

    const normalizedDoctorConsent = String(doctorConsent || "PENDING").toUpperCase();
    const normalizedPatientConsent = String(patientConsent || "PENDING").toUpperCase();

    const patient =
      patientId && isValidObjectId(String(patientId))
        ? await Patient.findById(patientId).lean()
        : null;

    if (patient && !isAllowedLoginPatient(patient)) {
      return res.status(403).json({ error: "Patient is not in allowed demo portal list" });
    }

    const consentStatus =
      normalizedDoctorConsent === "GRANTED" && normalizedPatientConsent === "GRANTED"
        ? "GRANTED"
        : normalizedDoctorConsent === "REVOKED" || normalizedPatientConsent === "REVOKED"
          ? "REVOKED"
          : "PENDING";

    const visit = await Visit.create({
      patientId: patient?._id || null,
      patientName: patient?.name || req.body?.patientName || "Patient",
      visitType,
      targetLanguage,
      doctorConsent: normalizedDoctorConsent,
      patientConsent: normalizedPatientConsent,
      consentStatus,
      callActive: false,
      status: "IN_PROGRESS",
      signaling: { offer: null, answer: null, iceCandidates: [] },
    });

    const callId = getCallIdForVisit(visit);
    visit.callId = callId;
    await visit.save();

    const session = callSessionManager.getOrCreateSession({
      sessionId: `sess_${String(visit._id)}`,
      callId,
      patient: patient || {},
      visitType,
      targetLanguage,
      metadata: { visitId: String(visit._id) },
    });

    await writeAuditLog({
      visit,
      actorId,
      actorRole: "doctor",
      action: "VISIT_CREATED",
      details: `Created visit (${visitType}) with callId ${callId}`,
    });

    res.status(201).json({
      visit: serializeVisitForClient(visit),
      session: session.getSnapshot(),
    });
  } catch (err) {
    next(err);
  }
});

// Withdraw & purge visit data (supports POST /api/visits/:id/withdraw)
router.post("/:id/withdraw", async (req, res, next) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({ error: "Invalid visit ID" });
    }

    const visit = await Visit.findById(req.params.id);
    if (!visit) {
      return res.status(404).json({ error: "Visit not found" });
    }

    const actorId = req.body?.actorId || "";
    const actorRole = req.body?.actorRole || "doctor";

    visit.doctorConsent = "REVOKED";
    visit.patientConsent = "REVOKED";
    visit.consentStatus = "REVOKED";
    visit.callActive = false;
    visit.transcript = "";
    visit.dialogueSummary = "";
    visit.subtitles = [];
    visit.dialogues = [];
    visit.detectedLanguages = [];
    visit.soapDraft = {
      subjective: "",
      objective: "",
      assessment: "",
      plan: "",
      verifyFlags: [],
    };
    visit.patientSummary = "";
    visit.aiFallbackUsed = false;
    visit.signaling = { offer: null, answer: null, iceCandidates: [] };

    const callId = getCallIdForVisit(visit);
    callSessionManager.purgeSessionData(callId, "visit_withdrawn_and_purged");
    callSessionManager.emit("consentRevoked", {
      visitId: String(visit._id),
      callId,
      reason: "visit_withdrawn_and_purged",
      purgedAt: Date.now(),
    });

    await visit.save();

    await writeAuditLog({
      visit,
      actorId,
      actorRole,
      action: "VISIT_WITHDRAWN_PURGED",
      details: "Consent withdrawn and all live/stored visit transcript and SOAP data purged",
    });

    res.json({
      ok: true,
      purged: true,
      visit: serializeVisitForClient(visit),
    });
  } catch (err) {
    next(err);
  }
});

// WebRTC call signaling (offer, answer, ice-candidate, hangup, decline)
router.post("/:id/signal", async (req, res, next) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({ error: "Invalid visit ID" });
    }

    const visit = await Visit.findById(req.params.id);
    if (!visit) {
      return res.status(404).json({ error: "Visit not found" });
    }

    const { type, payload, role = "doctor", actorId = "" } = req.body || {};
    await handleSignalingAction(visit, { type, payload, role, actorId });
    const callId = getCallIdForVisit(visit);

    res.json({
      ok: true,
      callId,
      signaling: visit.signaling,
      visit: serializeVisitForClient(visit),
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ error: err.message });
    }
    next(err);
  }
});

// Doctor call start / hangup / ice endpoints (compatible with /signal)
router.post("/:id/call/start", async (req, res, next) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({ error: "Invalid visit ID" });
    }
    const visit = await Visit.findById(req.params.id);
    if (!visit) {
      return res.status(404).json({ error: "Visit not found" });
    }
    await handleSignalingAction(visit, {
      type: "offer",
      payload: req.body?.offer || req.body?.payload || null,
      role: "doctor",
      actorId: req.body?.actorId || "",
    });
    res.json({ ok: true, visit: serializeVisitForClient(visit) });
  } catch (err) {
    next(err);
  }
});

router.post("/:id/call/hangup", async (req, res, next) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({ error: "Invalid visit ID" });
    }
    const visit = await Visit.findById(req.params.id);
    if (!visit) {
      return res.status(404).json({ error: "Visit not found" });
    }
    await handleSignalingAction(visit, {
      type: "hangup",
      role: "doctor",
      actorId: req.body?.actorId || "",
    });
    res.json({ ok: true, visit: serializeVisitForClient(visit) });
  } catch (err) {
    next(err);
  }
});

router.post("/:id/call/ice", async (req, res, next) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({ error: "Invalid visit ID" });
    }
    const visit = await Visit.findById(req.params.id);
    if (!visit) {
      return res.status(404).json({ error: "Visit not found" });
    }
    await handleSignalingAction(visit, {
      type: "ice-candidate",
      payload: req.body?.candidate || req.body?.payload || null,
      role: req.body?.role || "doctor",
      actorId: req.body?.actorId || "",
    });
    res.json({ ok: true, visit: serializeVisitForClient(visit) });
  } catch (err) {
    next(err);
  }
});

// Update doctor/patient consent; immediately purges session & visit transcript data if revoked
router.patch("/:id/consent", async (req, res, next) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({ error: "Invalid visit ID" });
    }

    const visit = await Visit.findById(req.params.id);
    if (!visit) {
      return res.status(404).json({ error: "Visit not found" });
    }

    const { doctorConsent, patientConsent, actorId = "", actorRole = "doctor" } = req.body || {};
    if (doctorConsent) visit.doctorConsent = String(doctorConsent).toUpperCase();
    if (patientConsent) visit.patientConsent = String(patientConsent).toUpperCase();

    const isRevoked =
      visit.doctorConsent === "REVOKED" || visit.patientConsent === "REVOKED";

    if (isRevoked) {
      visit.consentStatus = "REVOKED";
      visit.callActive = false;
      visit.transcript = "";
      visit.dialogueSummary = "";
      visit.subtitles = [];
      visit.dialogues = [];
      visit.detectedLanguages = [];
      visit.soapDraft = {
        subjective: "",
        objective: "",
        assessment: "",
        plan: "",
        verifyFlags: [],
      };
      visit.patientSummary = "";
      visit.aiFallbackUsed = false;
      visit.signaling = { offer: null, answer: null, iceCandidates: [] };

      const callId = getCallIdForVisit(visit);
      callSessionManager.purgeSessionData(callId, "consent_revoked");
      callSessionManager.emit("consentRevoked", {
        visitId: String(visit._id),
        callId,
        reason: "consent_revoked",
        purgedAt: Date.now(),
      });
      await visit.save();

      await writeAuditLog({
        visit,
        actorId,
        actorRole,
        action: "CONSENT_REVOKED_PURGED",
        details: "Consent revoked; live session and stored transcript/SOAP data purged",
      });
    } else {
      visit.consentStatus =
        visit.doctorConsent === "GRANTED" && visit.patientConsent === "GRANTED"
          ? "GRANTED"
          : "PENDING";
      await visit.save();

      await writeAuditLog({
        visit,
        actorId,
        actorRole,
        action: "CONSENT_UPDATED",
        details: `Doctor: ${visit.doctorConsent}, Patient: ${visit.patientConsent}`,
      });
    }

    res.json({ visit: serializeVisitForClient(visit) });
  } catch (err) {
    next(err);
  }
});

// Ingest speaker-labeled audio chunk ("Doctor" or "Patient") into CallSession
router.post("/:id/audio-chunk", upload.single("audio"), async (req, res, next) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({ error: "Invalid visit ID" });
    }

    const visit = await Visit.findById(req.params.id);
    if (!visit) {
      return res.status(404).json({ error: "Visit not found" });
    }

    if (!hasDualConsent(visit)) {
      return res.status(403).json({
        error: "Dual doctor and patient consent is required before processing audio chunks",
      });
    }

    if (!req.file?.buffer?.length) {
      return res.status(400).json({ error: "Audio chunk file is required" });
    }

    const speaker = req.body?.speaker || req.body?.role || "Doctor";
    const portalRole =
      req.body?.portalRole ||
      (String(speaker).toLowerCase() === "patient" ? "patient" : "doctor");
    const targetLanguage = req.body?.targetLanguage || visit.targetLanguage || "en-IN";
    const audioSeconds = Number(req.body?.audioSeconds || 3.5);

    const patient =
      visit.patientId && isValidObjectId(String(visit.patientId))
        ? await Patient.findById(visit.patientId).lean()
        : {};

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
      filename: req.file.originalname || "chunk.webm",
      speaker,
      portalRole,
      targetLanguage,
      timestampMs: Number(req.body?.timestampMs || Date.now()),
      audioSeconds,
    });

    visit.transcript = chunkResult.transcript;
    visit.dialogueSummary = chunkResult.dialogueSummary;
    visit.subtitles = session.subtitles;
    visit.dialogues = session.dialogues;
    visit.detectedLanguages = session.detectedLanguages;
    await visit.save();

    await writeAuditLog({
      visit,
      actorId: req.body?.actorId || "",
      actorRole: portalRole === "patient" ? "patient" : "doctor",
      action: "AUDIO_CHUNK_PROCESSED",
      details: `Processed ${chunkResult.subtitle.speaker} chunk (${chunkResult.detectedLanguage})`,
      metadata: {
        speaker: chunkResult.subtitle.speaker,
        detectedLanguage: chunkResult.detectedLanguage,
      },
    });

    res.json({
      ok: true,
      ...chunkResult,
      session: session.getSnapshot(),
      visit: serializeVisitForClient(visit),
    });
  } catch (err) {
    next(err);
  }
});

// Generate grounded SOAP note from active CallSession or persisted visit transcript
router.post("/:id/generate-soap", async (req, res, next) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({ error: "Invalid visit ID" });
    }

    const visit = await Visit.findById(req.params.id);
    if (!visit) {
      return res.status(404).json({ error: "Visit not found" });
    }

    if (!hasDualConsent(visit)) {
      return res.status(403).json({
        error: "Dual consent is required to generate SOAP notes",
      });
    }

    const patient =
      visit.patientId && isValidObjectId(String(visit.patientId))
        ? await Patient.findById(visit.patientId).lean()
        : {};

    const session = callSessionManager.getSessionByCallId(getCallIdForVisit(visit));
    const transcript =
      req.body?.transcript ||
      session?.getTranscript() ||
      visit.transcript ||
      "";
    const dialogueSummary =
      req.body?.dialogueSummary ||
      session?.getDialogueSummary() ||
      visit.dialogueSummary ||
      "";

    const noteResult = session
      ? await session.generateSoapNote({
          patient: patient || {},
          visitType: req.body?.visitType || visit.visitType || "Primary Care Follow-up",
        })
      : await aiService.generateGroundedSoapNote({
          transcript,
          englishNormalizedTranscript: dialogueSummary || transcript,
          dialogueSummary,
          patient: patient || {},
          visitType: req.body?.visitType || visit.visitType || "Primary Care Follow-up",
        });

    visit.transcript = transcript;
    visit.dialogueSummary = dialogueSummary;
    visit.soapDraft = noteResult.soapDraft;
    visit.patientSummary = noteResult.patientSummary;
    if (noteResult.nextAppointment) {
      visit.nextAppointment = noteResult.nextAppointment;
    }
    visit.aiFallbackUsed = Boolean(noteResult.fallbackUsed);
    visit.qualityScore = Number(noteResult.qualityScore || 0);
    visit.status = "PENDING_REVIEW";
    await visit.save();

    await writeAuditLog({
      visit,
      actorId: req.body?.actorId || "",
      actorRole: "doctor",
      action: "SOAP_GENERATED",
      details: `Generated SOAP note (score: ${visit.qualityScore}, fallback: ${visit.aiFallbackUsed})`,
      metadata: {
        qualityScore: visit.qualityScore,
        aiFallbackUsed: visit.aiFallbackUsed,
      },
    });

    res.json({
      visit: serializeVisitForClient(visit),
      note: noteResult,
    });
  } catch (err) {
    next(err);
  }
});

// Approve or edit SOAP note for doctor sign-off
router.patch("/:id/soap", async (req, res, next) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({ error: "Invalid visit ID" });
    }

    const visit = await Visit.findById(req.params.id);
    if (!visit) {
      return res.status(404).json({ error: "Visit not found" });
    }

    const { soapDraft, patientSummary, nextAppointment, approve = false, actorId = "" } =
      req.body || {};

    if (soapDraft && typeof soapDraft === "object") {
      visit.soapDraft = {
        ...(visit.soapDraft || {}),
        ...soapDraft,
      };
    }
    if (typeof patientSummary === "string") {
      visit.patientSummary = patientSummary;
    }
    if (typeof nextAppointment === "string") {
      visit.nextAppointment = nextAppointment;
    }
    if (approve) {
      visit.status = "APPROVED";
      visit.approvedAt = new Date();
    }

    await visit.save();

    await writeAuditLog({
      visit,
      actorId,
      actorRole: "doctor",
      action: approve ? "SOAP_APPROVED" : "SOAP_UPDATED",
      details: approve ? "Doctor approved SOAP note" : "Doctor updated SOAP draft",
    });

    res.json({ visit: serializeVisitForClient(visit) });
  } catch (err) {
    next(err);
  }
});

export default router;