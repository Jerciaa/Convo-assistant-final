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

const LATENCY_SLA_MS = 90000;

class SubtitleStreamPlugin {
  formatTranscriptFromSubtitles(subtitles = []) {
    return (subtitles || [])
      .map((s) => {
        const speaker = s.speaker === "Patient" ? "Patient" : "Doctor";
        const text = s.englishText || s.originalText || "";
        return text ? `${speaker}: ${text}` : "";
      })
      .filter(Boolean)
      .join("\n");
  }
}

class AiService {
  constructor() {
    this.subtitlePlugin = new SubtitleStreamPlugin();
  }

  getSupportedLanguages() {
    return SUPPORTED_LANGUAGES;
  }

  formatDialogues(dialogues = []) {
    return (dialogues || [])
      .filter((d) => d && (d.englishText || d.originalText))
      .map((d) => {
        const role = d.role === "Patient" || d.sourcePortal === "patient" ? "Patient" : "Doctor";
        const line = (d.englishText || d.originalText || "").trim();
        return `${role}: ${line}`;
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

    // 1. Section completeness (30 pts)
    if (s.length > 10) score += 8;
    if (o.length > 10) score += 7;
    if (a.length > 10) score += 8;
    if (p.length > 10) score += 7;

    // 2. Grounding to transcript & patient record (40 pts)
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

    // 3. Explicit uncertainty & verification flags for R6 (20 pts)
    const hasUncertaintyMarker =
      flags.length > 0 ||
      /\[verify:/i.test(combinedNote) ||
      /uncertain|unclear|not stated|confirm/i.test(combinedNote);
    if (hasUncertaintyMarker) score += 20;

    // 4. Fallback penalty cap (10 pts)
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
    if (/\b(maybe|perhaps|not sure|unsure|i think|around|about|sometimes|kind of|sort of)\b/i.test(lower)) {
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

  async callSarvamStt({ buffer, mimeType, filename }) {
    const apiKey = process.env.SARVAM_API_KEY;
    if (!apiKey) {
      throw new Error("SARVAM_API_KEY is not configured");
    }

    const formData = new FormData();
    const blob = new Blob([buffer], { type: mimeType || "audio/webm" });
    formData.append("file", blob, filename || "audio.webm");
    formData.append("model", "saaras:v4");
    formData.append("language_code", "unknown");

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
    return {
      transcript: String(data.transcript || "").trim(),
      detectedLanguage: String(data.language_code || "unknown").trim() || "unknown",
      languageProbability: Number(data.language_probability || 0),
    };
  }

  async translateText({ text, targetLanguage = "en-IN" }) {
    const clean = (text || "").trim();
    if (!clean) return "";
    if (targetLanguage === "en-IN" || !process.env.SARVAM_API_KEY) {
      return clean;
    }

    try {
      const res = await fetch("https://api.sarvam.ai/translate", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "api-subscription-key": process.env.SARVAM_API_KEY,
        },
        body: JSON.stringify({
          input: clean,
          source_language_code: "auto",
          target_language_code: targetLanguage,
          model: "mayura:v1",
          mode: "codemix",
        }),
      });
      if (!res.ok) return clean;
      const json = await res.json();
      return String(json.translated_text || clean).trim() || clean;
    } catch {
      return clean;
    }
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
    const normalizedSpeaker = speaker === "Patient" || portalRole === "patient" ? "Patient" : "Doctor";
    const normalizedPortal = normalizedSpeaker === "Patient" ? "patient" : "doctor";

    let sttResult;
    try {
      sttResult = await this.callSarvamStt({ buffer, mimeType, filename });
    } catch {
      // R11 resilience fallback when STT service is unavailable or unconfigured
      sttResult = {
        transcript: `[Audio chunk captured via fallback path; verify speech manually]`,
        detectedLanguage: "unknown",
        languageProbability: 0,
      };
    }

    const originalText = sttResult.transcript;
    const englishText = originalText;
    const translatedText = await this.translateText({
      text: originalText,
      targetLanguage,
    });

    const subtitle = {
      speaker: normalizedSpeaker,
      detectedLanguage: sttResult.detectedLanguage,
      languageProbability: sttResult.languageProbability,
      targetLanguage,
      originalText,
      englishText,
      translatedText,
      timestampMs,
    };

    const dialogueTurn = {
      role: normalizedSpeaker,
      sourcePortal: normalizedPortal,
      detectedLanguage: sttResult.detectedLanguage,
      originalText,
      englishText,
      translatedText,
      timestampMs,
    };

    return {
      subtitle,
      dialogueTurn,
      detectedLanguage: sttResult.detectedLanguage,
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

    const apiKey = process.env.SARVAM_API_KEY;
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

export const aiService = new AiService();