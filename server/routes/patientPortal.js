import express from "express";
import multer from "multer";
import Visit from "../models/Visit.js";
import Patient from "../models/Patient.js";
import AuditLog from "../models/AuditLog.js";
import { authenticate, authorizeRoles } from "../middleware/auth.js";
import { aiService, callSessionManager } from "../services/aiService.js";

const router = express.Router();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024 },
});

function isDualConsentActive(visit) {
  return (
    visit.consentStatus === "GRANTED" &&
    visit.doctorConsent === "GRANTED" &&
    visit.patientConsent === "GRANTED"
  );
}

function syncConsentState(visit) {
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

function purgeUnconsentedSoapAndBuffers(visit) {
  visit.subtitles = [];
  visit.dialogues = [];
  visit.dialogueSummary = "";
  visit.transcript = "";
  visit.englishTranscript = "";
  visit.detectedLanguages = [];
  visit.aiFallbackUsed = false;
  visit.fallbackReason = "";
  visit.generationTimeMs = 0;
  visit.estimatedCostUsd = 0;
  visit.qualityScore = 0;
  visit.withinLatencySla = true;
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
    visit.soapEdited = false;
    visit.patientSummary = "";
    visit.nextAppointment = "";
  }

  const session = callSessionManager.getSessionByCallId(String(visit._id));
  if (session) {
    session.purgeSensitiveData("consent_revoked");
  }
}

async function resolvePatientForRequest(req) {
  if (req.auth?.patientId) {
    return Patient.findById(req.auth.patientId).select("-passwordHash");
  }
  if (req.auth?.sub) {
    const byId = await Patient.findById(req.auth.sub).select("-passwordHash");
    if (byId) return byId;
  }
  if (req.auth?.email) {
    return Patient.findOne({ email: req.auth.email }).select("-passwordHash");
  }
  return null;
}

async function finalizePatientCallEnd(visit, patient) {
  const startedAt = Date.now();
  visit.callActive = false;
  visit.callEndedAt = new Date();
  visit.webrtcOffer = null;
  visit.webrtcAnswer = null;
  visit.doctorIceCandidates = [];
  visit.patientIceCandidates = [];

  const session = callSessionManager.getSessionByCallId(String(visit._id));
  if (session && isDualConsentActive(visit)) {
    if (!visit.subtitles?.length && session.subtitles?.length) {
      visit.subtitles = session.subtitles;
    }
    if (!visit.dialogues?.length && session.dialogues?.length) {
      visit.dialogues = session.dialogues;
    }
  }
  if (session) {
    callSessionManager.endSession(session.sessionId, "call_ended");
  }

  if (!isDualConsentActive(visit)) {
    purgeUnconsentedSoapAndBuffers(visit);
    if (!["APPROVED", "REJECTED"].includes(visit.status)) {
      visit.status = "CONSENT_REQUIRED";
    }
    await visit.save();
    return visit;
  }

  const generatedDialogue =
    visit.dialogueSummary || aiService.formatDialogues(visit.dialogues || []);
  const generatedTranscript =
    visit.transcript ||
    aiService.subtitlePlugin.formatTranscriptFromSubtitles(visit.subtitles || []);

  if (generatedDialogue) {
    visit.dialogueSummary = generatedDialogue;
    visit.englishTranscript = generatedDialogue;
  }
  if (generatedTranscript) {
    visit.transcript = generatedTranscript;
  }

  const hasCapturedSpeech = Boolean(
    (generatedDialogue || generatedTranscript || "").trim()
  );

  if (hasCapturedSpeech && visit.status !== "APPROVED") {
    const soapResult = await aiService.generateGroundedSoapNote({
      transcript: visit.transcript,
      englishNormalizedTranscript: visit.englishTranscript,
      dialogueSummary: visit.dialogueSummary,
      patient: patient || visit.patientId || {},
      visitType: visit.visitType,
    });

    const elapsedMs = Date.now() - startedAt;
    visit.soapDraft = soapResult.soapDraft;
    if (!visit.patientSummary && soapResult.patientSummary) {
      visit.patientSummary = soapResult.patientSummary;
    }
    if (!visit.nextAppointment && soapResult.nextAppointment) {
      visit.nextAppointment = soapResult.nextAppointment;
    }
    visit.aiFallbackUsed = Boolean(soapResult.fallbackUsed);
    visit.fallbackReason = soapResult.fallbackReason || "";
    visit.generationTimeMs = elapsedMs;
    visit.estimatedCostUsd = Number(
      (Number(visit.estimatedCostUsd || 0) + Number(soapResult.estimatedCostUsd || 0)).toFixed(6)
    );
    visit.qualityScore = Number(soapResult.qualityScore || 0);
    visit.withinLatencySla = elapsedMs <= 90000;
    if (!["APPROVED", "REJECTED"].includes(visit.status)) {
      visit.status = soapResult.fallbackUsed ? "MANUAL_FALLBACK" : "DRAFT_READY";
    }
  } else if (!["APPROVED", "REJECTED"].includes(visit.status)) {
    visit.status = "CALL_ENDED";
  }

  await visit.save();

  if (generatedDialogue) {
    await AuditLog.create({
      action: "DIALOGUE_SUMMARY_GENERATED",
      visitId: visit._id,
      patientId: patient?._id || visit.patientId?._id || null,
      patientName: patient?.name || visit.patientId?.name || "",
      actorRole: "patient",
      details:
        "Generated role-labeled Doctor:/Patient: dialogue summary and SOAP note automatically on patient call end.",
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

router.get("/me", async (req, res) => {
  try {
    const patient = await resolvePatientForRequest(req);
    if (!patient) return res.status(404).json({ error: "Patient profile not found" });
    return res.json({ patient });
  } catch (err) {
    return res.status(500).json({ error: err.message || "Failed to load patient profile" });
  }
});

router.patch("/me/availability", async (req, res) => {
  try {
    const patient = await resolvePatientForRequest(req);
    if (!patient) return res.status(404).json({ error: "Patient profile not found" });

    const status = String(req.body?.availabilityStatus || "").trim();
    const allowed = ["AVAILABLE", "IN_CALL", "BUSY", "OFFLINE"];
    if (status && allowed.includes(status)) {
      patient.availabilityStatus = status;
    }
    if (typeof req.body?.availabilityNote === "string") {
      patient.availabilityNote = req.body.availabilityNote.trim();
    }
    await patient.save();

    return res.json({ patient });
  } catch (err) {
    return res.status(500).json({ error: err.message || "Failed to update availability" });
  }
});

router.get("/visits", async (req, res) => {
  try {
    const patient = await resolvePatientForRequest(req);
    if (!patient) return res.status(404).json({ error: "Patient profile not found" });

    const visits = await Visit.find({ patientId: patient._id })
      .populate("patientId", "-passwordHash")
      .populate("doctorId", "-passwordHash")
      .sort({ createdAt: -1 });

    return res.json({ visits });
  } catch (err) {
    return res.status(500).json({ error: err.message || "Failed to load patient visits" });
  }
});

router.post("/visits/:id/consent/grant", async (req, res) => {
  try {
    const patient = await resolvePatientForRequest(req);
    if (!patient) return res.status(404).json({ error: "Patient profile not found" });

    const visit = await Visit.findOne({ _id: req.params.id, patientId: patient._id }).populate("patientId");
    if (!visit) return res.status(404).json({ error: "Visit not found" });

    visit.patientConsent = "GRANTED";
    syncConsentState(visit);
    if (isDualConsentActive(visit)) {
      callSessionManager.getOrCreateSession({
        callId: String(visit._id),
        sessionId: `visit_${visit._id}`,
        patient: visit.patientId || patient,
        visitType: visit.visitType,
      });
    }
    await visit.save();

    await AuditLog.create({
      action: "CONSENT_GRANTED",
      visitId: visit._id,
      patientId: patient._id,
      patientName: patient.name,
      actorRole: "patient",
      details:
        visit.consentStatus === "GRANTED"
          ? "Patient granted/re-consented; dual consent active for transcription and SOAP generation."
          : "Patient granted/re-consented; awaiting doctor consent before storing transcription or SOAP data.",
    });

    const populated = await Visit.findById(visit._id)
      .populate("patientId", "-passwordHash")
      .populate("doctorId", "-passwordHash");
    return res.json({ visit: populated });
  } catch (err) {
    return res.status(500).json({ error: err.message || "Failed to grant patient consent" });
  }
});

router.post("/visits/:id/consent/revoke", async (req, res) => {
  try {
    const patient = await resolvePatientForRequest(req);
    if (!patient) return res.status(404).json({ error: "Patient profile not found" });

    const visit = await Visit.findOne({ _id: req.params.id, patientId: patient._id });
    if (!visit) return res.status(404).json({ error: "Visit not found" });

    visit.patientConsent = "REVOKED";
    syncConsentState(visit);
    purgeUnconsentedSoapAndBuffers(visit);
    await visit.save();

    await AuditLog.create({
      action: "CONSENT_REVOKED_PURGED",
      visitId: visit._id,
      patientId: patient._id,
      patientName: patient.name,
      actorRole: "patient",
      details:
        "Patient revoked consent; active call state preserved while unapproved SOAP and transcript buffers are purged (zero storage).",
    });

    const populated = await Visit.findById(visit._id)
      .populate("patientId", "-passwordHash")
      .populate("doctorId", "-passwordHash");
    return res.json({ visit: populated });
  } catch (err) {
    return res.status(500).json({ error: err.message || "Failed to revoke patient consent" });
  }
});

router.post("/visits/:id/call/answer", async (req, res) => {
  try {
    const patient = await resolvePatientForRequest(req);
    if (!patient) return res.status(404).json({ error: "Patient profile not found" });

    const visit = await Visit.findOne({ _id: req.params.id, patientId: patient._id }).populate("patientId");
    if (!visit) return res.status(404).json({ error: "Visit not found" });

    visit.webrtcAnswer = req.body?.answer || visit.webrtcAnswer;
    visit.callActive = true;
    if (!visit.callStartedAt) {
      visit.callStartedAt = new Date();
    }
    if (!["APPROVED", "REJECTED"].includes(visit.status)) {
      visit.status = "IN_CALL";
    }
    if (isDualConsentActive(visit)) {
      callSessionManager.getOrCreateSession({
        callId: String(visit._id),
        sessionId: `visit_${visit._id}`,
        patient: visit.patientId || patient,
        visitType: visit.visitType,
      });
    }
    await visit.save();

    const populated = await Visit.findById(visit._id)
      .populate("patientId", "-passwordHash")
      .populate("doctorId", "-passwordHash");
    return res.json({ visit: populated });
  } catch (err) {
    return res.status(500).json({ error: err.message || "Failed to answer call" });
  }
});

router.post("/visits/:id/call/ice", async (req, res) => {
  try {
    const patient = await resolvePatientForRequest(req);
    if (!patient) return res.status(404).json({ error: "Patient profile not found" });

    const visit = await Visit.findOne({ _id: req.params.id, patientId: patient._id });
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

router.post("/visits/:id/call/toggle", async (req, res) => {
  try {
    const patient = await resolvePatientForRequest(req);
    if (!patient) return res.status(404).json({ error: "Patient profile not found" });

    const visit = await Visit.findOne({ _id: req.params.id, patientId: patient._id }).populate("patientId");
    if (!visit) return res.status(404).json({ error: "Visit not found" });

    const wantActive =
      typeof req.body?.active === "boolean" ? req.body.active : !visit.callActive;

    if (wantActive) {
      visit.webrtcAnswer = req.body?.answer || visit.webrtcAnswer;
      visit.callActive = true;
      visit.callStartedAt = new Date();
      visit.callEndedAt = null;
      if (!["APPROVED", "REJECTED"].includes(visit.status)) {
        visit.status = "IN_CALL";
      }
      if (isDualConsentActive(visit)) {
        callSessionManager.getOrCreateSession({
          callId: String(visit._id),
          sessionId: `visit_${visit._id}`,
          patient: visit.patientId || patient,
          visitType: visit.visitType,
        });
      }
      await visit.save();
    } else {
      await finalizePatientCallEnd(visit, patient);
    }

    const populated = await Visit.findById(visit._id)
      .populate("patientId", "-passwordHash")
      .populate("doctorId", "-passwordHash");
    return res.json({ visit: populated });
  } catch (err) {
    return res.status(500).json({ error: err.message || "Failed to toggle patient call" });
  }
});

router.post("/visits/:id/call/end", async (req, res) => {
  try {
    const patient = await resolvePatientForRequest(req);
    if (!patient) return res.status(404).json({ error: "Patient profile not found" });

    const visit = await Visit.findOne({ _id: req.params.id, patientId: patient._id }).populate("patientId");
    if (!visit) return res.status(404).json({ error: "Visit not found" });

    await finalizePatientCallEnd(visit, patient);

    const populated = await Visit.findById(visit._id)
      .populate("patientId", "-passwordHash")
      .populate("doctorId", "-passwordHash");
    return res.json({ visit: populated });
  } catch (err) {
    return res.status(500).json({ error: err.message || "Failed to end patient call" });
  }
});

router.post("/visits/:id/subtitle-chunk", upload.single("audio"), async (req, res) => {
  const audioBuffer = req.file?.buffer || null;
  try {
    const patient = await resolvePatientForRequest(req);
    if (!patient) return res.status(404).json({ error: "Patient profile not found" });

    const visit = await Visit.findOne({ _id: req.params.id, patientId: patient._id }).populate("patientId");
    if (!visit) return res.status(404).json({ error: "Visit not found" });
    if (!audioBuffer || audioBuffer.length === 0) {
      return res.status(400).json({ error: "Audio chunk is required" });
    }

    if (!isDualConsentActive(visit)) {
      purgeUnconsentedSoapAndBuffers(visit);
      await visit.save();
      return res.status(200).json({
        stored: false,
        reason: "CONSENT_INACTIVE",
        subtitle: null,
        subtitles: [],
        dialogues: [],
        dialogueSummary: "",
        detectedLanguages: [],
        visit,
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
      patient: visit.patientId || patient,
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
        ? { ...chunkOut.dialogueTurn, speaker: "Patient", role: "Patient" }
        : {
            speaker: "Patient",
            role: "Patient",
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

    const populated = await Visit.findById(visit._id)
      .populate("patientId", "-passwordHash")
      .populate("doctorId", "-passwordHash");

    return res.json({
      stored: true,
      subtitle: populated.subtitles[populated.subtitles.length - 1] || null,
      subtitles: populated.subtitles,
      dialogues: populated.dialogues,
      dialogueSummary: populated.dialogueSummary,
      detectedLanguages: populated.detectedLanguages,
      visit: populated,
    });
  } catch (err) {
    return res.status(500).json({ error: err.message || "Failed to process patient subtitle chunk" });
  } finally {
    if (Buffer.isBuffer(audioBuffer)) {
      audioBuffer.fill(0);
    }
  }
});

router.get("/visits/:id/summary/download", async (req, res) => {
  try {
    const patient = await resolvePatientForRequest(req);
    if (!patient) return res.status(404).json({ error: "Patient profile not found" });

    const visit = await Visit.findOne({ _id: req.params.id, patientId: patient._id })
      .populate("doctorId", "name specialty")
      .populate("patientId", "name patientCode");
    if (!visit) return res.status(404).json({ error: "Visit not found" });

    if (visit.status !== "APPROVED") {
      return res.status(403).json({ error: "Clinical summary is only available after doctor approval." });
    }

    const note = visit.soapFinal?.subjective ? visit.soapFinal : visit.soapDraft;
    const formattedDialogue =
      visit.dialogueSummary || aiService.formatDialogues(visit.dialogues || []);

    const content = [
      `PATIENT CONSULTATION SUMMARY`,
      `Patient: ${patient.name} (${patient.patientCode})`,
      `Doctor: ${visit.doctorId?.name || "Doctor"} (${visit.doctorId?.specialty || ""})`,
      `Visit Type: ${visit.visitType}`,
      `Date: ${new Date(visit.updatedAt).toISOString()}`,
      `----------------------------------------`,
      `Patient Summary: ${visit.patientSummary || ""}`,
      `Next Appointment: ${visit.nextAppointment || ""}`,
      formattedDialogue ? `\nDialogue Summary:\n${formattedDialogue}` : "",
      `\nSubjective: ${note?.subjective || ""}`,
      `Objective: ${note?.objective || ""}`,
      `Assessment: ${note?.assessment || ""}`,
      `Plan: ${note?.plan || ""}`,
    ]
      .filter(Boolean)
      .join("\n");

    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="visit_${visit._id}_summary.txt"`
    );
    return res.send(content);
  } catch (err) {
    return res.status(500).json({ error: err.message || "Failed to download patient summary" });
  }
});

router.get("/soap-archive/download", async (req, res) => {
  try {
    const patient = await resolvePatientForRequest(req);
    if (!patient) return res.status(404).json({ error: "Patient profile not found" });

    const approvedVisits = await Visit.find({
      patientId: patient._id,
      status: "APPROVED",
    })
      .populate("doctorId", "name specialty")
      .sort({ updatedAt: -1 });

    const lines = [
      `PATIENT APPROVED SOAP ARCHIVE`,
      `Patient: ${patient.name} (${patient.patientCode})`,
      `Exported: ${new Date().toISOString()}`,
      `========================================`,
      "",
    ];

    for (const v of approvedVisits) {
      const note = v.soapFinal?.subjective ? v.soapFinal : v.soapDraft;
      const formattedDialogue =
        v.dialogueSummary || aiService.formatDialogues(v.dialogues || []);
      lines.push(`Visit Type: ${v.visitType}`);
      lines.push(`Doctor: ${v.doctorId?.name || "Doctor"} (${v.doctorId?.specialty || ""})`);
      lines.push(`Date: ${new Date(v.updatedAt).toISOString()}`);
      if (formattedDialogue) {
        lines.push(`Dialogue Summary:\n${formattedDialogue}`);
      }
      lines.push(`Subjective: ${note?.subjective || ""}`);
      lines.push(`Objective: ${note?.objective || ""}`);
      lines.push(`Assessment: ${note?.assessment || ""}`);
      lines.push(`Plan: ${note?.plan || ""}`);
      lines.push(`Patient Summary: ${v.patientSummary || ""}`);
      lines.push(`Next Appointment: ${v.nextAppointment || ""}`);
      lines.push(`----------------------------------------`);
      lines.push("");
    }

    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="${patient.patientCode}_soap_archive.txt"`
    );
    return res.send(lines.join("\n"));
  } catch (err) {
    return res.status(500).json({ error: err.message || "Failed to export patient SOAP archive" });
  }
});

export default router;