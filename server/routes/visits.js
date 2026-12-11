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

function serializeVisit(visitDoc) {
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

router.get("/patients", async (_req, res, next) => {
  try {
    const all = await Patient.find({}).sort({ patientCode: 1, name: 1 }).lean();
    const patients = all.filter(
      (p) =>
        ALLOWED_PATIENT_CODES.has(String(p.patientCode || "").trim()) ||
        ALLOWED_PATIENT_EMAILS.has(String(p.email || "").trim().toLowerCase())
    );
    res.json({ patients });
  } catch (err) {
    next(err);
  }
});

router.get("/", async (req, res, next) => {
  try {
    res.set("Cache-Control", "no-store, no-cache, must-revalidate, private");
    const filter = {};
    if (req.query.patientId) {
      filter.patientId = req.query.patientId;
    }
    const docs = await Visit.find(filter)
      .populate("patientId", "name patientCode email language availabilityStatus availabilityNote")
      .populate("doctorId", "name email specialty")
      .sort({ updatedAt: -1, createdAt: -1 });

    res.json({ visits: docs.map(serializeVisit) });
  } catch (err) {
    next(err);
  }
});

router.get("/:visitId", async (req, res, next) => {
  try {
    res.set("Cache-Control", "no-store, no-cache, must-revalidate, private");
    const visit = await Visit.findById(req.params.visitId)
      .populate("patientId", "name patientCode email language availabilityStatus availabilityNote")
      .populate("doctorId", "name email specialty");
    if (!visit) {
      return res.status(404).json({ error: "Visit not found" });
    }
    res.json({ visit: serializeVisit(visit) });
  } catch (err) {
    next(err);
  }
});

router.post("/", async (req, res, next) => {
  try {
    const { patientId, visitType, doctorConsent, patientConsent } = req.body || {};
    const patient = await Patient.findById(patientId);
    if (!patient) {
      return res.status(404).json({ error: "Patient not found" });
    }

    const docConsent = doctorConsent || "PENDING";
    const patConsent = patientConsent || "PENDING";
    const consentStatus = computeDualConsentStatus(docConsent, patConsent);

    const created = await Visit.create({
      patientId: patient._id,
      patientName: patient.name,
      doctorId: req.user?._id || req.doctor?._id || undefined,
      visitType: visitType || "Primary Care Follow-up",
      status: "DRAFT",
      doctorConsent: docConsent,
      patientConsent: patConsent,
      consentStatus,
      callActive: false,
      callStatus: "IDLE",
      webrtcOffer: null,
      webrtcAnswer: null,
      doctorIceCandidates: [],
      patientIceCandidates: [],
      transcript: "",
      dialogueSummary: "",
      subtitles: [],
      dialogues: [],
      soapDraft: { ...EMPTY_SOAP_DRAFT },
    });

    const populated = await Visit.findById(created._id)
      .populate("patientId", "name patientCode email language availabilityStatus availabilityNote")
      .populate("doctorId", "name email specialty");

    await recordAudit(created._id, "doctor", "VISIT_CREATED", { visitType: created.visitType });
    res.status(201).json({ visit: serializeVisit(populated) });
  } catch (err) {
    next(err);
  }
});

async function applyConsentChange(req, res, next) {
  try {
    const visit = await Visit.findById(req.params.visitId)
      .populate("patientId", "name patientCode email language availabilityStatus availabilityNote")
      .populate("doctorId", "name email specialty");
    if (!visit) {
      return res.status(404).json({ error: "Visit not found" });
    }

    const body = req.body || {};
    const actorRole = String(body.actorRole || req.user?.role || "doctor").toLowerCase();

    if (typeof body.doctorConsent === "string") {
      visit.doctorConsent = body.doctorConsent.toUpperCase();
    } else if (typeof body.consent === "string" && actorRole === "doctor") {
      visit.doctorConsent = body.consent.toUpperCase();
    }

    if (typeof body.patientConsent === "string") {
      visit.patientConsent = body.patientConsent.toUpperCase();
    } else if (typeof body.consent === "string" && actorRole === "patient") {
      visit.patientConsent = body.consent.toUpperCase();
    }

    visit.consentStatus = computeDualConsentStatus(visit.doctorConsent, visit.patientConsent);

    if (visit.consentStatus !== "GRANTED") {
      clearSessionBuffers(visit);
    }

    await visit.save();
    await recordAudit(visit._id, actorRole, "CONSENT_UPDATED", {
      doctorConsent: visit.doctorConsent,
      patientConsent: visit.patientConsent,
      consentStatus: visit.consentStatus,
    });

    res.json({ visit: serializeVisit(visit) });
  } catch (err) {
    next(err);
  }
}

router.patch("/:visitId/consent", applyConsentChange);
router.post("/:visitId/consent", applyConsentChange);

async function handlePurgeOrWithdraw(req, res, next, actionName) {
  try {
    const visit = await Visit.findById(req.params.visitId)
      .populate("patientId", "name patientCode email language availabilityStatus availabilityNote")
      .populate("doctorId", "name email specialty");
    if (!visit) {
      return res.status(404).json({ error: "Visit not found" });
    }

    const actorRole = String(req.body?.actorRole || req.user?.role || "doctor").toLowerCase();
    if (actorRole === "patient") {
      visit.patientConsent = "REVOKED";
    } else {
      visit.doctorConsent = "REVOKED";
    }
    visit.consentStatus = "REVOKED";
    visit.patientSummary = "";
    visit.nextAppointment = "";
    clearSessionBuffers(visit);

    await visit.save();
    await AuditLog.deleteMany({ visitId: visit._id });
    await recordAudit(visit._id, actorRole, actionName, { reason: req.body?.reason || actionName });

    res.json({
      purged: true,
      visit: serializeVisit(visit),
    });
  } catch (err) {
    next(err);
  }
}

router.post("/:visitId/purge", (req, res, next) =>
  handlePurgeOrWithdraw(req, res, next, "SESSION_PURGED")
);
router.post("/:visitId/withdraw", (req, res, next) =>
  handlePurgeOrWithdraw(req, res, next, "CONSENT_WITHDRAWN_PURGED")
);

async function processSignalEvent(visit, type, payload, role) {
  const signalType = String(type || "").toLowerCase();
  const actor = String(role || "doctor").toLowerCase();

  if (signalType === "offer") {
    visit.callActive = true;
    visit.callStatus = "RINGING";
    visit.webrtcOffer = payload || { type: "offer" };
    visit.webrtcAnswer = null;
    visit.doctorIceCandidates = [];
    visit.patientIceCandidates = [];
    visit.signaling = {
      ...(visit.signaling || {}),
      offer: visit.webrtcOffer,
      answer: null,
    };
  } else if (signalType === "answer") {
    visit.callActive = true;
    visit.callStatus = "CONNECTED";
    visit.webrtcAnswer = payload || { type: "answer", accepted: true };
    visit.signaling = {
      ...(visit.signaling || {}),
      answer: visit.webrtcAnswer,
    };
  } else if (signalType === "ice-candidate" || signalType === "ice") {
    if (payload) {
      if (actor === "patient") {
        visit.patientIceCandidates = [...(visit.patientIceCandidates || []), payload];
      } else {
        visit.doctorIceCandidates = [...(visit.doctorIceCandidates || []), payload];
      }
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
  await recordAudit(visit._id, actor, `SIGNAL_${signalType.toUpperCase()}`, {
    callActive: visit.callActive,
    callStatus: visit.callStatus,
  });
  return visit;
}

router.post("/:visitId/signal", async (req, res, next) => {
  try {
    const visit = await Visit.findById(req.params.visitId)
      .populate("patientId", "name patientCode email language availabilityStatus availabilityNote")
      .populate("doctorId", "name email specialty");
    if (!visit) {
      return res.status(404).json({ error: "Visit not found" });
    }
    const { type, payload, role } = req.body || {};
    await processSignalEvent(visit, type, payload, role);
    res.json({ visit: serializeVisit(visit) });
  } catch (err) {
    next(err);
  }
});

router.post("/:visitId/call/start", async (req, res, next) => {
  try {
    const visit = await Visit.findById(req.params.visitId)
      .populate("patientId", "name patientCode email language availabilityStatus availabilityNote")
      .populate("doctorId", "name email specialty");
    if (!visit) return res.status(404).json({ error: "Visit not found" });
    await processSignalEvent(visit, "offer", req.body?.offer || { type: "offer" }, "doctor");
    res.json({ visit: serializeVisit(visit) });
  } catch (err) {
    next(err);
  }
});

router.post("/:visitId/call/answer", async (req, res, next) => {
  try {
    const visit = await Visit.findById(req.params.visitId)
      .populate("patientId", "name patientCode email language availabilityStatus availabilityNote")
      .populate("doctorId", "name email specialty");
    if (!visit) return res.status(404).json({ error: "Visit not found" });
    await processSignalEvent(
      visit,
      "answer",
      req.body?.answer || { type: "answer", accepted: true },
      "patient"
    );
    res.json({ visit: serializeVisit(visit) });
  } catch (err) {
    next(err);
  }
});

router.post("/:visitId/call/ice", async (req, res, next) => {
  try {
    const visit = await Visit.findById(req.params.visitId)
      .populate("patientId", "name patientCode email language availabilityStatus availabilityNote")
      .populate("doctorId", "name email specialty");
    if (!visit) return res.status(404).json({ error: "Visit not found" });
    await processSignalEvent(visit, "ice-candidate", req.body?.candidate, req.body?.role || "doctor");
    res.json({ visit: serializeVisit(visit) });
  } catch (err) {
    next(err);
  }
});

router.post("/:visitId/call/hangup", async (req, res, next) => {
  try {
    const visit = await Visit.findById(req.params.visitId)
      .populate("patientId", "name patientCode email language availabilityStatus availabilityNote")
      .populate("doctorId", "name email specialty");
    if (!visit) return res.status(404).json({ error: "Visit not found" });
    await processSignalEvent(visit, "hangup", null, req.body?.role || "doctor");
    res.json({ visit: serializeVisit(visit) });
  } catch (err) {
    next(err);
  }
});

router.post("/:visitId/audio-chunk", upload.single("audio"), async (req, res, next) => {
  try {
    const visit = await Visit.findById(req.params.visitId)
      .populate("patientId", "name patientCode email language availabilityStatus availabilityNote")
      .populate("doctorId", "name email specialty");
    if (!visit) {
      return res.status(404).json({ error: "Visit not found" });
    }

    const dualConsentActive =
      visit.consentStatus === "GRANTED" &&
      visit.doctorConsent === "GRANTED" &&
      visit.patientConsent === "GRANTED";

    if (!dualConsentActive) {
      clearSessionBuffers(visit);
      await visit.save();
      return res.json({
        stored: false,
        visit: serializeVisit(visit),
      });
    }

    const speaker = req.body?.speaker === "Patient" ? "Patient" : "Doctor";
    const role = String(req.body?.role || speaker).toLowerCase();
    const targetLanguage = req.body?.targetLanguage || "en-IN";
    const detectedLanguage = req.body?.languageCode && req.body.languageCode !== "unknown"
      ? req.body.languageCode
      : "en-IN";

    const bytes = req.file?.size || 0;
    const sampleLine = `${speaker}: Audio turn captured (${bytes} bytes).`;

    const turn = {
      speaker,
      role,
      originalText: sampleLine,
      englishText: sampleLine,
      translatedText: sampleLine,
      detectedLanguage,
      targetLanguage,
      timestampMs: Number(req.body?.timestampMs || Date.now()),
    };

    visit.subtitles = [...(visit.subtitles || []), turn];
    visit.dialogues = [...(visit.dialogues || []), turn];
    visit.transcript = `${visit.transcript ? `${visit.transcript}\n` : ""}${sampleLine}`;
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

    visit.soapDraft = {
      ...EMPTY_SOAP_DRAFT,
      ...(visit.soapDraft || {}),
      subjective: visit.soapDraft?.subjective || visit.dialogueSummary,
    };

    await visit.save();
    await recordAudit(visit._id, role, "AUDIO_CHUNK_STORED", { bytes, targetLanguage });

    res.json({
      stored: true,
      visit: serializeVisit(visit),
    });
  } catch (err) {
    next(err);
  }
});

async function handleSoapReview(req, res, next) {
  try {
    const visit = await Visit.findById(req.params.visitId)
      .populate("patientId", "name patientCode email language availabilityStatus availabilityNote")
      .populate("doctorId", "name email specialty");
    if (!visit) {
      return res.status(404).json({ error: "Visit not found" });
    }

    const { approve, soapDraft, soapFinal, patientSummary, nextAppointment } = req.body || {};
    const finalNote = soapFinal || soapDraft || visit.soapDraft || {};

    visit.soapDraft = {
      ...EMPTY_SOAP_DRAFT,
      ...(visit.soapDraft || {}),
      ...finalNote,
    };

    if (approve === false || req.path.endsWith("/reject")) {
      visit.status = "REJECTED";
    } else {
      visit.status = "APPROVED";
      visit.soapFinal = {
        subjective: finalNote.subjective || "",
        objective: finalNote.objective || "",
        assessment: finalNote.assessment || "",
        plan: finalNote.plan || "",
      };
      if (typeof patientSummary === "string") {
        visit.patientSummary = patientSummary;
      }
      if (typeof nextAppointment === "string") {
        visit.nextAppointment = nextAppointment;
      }
    }

    await visit.save();
    await recordAudit(visit._id, "doctor", `SOAP_${visit.status}`, {
      nextAppointment: visit.nextAppointment || "",
    });

    res.json({ visit: serializeVisit(visit) });
  } catch (err) {
    next(err);
  }
}

router.patch("/:visitId/soap", handleSoapReview);
router.post("/:visitId/approve", handleSoapReview);
router.post("/:visitId/reject", (req, res, next) =>
  handleSoapReview({ ...req, body: { ...(req.body || {}), approve: false } }, res, next)
);

router.get("/patients/:patientId/soap-archive/download", async (req, res, next) => {
  try {
    const patient = await Patient.findById(req.params.patientId).lean();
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