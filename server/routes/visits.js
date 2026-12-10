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

async function finalizeCallTermination(visit, actorRole) {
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
      patient: visit.patientId || {},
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
      patientId: visit.patientId?._id || visit.patientId || null,
      patientName: visit.patientId?.name || "",
      actorRole,
      details:
        "Generated role-labeled Doctor:/Patient: dialogue summary and SOAP note automatically on call end.",
    });
  }

  return visit;
}

function resolveSpeakerLabel(rawSpeaker, fallbackRole = "Doctor") {
  const val = String(rawSpeaker || fallbackRole || "").toLowerCase();
  if (val === "patient") return "Patient";
  return "Doctor";
}

router.use(authenticate, authorizeRoles("doctor", "admin"));

router.get("/languages", (_req, res) => {
  return res.json({
    autonomousDetection: true,
    languageCode: "unknown",
    mode: "codemix",
    languages: aiService.getSupportedLanguages(),
  });
});

router.get("/patients", async (_req, res) => {
  try {
    const patients = await Patient.find().select("-passwordHash").sort({ patientCode: 1 });
    return res.json({ patients });
  } catch (err) {
    return res.status(500).json({ error: err.message || "Failed to load patients" });
  }
});

router.get("/", async (req, res) => {
  try {
    const filter = req.auth.role === "admin" ? {} : { doctorId: req.auth.sub };
    const visits = await Visit.find(filter)
      .populate("patientId", "-passwordHash")
      .populate("doctorId", "-passwordHash")
      .sort({ createdAt: -1 });
    return res.json({ visits });
  } catch (err) {
    return res.status(500).json({ error: err.message || "Failed to load visits" });
  }
});

router.post("/", async (req, res) => {
  try {
    const { patientId, visitType } = req.body || {};
    if (!patientId || !visitType) {
      return res.status(400).json({ error: "patientId and visitType are required" });
    }

    const patient = await Patient.findById(patientId).select("-passwordHash");
    if (!patient) {
      return res.status(404).json({ error: "Patient not found" });
    }

    const visit = await Visit.create({
      patientId: patient._id,
      doctorId: req.auth.sub,
      visitType: String(visitType).trim(),
      doctorConsent: "PENDING",
      patientConsent: "PENDING",
      consentStatus: "PENDING",
      status: "CONSENT_REQUIRED",
      callActive: false,
    });

    const populated = await Visit.findById(visit._id)
      .populate("patientId", "-passwordHash")
      .populate("doctorId", "-passwordHash");

    return res.status(201).json({ visit: populated });
  } catch (err) {
    return res.status(500).json({ error: err.message || "Failed to create visit" });
  }
});

// Immediate two-way call connection (no ringing wait)
router.post("/:id/call/start", async (req, res) => {
  try {
    const visit = await Visit.findById(req.params.id).populate("patientId");
    if (!visit) return res.status(404).json({ error: "Visit not found" });

    visit.webrtcOffer = req.body?.offer || visit.webrtcOffer;
    visit.webrtcAnswer = null;
    visit.doctorIceCandidates = [];
    visit.patientIceCandidates = [];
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
        patient: visit.patientId || {},
        visitType: visit.visitType,
      });
    }

    await visit.save();

    const populated = await Visit.findById(visit._id)
      .populate("patientId", "-passwordHash")
      .populate("doctorId", "-passwordHash");
    return res.json({ visit: populated });
  } catch (err) {
    return res.status(500).json({ error: err.message || "Failed to start call" });
  }
});

// Unified call toggle endpoint: { active: true } connects immediately, { active: false } cuts call for both sides
router.post("/:id/call/toggle", async (req, res) => {
  try {
    const visit = await Visit.findById(req.params.id).populate("patientId", "-passwordHash");
    if (!visit) return res.status(404).json({ error: "Visit not found" });

    const wantActive =
      typeof req.body?.active === "boolean" ? req.body.active : !visit.callActive;

    if (wantActive) {
      visit.webrtcOffer = req.body?.offer || visit.webrtcOffer;
      visit.webrtcAnswer = null;
      visit.doctorIceCandidates = [];
      visit.patientIceCandidates = [];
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
          patient: visit.patientId || {},
          visitType: visit.visitType,
        });
      }
      await visit.save();
    } else {
      await finalizeCallTermination(visit, req.auth.role || "doctor");
    }

    const populated = await Visit.findById(visit._id)
      .populate("patientId", "-passwordHash")
      .populate("doctorId", "-passwordHash");
    return res.json({ visit: populated });
  } catch (err) {
    return res.status(500).json({ error: err.message || "Failed to toggle call" });
  }
});

router.post("/:id/call/ice", async (req, res) => {
  try {
    const visit = await Visit.findById(req.params.id);
    if (!visit) return res.status(404).json({ error: "Visit not found" });

    if (req.body?.candidate) {
      visit.doctorIceCandidates.push(req.body.candidate);
      await visit.save();
    }
    return res.json({ ok: true });
  } catch (err) {
    return res.status(500).json({ error: err.message || "Failed to save ICE candidate" });
  }
});

router.post("/:id/call/hangup", async (req, res) => {
  try {
    const visit = await Visit.findById(req.params.id).populate("patientId", "-passwordHash");
    if (!visit) return res.status(404).json({ error: "Visit not found" });

    await finalizeCallTermination(visit, "doctor");

    const populated = await Visit.findById(visit._id)
      .populate("patientId", "-passwordHash")
      .populate("doctorId", "-passwordHash");
    return res.json({ visit: populated });
  } catch (err) {
    return res.status(500).json({ error: err.message || "Failed to end call" });
  }
});

router.post("/:id/call/end", async (req, res) => {
  try {
    const visit = await Visit.findById(req.params.id).populate("patientId", "-passwordHash");
    if (!visit) return res.status(404).json({ error: "Visit not found" });

    await finalizeCallTermination(visit, "doctor");

    const populated = await Visit.findById(visit._id)
      .populate("patientId", "-passwordHash")
      .populate("doctorId", "-passwordHash");
    return res.json({ visit: populated });
  } catch (err) {
    return res.status(500).json({ error: err.message || "Failed to finalize call" });
  }
});

// Consent endpoints operate independently of callActive (before call, during active call, or after call)
router.post("/:id/consent/grant", async (req, res) => {
  try {
    const visit = await Visit.findById(req.params.id).populate("patientId");
    if (!visit) return res.status(404).json({ error: "Visit not found" });

    visit.doctorConsent = "GRANTED";
    syncConsentState(visit);
    if (isDualConsentActive(visit)) {
      callSessionManager.getOrCreateSession({
        callId: String(visit._id),
        sessionId: `visit_${visit._id}`,
        patient: visit.patientId || {},
        visitType: visit.visitType,
      });
    }
    await visit.save();

    await AuditLog.create({
      action: "CONSENT_GRANTED",
      visitId: visit._id,
      patientId: visit.patientId?._id || null,
      patientName: visit.patientId?.name || "",
      actorRole: "doctor",
      details:
        visit.consentStatus === "GRANTED"
          ? "Doctor granted/re-consented; dual consent active for transcription and SOAP generation."
          : "Doctor granted/re-consented; awaiting patient consent before storing transcription or SOAP data.",
    });

    const populated = await Visit.findById(visit._id)
      .populate("patientId", "-passwordHash")
      .populate("doctorId", "-passwordHash");
    return res.json({ visit: populated });
  } catch (err) {
    return res.status(500).json({ error: err.message || "Failed to grant consent" });
  }
});

router.post("/:id/consent/revoke", async (req, res) => {
  try {
    const visit = await Visit.findById(req.params.id).populate("patientId");
    if (!visit) return res.status(404).json({ error: "Visit not found" });

    visit.doctorConsent = "REVOKED";
    syncConsentState(visit);
    purgeUnconsentedSoapAndBuffers(visit);
    await visit.save();

    await AuditLog.create({
      action: "CONSENT_REVOKED_PURGED",
      visitId: visit._id,
      patientId: visit.patientId?._id || null,
      patientName: visit.patientId?.name || "",
      actorRole: "doctor",
      details:
        "Doctor revoked consent; voice call state untouched while unapproved SOAP and transcript buffers are purged (zero storage).",
    });

    const populated = await Visit.findById(visit._id)
      .populate("patientId", "-passwordHash")
      .populate("doctorId", "-passwordHash");
    return res.json({ visit: populated });
  } catch (err) {
    return res.status(500).json({ error: err.message || "Failed to revoke consent" });
  }
});

router.post("/:id/consent/withdraw", async (req, res) => {
  try {
    const visit = await Visit.findById(req.params.id).populate("patientId");
    if (!visit) return res.status(404).json({ error: "Visit not found" });

    const patientId = visit.patientId?._id || visit.patientId || null;
    const patientName = visit.patientId?.name || "";

    callSessionManager.endSession(`visit_${visit._id}`, "consent_withdrawn");
    await AuditLog.deleteMany({ visitId: visit._id });
    await Visit.deleteOne({ _id: visit._id });

    await AuditLog.create({
      action: "CONSENT_WITHDRAWN_PURGED",
      visitId: null,
      patientId,
      patientName,
      actorRole: "doctor",
      details: "Consent withdrawn by doctor; visit, subtitles, transcript, and SOAP draft purged.",
    });

    return res.json({ purged: true, visitId: req.params.id });
  } catch (err) {
    return res.status(500).json({ error: err.message || "Failed to withdraw consent" });
  }
});

router.post("/:id/subtitle-chunk", upload.single("audio"), async (req, res) => {
  const audioBuffer = req.file?.buffer || null;
  try {
    const visit = await Visit.findById(req.params.id).populate("patientId");
    if (!visit) return res.status(404).json({ error: "Visit not found" });
    if (!audioBuffer || audioBuffer.length === 0) {
      return res.status(400).json({ error: "Audio chunk is required" });
    }

    // Strict zero storage of transcript/SOAP data when consent is not active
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

    const speaker = resolveSpeakerLabel(req.body?.speaker, "Doctor");
    const timestampMs = Number(req.body?.timestampMs || 0);
    const targetLanguage = req.body?.targetLanguage || "en-IN";

    const chunkOut = await aiService.transcribeAudioChunk({
      buffer: audioBuffer,
      mimeType: req.file.mimetype || "audio/webm",
      filename: req.file.originalname || "chunk.webm",
      speaker,
      portalRole: speaker.toLowerCase(),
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
        speaker,
        label: speaker,
      };
      const dialogueWithSpeaker = chunkOut.dialogueTurn
        ? { ...chunkOut.dialogueTurn, speaker }
        : {
            speaker,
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
    return res.status(500).json({ error: err.message || "Failed to process subtitle chunk" });
  } finally {
    if (Buffer.isBuffer(audioBuffer)) {
      audioBuffer.fill(0);
    }
  }
});

router.post("/:id/process-audio", upload.single("audio"), async (req, res) => {
  const startedAt = Date.now();
  const audioBuffer = req.file?.buffer || null;
  try {
    const visit = await Visit.findById(req.params.id).populate("patientId");
    if (!visit) return res.status(404).json({ error: "Visit not found" });
    if (!audioBuffer || audioBuffer.length === 0) {
      return res.status(400).json({ error: "Audio file or recording is required" });
    }

    // Strict zero storage of transcript/SOAP data when consent is not active
    if (!isDualConsentActive(visit)) {
      purgeUnconsentedSoapAndBuffers(visit);
      await visit.save();
      const populated = await Visit.findById(visit._id)
        .populate("patientId", "-passwordHash")
        .populate("doctorId", "-passwordHash");
      return res.status(200).json({
        stored: false,
        reason: "CONSENT_INACTIVE",
        visit: populated,
      });
    }

    const speaker = resolveSpeakerLabel(req.body?.speaker, "Doctor");
    const targetLanguage = req.body?.targetLanguage || "en-IN";

    const sttBundle = await aiService.transcribeAudioBuffer({
      buffer: audioBuffer,
      mimeType: req.file.mimetype || "audio/webm",
      filename: req.file.originalname || "consultation.webm",
      speaker,
      portalRole: speaker.toLowerCase(),
      patient: visit.patientId || {},
      visitType: visit.visitType,
      existingSubtitles: visit.subtitles || [],
      existingDialogues: visit.dialogues || [],
      languageCode: "unknown",
      targetLanguage,
      mode: "codemix",
    });

    visit.subtitles = sttBundle.subtitles;
    visit.dialogues = sttBundle.dialogues;
    visit.dialogueSummary = sttBundle.dialogueSummary;
    visit.detectedLanguages = Array.from(
      new Set([...(visit.detectedLanguages || []), ...(sttBundle.detectedLanguages || [])])
    );
    visit.transcript = sttBundle.transcript || visit.transcript;
    visit.englishTranscript =
      sttBundle.dialogueSummary || sttBundle.englishNormalizedTranscript || visit.englishTranscript;

    const soapResult = await aiService.generateGroundedSoapNote({
      transcript: visit.transcript,
      englishNormalizedTranscript: visit.englishTranscript,
      dialogueSummary: visit.dialogueSummary,
      patient: visit.patientId || {},
      visitType: visit.visitType,
    });

    const elapsedMs = Date.now() - startedAt;
    visit.soapDraft = soapResult.soapDraft;
    visit.patientSummary = soapResult.patientSummary;
    visit.nextAppointment = soapResult.nextAppointment;
    visit.aiFallbackUsed = Boolean(soapResult.fallbackUsed);
    visit.fallbackReason = soapResult.fallbackReason || "";
    visit.generationTimeMs = elapsedMs;
    visit.estimatedCostUsd = Number(soapResult.estimatedCostUsd || 0);
    visit.qualityScore = Number(soapResult.qualityScore || 0);
    visit.withinLatencySla = elapsedMs <= 90000;
    visit.status = soapResult.fallbackUsed ? "MANUAL_FALLBACK" : "DRAFT_READY";
    await visit.save();

    await AuditLog.create({
      action: "TRANSCRIPT_GENERATED",
      visitId: visit._id,
      patientId: visit.patientId?._id || null,
      patientName: visit.patientId?.name || "",
      actorRole: "system",
      details: `Autonomous multilingual dialogue generated (${
        visit.detectedLanguages.join(", ") || "unknown"
      }). Raw audio wiped from memory.`,
    });

    await AuditLog.create({
      action: soapResult.fallbackUsed ? "AI_FALLBACK_TRIGGERED" : "SOAP_DRAFT_GENERATED",
      visitId: visit._id,
      patientId: visit.patientId?._id || null,
      patientName: visit.patientId?.name || "",
      actorRole: "system",
      details: soapResult.fallbackUsed
        ? `Fallback clinical SOAP template loaded (${visit.fallbackReason || "service fallback"}). Quality score: ${visit.qualityScore}/100.`
        : `Grounded English SOAP draft generated in ${visit.generationTimeMs}ms (SLA <=90s: ${
            visit.withinLatencySla ? "PASS" : "BREACH"
          }, Quality: ${visit.qualityScore}/100, Est. Cost: $${visit.estimatedCostUsd}).`,
    });

    const populated = await Visit.findById(visit._id)
      .populate("patientId", "-passwordHash")
      .populate("doctorId", "-passwordHash");

    return res.json({ stored: true, visit: populated });
  } catch (err) {
    return res.status(500).json({ error: err.message || "Failed to process consultation audio" });
  } finally {
    if (Buffer.isBuffer(audioBuffer)) {
      audioBuffer.fill(0);
    }
  }
});

router.post("/:id/review", async (req, res) => {
  try {
    const visit = await Visit.findById(req.params.id).populate("patientId");
    if (!visit) return res.status(404).json({ error: "Visit not found" });

    const decision = req.body?.decision === "REJECTED" ? "REJECTED" : "APPROVED";
    const incomingSoap = req.body?.soapFinal || {};

    const finalPayload = {
      subjective: String(incomingSoap.subjective ?? visit.soapDraft?.subjective ?? "").trim(),
      objective: String(incomingSoap.objective ?? visit.soapDraft?.objective ?? "").trim(),
      assessment: String(incomingSoap.assessment ?? visit.soapDraft?.assessment ?? "").trim(),
      plan: String(incomingSoap.plan ?? visit.soapDraft?.plan ?? "").trim(),
      verifyFlags: visit.soapDraft?.verifyFlags || [],
    };

    const edited =
      finalPayload.subjective !== (visit.soapDraft?.subjective || "") ||
      finalPayload.objective !== (visit.soapDraft?.objective || "") ||
      finalPayload.assessment !== (visit.soapDraft?.assessment || "") ||
      finalPayload.plan !== (visit.soapDraft?.plan || "");

    visit.soapFinal = finalPayload;
    visit.soapEdited = Boolean(visit.soapEdited || edited);
    visit.reviewedAt = new Date();
    if (isDualConsentActive(visit) && (visit.dialogues || []).length > 0) {
      visit.dialogueSummary = aiService.formatDialogues(visit.dialogues);
    }
    if (typeof req.body?.patientSummary === "string") {
      visit.patientSummary = req.body.patientSummary.trim();
    }
    if (typeof req.body?.nextAppointment === "string") {
      visit.nextAppointment = req.body.nextAppointment.trim();
    }
    visit.status = decision;
    await visit.save();

    if (edited) {
      await AuditLog.create({
        action: "SOAP_EDITED",
        visitId: visit._id,
        patientId: visit.patientId?._id || null,
        patientName: visit.patientId?.name || "",
        actorRole: "doctor",
        details: "Doctor edited SOAP sections prior to review decision.",
      });
    }

    await AuditLog.create({
      action: decision === "APPROVED" ? "SOAP_APPROVED" : "SOAP_REJECTED",
      visitId: visit._id,
      patientId: visit.patientId?._id || null,
      patientName: visit.patientId?.name || "",
      actorRole: "doctor",
      details:
        decision === "APPROVED"
          ? "Doctor approved and signed English SOAP note; patient summary and dialogue summary published."
          : "Doctor rejected SOAP draft note.",
    });

    const populated = await Visit.findById(visit._id)
      .populate("patientId", "-passwordHash")
      .populate("doctorId", "-passwordHash");

    return res.json({ visit: populated });
  } catch (err) {
    return res.status(500).json({ error: err.message || "Failed to save review decision" });
  }
});

router.get("/patients/:patientId/soap-archive", async (req, res) => {
  try {
    const patient = await Patient.findById(req.params.patientId).select("-passwordHash");
    if (!patient) return res.status(404).json({ error: "Patient not found" });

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
      `attachment; filename="${patient.patientCode}_approved_soap_notes.txt"`
    );
    return res.send(lines.join("\n"));
  } catch (err) {
    return res.status(500).json({ error: err.message || "Failed to export SOAP archive" });
  }
});

export default router;