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
  limits: { fileSize: 25 * 1024 * 1024 },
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

const SUPPORTED_LANGUAGES = [
  { code: "en-IN", label: "English" },
  { code: "hi-IN", label: "Hindi" },
  { code: "ta-IN", label: "Tamil" },
  { code: "ml-IN", label: "Malayalam" },
  { code: "te-IN", label: "Telugu" },
  { code: "kn-IN", label: "Kannada" },
  { code: "bn-IN", label: "Bengali" },
  { code: "mr-IN", label: "Marathi" },
  { code: "gu-IN", label: "Gujarati" },
  { code: "pa-IN", label: "Punjabi" },
];

function isValidObjectId(id) {
  return typeof id === "string" && mongoose.Types.ObjectId.isValid(id);
}

function escapeRegex(str) {
  return String(str || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function getCallIdForVisit(visit) {
  return visit?.callId || `call_${String(visit._id)}`;
}

function computeConsentStatus(doctorConsent, patientConsent) {
  if (doctorConsent === "REVOKED" || patientConsent === "REVOKED") {
    return "REVOKED";
  }
  if (doctorConsent === "GRANTED" && patientConsent === "GRANTED") {
    return "GRANTED";
  }
  return "PENDING";
}

function clearStoredClinicalData(visit) {
  visit.transcript = "";
  visit.dialogueSummary = "";
  visit.subtitles = [];
  visit.dialogues = [];
  visit.detectedLanguages = [];
  visit.patientSummary = "";
  visit.nextAppointment = "";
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
}

function serializeDoctorVisit(visitDoc) {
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
  const callStatus = !callActive ? "IDLE" : sig.answer ? "CONNECTED" : "RINGING";

  return {
    ...v,
    callId: getCallIdForVisit(v),
    callActive,
    callStatus,
    webrtcOffer: sig.offer || null,
    webrtcAnswer: sig.answer || null,
    doctorIceCandidates,
    patientIceCandidates,
  };
}

async function writeDoctorAudit({ visit, actorId = "", action, details = "", metadata = {} }) {
  const visitObjectId =
    visit?._id && isValidObjectId(String(visit._id))
      ? new mongoose.Types.ObjectId(String(visit._id))
      : null;

  await AuditLog.create({
    visitId: visitObjectId,
    patientId:
      visit?.patientId?._id && isValidObjectId(String(visit.patientId._id))
        ? visit.patientId._id
        : visit?.patientId && isValidObjectId(String(visit.patientId))
        ? visit.patientId
        : null,
    patientName: visit?.patientName || visit?.patientId?.name || "",
    actorId: String(actorId || ""),
    actorRole: "doctor",
    action,
    details,
    metadata: {
      visitIdString: visit?._id ? String(visit._id) : "",
      ...metadata,
    },
  }).catch((err) => {
    console.warn("Doctor AuditLog write failed:", err.message);
  });
}

// List allowed preset patients
router.get("/patients", async (_req, res, next) => {
  try {
    const allowedOr = ALLOWED_LOGIN_PATIENTS.flatMap((p) => [
      { email: new RegExp(`^${escapeRegex(p.email)}$`, "i") },
      { name: new RegExp(`^${escapeRegex(p.name)}$`, "i") },
      { patientCode: new RegExp(`^${escapeRegex(p.patientCode)}$`, "i") },
    ]);

    const existing = await Patient.find({ $or: allowedOr }).lean();
    const byName = new Map();

    for (const preset of ALLOWED_LOGIN_PATIENTS) {
      const match = existing.find(
        (doc) =>
          String(doc.name || "").trim().toLowerCase() === preset.name.toLowerCase() ||
          String(doc.email || "").trim().toLowerCase() === preset.email.toLowerCase() ||
          String(doc.patientCode || "").trim().toUpperCase() === preset.patientCode.toUpperCase()
      );
      if (match) {
        byName.set(preset.name.toLowerCase(), match);
      } else {
        const created = await Patient.create({
          name: preset.name,
          email: preset.email,
          patientCode: preset.patientCode,
          language: preset.language,
          availabilityStatus: "AVAILABLE",
          availabilityNote: "",
        });
        byName.set(preset.name.toLowerCase(), created.toObject());
      }
    }

    const patients = ALLOWED_LOGIN_PATIENTS.map((p) => byName.get(p.name.toLowerCase())).filter(
      Boolean
    );
    res.json({ patients });
  } catch (err) {
    next(err);
  }
});

// Supported languages
router.get("/languages", (_req, res) => {
  res.json({ languages: SUPPORTED_LANGUAGES });
});

// List visits for doctor workspace
router.get("/", async (_req, res, next) => {
  try {
    const visits = await Visit.find({})
      .populate("patientId", "name email patientCode language availabilityStatus")
      .sort({ updatedAt: -1 })
      .limit(100)
      .lean();
    res.json({ visits: visits.map(serializeDoctorVisit) });
  } catch (err) {
    next(err);
  }
});

// Create new consultation visit (doctorConsent & patientConsent start as PENDING unless explicitly passed)
router.post("/", async (req, res, next) => {
  try {
    const {
      patientId,
      visitType = "Primary Care Follow-up",
      doctorConsent = "PENDING",
      patientConsent = "PENDING",
      targetLanguage = "en-IN",
    } = req.body || {};

    let patientDoc = null;
    if (patientId && isValidObjectId(String(patientId))) {
      patientDoc = await Patient.findById(patientId).lean();
    } else if (patientId) {
      patientDoc = await Patient.findOne({
        $or: [
          { patientCode: new RegExp(`^${escapeRegex(String(patientId))}$`, "i") },
          { name: new RegExp(`^${escapeRegex(String(patientId))}$`, "i") },
        ],
      }).lean();
    }

    if (!patientDoc) {
      return res.status(404).json({ error: "Patient not found" });
    }

    const normDoctorConsent = ["PENDING", "GRANTED", "REVOKED"].includes(
      String(doctorConsent).toUpperCase()
    )
      ? String(doctorConsent).toUpperCase()
      : "PENDING";
    const normPatientConsent = ["PENDING", "GRANTED", "REVOKED"].includes(
      String(patientConsent).toUpperCase()
    )
      ? String(patientConsent).toUpperCase()
      : "PENDING";

    const visit = await Visit.create({
      patientId: patientDoc._id,
      patientName: patientDoc.name,
      patientCode: patientDoc.patientCode,
      doctorId: req.user?._id && isValidObjectId(String(req.user._id)) ? req.user._id : undefined,
      doctorName: req.user?.name || "Doctor",
      visitType,
      targetLanguage: targetLanguage || patientDoc.language || "en-IN",
      status: "DRAFT",
      doctorConsent: normDoctorConsent,
      patientConsent: normPatientConsent,
      consentStatus: computeConsentStatus(normDoctorConsent, normPatientConsent),
      callActive: false,
      signaling: { offer: null, answer: null, iceCandidates: [] },
    });

    const populated = await Visit.findById(visit._id)
      .populate("patientId", "name email patientCode language availabilityStatus")
      .lean();

    await writeDoctorAudit({
      visit: populated,
      actorId: req.user?._id || "",
      action: "VISIT_CREATED",
      details: `Created ${visitType} visit for ${patientDoc.name}`,
    });

    res.status(201).json({ visit: serializeDoctorVisit(populated) });
  } catch (err) {
    next(err);
  }
});

// Update doctor (or dual) consent & purge data on revocation
router.patch("/:id/consent", async (req, res, next) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({ error: "Invalid visit ID" });
    }
    const visit = await Visit.findById(req.params.id);
    if (!visit) {
      return res.status(404).json({ error: "Visit not found" });
    }

    if (req.body?.doctorConsent) {
      const nextDoc = String(req.body.doctorConsent).trim().toUpperCase();
      if (!["PENDING", "GRANTED", "REVOKED"].includes(nextDoc)) {
        return res.status(400).json({ error: "Invalid doctorConsent value" });
      }
      visit.doctorConsent = nextDoc;
    }

    if (req.body?.patientConsent) {
      const nextPat = String(req.body.patientConsent).trim().toUpperCase();
      if (!["PENDING", "GRANTED", "REVOKED"].includes(nextPat)) {
        return res.status(400).json({ error: "Invalid patientConsent value" });
      }
      visit.patientConsent = nextPat;
    }

    const nextConsentStatus = computeConsentStatus(visit.doctorConsent, visit.patientConsent);
    visit.consentStatus = nextConsentStatus;

    if (nextConsentStatus !== "GRANTED") {
      clearStoredClinicalData(visit);
      const callId = getCallIdForVisit(visit);
      callSessionManager.purgeSessionData(callId, "consent_inactive_or_revoked");
      callSessionManager.emit("consentRevoked", {
        visitId: String(visit._id),
        callId,
        reason: "consent_revoked",
        purgedAt: Date.now(),
      });
    }

    await visit.save();
    const populated = await Visit.findById(visit._id)
      .populate("patientId", "name email patientCode language availabilityStatus")
      .lean();

    await writeDoctorAudit({
      visit: populated,
      actorId: req.user?._id || "",
      action: "CONSENT_UPDATED",
      details: `Doctor=${visit.doctorConsent}, Patient=${visit.patientConsent}, Dual=${visit.consentStatus}`,
    });

    res.json({ visit: serializeDoctorVisit(populated) });
  } catch (err) {
    next(err);
  }
});

// Withdraw consent & purge visit record + clinical data + audit logs
router.post("/:id/withdraw", async (req, res, next) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({ error: "Invalid visit ID" });
    }
    const visit = await Visit.findById(req.params.id);
    if (!visit) {
      return res.status(404).json({ error: "Visit not found" });
    }

    const callId = getCallIdForVisit(visit);
    const session = callSessionManager.getSessionByCallId(callId);
    if (session) {
      callSessionManager.endSession(session.sessionId, "visit_withdrawn");
    }
    callSessionManager.purgeSessionData(callId, "visit_withdrawn");
    callSessionManager.emit("consentRevoked", {
      visitId: String(visit._id),
      callId,
      reason: "visit_withdrawn",
      purgedAt: Date.now(),
    });

    await AuditLog.deleteMany({
      $or: [
        { visitId: visit._id },
        { "metadata.visitIdString": String(visit._id) },
      ],
    }).catch(() => {});

    await Visit.deleteOne({ _id: visit._id });

    res.json({ ok: true, withdrawnVisitId: String(visit._id) });
  } catch (err) {
    next(err);
  }
});

async function applyDoctorSignaling(visit, { type, payload }) {
  const normalizedType = String(type || "").trim().toLowerCase();
  visit.signaling = visit.signaling || { offer: null, answer: null, iceCandidates: [] };

  if (normalizedType === "offer") {
    visit.callActive = true;
    visit.signaling.offer = payload;
    visit.signaling.answer = null;
    visit.signaling.iceCandidates = [];
  } else if (normalizedType === "ice-candidate" || normalizedType === "candidate") {
    if (payload) {
      visit.signaling.iceCandidates.push({
        role: "doctor",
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
      callSessionManager.endSession(session.sessionId, `doctor_${normalizedType}`);
    }
  } else {
    const err = new Error(`Unsupported doctor signaling type: ${type}`);
    err.statusCode = 400;
    throw err;
  }

  await visit.save();
}

// Doctor WebRTC signaling (offer, ice-candidate, hangup, decline)
router.post("/:id/signal", async (req, res, next) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({ error: "Invalid visit ID" });
    }
    const visit = await Visit.findById(req.params.id);
    if (!visit) {
      return res.status(404).json({ error: "Visit not found" });
    }

    const { type, payload } = req.body || {};
    await applyDoctorSignaling(visit, { type, payload });

    const populated = await Visit.findById(visit._id)
      .populate("patientId", "name email patientCode language availabilityStatus")
      .lean();

    await writeDoctorAudit({
      visit: populated,
      actorId: req.user?._id || "",
      action: `DOCTOR_SIGNAL_${String(type || "").toUpperCase()}`,
      details: `Doctor signaling event ${type}`,
    });

    res.json({
      ok: true,
      signaling: visit.signaling,
      visit: serializeDoctorVisit(populated),
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ error: err.message });
    }
    next(err);
  }
});

router.post("/:id/call/start", async (req, res, next) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({ error: "Invalid visit ID" });
    }
    const visit = await Visit.findById(req.params.id);
    if (!visit) {
      return res.status(404).json({ error: "Visit not found" });
    }
    await applyDoctorSignaling(visit, {
      type: "offer",
      payload: req.body?.offer || req.body?.payload || null,
    });
    const populated = await Visit.findById(visit._id)
      .populate("patientId", "name email patientCode language availabilityStatus")
      .lean();
    res.json({ ok: true, visit: serializeDoctorVisit(populated) });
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
    await applyDoctorSignaling(visit, { type: "hangup" });
    const populated = await Visit.findById(visit._id)
      .populate("patientId", "name email patientCode language availabilityStatus")
      .lean();
    res.json({ ok: true, visit: serializeDoctorVisit(populated) });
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
    await applyDoctorSignaling(visit, {
      type: "ice-candidate",
      payload: req.body?.candidate || req.body?.payload || null,
    });
    const populated = await Visit.findById(visit._id)
      .populate("patientId", "name email patientCode language availabilityStatus")
      .lean();
    res.json({ ok: true, visit: serializeDoctorVisit(populated) });
  } catch (err) {
    next(err);
  }
});

// Audio chunk upload (Doctor or Patient) -> zero-storage when dual consent is not GRANTED
router.post("/:id/audio-chunk", upload.single("audio"), async (req, res, next) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({ error: "Invalid visit ID" });
    }
    const visit = await Visit.findById(req.params.id);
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

    const rawRole = String(req.body?.role || req.body?.speaker || "doctor").toLowerCase();
    const portalRole = rawRole === "patient" ? "patient" : "doctor";
    const speaker = portalRole === "patient" ? "Patient" : "Doctor";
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
      filename: req.file.originalname || "chunk.webm",
      speaker,
      portalRole,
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

    const populated = await Visit.findById(visit._id)
      .populate("patientId", "name email patientCode language availabilityStatus")
      .lean();

    await writeDoctorAudit({
      visit: populated,
      actorId: req.user?._id || "",
      action: "AUDIO_CHUNK_PROCESSED",
      details: `Processed ${speaker} audio chunk (${chunkResult.detectedLanguage || "auto"})`,
    });

    res.json({
      ok: true,
      stored: true,
      ...chunkResult,
      visit: serializeDoctorVisit(populated),
    });
  } catch (err) {
    next(err);
  }
});

// Doctor SOAP review, edit & approval/rejection
router.patch("/:id/soap", async (req, res, next) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({ error: "Invalid visit ID" });
    }
    const visit = await Visit.findById(req.params.id);
    if (!visit) {
      return res.status(404).json({ error: "Visit not found" });
    }

    const { approve, soapDraft = {}, patientSummary = "", nextAppointment = "" } = req.body || {};

    visit.soapDraft = {
      ...(visit.soapDraft || {}),
      subjective: soapDraft.subjective ?? visit.soapDraft?.subjective ?? "",
      objective: soapDraft.objective ?? visit.soapDraft?.objective ?? "",
      assessment: soapDraft.assessment ?? visit.soapDraft?.assessment ?? "",
      plan: soapDraft.plan ?? visit.soapDraft?.plan ?? "",
    };
    visit.patientSummary = patientSummary;
    visit.nextAppointment = nextAppointment;

    if (approve) {
      visit.status = "APPROVED";
      visit.soapFinal = {
        subjective: visit.soapDraft.subjective,
        objective: visit.soapDraft.objective,
        assessment: visit.soapDraft.assessment,
        plan: visit.soapDraft.plan,
      };
    } else {
      visit.status = "REJECTED";
    }

    await visit.save();

    const populated = await Visit.findById(visit._id)
      .populate("patientId", "name email patientCode language availabilityStatus")
      .lean();

    await writeDoctorAudit({
      visit: populated,
      actorId: req.user?._id || "",
      action: approve ? "SOAP_APPROVED" : "SOAP_REJECTED",
      details: approve ? "Doctor approved and published SOAP note" : "Doctor rejected SOAP draft",
    });

    res.json({ visit: serializeDoctorVisit(populated) });
  } catch (err) {
    next(err);
  }
});

export default router;