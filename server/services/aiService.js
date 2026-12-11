import { EventEmitter } from "events";

export const SUPPORTED_LANGUAGES = [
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
  { code: "or-IN", label: "Odia" },
  { code: "as-IN", label: "Assamese" },
  { code: "ur-IN", label: "Urdu" },
  { code: "sa-IN", label: "Sanskrit" },
  { code: "kok-IN", label: "Konkani" },
  { code: "mai-IN", label: "Maithili" },
  { code: "ne-IN", label: "Nepali" },
  { code: "ks-IN", label: "Kashmiri" },
  { code: "sd-IN", label: "Sindhi" },
  { code: "doi-IN", label: "Dogri" },
  { code: "mni-IN", label: "Manipuri" },
  { code: "brx-IN", label: "Bodo" },
  { code: "sat-IN", label: "Santali" },
];

export const LATENCY_SLA_MS = 90000;
const MAX_TRANSLATE_CHUNK_CHARS = 950;

export function normalizeSpeakerRole(speaker = "", portalRole = "") {
  const raw = String(speaker || portalRole || "").trim().toLowerCase();
  if (raw === "patient") return "Patient";
  return "Doctor";
}

function chunkTextForTranslation(text, maxLen = MAX_TRANSLATE_CHUNK_CHARS) {
  const clean = String(text || "").trim();
  if (!clean) return [];
  if (clean.length <= maxLen) return [clean];

  const chunks = [];
  const lines = clean.split(/\r?\n/);
  let current = "";

  for (const line of lines) {
    const candidate = current ? `${current}\n${line}` : line;
    if (candidate.length <= maxLen) {
      current = candidate;
      continue;
    }
    if (current) {
      chunks.push(current);
      current = "";
    }
    if (line.length <= maxLen) {
      current = line;
    } else {
      for (let i = 0; i < line.length; i += maxLen) {
        chunks.push(line.slice(i, i + maxLen));
      }
    }
  }

  if (current) chunks.push(current);
  return chunks;
}

function extractJsonObject(rawText = "") {
  const trimmed = String(rawText || "").trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) {
    return null;
  }
  return JSON.parse(candidate.slice(start, end + 1));
}

export class SubtitleStreamPlugin {
  formatTranscriptFromSubtitles(subtitles = []) {
    return (subtitles || [])
      .map((s) => {
        const speaker = normalizeSpeakerRole(s?.speaker, s?.role);
        const text = (s?.englishText || s?.originalText || s?.translatedText || "").trim();
        return text ? `${speaker}: ${text}` : "";
      })
      .filter(Boolean)
      .join("\n");
  }
}

export class AiService {
  constructor() {
    this.subtitlePlugin = new SubtitleStreamPlugin();
  }

  getSupportedLanguages() {
    return SUPPORTED_LANGUAGES;
  }

  formatDialogues(dialogues = []) {
    return (dialogues || [])
      .filter((d) => d && (d.englishText || d.originalText || d.translatedText))
      .map((d) => {
        const role = normalizeSpeakerRole(d.role || d.speaker, d.sourcePortal);
        const line = (d.englishText || d.originalText || d.translatedText || "").trim();
        return line.startsWith("Doctor:") || line.startsWith("Patient:")
          ? line
          : `${role}: ${line}`;
      })
      .join("\n");
  }

  estimateCostUsd({ audioSeconds = 0, textChars = 0, fallbackUsed = false } = {}) {
    if (fallbackUsed) return 0;
    const sttMinutes = Math.max(0, audioSeconds) / 60;
    const sttCost = sttMinutes * 0.005;
    const tokenEstimate = Math.max(0, textChars) / 4;
    const llmCost = (tokenEstimate / 1000) * 0.003;
    return Number((sttCost + llmCost).toFixed(6));
  }

  scoreSoapQuality({ soapDraft = {}, transcript = "", patient = {}, fallbackUsed = false }) {
    let score = 0;
    const s = (soapDraft.subjective || "").trim();
    const o = (soapDraft.objective || "").trim();
    const a = (soapDraft.assessment || "").trim();
    const p = (soapDraft.plan || "").trim();
    const flags = Array.isArray(soapDraft.verifyFlags) ? soapDraft.verifyFlags : [];

    if (s.length > 10) score += 8;
    if (o.length > 10) score += 7;
    if (a.length > 10) score += 8;
    if (p.length > 10) score += 7;

    const lowerTranscript = (transcript || "").toLowerCase();
    const hasTranscriptGrounding =
      lowerTranscript.length > 0 &&
      s.split(/\W+/).some((w) => w.length > 4 && lowerTranscript.includes(w.toLowerCase()));
    if (hasTranscriptGrounding) score += 25;

    const recordItems = [
      ...(patient?.history || []),
      ...(patient?.medications || []),
      ...(patient?.allergies || []),
    ]
      .map((x) => String(x).toLowerCase())
      .filter(Boolean);

    const combinedNote = `${s} ${o} ${a} ${p}`.toLowerCase();
    if (recordItems.length === 0) {
      score += 15;
    } else if (recordItems.some((item) => combinedNote.includes(item))) {
      score += 15;
    } else {
      score += 5;
    }

    const hasUncertaintyMarker =
      flags.length > 0 ||
      /\[verify:/i.test(combinedNote) ||
      /uncertain|unclear|not stated|confirm/i.test(combinedNote);
    if (hasUncertaintyMarker) score += 20;

    if (!fallbackUsed) {
      score += 10;
    } else {
      score += 4;
    }

    return Math.max(0, Math.min(100, score));
  }

  detectUncertaintyFlags({ text = "", patient = {} }) {
    const flags = [];
    const clean = (text || "").trim();
    const lower = clean.toLowerCase();

    if (!clean) {
      flags.push("[VERIFY: No consented speech transcript captured; verify all details directly]");
    }
    if (
      /\b(maybe|perhaps|not sure|unsure|i think|around|about|sometimes|kind of|sort of)\b/i.test(
        lower
      )
    ) {
      flags.push("[VERIFY: Uncertain or approximate phrasing detected in visit speech]");
    }
    if (!/\b(bp|blood pressure|hr|heart rate|temp|temperature|spo2|vitals|exam)\b/i.test(lower)) {
      flags.push("[VERIFY: Objective vitals/exam findings not stated in transcript]");
    }
    if ((patient?.allergies || []).length === 0 && !/\ballerg/i.test(lower)) {
      flags.push("[VERIFY: Allergies not confirmed during visit or chart]");
    }

    return flags;
  }

  async callSarvamStt({ buffer, mimeType, filename, mode = "codemix" }) {
    const apiKey = String(process.env.SARVAM_API_KEY || "").trim();
    if (!apiKey) {
      throw new Error("SARVAM_API_KEY is not configured");
    }

    const formData = new FormData();
    const blob = new Blob([buffer], { type: mimeType || "audio/webm" });
    formData.append("file", blob, filename || "audio.webm");
    formData.append("model", "saaras:v4");
    formData.append("language_code", "unknown");
    formData.append("mode", mode || "codemix");

    const response = await fetch("https://api.sarvam.ai/speech-to-text", {
      method: "POST",
      headers: {
        "api-subscription-key": apiKey,
      },
      body: formData,
    });

    if (!response.ok) {
      const errText = await response.text().catch(() => "");
      throw new Error(`Sarvam STT failed (${response.status}): ${errText}`);
    }

    const data = await response.json();
    const rawLang = String(
      data.language_code ?? data.detected_language ?? data.language ?? "unknown"
    ).trim();

    return {
      transcript: String(data.transcript ?? data.text ?? "").trim(),
      detectedLanguage: rawLang || "unknown",
      languageProbability: Number(data.language_probability || 0),
    };
  }

  async translateText({
    text,
    sourceLanguage = "auto",
    targetLanguage = "en-IN",
  }) {
    const clean = (text || "").trim();
    if (!clean) return "";

    const resolvedTarget = String(targetLanguage || "en-IN").trim() || "en-IN";
    const resolvedSource = String(sourceLanguage || "auto").trim() || "auto";
    const apiSource = resolvedSource === "unknown" ? "auto" : resolvedSource;

    if (
      apiSource !== "auto" &&
      apiSource.toLowerCase() === resolvedTarget.toLowerCase()
    ) {
      return clean;
    }

    const apiKey = String(process.env.SARVAM_API_KEY || "").trim();
    if (!apiKey) {
      return clean;
    }

    const chunks = chunkTextForTranslation(clean);
    const translatedChunks = [];

    for (const chunk of chunks) {
      try {
        const res = await fetch("https://api.sarvam.ai/translate", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "api-subscription-key": apiKey,
          },
          body: JSON.stringify({
            input: chunk,
            source_language_code: apiSource,
            target_language_code: resolvedTarget,
            model: "mayura:v1",
            mode: "codemix",
          }),
        });
        if (!res.ok) {
          translatedChunks.push(chunk);
          continue;
        }
        const json = await res.json();
        const out = String(
          json.translated_text ?? json.translation ?? json.output ?? chunk
        ).trim();
        translatedChunks.push(out || chunk);
      } catch {
        translatedChunks.push(chunk);
      }
    }

    return translatedChunks.join("\n").trim() || clean;
  }

  async normalizeToEnglish({ text = "", detectedLanguage = "unknown" }) {
    const clean = (text || "").trim();
    if (!clean) return "";
    const lang = String(detectedLanguage || "unknown").trim().toLowerCase();
    if (lang === "en-in" || lang === "en" || lang.startsWith("en-")) {
      return clean;
    }
    return this.translateText({
      text: clean,
      sourceLanguage: detectedLanguage === "unknown" ? "auto" : detectedLanguage,
      targetLanguage: "en-IN",
    });
  }

  async transcribeAudioChunk({
    buffer,
    mimeType,
    filename,
    speaker = "Doctor",
    portalRole = "doctor",
    targetLanguage = "en-IN",
    timestampMs = 0,
  }) {
    const normalizedSpeaker = normalizeSpeakerRole(speaker, portalRole);
    const normalizedPortal = normalizedSpeaker === "Patient" ? "patient" : "doctor";
    const resolvedTarget = String(targetLanguage || "en-IN").trim() || "en-IN";

    let sttResult;
    try {
      sttResult = await this.callSarvamStt({
        buffer,
        mimeType,
        filename,
        mode: "codemix",
      });
    } catch {
      sttResult = {
        transcript: `[Audio chunk captured from ${normalizedSpeaker} via fallback path; verify speech manually]`,
        detectedLanguage: "unknown",
        languageProbability: 0,
      };
    }

    const originalText = sttResult.transcript;
    const detectedLanguage = sttResult.detectedLanguage || "unknown";
    const englishText =
      (await this.normalizeToEnglish({
        text: originalText,
        detectedLanguage,
      })) || originalText;

    const translatedText =
      (await this.translateText({
        text: originalText,
        sourceLanguage: detectedLanguage,
        targetLanguage: resolvedTarget,
      })) || originalText;

    const subtitle = {
      speaker: normalizedSpeaker,
      detectedLanguage,
      languageProbability: sttResult.languageProbability,
      targetLanguage: resolvedTarget,
      originalText,
      englishText,
      translatedText,
      timestampMs,
    };

    const dialogueTurn = {
      role: normalizedSpeaker,
      sourcePortal: normalizedPortal,
      detectedLanguage,
      originalText,
      englishText,
      translatedText,
      timestampMs,
    };

    return {
      subtitle,
      dialogueTurn,
      detectedLanguage,
    };
  }

  async transcribeAudioBuffer({
    buffer,
    mimeType,
    filename,
    speaker = "Doctor",
    portalRole = "doctor",
    existingSubtitles = [],
    existingDialogues = [],
    targetLanguage = "en-IN",
  }) {
    const chunkOut = await this.transcribeAudioChunk({
      buffer,
      mimeType,
      filename,
      speaker,
      portalRole,
      targetLanguage,
      timestampMs: Date.now(),
    });

    const subtitles = [...(existingSubtitles || []), chunkOut.subtitle];
    const dialogues = [...(existingDialogues || []), chunkOut.dialogueTurn];
    const dialogueSummary = this.formatDialogues(dialogues);
    const transcript = this.subtitlePlugin.formatTranscriptFromSubtitles(subtitles);
    const detectedLanguages = Array.from(
      new Set(
        subtitles
          .map((s) => s.detectedLanguage)
          .filter((lang) => lang && lang !== "unknown" && lang !== "auto")
      )
    );

    return {
      subtitles,
      dialogues,
      dialogueSummary,
      transcript,
      englishNormalizedTranscript: dialogueSummary || transcript,
      detectedLanguages,
    };
  }

  buildGroundedFallbackSoap({
    transcript = "",
    dialogueSummary = "",
    patient = {},
    visitType = "Consultation",
    reason = "Fallback clinical template used",
    generationTimeMs = 0,
  }) {
    const sourceText = (dialogueSummary || transcript || "").trim();
    const verifyFlags = this.detectUncertaintyFlags({ text: sourceText, patient });

    const historyText = (patient?.history || []).join(", ") || "None recorded in chart";
    const medsText = (patient?.medications || []).join(", ") || "None recorded in chart";
    const allergiesText = (patient?.allergies || []).join(", ") || "None recorded in chart";

    const subjective = sourceText
      ? `Consented visit (${visitType}) statements: ${sourceText}. Chart history: ${historyText}. [VERIFY: Confirm symptom onset, duration, and severity directly with patient]`
      : `No speech transcript recorded. Chart history: ${historyText}. [VERIFY: No visit speech captured; clinician review required]`;

    const objective = `No direct objective vitals or physical exam values recorded in audio. Known medications: ${medsText}; known allergies: ${allergiesText}. [VERIFY: Enter objective exam/vitals manually]`;

    const assessment = `${visitType} review grounded strictly in available visit statements and patient record (${historyText}). [VERIFY: Confirm clinical assessment prior to sign-off]`;

    const plan = `Clinician to review and edit SOAP sections before approval. Confirm allergies (${allergiesText}), medications (${medsText}), and follow-up plan with patient. [VERIFY: Finalize care plan and follow-up timing]`;

    const soapDraft = {
      subjective,
      objective,
      assessment,
      plan,
      verifyFlags,
    };

    const qualityScore = this.scoreSoapQuality({
      soapDraft,
      transcript: sourceText,
      patient,
      fallbackUsed: true,
    });

    return {
      soapDraft,
      patientSummary: `Visit (${visitType}) note prepared for doctor review. [VERIFY: Awaiting doctor sign-off]`,
      nextAppointment: "To be confirmed with your doctor",
      fallbackUsed: true,
      fallbackReason: reason,
      estimatedCostUsd: this.estimateCostUsd({
        textChars: sourceText.length,
        fallbackUsed: true,
      }),
      qualityScore,
      generationTimeMs,
      withinLatencySla: generationTimeMs <= LATENCY_SLA_MS,
    };
  }

  async generateGroundedSoapNote({
    transcript = "",
    englishNormalizedTranscript = "",
    dialogueSummary = "",
    patient = {},
    visitType = "Primary Care Follow-up",
  }) {
    const startedAt = Date.now();
    const groundedSource = (
      dialogueSummary ||
      englishNormalizedTranscript ||
      transcript ||
      ""
    ).trim();

    if (!groundedSource) {
      return this.buildGroundedFallbackSoap({
        transcript,
        dialogueSummary,
        patient,
        visitType,
        reason: "Empty transcript input; safe grounded fallback used",
        generationTimeMs: Date.now() - startedAt,
      });
    }

    const verifyFlags = this.detectUncertaintyFlags({ text: groundedSource, patient });
    const historyList = (patient?.history || []).join(", ") || "None documented";
    const medsList = (patient?.medications || []).join(", ") || "None documented";
    const allergiesList = (patient?.allergies || []).join(", ") || "None documented";

    const apiKey = String(process.env.SARVAM_API_KEY || "").trim();
    if (!apiKey) {
      return this.buildGroundedFallbackSoap({
        transcript,
        dialogueSummary,
        patient,
        visitType,
        reason: "SARVAM_API_KEY not set; grounded fallback SOAP template used",
        generationTimeMs: Date.now() - startedAt,
      });
    }

    try {
      const prompt = [
        "You are a clinical documentation assistant.",
        "STRICT GROUNDING RULES:",
        "1. Use ONLY facts explicitly present in the visit dialogue/transcript or patient chart below.",
        "2. Do NOT invent diagnoses, vitals, lab values, medications, or symptoms not stated.",
        "3. Mark any uncertain, ambiguous, or missing clinical detail with [VERIFY: ...].",
        "4. Return valid JSON only with keys: subjective, objective, assessment, plan, patientSummary, nextAppointment.",
        `Visit Type: ${visitType}`,
        `Patient Record -> History: ${historyList} | Medications: ${medsList} | Allergies: ${allergiesList}`,
        `Visit Dialogue:\n${groundedSource}`,
      ].join("\n");

      const chatUrl = String(
        process.env.SARVAM_CHAT_URL || "https://api.sarvam.ai/v1/chat/completions"
      ).trim();
      const chatModel = String(process.env.SARVAM_CHAT_MODEL || "sarvam-m").trim();

      const res = await fetch(chatUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "api-subscription-key": apiKey,
        },
        body: JSON.stringify({
          model: chatModel,
          temperature: 0.2,
          messages: [
            { role: "system", content: "Return strictly valid JSON with no extra prose." },
            { role: "user", content: prompt },
          ],
        }),
      });

      if (!res.ok) {
        const errText = await res.text().catch(() => "");
        throw new Error(`LLM request failed (${res.status}): ${errText}`);
      }

      const data = await res.json();
      const rawContent =
        data?.choices?.[0]?.message?.content ??
        data?.output_text ??
        data?.response ??
        "";
      const parsed = extractJsonObject(rawContent);
      if (!parsed || typeof parsed !== "object") {
        throw new Error("Model response did not contain valid JSON");
      }

      const soapDraft = {
        subjective: String(parsed.subjective || "").trim(),
        objective: String(parsed.objective || "").trim(),
        assessment: String(parsed.assessment || "").trim(),
        plan: String(parsed.plan || "").trim(),
        verifyFlags,
      };

      const generationTimeMs = Date.now() - startedAt;
      const qualityScore = this.scoreSoapQuality({
        soapDraft,
        transcript: groundedSource,
        patient,
        fallbackUsed: false,
      });

      return {
        soapDraft,
        patientSummary: String(parsed.patientSummary || "").trim(),
        nextAppointment: String(parsed.nextAppointment || "To be confirmed with your doctor").trim(),
        fallbackUsed: false,
        fallbackReason: "",
        estimatedCostUsd: this.estimateCostUsd({
          textChars: groundedSource.length + JSON.stringify(soapDraft).length,
          fallbackUsed: false,
        }),
        qualityScore,
        generationTimeMs,
        withinLatencySla: generationTimeMs <= LATENCY_SLA_MS,
      };
    } catch (err) {
      return this.buildGroundedFallbackSoap({
        transcript,
        dialogueSummary,
        patient,
        visitType,
        reason: err?.message || "LLM SOAP generation failed; grounded fallback used",
        generationTimeMs: Date.now() - startedAt,
      });
    }
  }
}

export class CallSession {
  constructor(aiService, options = {}) {
    this.aiService = aiService;
    this.sessionId = options.sessionId;
    this.callId = options.callId || "";
    this.patient = options.patient || {};
    this.visitType = options.visitType || "Primary Care Follow-up";
    this.targetLanguage = options.targetLanguage || "en-IN";
    this.metadata = options.metadata || {};
    this.status = "ACTIVE";
    this.subtitles = [];
    this.dialogues = [];
    this.detectedLanguages = [];
    this.transcript = "";
    this.dialogueSummary = "";
    this.soapDraft = null;
    this.totalAudioSeconds = 0;
  }

  purge() {
    this.subtitles = [];
    this.dialogues = [];
    this.detectedLanguages = [];
    this.transcript = "";
    this.dialogueSummary = "";
    this.soapDraft = null;
    this.totalAudioSeconds = 0;
  }

  end(reason = "ended") {
    this.status = "ENDED";
    this.endReason = reason;
  }

  async addAudioChunk({
    buffer,
    mimeType,
    filename,
    speaker = "Doctor",
    portalRole = "doctor",
    targetLanguage,
    timestampMs = Date.now(),
    audioSeconds = 3.5,
  }) {
    const startedAt = Date.now();
    const resolvedTarget = targetLanguage || this.targetLanguage || "en-IN";
    this.targetLanguage = resolvedTarget;
    this.totalAudioSeconds += Math.max(0, Number(audioSeconds) || 0);

    const chunkOut = await this.aiService.transcribeAudioChunk({
      buffer,
      mimeType,
      filename,
      speaker,
      portalRole,
      targetLanguage: resolvedTarget,
      timestampMs,
    });

    this.subtitles.push(chunkOut.subtitle);
    this.dialogues.push(chunkOut.dialogueTurn);
    this.dialogueSummary = this.aiService.formatDialogues(this.dialogues);
    this.transcript = this.aiService.subtitlePlugin.formatTranscriptFromSubtitles(
      this.subtitles
    );
    this.detectedLanguages = Array.from(
      new Set(
        this.subtitles
          .map((s) => s.detectedLanguage)
          .filter((lang) => lang && lang !== "unknown" && lang !== "auto")
      )
    );

    const soapResult = await this.aiService.generateGroundedSoapNote({
      transcript: this.transcript,
      englishNormalizedTranscript: this.dialogueSummary || this.transcript,
      dialogueSummary: this.dialogueSummary,
      patient: this.patient,
      visitType: this.visitType,
    });

    this.soapDraft = soapResult.soapDraft;
    const generationTimeMs = soapResult.generationTimeMs || Date.now() - startedAt;

    return {
      detectedLanguage: chunkOut.detectedLanguage,
      transcript: this.transcript,
      dialogueSummary: this.dialogueSummary,
      soapDraft: soapResult.soapDraft,
      patientSummary: soapResult.patientSummary,
      nextAppointment: soapResult.nextAppointment,
      qualityScore: soapResult.qualityScore,
      generationTimeMs,
      withinLatencySla: generationTimeMs <= LATENCY_SLA_MS,
      aiFallbackUsed: soapResult.fallbackUsed,
      fallbackReason: soapResult.fallbackReason,
    };
  }
}

export class CallSessionManager extends EventEmitter {
  constructor(aiService = new AiService()) {
    super();
    this.aiService = aiService;
    this.sessionsById = new Map();
  }

  getOrCreateSession(options = {}) {
    const id = options.sessionId || options.callId || `sess_${Date.now()}`;
    let session = this.sessionsById.get(id);
    if (!session) {
      session = new CallSession(this.aiService, { ...options, sessionId: id });
      this.sessionsById.set(id, session);
      this.emit("sessionCreated", session);
    } else if (options.callId) {
      session.callId = options.callId;
    }
    return session;
  }

  getSessionByCallId(callId) {
    if (!callId) return null;
    for (const session of this.sessionsById.values()) {
      if (session.callId === callId) return session;
    }
    return null;
  }

  endSession(sessionId, reason = "ended") {
    const session = this.sessionsById.get(sessionId);
    if (!session) return null;
    session.end(reason);
    this.emit("sessionEnded", { sessionId, callId: session.callId, reason });
    return session;
  }

  purgeSessionData(callId, reason = "purged") {
    for (const [id, session] of this.sessionsById.entries()) {
      if (session.callId === callId || id === callId) {
        session.purge();
        this.sessionsById.delete(id);
      }
    }
    this.emit("sessionPurged", { callId, reason });
  }
}

export const aiService = new AiService();
export const callSessionManager = new CallSessionManager(aiService);
export default aiService;