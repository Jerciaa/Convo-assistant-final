import express from "express";
import multer from "multer";
import Visit from "../models/Visit.js";
import Patient from "../models/Patient.js";
import AuditLog from "../models/AuditLog.js";

const router = express.Router();
const upload = multer({ storage: multer.memoryStorage() });

const ALLOWED_PATIENT_CODES = new Set(["PAT-101", "PAT-102", "PAT-103"]);
const ALLOWED_PATIENT_EMAILS = new Set([
  "rahul.sharma@patient.demo",
  "meera.krishnan@patient.demo",
  "arjun.menon@patient.demo",
]);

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

const EMPTY_SOAP_DRAFT = {
  subjective: "",
  objective: "",
  assessment: "",
  plan: "",
  verifyFlags: [],
};

function computeDualConsentStatus(doctorConsent, patientConsent) {
  if (doctorConsent === "REVOKED" || patientConsent === "REVOKED") {
    return "REVOKED";
  }
  if (doctorConsent === "GRANTED" && patientConsent === "GRANTED") {
    return "GRANTED";
  }
  return "PENDING";
}

function clearSessionBuffers(visit) {
  visit.transcript = "";
  visit.dialogueSummary = "";
  visit.subtitles = [];
  visit.dialogues = [];
  visit.detectedLanguages = [];
  visit.soapDraft = { ...EMPTY_SOAP_DRAFT };
}

function serializePatientVisit(visitDoc) {
  if (!visitDoc) return null;
  const raw = typeof visitDoc.toObject === "function" ? visitDoc.toObject() : { ...visitDoc };
  const patientObj = raw.patientId && typeof raw.patientId === "object" ? raw.patientId : null;
  const doctorConsent = raw.doctorConsent || "PENDING";
  const patientConsent = raw.patientConsent || "PENDING";
  const consentStatus = raw.consentStatus || computeDualConsentStatus(doctorConsent, patientConsent);
  const dualActive =
    consentStatus === "GRANTED" && doctorConsent === "GRANTED" && patientConsent === "GRANTED";

  const callActive = Boolean(raw.callActive);
  const webrtcOffer = callActive ? raw.webrtcOffer || raw.signaling?.offer || null : null;
  const webrtcAnswer = callActive ? raw.webrtcAnswer || raw.signaling?.answer || null : null;
  const callStatus = !callActive ? "IDLE" : webrtcAnswer ? "CONNECTED" : "RINGING";

  const base = {
    ...raw,
    patientName: raw.patientName || patientObj?.name || "Patient",
    doctorConsent,
    patientConsent,
    consentStatus,
    callActive,
    callStatus,
    webrtcOffer,
    webrtcAnswer,
    doctorIceCandidates: Array.isArray(raw.doctorIceCandidates) ? raw.doctorIceCandidates : [],
    patientIceCandidates: Array.isArray(raw.patientIceCandidates) ? raw.patientIceCandidates : [],
    signaling: {
      offer: webrtcOffer,
      answer: webrtcAnswer,
    },
  };

  if (!dualActive) {
    return {
      ...base,
      transcript: "",
      dialogueSummary: "",
      subtitles: [],
      dialogues: [],
      detectedLanguages: [],
      soapDraft: { ...EMPTY_SOAP_DRAFT },
    };
  }

  return {
    ...base,
    soapDraft: {
      ...EMPTY_SOAP_DRAFT,
      ...(raw.soapDraft || {}),
      verifyFlags: Array.isArray(raw.soapDraft?.verifyFlags) ? raw.soapDraft.verifyFlags : [],
    },
    subtitles: Array.isArray(raw.subtitles) ? raw.subtitles : [],
    dialogues: Array.isArray(raw.dialogues) ? raw.dialogues : [],
    detectedLanguages: Array.isArray(raw.detectedLanguages) ? raw.detectedLanguages : [],
  };
}

async function resolvePatient(req) {
  const candidateId =
    req.user?.patientId ||
    req.patient?._id ||
    (req.user?.role === "patient" ? req.user?._id : null) ||
    req.query?.patientId ||
    req.body?.patientId;

  if (candidateId) {
    const foundById = await Patient.findById(candidateId);
    if (foundById) return foundById;
  }

  const candidateEmail = String(req.user?.email || req.patient?.email || "")
    .trim()
    .toLowerCase();
  if (candidateEmail) {
    const foundByEmail = await Patient.findOne({ email: candidateEmail });
    if (foundByEmail) return foundByEmail;
  }

  return Patient.findOne({
    $or: [
      { patientCode: { $in: Array.from(ALLOWED_PATIENT_CODES) } },
      { email: { $in: Array.from(ALLOWED_PATIENT_EMAILS) } },
    ],
  }).sort({ patientCode: 1 });
}

async function recordAudit(visitId, actorRole, action, metadata = {}) {
  try {
    await AuditLog.create({
      visitId,
      actorRole,
      action,
      metadata,
      timestamp: new Date(),
    });
  } catch {
    // Non-blocking audit logging
  }
}

router.get("/languages", (_req, res) => {
  res.json({ languages: SUPPORTED_LANGUAGES });
});

router.get("/me", async (req, res, next) => {
  try {
    res.set("Cache-Control", "no-store, no-cache, must-revalidate, private");
    const patient = await resolvePatient(req);
    if (!patient) {
      return res.status(404).json({ error: "Patient profile not found" });
    }
    res.json({ patient });
  } catch (err) {
    next(err);
  }
});

router.patch("/me/availability", async (req, res, next) => {
  try {
    const patient = await resolvePatient(req);
    if (!patient) {
      return res.status(404).json({ error: "Patient profile not found" });
    }

    const { availabilityStatus, availabilityNote, language } = req.body || {};
    if (typeof availabilityStatus === "string" && availabilityStatus.trim()) {
      patient.availabilityStatus = availabilityStatus.trim().toUpperCase();
    }
    if (typeof availabilityNote === "string") {
      patient.availabilityNote = availabilityNote.trim();
    }
    if (typeof language === "string" && language.trim()) {
      patient.language = language.trim();
    }

    await patient.save();
    res.json({ patient });
  } catch (err) {
    next(err);
  }
});

router.get("/visits", async (req, res, next) => {
  try {
    res.set("Cache-Control", "no-store, no-cache, must-revalidate, private");
    const patient = await resolvePatient(req);
    if (!patient) {
      return res.json({ visits: [] });
    }

    const docs = await Visit.find({ patientId: patient._id })
      .populate("patientId", "name patientCode email language availabilityStatus availabilityNote")
      .populate("doctorId", "name email specialty")
      .sort({ updatedAt: -1, createdAt: -1 });

    res.json({ visits: docs.map(serializePatientVisit) });
  } catch (err) {
    next(err);
  }
});

router.get("/visits/:visitId", async (req, res, next) => {
  try {
    res.set("Cache-Control", "no-store, no-cache, must-revalidate, private");
    const visit = await Visit.findById(req.params.visitId)
      .populate("patientId", "name patientCode email language availabilityStatus availabilityNote")
      .populate("doctorId", "name email specialty");
    if (!visit) {
      return res.status(404).json({ error: "Visit not found" });
    }
    res.json({ visit: serializePatientVisit(visit) });
  } catch (err) {
    next(err);
  }
});

async function handlePatientConsent(req, res, next) {
  try {
    const visit = await Visit.findById(req.params.visitId)
      .populate("patientId", "name patientCode email language availabilityStatus availabilityNote")
      .populate("doctorId", "name email specialty");
    if (!visit) {
      return res.status(404).json({ error: "Visit not found" });
    }

    const body = req.body || {};
    const nextConsent = String(body.patientConsent || body.consent || "GRANTED").toUpperCase();
    visit.patientConsent = nextConsent;
    visit.consentStatus = computeDualConsentStatus(visit.doctorConsent, visit.patientConsent);

    if (visit.consentStatus !== "GRANTED") {
      clearSessionBuffers(visit);
    }

    await visit.save();
    await recordAudit(visit._id, "patient", "PATIENT_CONSENT_UPDATED", {
      patientConsent: visit.patientConsent,
      doctorConsent: visit.doctorConsent,
      consentStatus: visit.consentStatus,
    });

    res.json({ visit: serializePatientVisit(visit) });
  } catch (err) {
    next(err);
  }
}

router.post("/visits/:visitId/consent", handlePatientConsent);
router.patch("/visits/:visitId/consent", handlePatientConsent);

async function applyPatientSignal(visit, type, payload) {
  const signalType = String(type || "").toLowerCase();

  if (signalType === "answer") {
    visit.callActive = true;
    visit.callStatus = "CONNECTED";
    visit.webrtcAnswer = payload || { type: "answer", accepted: true };
    visit.signaling = {
      ...(visit.signaling || {}),
      answer: visit.webrtcAnswer,
    };
  } else if (signalType === "ice-candidate" || signalType === "ice") {
    if (payload) {
      visit.patientIceCandidates = [...(visit.patientIceCandidates || []), payload];
    }
  } else if (signalType === "hangup" || signalType === "decline" || signalType === "end") {
    visit.callActive = false;
    visit.callStatus = "IDLE";
    visit.webrtcOffer = null;
    visit.webrtcAnswer = null;
    visit.doctorIceCandidates = [];
    visit.patientIceCandidates = [];
    visit.signaling = { offer: null, answer: null };
  }

  await visit.save();
  await recordAudit(visit._id, "patient", `PATIENT_SIGNAL_${signalType.toUpperCase()}`, {
    callActive: visit.callActive,
    callStatus: visit.callStatus,
  });
  return visit;
}

router.post("/visits/:visitId/signal", async (req, res, next) => {
  try {
    const visit = await Visit.findById(req.params.visitId)
      .populate("patientId", "name patientCode email language availabilityStatus availabilityNote")
      .populate("doctorId", "name email specialty");
    if (!visit) return res.status(404).json({ error: "Visit not found" });

    const { type, payload } = req.body || {};
    await applyPatientSignal(visit, type, payload);
    res.json({ visit: serializePatientVisit(visit) });
  } catch (err) {
    next(err);
  }
});

router.post("/visits/:visitId/call/answer", async (req, res, next) => {
  try {
    const visit = await Visit.findById(req.params.visitId)
      .populate("patientId", "name patientCode email language availabilityStatus availabilityNote")
      .populate("doctorId", "name email specialty");
    if (!visit) return res.status(404).json({ error: "Visit not found" });

    await applyPatientSignal(visit, "answer", req.body?.answer || { type: "answer", accepted: true });
    res.json({ visit: serializePatientVisit(visit) });
  } catch (err) {
    next(err);
  }
});

router.post("/visits/:visitId/call/ice", async (req, res, next) => {
  try {
    const visit = await Visit.findById(req.params.visitId)
      .populate("patientId", "name patientCode email language availabilityStatus availabilityNote")
      .populate("doctorId", "name email specialty");
    if (!visit) return res.status(404).json({ error: "Visit not found" });

    await applyPatientSignal(visit, "ice-candidate", req.body?.candidate);
    res.json({ visit: serializePatientVisit(visit) });
  } catch (err) {
    next(err);
  }
});

router.post("/visits/:visitId/call/end", async (req, res, next) => {
  try {
    const visit = await Visit.findById(req.params.visitId)
      .populate("patientId", "name patientCode email language availabilityStatus availabilityNote")
      .populate("doctorId", "name email specialty");
    if (!visit) return res.status(404).json({ error: "Visit not found" });

    await applyPatientSignal(visit, "hangup", null);
    res.json({ visit: serializePatientVisit(visit) });
  } catch (err) {
    next(err);
  }
});

router.post("/visits/:visitId/audio-chunk", upload.single("audio"), async (req, res, next) => {
  try {
    const visit = await Visit.findById(req.params.visitId)
      .populate("patientId", "name patientCode email language availabilityStatus availabilityNote")
      .populate("doctorId", "name email specialty");
    if (!visit) return res.status(404).json({ error: "Visit not found" });

    const dualConsentActive =
      visit.consentStatus === "GRANTED" &&
      visit.doctorConsent === "GRANTED" &&
      visit.patientConsent === "GRANTED";

    if (!dualConsentActive) {
      clearSessionBuffers(visit);
      await visit.save();
      return res.json({
        stored: false,
        visit: serializePatientVisit(visit),
      });
    }

    const targetLanguage = req.body?.targetLanguage || visit.patientId?.language || "en-IN";
    const detectedLanguage =
      req.body?.languageCode && req.body.languageCode !== "unknown"
        ? req.body.languageCode
        : visit.patientId?.language || "en-IN";
    const bytes = req.file?.size || 0;
    const line = `Patient: Audio turn captured (${bytes} bytes).`;

    const turn = {
      speaker: "Patient",
      role: "patient",
      originalText: line,
      englishText: line,
      translatedText: line,
      detectedLanguage,
      targetLanguage,
      timestampMs: Number(req.body?.timestampMs || Date.now()),
    };

    visit.subtitles = [...(visit.subtitles || []), turn];
    visit.dialogues = [...(visit.dialogues || []), turn];
    visit.transcript = `${visit.transcript ? `${visit.transcript}\n` : ""}${line}`;
    visit.dialogueSummary = visit.dialogues
      .map((d) => {
        const prefix = String(d.role || d.speaker || "").toLowerCase() === "patient" ? "Patient" : "Doctor";
        const body = String(d.englishText || d.originalText || "")
          .replace(/^(Doctor|Patient)\s*:\s*/i, "")
          .trim();
        return `${prefix}: ${body}`;
      })
      .join("\n");

    const langSet = new Set(visit.detectedLanguages || []);
    langSet.add(detectedLanguage);
    visit.detectedLanguages = Array.from(langSet);

    await visit.save();
    await recordAudit(visit._id, "patient", "PATIENT_AUDIO_CHUNK_STORED", { bytes, targetLanguage });

    res.json({
      stored: true,
      visit: serializePatientVisit(visit),
    });
  } catch (err) {
    next(err);
  }
});

router.get("/visits/:visitId/summary/download", async (req, res, next) => {
  try {
    const visit = await Visit.findById(req.params.visitId)
      .populate("patientId", "name patientCode")
      .populate("doctorId", "name specialty")
      .lean();
    if (!visit) {
      return res.status(404).json({ error: "Visit not found" });
    }
    if (visit.status !== "APPROVED") {
      return res.status(403).json({ error: "Visit summary is not yet approved by doctor" });
    }

    const note = visit.soapFinal?.subjective ? visit.soapFinal : visit.soapDraft || {};
    const content = [
      `APPROVED VISIT SUMMARY`,
      `Patient: ${visit.patientId?.name || visit.patientName || "Patient"} (${visit.patientId?.patientCode || "PT"})`,
      `Doctor: ${visit.doctorId?.name || "Doctor"}`,
      `Visit Type: ${visit.visitType || "Consultation"}`,
      `Status: ${visit.status}`,
      `--------------------------------------------`,
      `Summary: ${visit.patientSummary || "Approved visit complete."}`,
      `Care Plan: ${note.plan || ""}`,
      `Next Appointment: ${visit.nextAppointment || "As advised by doctor"}`,
    ].join("\n");

    res.set("Content-Type", "text/plain; charset=utf-8");
    res.set("Content-Disposition", `attachment; filename="visit_${visit._id}_summary.txt"`);
    res.send(content);
  } catch (err) {
    next(err);
  }
});

router.get("/soap-archive/download", async (req, res, next) => {
  try {
    const patient = await resolvePatient(req);
    if (!patient) {
      return res.status(404).json({ error: "Patient not found" });
    }

    const visits = await Visit.find({ patientId: patient._id }).sort({ createdAt: -1 }).lean();
    const lines = [
      `PATIENT SOAP ARCHIVE — ${patient.name} (${patient.patientCode || "PT"})`,
      `Generated: ${new Date().toISOString()}`,
      "============================================================",
    ];

    for (const v of visits) {
      const note = v.soapFinal?.subjective ? v.soapFinal : v.soapDraft || {};
      lines.push(
        "",
        `Visit ID: ${v._id}`,
        `Type: ${v.visitType || "Consultation"} | Status: ${v.status || "DRAFT"} | Consent: ${v.consentStatus || "PENDING"}`,
        `Subjective: ${note.subjective || ""}`,
        `Objective: ${note.objective || ""}`,
        `Assessment: ${note.assessment || ""}`,
        `Plan: ${note.plan || ""}`,
        `Patient Summary: ${v.patientSummary || ""}`,
        `Next Appointment: ${v.nextAppointment || ""}`
      );
    }

    res.set("Content-Type", "text/plain; charset=utf-8");
    res.set(
      "Content-Disposition",
      `attachment; filename="${patient.patientCode || "patient"}_soap_archive.txt"`
    );
    res.send(lines.join("\n"));
  } catch (err) {
    next(err);
  }
});

export default router;