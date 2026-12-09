import { TranscriptionPlugin } from "./contracts.js";

const SARVAM_STT_URL =
  process.env.SARVAM_STT_URL || "https://api.sarvam.ai/speech-to-text";
const SARVAM_STT_MODEL = process.env.SARVAM_STT_MODEL || "saaras:v4";

function resolveExtension(mimeType = "") {
  if (mimeType.includes("wav")) return "wav";
  if (mimeType.includes("mp3") || mimeType.includes("mpeg")) return "mp3";
  if (mimeType.includes("ogg")) return "ogg";
  if (mimeType.includes("mp4") || mimeType.includes("m4a")) return "m4a";
  return "webm";
}

export class SarvamSaarasPlugin extends TranscriptionPlugin {
  constructor({ apiKey = process.env.SARVAM_API_KEY, model = SARVAM_STT_MODEL } = {}) {
    super();
    this.apiKey = apiKey;
    this.model = model;
  }

  async invokeStt({ buffer, mimeType, filename, languageCode, mode, keyterms }) {
    const ext = resolveExtension(mimeType);
    const safeFilename = filename || `chunk.${ext}`;
    const resolvedMime = mimeType || `audio/${ext}`;

    const form = new FormData();
    const blob = new Blob([buffer], { type: resolvedMime });
    form.append("file", blob, safeFilename);
    form.append("model", this.model);
    form.append("language_code", languageCode || "unknown");
    if (mode) {
      form.append("mode", mode);
    }
    if (Array.isArray(keyterms) && keyterms.length > 0) {
      for (const term of keyterms.slice(0, 50)) {
        if (typeof term === "string" && term.trim()) {
          form.append("keyterms", term.trim());
        }
      }
    }

    const res = await fetch(SARVAM_STT_URL, {
      method: "POST",
      headers: {
        "api-subscription-key": this.apiKey,
      },
      body: form,
    });

    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      throw new Error(`Sarvam STT (${res.status}): ${detail || res.statusText}`);
    }

    return res.json();
  }

  async transcribeChunk({
    buffer,
    mimeType = "audio/webm",
    filename = "chunk.webm",
    languageCode = "unknown",
    mode = "codemix",
    keyterms = [],
    includeEnglishTranslation = true,
  }) {
    if (!this.apiKey) {
      throw new Error("SARVAM_API_KEY is not configured");
    }
    if (!buffer || buffer.length === 0) {
      return {
        transcript: "",
        englishTranscript: "",
        detectedLanguage: "unknown",
        languageProbability: null,
      };
    }

    const primary = await this.invokeStt({
      buffer,
      mimeType,
      filename,
      languageCode: languageCode || "unknown",
      mode,
      keyterms,
    });

    const transcript = (primary.transcript || "").trim();
    const detectedLanguage = primary.language_code || languageCode || "unknown";
    const languageProbability =
      typeof primary.language_probability === "number"
        ? primary.language_probability
        : null;

    let englishTranscript = transcript;
    if (
      includeEnglishTranslation &&
      transcript &&
      detectedLanguage &&
      !detectedLanguage.toLowerCase().startsWith("en")
    ) {
      try {
        const translated = await this.invokeStt({
          buffer,
          mimeType,
          filename,
          languageCode: detectedLanguage,
          mode: "translate",
          keyterms,
        });
        englishTranscript = (translated.transcript || transcript).trim();
      } catch {
        englishTranscript = transcript;
      }
    }

    return {
      transcript,
      englishTranscript,
      detectedLanguage,
      languageProbability,
      raw: primary,
    };
  }
}