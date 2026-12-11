import express from "express";
import multer from "multer";
import mongoose from "mongoose";
import Visit from "../models/Visit.js";
import Patient from "../models/Patient.js";
import Doctor from "../models/Doctor.js";
import AuditLog from "../models/AuditLog.js";
import { SUPPORTED_LANGUAGES, callSessionManager } from "../services/aiService.js";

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
    patientCode: "PAT-102",
  },
  {
    name: "Rahul Sharma",
    email: "rahul.sharma@patient.demo",
    language: "hi-IN",
    patientCode: "PAT-101",
  },
  {
    name: "Arjun Menon",
    email: "arjun.menon@patient.demo",
    language: "ml-IN",
    patientCode: "PAT-103",
  },
];

const PORTAL_LANGUAGES = SUPPORTED_LANGUAGES.slice(0, 10);

function isValidObjectId(id) {
  return typeof id === "string" && mongoose.Types.ObjectId.isValid(id);
}

function escapeRegex(str) {
  return String(str || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function decodeJwtPayloadIfPresent(req) {
  const auth = String(req.headers?.authorization || "");
  if (!auth.toLowerCase().startsWith("bearer ")) return null;
  const token = auth.slice(7).trim();
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  try {
    const normalized = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const json = Buffer.from(normalized, "base64").toString("utf8");
    const parsed = JSON.parse(json);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

function getCallIdForVisit(visit) {
  return visit?.callId || `call_${String(visit._id)}`;
}

function resolvePatientQuery(req) {
  const tokenPayload = decodeJwtPayloadIfPresent(req) || {};
  const rawId =
    req.query?.patientId ||
    req.body?.patientId ||
    req.headers?.["x-patient-id"] ||
    req.user?.patientId ||
    req.user?._id ||
    tokenPayload?.patientId ||
    tokenPayload?._id ||
    tokenPayload?.id ||
    tokenPayload?.sub ||
    "";

  const rawEmail = String(
    req.query?.email ||
      req.body?.email ||
      req.headers?.["x-patient-email"] ||
      req.user?.email ||
      tokenPayload?.email ||
      ""
  )
    .trim()
    .toLowerCase();

  const rawName = String(
    req.query?.name ||
      req.body?.name ||
      req.headers?.["x-patient-name"] ||
      req.user?.name ||
      tokenPayload?.name ||
      ""
  )
    .trim()
    .toLowerCase();

  const rawCode = String(
    req.query?.patientCode ||
      req.body?.patientCode ||
      req.headers?.["x-patient-code"] ||
      req.user?.patientCode ||
      tokenPayload?.patientCode ||
      ""
  )
    .trim()
    .toUpperCase();

  if (rawId && isValidObjectId(String(rawId))) {
    return { _id: new mongoose.Types.ObjectId(String(rawId)) };
  }
  if (rawEmail) {
    return { email: new RegExp(`^${escapeRegex(rawEmail)}$`, "i") };
  }
  if (rawCode) {
    return { patientCode: new RegExp(`^${escapeRegex(rawCode)}$`, "i") };
  }
  if (rawName) {
    return { name: new RegExp(`^${escapeRegex(rawName)}$`, "i") };
  }
  return null;
}

async function findMatchingPatient(req) {
  const tokenPayload = decodeJwtPayloadIfPresent(req) || {};
  const query = resolvePatientQuery(req);
  if (query) {
    const doc = await Patient.findOne(query).lean();
    if (doc) return doc;
  }

  const rawEmail = String(
    req.query?.email ||
      req.headers?.["x-patient-email"] ||
      req.user?.email ||
      tokenPayload?.email ||
      ""
  )
    .trim()
    .toLowerCase();
  const rawName = String(
    req.query?.name ||
      req.headers?.["x-patient-name"] ||
      req.user?.name ||
      tokenPayload?.name ||
      ""
  )
    .trim()
    .toLowerCase();
  const rawCode = String(
    req.query?.patientCode ||
      req.headers?.["x-patient-code"] ||
      req.user?.patientCode ||
      tokenPayload?.patientCode ||
      ""
  )
    .trim()
    .toUpperCase();

  const preset = ALLOWED_LOGIN_PATIENTS.find(
    (p) =>
      (rawEmail && p.email.toLowerCase() === rawEmail) ||
      (rawName && p.name.toLowerCase() === rawName) ||
      (rawCode && p.patientCode.toUpperCase() === rawCode)
  );

  if (preset) {
    const byPreset = await Patient.findOne({
      $or: [
        { email: new RegExp(`^${escapeRegex(preset.email)}$`, "i") },
        { name: new RegExp(`^${escapeRegex(preset.name)}$`, "i") },
        { patientCode: new RegExp(`^${escapeRegex(preset.patientCode)}$`, "i") },
      ],
    }).lean();
    if (byPreset) return byPreset;
    return {
      _id: preset.patientCode,
      patientCode: preset.patientCode,
      name: preset.name,
      email: preset.email,
      language: preset.language,
      availabilityStatus: "AVAILABLE",
      availabilityNote: "",
    };
  }

  return null;
}

async function loadPopulatedVisitLean(visitId) {
  if (!isValidObjectId(String(visitId))) return null;
  let doc = await Visit.findById(visitId)
    .populate("patientId", "name email patientCode language availabilityStatus")
    .lean();
  if (!doc) return null;

  if (doc.doctorId && isValidObjectId(String(doc.doctorId))) {
    const doctorDoc = await Doctor.findById(doc.doctorId)
      .select("name email specialty language")
      .lean();
    if (doctorDoc) {
      doc = { ...doc, doctorId: doctorDoc };
    }
  }
  return doc;
}

async function loadPopulatedVisitsLean(filter, limit = 50) {
  let docs = await Visit.find(filter)
    .populate("patientId", "name email patientCode language availabilityStatus")
    .sort({ updatedAt: -1 })
    .limit(limit)
    .lean();

  const doctorIds = Array.from(
    new Set(
      docs
        .map((d) => (d?.doctorId && isValidObjectId(String(d.doctorId)) ? String(d.doctorId) : ""))
        .filter(Boolean)
    )
  );

  if (doctorIds.length > 0) {
    const doctors = await Doctor.find({ _id: { $in: doctorIds } })
      .select("name email specialty language")
      .lean();
    const doctorMap = new Map(doctors.map((doc) => [String(doc._id), doc]));
    docs = docs.map((d) => {
      const key = d?.doctorId ? String(d.doctorId) : "";
      return doctorMap.has(key) ? { ...d, doctorId: doctorMap.get(key) } : d;
    });
  }

  return docs;
}

function derivePatientCallStatus(v, callActive) {
  const sig = v?.signaling || {};
  if (!callActive) return "IDLE";
  if (sig.answer) return "CONNECTED";
  return "RINGING";
}

function serializePatientVisit(visitDoc) {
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

  const dualConsented =
    v.consentStatus === "GRANTED" &&
    v.doctorConsent === "GRANTED" &&
    v.patientConsent === "GRANTED";

  const isApproved = v.status === "APPROVED";
  const callActive = Boolean(v.callActive);

  const soapFinal =
    v.soapFinal && (v.soapFinal.subjective || v.soapFinal.plan || v.soapFinal.assessment)
      ? v.soapFinal
      : isApproved && v.soapDraft
      ? {
          subjective: v.soapDraft.subjective || "",
          objective: v.soapDraft.objective || "",
          assessment: v.soapDraft.assessment || "",
          plan: v.soapDraft.plan || "",
        }
      : { subjective: "", objective: "", assessment: "", plan: "" };

  return {
    ...v,
    callId: getCallIdForVisit(v),
    callActive,
    callStatus: derivePatientCallStatus({ ...v, signaling: sig }, callActive),
    webrtcOffer: callActive ? sig.offer || null : null,
    webrtcAnswer: callActive ? sig.answer || null : null,
    doctorIceCandidates: callActive ? doctorIceCandidates : [],
    patientIceCandidates: callActive ? patientIceCandidates : [],
    subtitles: dualConsented ? v.subtitles || [] : [],
    dialogues: dualConsented ? v.dialogues || [] : [],
    dialogueSummary: dualConsented ? v.dialogueSummary || "" : "",
    transcript: dualConsented ? v.transcript || "" : "",
    detectedLanguages: dualConsented ? v.detectedLanguages || [] : [],
    soapDraft: dualConsented
      ? v.soapDraft || { subjective: "", objective: "", assessment: "", plan: "", verifyFlags: [] }
      : { subjective: "", objective: "", assessment: "", plan: "", verifyFlags: [] },
    soapFinal: isApproved ? soapFinal : { subjective: "", objective: "", assessment: "", plan: "" },
    patientSummary: isApproved ? v.patientSummary || "" : "",
    nextAppointment: isApproved ? v.nextAppointment || "" : "",
  };
}

async function writePatientAudit({ visit, actorId = "", action, details = "", metadata = {} }) {
  const visitObjectId =
    visit?._id && isValidObjectId(String(visit._id))
      ? new mongoose.Types.ObjectId(String(visit._id))
      : null;

  await AuditLog.create({
    visitId: visitObjectId,
    patientId: visit?.patientId && isValidObjectId(String(visit.patientId)) ? visit.patientId : null,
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

// Current patient profile for PatientPortal
router.get("/me", async (req, res, next) => {
  try {
    const patient = await findMatchingPatient(req);
    res.json({ patient: patient || null });
  } catch (err) {
    next(err);
  }
});

// Supported languages for PatientPortal
router.get("/languages", (_req, res) => {
  res.json({ languages: PORTAL_LANGUAGES });
});

// Update patient availability status & note
router.patch("/me/availability", async (req, res, next) => {
  try {
    const { availabilityStatus, availabilityNote = "" } = req.body || {};
    const patient = await findMatchingPatient(req);

    if (patient?._id && isValidObjectId(String(patient._id))) {
      const updated = await Patient.findByIdAndUpdate(
        patient._id,
        {
          ...(availabilityStatus ? { availabilityStatus } : {}),
          availabilityNote,
        },
        { new: true }
      ).lean();
      return res.json({ patient: updated });
    }

    res.json({
      patient: {
        ...(patient || {}),
        availabilityStatus: availabilityStatus || "AVAILABLE",
        availabilityNote,
      },
    });
  } catch (err) {
    next(err);
  }
});

// List visits for the signed-in patient (returns [] when none exist rather than 404)
router.get("/visits", async (req, res, next) => {
  try {
    const patient = await findMatchingPatient(req);
    const orClauses = [];

    if (patient?._id && isValidObjectId(String(patient._id))) {
      orClauses.push({ patientId: patient._id });
    }
    if (patient?.name) {
      orClauses.push({ patientName: new RegExp(`^${escapeRegex(patient.name)}$`, "i") });
    }
    if (patient?.patientCode) {
      orClauses.push({ patientCode: new RegExp(`^${escapeRegex(patient.patientCode)}$`, "i") });
    }
    if (req.query?.name) {
      orClauses.push({
        patientName: new RegExp(`^${escapeRegex(String(req.query.name).trim())}$`, "i"),
      });
    }

    if (orClauses.length === 0) {
      return res.json({ visits: [] });
    }

    const visits = await loadPopulatedVisitsLean({ $or: orClauses }, 50);
    res.json({ visits: visits.map(serializePatientVisit) });
  } catch (err) {
    next(err);
  }
});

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
      callActive: Boolean(visit.callActive),
      callStatus: derivePatientCallStatus(visit, Boolean(visit.callActive)),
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

    const visit = await loadPopulatedVisitLean(req.params.visitId);
    if (!visit) {
      return res.status(404).json({ error: "Visit not found" });
    }

    const session = callSessionManager.getSessionByCallId(getCallIdForVisit(visit));
    res.json({
      visit: serializePatientVisit(visit),
      liveSubtitles: session ? session.subtitles : [],
    });
  } catch (err) {
    next(err);
  }
});

async function applyPatientConsentChange(visit, nextConsent, actorId = "") {
  visit.patientConsent = nextConsent;

  if (nextConsent === "REVOKED") {
    visit.consentStatus = "REVOKED";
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
    visit.soapFinal = {
      subjective: "",
      objective: "",
      assessment: "",
      plan: "",
    };
    visit.patientSummary = "";
    visit.nextAppointment = "";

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
      actorId,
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
      actorId,
      action: "PATIENT_CONSENT_GRANTED",
      details: `Patient consent set to ${nextConsent}`,
    });
  }
}

router.post("/visits/:visitId/consent/grant", async (req, res, next) => {
  try {
    if (!isValidObjectId(req.params.visitId)) {
      return res.status(400).json({ error: "Invalid visit ID" });
    }
    const visit = await Visit.findById(req.params.visitId);
    if (!visit) {
      return res.status(404).json({ error: "Visit not found" });
    }
    await applyPatientConsentChange(visit, "GRANTED", req.body?.actorId || "");
    const populated = await loadPopulatedVisitLean(visit._id);
    res.json({ visit: serializePatientVisit(populated) });
  } catch (err) {
    next(err);
  }
});

router.post("/visits/:visitId/consent/revoke", async (req, res, next) => {
  try {
    if (!isValidObjectId(req.params.visitId)) {
      return res.status(400).json({ error: "Invalid visit ID" });
    }
    const visit = await Visit.findById(req.params.visitId);
    if (!visit) {
      return res.status(404).json({ error: "Visit not found" });
    }
    await applyPatientConsentChange(visit, "REVOKED", req.body?.actorId || "");
    const populated = await loadPopulatedVisitLean(visit._id);
    res.json({ visit: serializePatientVisit(populated) });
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

    await applyPatientConsentChange(visit, nextConsent, req.body?.actorId || "");
    const populated = await loadPopulatedVisitLean(visit._id);

    res.json({
      visitId: visit._id,
      consentStatus: visit.consentStatus,
      doctorConsent: visit.doctorConsent,
      patientConsent: visit.patientConsent,
      visit: serializePatientVisit(populated),
    });
  } catch (err) {
    next(err);
  }
});

async function handlePatientSignaling(visit, { type, payload, actorId = "" }) {
  const normalizedType = String(type || "").trim().toLowerCase();
  visit.signaling = visit.signaling || { offer: null, answer: null, iceCandidates: [] };

  if (normalizedType === "answer") {
    visit.signaling.answer = payload;
    visit.callActive = true;
  } else if (normalizedType === "ice-candidate" || normalizedType === "candidate") {
    if (payload) {
      visit.signaling.iceCandidates.push({
        role: "patient",
        candidate: payload,
        createdAt: new Date(),
      });
    }
  } else if (
    normalizedType === "hangup" ||
    normalizedType === "end" ||
    normalizedType === "decline"
  ) {
    visit.callActive = false;
    visit.signaling.offer = null;
    visit.signaling.answer = null;
    visit.signaling.iceCandidates = [];
    const session = callSessionManager.getSessionByCallId(getCallIdForVisit(visit));
    if (session) {
      callSessionManager.endSession(session.sessionId, `patient_${normalizedType}`);
    }
  } else {
    const err = new Error(`Unsupported patient signaling type: ${type}`);
    err.statusCode = 400;
    throw err;
  }

  await visit.save();

  await writePatientAudit({
    visit,
    actorId,
    action: `PATIENT_SIGNAL_${normalizedType.toUpperCase()}`,
    details: `Patient signaling event ${normalizedType}`,
  });
}

// Patient WebRTC signaling (answer, ice-candidate, hangup, decline)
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
    await handlePatientSignaling(visit, { type, payload, actorId });
    const populated = await loadPopulatedVisitLean(visit._id);

    res.json({
      ok: true,
      signaling: visit.signaling,
      visit: serializePatientVisit(populated),
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ error: err.message });
    }
    next(err);
  }
});

router.post("/visits/:visitId/call/answer", async (req, res, next) => {
  try {
    if (!isValidObjectId(req.params.visitId)) {
      return res.status(400).json({ error: "Invalid visit ID" });
    }
    const visit = await Visit.findById(req.params.visitId);
    if (!visit) {
      return res.status(404).json({ error: "Visit not found" });
    }
    await handlePatientSignaling(visit, {
      type: "answer",
      payload: req.body?.answer || req.body?.payload || null,
      actorId: req.body?.actorId || "",
    });
    const populated = await loadPopulatedVisitLean(visit._id);
    res.json({ ok: true, visit: serializePatientVisit(populated) });
  } catch (err) {
    next(err);
  }
});

router.post("/visits/:visitId/call/ice", async (req, res, next) => {
  try {
    if (!isValidObjectId(req.params.visitId)) {
      return res.status(400).json({ error: "Invalid visit ID" });
    }
    const visit = await Visit.findById(req.params.visitId);
    if (!visit) {
      return res.status(404).json({ error: "Visit not found" });
    }
    await handlePatientSignaling(visit, {
      type: "ice-candidate",
      payload: req.body?.candidate || req.body?.payload || null,
      actorId: req.body?.actorId || "",
    });
    const populated = await loadPopulatedVisitLean(visit._id);
    res.json({ ok: true, visit: serializePatientVisit(populated) });
  } catch (err) {
    next(err);
  }
});

router.post("/visits/:visitId/call/end", async (req, res, next) => {
  try {
    if (!isValidObjectId(req.params.visitId)) {
      return res.status(400).json({ error: "Invalid visit ID" });
    }
    const visit = await Visit.findById(req.params.visitId);
    if (!visit) {
      return res.status(404).json({ error: "Visit not found" });
    }
    await handlePatientSignaling(visit, {
      type: "hangup",
      actorId: req.body?.actorId || "",
    });
    const populated = await loadPopulatedVisitLean(visit._id);
    res.json({ ok: true, visit: serializePatientVisit(populated) });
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
      return res.json({
        ok: true,
        stored: false,
        reason: "consent_not_granted",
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
    if (chunkResult.soapDraft) {
      visit.soapDraft = {
        ...(visit.soapDraft || {}),
        ...chunkResult.soapDraft,
      };
    }
    if (typeof chunkResult.qualityScore === "number") {
      visit.qualityScore = chunkResult.qualityScore;
    }
    if (typeof chunkResult.generationTimeMs === "number") {
      visit.generationTimeMs = chunkResult.generationTimeMs;
      visit.withinLatencySla = chunkResult.generationTimeMs <= 90000;
    }
    if (typeof chunkResult.aiFallbackUsed === "boolean") {
      visit.aiFallbackUsed = chunkResult.aiFallbackUsed;
      visit.fallbackReason = chunkResult.fallbackReason || "";
    }

    await visit.save();
    const populated = await loadPopulatedVisitLean(visit._id);

    await writePatientAudit({
      visit: populated,
      actorId: req.body?.actorId || "",
      action: "PATIENT_AUDIO_CHUNK_PROCESSED",
      details: `Processed Patient chunk (${chunkResult.detectedLanguage})`,
    });

    res.json({
      ok: true,
      stored: true,
      ...chunkResult,
      visit: serializePatientVisit(populated),
    });
  } catch (err) {
    next(err);
  }
});

// Download approved visit summary
router.get("/visits/:visitId/summary/download", async (req, res, next) => {
  try {
    if (!isValidObjectId(req.params.visitId)) {
      return res.status(400).json({ error: "Invalid visit ID" });
    }
    const visit = await loadPopulatedVisitLean(req.params.visitId);
    if (!visit) {
      return res.status(404).json({ error: "Visit not found" });
    }
    if (visit.status !== "APPROVED") {
      return res.status(403).json({ error: "Visit summary is only available after doctor approval" });
    }

    const note =
      visit.soapFinal && (visit.soapFinal.subjective || visit.soapFinal.plan || visit.soapFinal.assessment)
        ? visit.soapFinal
        : visit.soapDraft || {};

    const lines = [
      `Patient: ${visit.patientName || visit.patientId?.name || "Patient"} (${visit.patientCode || visit.patientId?.patientCode || ""})`,
      `Doctor: ${visit.doctorId?.name || visit.doctorName || "Doctor"}`,
      `Visit Type: ${visit.visitType}`,
      `Status: ${visit.status}`,
      "",
      "Approved Summary:",
      visit.patientSummary || "Approved visit complete.",
      "",
      `Next Appointment: ${visit.nextAppointment || "To be confirmed"}`,
      "",
      "Care Plan:",
      note.plan || "",
    ];

    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="visit_${String(visit._id)}_summary.txt"`
    );
    res.send(lines.join("\n"));
  } catch (err) {
    next(err);
  }
});

// Download approved SOAP archive for current patient
router.get("/soap-archive/download", async (req, res, next) => {
  try {
    const patient = await findMatchingPatient(req);
    const orClauses = [];
    if (patient?._id && isValidObjectId(String(patient._id))) {
      orClauses.push({ patientId: patient._id });
    }
    if (patient?.name) {
      orClauses.push({ patientName: new RegExp(`^${escapeRegex(patient.name)}$`, "i") });
    }
    if (patient?.patientCode) {
      orClauses.push({ patientCode: new RegExp(`^${escapeRegex(patient.patientCode)}$`, "i") });
    }

    const approvedVisits =
      orClauses.length > 0
        ? await Visit.find({ $or: orClauses, status: "APPROVED" }).sort({ updatedAt: -1 }).lean()
        : [];

    const content =
      approvedVisits.length > 0
        ? approvedVisits
            .map((v, idx) => {
              const note =
                v.soapFinal && (v.soapFinal.subjective || v.soapFinal.plan || v.soapFinal.assessment)
                  ? v.soapFinal
                  : v.soapDraft || {};
              return [
                `--- Visit #${idx + 1}: ${v.visitType} ---`,
                `Summary: ${v.patientSummary || ""}`,
                `Next Appointment: ${v.nextAppointment || ""}`,
                `Subjective: ${note.subjective || ""}`,
                `Objective: ${note.objective || ""}`,
                `Assessment: ${note.assessment || ""}`,
                `Plan: ${note.plan || ""}`,
              ].join("\n");
            })
            .join("\n\n")
        : `No approved SOAP notes found for ${patient?.name || "patient"}.`;

    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="${patient?.patientCode || "patient"}_soap_archive.txt"`
    );
    res.send(content);
  } catch (err) {
    next(err);
  }
});

export default router;