import express from "express";
import multer from "multer";
import Visit from "../models/Visit.js";
import Patient from "../models/Patient.js";
import AuditLog from "../models/AuditLog.js";
import { authenticate, authorizeRoles } from "../middleware/auth.js";
import { aiService } from "../services/aiService.js";

const router = express.Router();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
});

function isDualConsentActive(visit) {
  return (
    visit.consentStatus === "GRANTED" &&
    visit.doctorConsent === "GRANTED" &&
    visit.patientConsent === "GRANTED"
  );
}

function syncPatientConsentState(visit) {
  const bothGranted =
    visit.doctorConsent === "GRANTED" && visit.patientConsent === "GRANTED";
  const anyRevoked =
    visit.doctorConsent === "REVOKED" || visit.patientConsent === "REVOKED";

  if (bothGranted) {
    visit.consentStatus = "GRANTED";
    if (!visit.consentGrantedAt) {
      visit.consentGrantedAt = new Date();
    }
    if (visit.status === "CONSENT_REQUIRED") {
      visit.status = visit.callActive ? "IN_CALL" : "READY_TO_RECORD";
    }
  } else if (anyRevoked) {
    visit.consentStatus = "REVOKED";
    if (visit.status === "READY_TO_RECORD" || visit.status === "DRAFT_READY") {
      visit.status = visit.callActive ? "IN_CALL" : "CONSENT_REQUIRED";
    }
  } else {
    visit.consentStatus = "PENDING";
    if (visit.status === "READY_TO_RECORD") {
      visit.status = visit.callActive ? "IN_CALL" : "CONSENT_REQUIRED";
    }
  }
}

function purgeUnconsentedData(visit) {
  visit.subtitles = [];
  visit.dialogues = [];
  visit.dialogueSummary = "";
  visit.transcript = "";
  visit.englishTranscript = "";
  visit.aiFallbackUsed = false;
  visit.generationTimeMs = 0;
  if (visit.status !== "APPROVED") {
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
      verifyFlags: [],
    };
    visit.patientSummary = "";
    visit.nextAppointment = "";
  }
}

async function finalizePatientCallEnd(visit, patientName) {
  visit.callActive = false;
  visit.callEndedAt = new Date();
  visit.webrtcOffer = null;
  visit.webrtcAnswer = null;
  visit.doctorIceCandidates = [];
  visit.patientIceCandidates = [];

  if (!isDualConsentActive(visit)) {
    purgeUnconsentedData(visit);
    if (!["APPROVED", "REJECTED"].includes(visit.status)) {
      visit.status = "CONSENT_REQUIRED";
    }
    await visit.save();
    return visit;
  }

  const generatedDialogue = aiService.formatDialogues(visit.dialogues || []);
  if (generatedDialogue) {
    visit.dialogueSummary = generatedDialogue;
    visit.englishTranscript = generatedDialogue;
  }

  if (!["APPROVED", "REJECTED"].includes(visit.status)) {
    visit.status = "CALL_ENDED";
  }
  await visit.save();

  if (generatedDialogue) {
    await AuditLog.create({
      action: "DIALOGUE_SUMMARY_GENERATED",
      visitId: visit._id,
      patientId: visit.patientId?._id || visit.patientId || null,
      patientName: patientName || visit.patientId?.name || "",
      actorRole: "patient",
      details: "Generated role-labeled Doctor:/Patient: dialogue summary automatically on call cut.",
    });
  }

  return visit;
}

router.use(authenticate, authorizeRoles("patient"));

router.get("/languages", (_req, res) => {
  return res.json({
    autonomousDetection: true,
    languageCode: "unknown",
    mode: "codemix",
    languages: aiService.getSupportedLanguages(),
  });
});

router.get("/dashboard", async (req, res) => {
  try {
    const patient = await Patient.findById(req.auth.sub).select("-passwordHash");
    if (!patient) return res.status(404).json({ error: "Patient not found" });

    const visits = await Visit.find({ patientId: patient._id })
      .populate("doctorId", "name specialty")
      .sort({ createdAt: -1 });

    const callLogs = visits.map((v) => {
      const approvedDialogue =
        v.status === "APPROVED"
          ? v.dialogueSummary || aiService.formatDialogues(v.dialogues || [])
          : "";
      const activeSubtitles = isDualConsentActive(v) ? v.subtitles || [] : [];
      return {
        id: v._id,
        visitType: v.visitType,
        status: v.status,
        callActive: Boolean(v.callActive),
        doctorConsent: v.doctorConsent || "PENDING",
        patientConsent: v.patientConsent || "PENDING",
        consentStatus: v.consentStatus,
        date: v.callStartedAt || v.createdAt,
        doctorName: v.doctorId?.name || "Doctor",
        doctorSpecialty: v.doctorId?.specialty || "General Medicine",
        webrtcOffer: v.webrtcOffer || null,
        doctorIceCandidates: v.doctorIceCandidates || [],
        subtitles: activeSubtitles,
        dialogues: isDualConsentActive(v) ? v.dialogues || [] : [],
        dialogueSummary: approvedDialogue,
        detectedLanguages: v.detectedLanguages || [],
        isSummaryApproved: v.status === "APPROVED",
        summary:
          v.status === "APPROVED"
            ? v.patientSummary || "Your doctor has approved your visit summary."
            : "Summary will appear once your doctor reviews and approves the visit note.",
        nextAppointment: v.nextAppointment || "",
      };
    });

    const appointments = visits
      .filter((v) => v.nextAppointment && v.nextAppointment.trim().length > 0)
      .map((v) => ({
        id: v._id,
        visitType: v.visitType,
        doctorName: v.doctorId?.name || "Doctor",
        doctorSpecialty: v.doctorId?.specialty || "General Medicine",
        appointmentDetails: v.nextAppointment,
        recordedOn: v.updatedAt || v.createdAt,
      }));

    return res.json({ patient, callLogs, appointments });
  } catch (err) {
    return res.status(500).json({ error: err.message || "Failed to load patient portal" });
  }
});

router.post("/availability", async (req, res) => {
  try {
    const status = req.body?.availabilityStatus;
    const allowed = ["AVAILABLE_NOW", "BUSY", "REQUEST_CALLBACK"];
    if (!allowed.includes(status)) {
      return res.status(400).json({ error: "Invalid availability status" });
    }

    const patient = await Patient.findByIdAndUpdate(
      req.auth.sub,
      {
        availabilityStatus: status,
        availabilityNote: String(req.body?.availabilityNote || "").trim(),
      },
      { new: true }
    ).select("-passwordHash");

    return res.json({ patient });
  } catch (err) {
    return res.status(500).json({ error: err.message || "Failed to update availability" });
  }
});

router.post("/visits/:id/answer", async (req, res) => {
  try {
    const visit = await Visit.findOne({ _id: req.params.id, patientId: req.auth.sub }).populate(
      "patientId"
    );
    if (!visit) return res.status(404).json({ error: "Visit not found" });

    if (req.body?.answer) {
      visit.webrtcAnswer = req.body.answer;
    }
    visit.callActive = true;
    if (!visit.callStartedAt) {
      visit.callStartedAt = new Date();
    }
    visit.callEndedAt = null;
    if (!["APPROVED", "REJECTED"].includes(visit.status)) {
      visit.status = "IN_CALL";
    }
    await visit.save();

    return res.json({ ok: true, visit });
  } catch (err) {
    return res.status(500).json({ error: err.message || "Failed to answer call" });
  }
});

// Unified call toggle for patient: connects immediately or cuts call on both portals simultaneously
router.post("/visits/:id/call/toggle", async (req, res) => {
  try {
    const visit = await Visit.findOne({ _id: req.params.id, patientId: req.auth.sub }).populate(
      "patientId"
    );
    if (!visit) return res.status(404).json({ error: "Visit not found" });

    const wantActive =
      typeof req.body?.active === "boolean" ? req.body.active : !visit.callActive;

    if (wantActive) {
      if (req.body?.answer) {
        visit.webrtcAnswer = req.body.answer;
      }
      visit.callActive = true;
      if (!visit.callStartedAt) {
        visit.callStartedAt = new Date();
      }
      visit.callEndedAt = null;
      if (!["APPROVED", "REJECTED"].includes(visit.status)) {
        visit.status = "IN_CALL";
      }
      await visit.save();
    } else {
      await finalizePatientCallEnd(visit, visit.patientId?.name || "");
    }

    return res.json({ ok: true, visit });
  } catch (err) {
    return res.status(500).json({ error: err.message || "Failed to toggle call" });
  }
});

router.post("/visits/:id/consent/grant", async (req, res) => {
  try {
    const visit = await Visit.findOne({ _id: req.params.id, patientId: req.auth.sub }).populate(
      "patientId"
    );
    if (!visit) return res.status(404).json({ error: "Visit not found" });

    visit.patientConsent = "GRANTED";
    syncPatientConsentState(visit);
    await visit.save();

    await AuditLog.create({
      action: "CONSENT_GRANTED",
      visitId: visit._id,
      patientId: visit.patientId?._id || req.auth.sub,
      patientName: visit.patientId?.name || req.auth.name || "",
      actorRole: "patient",
      details:
        visit.consentStatus === "GRANTED"
          ? "Patient granted/re-consented; dual consent active for transcription and SOAP notes."
          : "Patient granted/re-consented; awaiting doctor consent before storing transcription or SOAP data.",
    });

    return res.json({ ok: true, visit });
  } catch (err) {
    return res.status(500).json({ error: err.message || "Failed to grant patient consent" });
  }
});

router.post("/visits/:id/consent/revoke", async (req, res) => {
  try {
    const visit = await Visit.findOne({ _id: req.params.id, patientId: req.auth.sub }).populate(
      "patientId"
    );
    if (!visit) return res.status(404).json({ error: "Visit not found" });

    visit.patientConsent = "REVOKED";
    syncPatientConsentState(visit);
    purgeUnconsentedData(visit);
    await visit.save();

    await AuditLog.create({
      action: "CONSENT_REVOKED_PURGED",
      visitId: visit._id,
      patientId: visit.patientId?._id || req.auth.sub,
      patientName: visit.patientId?.name || req.auth.name || "",
      actorRole: "patient",
      details:
        "Patient revoked consent; voice call state untouched while unapproved SOAP and transcript buffers are purged (zero storage).",
    });

    return res.json({ ok: true, visit });
  } catch (err) {
    return res.status(500).json({ error: err.message || "Failed to revoke patient consent" });
  }
});

router.post("/visits/:id/call/ice", async (req, res) => {
  try {
    const visit = await Visit.findOne({ _id: req.params.id, patientId: req.auth.sub });
    if (!visit) return res.status(404).json({ error: "Visit not found" });

    if (req.body?.candidate) {
      visit.patientIceCandidates.push(req.body.candidate);
      await visit.save();
    }
    return res.json({ ok: true });
  } catch (err) {
    return res.status(500).json({ error: err.message || "Failed to save patient ICE candidate" });
  }
});

router.post("/visits/:id/decline", async (req, res) => {
  try {
    const visit = await Visit.findOne({ _id: req.params.id, patientId: req.auth.sub }).populate(
      "patientId"
    );
    if (!visit) return res.status(404).json({ error: "Visit not found" });

    await finalizePatientCallEnd(visit, visit.patientId?.name || "");
    return res.json({ ok: true, visit });
  } catch (err) {
    return res.status(500).json({ error: err.message || "Failed to decline call" });
  }
});

router.post("/visits/:id/hangup", async (req, res) => {
  try {
    const visit = await Visit.findOne({ _id: req.params.id, patientId: req.auth.sub }).populate(
      "patientId"
    );
    if (!visit) return res.status(404).json({ error: "Visit not found" });

    await finalizePatientCallEnd(visit, visit.patientId?.name || "");
    return res.json({ ok: true, visit });
  } catch (err) {
    return res.status(500).json({ error: err.message || "Failed to hang up call" });
  }
});

router.post("/visits/:id/subtitle-chunk", upload.single("audio"), async (req, res) => {
  const audioBuffer = req.file?.buffer || null;
  try {
    const visit = await Visit.findOne({ _id: req.params.id, patientId: req.auth.sub }).populate(
      "patientId"
    );
    if (!visit) return res.status(404).json({ error: "Visit not found" });
    if (!audioBuffer || audioBuffer.length === 0) {
      return res.status(400).json({ error: "Audio chunk is required" });
    }

    // Strict zero storage of transcript/SOAP data when consent is not active
    if (!isDualConsentActive(visit)) {
      purgeUnconsentedData(visit);
      return res.status(200).json({
        stored: false,
        reason: "CONSENT_INACTIVE",
        subtitle: null,
        subtitles: [],
        dialogues: [],
        dialogueSummary: "",
        detectedLanguages: [],
      });
    }

    const timestampMs = Number(req.body?.timestampMs || 0);
    const targetLanguage = req.body?.targetLanguage || "en-IN";

    const chunkOut = await aiService.transcribeAudioChunk({
      buffer: audioBuffer,
      mimeType: req.file.mimetype || "audio/webm",
      filename: req.file.originalname || "patient-chunk.webm",
      speaker: "Patient",
      portalRole: "patient",
      patient: visit.patientId || {},
      visitType: visit.visitType,
      languageCode: "unknown",
      targetLanguage,
      mode: "codemix",
      timestampMs,
    });

    if (chunkOut.subtitle && chunkOut.subtitle.originalText) {
      const subtitleWithSpeaker = {
        ...chunkOut.subtitle,
        speaker: "Patient",
        label: "Patient",
      };
      const dialogueWithSpeaker = chunkOut.dialogueTurn
        ? { ...chunkOut.dialogueTurn, speaker: "Patient" }
        : {
            speaker: "Patient",
            text: chunkOut.subtitle.englishText || chunkOut.subtitle.originalText,
            originalText: chunkOut.subtitle.originalText,
            language: chunkOut.detectedLanguage || "unknown",
            timestampMs,
          };

      visit.subtitles.push(subtitleWithSpeaker);
      visit.dialogues.push(dialogueWithSpeaker);

      if (
        chunkOut.detectedLanguage &&
        chunkOut.detectedLanguage !== "unknown" &&
        chunkOut.detectedLanguage !== "auto" &&
        !visit.detectedLanguages.includes(chunkOut.detectedLanguage)
      ) {
        visit.detectedLanguages.push(chunkOut.detectedLanguage);
      }

      visit.transcript = aiService.subtitlePlugin.formatTranscriptFromSubtitles(visit.subtitles);
      visit.dialogueSummary = aiService.formatDialogues(visit.dialogues);
      visit.englishTranscript = visit.dialogueSummary || visit.transcript;
      await visit.save();
    }

    return res.json({
      stored: true,
      subtitle: visit.subtitles[visit.subtitles.length - 1] || null,
      subtitles: visit.subtitles,
      dialogues: visit.dialogues,
      dialogueSummary: visit.dialogueSummary,
      detectedLanguages: visit.detectedLanguages,
    });
  } catch (err) {
    return res.status(500).json({ error: err.message || "Failed to process patient audio chunk" });
  } finally {
    if (Buffer.isBuffer(audioBuffer)) {
      audioBuffer.fill(0);
    }
  }
});

router.post("/visits/:id/consent/withdraw", async (req, res) => {
  try {
    const visit = await Visit.findOne({ _id: req.params.id, patientId: req.auth.sub }).populate(
      "patientId"
    );
    if (!visit) return res.status(404).json({ error: "Visit not found" });

    const patientId = visit.patientId?._id || req.auth.sub;
    const patientName = visit.patientId?.name || req.auth.name || "";

    await AuditLog.deleteMany({ visitId: visit._id });
    await Visit.deleteOne({ _id: visit._id });

    await AuditLog.create({
      action: "CONSENT_WITHDRAWN_PURGED",
      visitId: null,
      patientId,
      patientName,
      actorRole: "patient",
      details: "Consent withdrawn by patient; consultation and subtitles purged.",
    });

    return res.json({ purged: true, visitId: req.params.id });
  } catch (err) {
    return res.status(500).json({ error: err.message || "Failed to withdraw consent" });
  }
});

export default router;