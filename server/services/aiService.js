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

      const res = await fetch("https://api.sarvam.ai/v1/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "api-subscription-key": apiKey,
        },
        body: JSON.stringify({
          model: "sarvam-m",
          temperature: 0.1,
          messages: [{ role: "user", content: prompt }],
        }),
      });

      if (!res.ok) {
        throw new Error(`Note model returned ${res.status}`);
      }

      const data = await res.json();
      const rawContent = data?.choices?.[0]?.message?.content || "";
      const jsonMatch = rawContent.match(/\{[\s\S]*\}/);
      if (!jsonMatch) {
        throw new Error("Model response did not contain valid JSON");
      }

      const parsed = JSON.parse(jsonMatch[0]);
      const flagSuffix =
        verifyFlags.length > 0 ? `\nUncertainty Flags: ${verifyFlags.join(" | ")}` : "";

      const soapDraft = {
        subjective: String(parsed.subjective || groundedSource).trim(),
        objective: String(
          parsed.objective ||
            `Chart meds: ${medsList}; allergies: ${allergiesList}. [VERIFY: Confirm objective findings]`
        ).trim(),
        assessment: `${String(parsed.assessment || `${visitType} grounded summary.`).trim()}${flagSuffix}`,
        plan: String(parsed.plan || "Review with clinician and confirm follow-up.").trim(),
        verifyFlags,
      };

      const elapsed = Date.now() - startedAt;
      const qualityScore = this.scoreSoapQuality({
        soapDraft,
        transcript: groundedSource,
        patient,
        fallbackUsed: false,
      });

      return {
        soapDraft,
        patientSummary: String(
          parsed.patientSummary || "Your visit summary is awaiting clinician approval."
        ).trim(),
        nextAppointment: String(parsed.nextAppointment || "").trim(),
        fallbackUsed: false,
        fallbackReason: "",
        estimatedCostUsd: this.estimateCostUsd({
          textChars: groundedSource.length + JSON.stringify(soapDraft).length,
          fallbackUsed: false,
        }),
        qualityScore,
        withinLatencySla: elapsed <= LATENCY_SLA_MS,
      };
    } catch (err) {
      return this.buildGroundedFallbackSoap({
        transcript,
        dialogueSummary,
        patient,
        visitType,
        reason: err.message || "AI note generation failed; fallback used",
        generationTimeMs: Date.now() - startedAt,
      });
    }
  }
}

export class CallSession extends EventEmitter {
  constructor(
    {
      sessionId,
      callId,
      patient = {},
      visitType = "Primary Care Follow-up",
      targetLanguage = "en-IN",
      metadata = {},
    },
    aiService
  ) {
    super();
    this.sessionId = sessionId;
    this.callId = callId || sessionId;
    this.patient = patient || {};
    this.visitType = visitType;
    this.targetLanguage = targetLanguage;
    this.metadata = metadata || {};
    this.aiService = aiService;

    this.status = "created";
    this.createdAt = Date.now();
    this.updatedAt = this.createdAt;
    this.endedAt = null;
    this.endReason = null;

    this.subtitles = [];
    this.dialogues = [];
    this.detectedLanguages = [];
    this.totalAudioSeconds = 0;
    this.totalCostUsd = 0;
    this.latestSoapNote = null;

    this._queue = Promise.resolve();
  }

  start() {
    if (this.status === "ended") return this;
    this.status = "active";
    this.updatedAt = Date.now();
    this.emit("started", this.getSnapshot());
    return this;
  }

  purgeSensitiveData(reason = "consent_revoked") {
    this.subtitles = [];
    this.dialogues = [];
    this.detectedLanguages = [];
    this.latestSoapNote = null;
    this.totalAudioSeconds = 0;
    this.totalCostUsd = 0;
    this.updatedAt = Date.now();
    this.emit("dataPurged", {
      sessionId: this.sessionId,
      callId: this.callId,
      reason,
      purgedAt: this.updatedAt,
    });
    return this.getSnapshot();
  }

  getTranscript() {
    return this.aiService.subtitlePlugin.formatTranscriptFromSubtitles(this.subtitles);
  }

  getDialogueSummary() {
    return this.aiService.formatDialogues(this.dialogues);
  }

  getEnglishNormalizedTranscript() {
    const summary = this.getDialogueSummary();
    return summary || this.getTranscript();
  }

  _enqueue(taskFn) {
    const next = this._queue.then(taskFn, taskFn);
    this._queue = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }

  async addAudioChunk({
    buffer,
    mimeType,
    filename,
    speaker = "Doctor",
    portalRole = "doctor",
    targetLanguage,
    timestampMs = Date.now(),
    audioSeconds = 0,
  }) {
    if (this.status === "ended") {
      throw new Error(`CallSession ${this.sessionId} has already ended`);
    }
    if (this.status === "created") {
      this.start();
    }

    return this._enqueue(async () => {
      const effectiveLang = targetLanguage || this.targetLanguage || "en-IN";
      const result = await this.aiService.transcribeAudioChunk({
        buffer,
        mimeType,
        filename,
        speaker,
        portalRole,
        targetLanguage: effectiveLang,
        timestampMs,
      });

      this.subtitles.push(result.subtitle);
      this.dialogues.push(result.dialogueTurn);

      if (
        result.detectedLanguage &&
        result.detectedLanguage !== "unknown" &&
        result.detectedLanguage !== "auto" &&
        !this.detectedLanguages.includes(result.detectedLanguage)
      ) {
        this.detectedLanguages.push(result.detectedLanguage);
      }

      const sec = Math.max(0, Number(audioSeconds) || 0);
      this.totalAudioSeconds += sec;
      const textChars = (
        result.subtitle.originalText + (result.subtitle.translatedText || "")
      ).length;
      this.totalCostUsd = Number(
        (
          this.totalCostUsd +
          this.aiService.estimateCostUsd({
            audioSeconds: sec,
            textChars,
            fallbackUsed: false,
          })
        ).toFixed(6)
      );

      this.updatedAt = Date.now();

      const payload = {
        sessionId: this.sessionId,
        callId: this.callId,
        subtitle: result.subtitle,
        dialogueTurn: result.dialogueTurn,
        detectedLanguage: result.detectedLanguage,
        transcript: this.getTranscript(),
        dialogueSummary: this.getDialogueSummary(),
        detectedLanguages: [...this.detectedLanguages],
      };

      this.emit("subtitle", payload);
      return payload;
    });
  }

  async addAudioBuffer({
    buffer,
    mimeType,
    filename,
    speaker = "Doctor",
    portalRole = "doctor",
    targetLanguage,
    audioSeconds = 0,
  }) {
    if (this.status === "ended") {
      throw new Error(`CallSession ${this.sessionId} has already ended`);
    }
    if (this.status === "created") {
      this.start();
    }

    return this._enqueue(async () => {
      const effectiveLang = targetLanguage || this.targetLanguage || "en-IN";
      const out = await this.aiService.transcribeAudioBuffer({
        buffer,
        mimeType,
        filename,
        speaker,
        portalRole,
        existingSubtitles: this.subtitles,
        existingDialogues: this.dialogues,
        targetLanguage: effectiveLang,
      });

      this.subtitles = out.subtitles;
      this.dialogues = out.dialogues;
      this.detectedLanguages = out.detectedLanguages;

      const sec = Math.max(0, Number(audioSeconds) || 0);
      this.totalAudioSeconds += sec;
      const lastSub = this.subtitles[this.subtitles.length - 1];
      const textChars = lastSub
        ? (lastSub.originalText + (lastSub.translatedText || "")).length
        : 0;
      this.totalCostUsd = Number(
        (
          this.totalCostUsd +
          this.aiService.estimateCostUsd({
            audioSeconds: sec,
            textChars,
            fallbackUsed: false,
          })
        ).toFixed(6)
      );

      this.updatedAt = Date.now();
      this.emit("transcriptUpdated", {
        sessionId: this.sessionId,
        callId: this.callId,
        ...out,
      });

      return out;
    });
  }

  async generateSoapNote({ patient, visitType } = {}) {
    const note = await this.aiService.generateGroundedSoapNote({
      transcript: this.getTranscript(),
      englishNormalizedTranscript: this.getEnglishNormalizedTranscript(),
      dialogueSummary: this.getDialogueSummary(),
      patient: patient || this.patient,
      visitType: visitType || this.visitType,
    });

    this.latestSoapNote = note;
    this.totalCostUsd = Number(
      (this.totalCostUsd + (note.estimatedCostUsd || 0)).toFixed(6)
    );
    this.updatedAt = Date.now();
    this.emit("soapGenerated", {
      sessionId: this.sessionId,
      callId: this.callId,
      note,
    });

    return note;
  }

  getSnapshot() {
    return {
      sessionId: this.sessionId,
      callId: this.callId,
      status: this.status,
      visitType: this.visitType,
      targetLanguage: this.targetLanguage,
      metadata: this.metadata,
      patient: this.patient,
      createdAt: this.createdAt,
      updatedAt: this.updatedAt,
      endedAt: this.endedAt,
      endReason: this.endReason,
      subtitles: [...this.subtitles],
      dialogues: [...this.dialogues],
      transcript: this.getTranscript(),
      dialogueSummary: this.getDialogueSummary(),
      englishNormalizedTranscript: this.getEnglishNormalizedTranscript(),
      detectedLanguages: [...this.detectedLanguages],
      totalAudioSeconds: this.totalAudioSeconds,
      totalCostUsd: this.totalCostUsd,
      latestSoapNote: this.latestSoapNote,
    };
  }

  end(reason = "completed") {
    if (this.status === "ended") {
      return this.getSnapshot();
    }
    this.status = "ended";
    this.endReason = reason;
    this.endedAt = Date.now();
    this.updatedAt = this.endedAt;

    const snapshot = this.getSnapshot();
    this.emit("ended", snapshot);
    this.removeAllListeners();
    return snapshot;
  }
}

export class CallSessionManager extends EventEmitter {
  constructor(aiService) {
    super();
    this.aiService = aiService;
    this.sessionsById = new Map();
    this.sessionIdByCallId = new Map();
  }

  createSession(config = {}, { autoStart = true } = {}) {
    const sessionId =
      config.sessionId ||
      `sess_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const callId = config.callId || sessionId;

    if (this.sessionsById.has(sessionId)) {
      throw new Error(`CallSession already exists: ${sessionId}`);
    }

    const existingCallSessionId = this.sessionIdByCallId.get(callId);
    if (existingCallSessionId) {
      this.endSession(existingCallSessionId, "replaced_by_new_call");
    }

    const session = new CallSession(
      { ...config, sessionId, callId },
      this.aiService
    );

    this.sessionsById.set(sessionId, session);
    this.sessionIdByCallId.set(callId, sessionId);

    session.on("ended", (snapshot) => {
      this._cleanup(sessionId, callId);
      this.emit("sessionEnded", snapshot);
    });

    session.on("subtitle", (payload) => {
      this.emit("subtitle", payload);
    });

    session.on("soapGenerated", (payload) => {
      this.emit("soapGenerated", payload);
    });

    if (autoStart) {
      session.start();
    }

    this.emit("sessionCreated", session.getSnapshot());
    return session;
  }

  getSession(sessionId) {
    if (!sessionId) return undefined;
    return this.sessionsById.get(sessionId);
  }

  getSessionByCallId(callId) {
    if (!callId) return undefined;
    const sessionId = this.sessionIdByCallId.get(callId);
    return sessionId ? this.sessionsById.get(sessionId) : undefined;
  }

  purgeSessionData(sessionOrCallId, reason = "consent_revoked") {
    const session =
      (sessionOrCallId && typeof sessionOrCallId === "object" && sessionOrCallId.purgeSensitiveData
        ? sessionOrCallId
        : null) ||
      this.getSession(sessionOrCallId) ||
      this.getSessionByCallId(sessionOrCallId);

    if (!session) return null;
    return session.purgeSensitiveData(reason);
  }

  getOrCreateSession(config = {}) {
    const existing =
      (config.sessionId && this.getSession(config.sessionId)) ||
      (config.callId && this.getSessionByCallId(config.callId));
    if (existing && existing.status !== "ended") {
      return existing;
    }
    return this.createSession(config);
  }

  listActiveSessions() {
    return Array.from(this.sessionsById.values()).filter(
      (s) => s.status !== "ended"
    );
  }

  endSession(sessionId, reason = "closed_by_manager") {
    const session = this.sessionsById.get(sessionId);
    if (!session) return null;
    const snapshot = session.end(reason);
    this._cleanup(session.sessionId, session.callId);
    return snapshot;
  }

  endAllSessions(reason = "shutdown") {
    const snapshots = [];
    for (const session of Array.from(this.sessionsById.values())) {
      snapshots.push(session.end(reason));
      this._cleanup(session.sessionId, session.callId);
    }
    return snapshots;
  }

  _cleanup(sessionId, callId) {
    this.sessionsById.delete(sessionId);
    if (this.sessionIdByCallId.get(callId) === sessionId) {
      this.sessionIdByCallId.delete(callId);
    }
  }
}

export const aiService = new AiService();
export const callSessionManager = new CallSessionManager(aiService);