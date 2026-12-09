import { TranslationPlugin } from "./contracts.js";

const SARVAM_TRANSLATE_URL =
  process.env.SARVAM_TRANSLATE_URL || "https://api.sarvam.ai/translate";
const SARVAM_TRANSLATE_MODEL = process.env.SARVAM_TRANSLATE_MODEL || "mayura:v1";

export class MayuraTranslationPlugin extends TranslationPlugin {
  constructor({ apiKey = process.env.SARVAM_API_KEY, model = SARVAM_TRANSLATE_MODEL } = {}) {
    super();
    this.apiKey = apiKey;
    this.model = model;
  }

  async translateText({
    text,
    sourceLanguageCode = "auto",
    targetLanguageCode = "en-IN",
    mode = "formal",
  }) {
    const cleanText = (text || "").trim();
    if (!cleanText) {
      return {
        translatedText: "",
        sourceLanguageCode,
        targetLanguageCode,
      };
    }

    const normalizedSource =
      !sourceLanguageCode || sourceLanguageCode === "unknown"
        ? "auto"
        : sourceLanguageCode;

    if (
      normalizedSource.toLowerCase() === targetLanguageCode.toLowerCase() ||
      (normalizedSource.toLowerCase().startsWith("en") &&
        targetLanguageCode.toLowerCase().startsWith("en"))
    ) {
      return {
        translatedText: cleanText,
        sourceLanguageCode: normalizedSource,
        targetLanguageCode,
      };
    }

    if (!this.apiKey) {
      return {
        translatedText: cleanText,
        sourceLanguageCode: normalizedSource,
        targetLanguageCode,
      };
    }

    const res = await fetch(SARVAM_TRANSLATE_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "api-subscription-key": this.apiKey,
      },
      body: JSON.stringify({
        input: cleanText,
        source_language_code: normalizedSource,
        target_language_code: targetLanguageCode,
        model: this.model,
        mode,
        enable_preprocessing: true,
      }),
    });

    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      throw new Error(`Sarvam Mayura (${res.status}): ${detail || res.statusText}`);
    }

    const data = await res.json();
    return {
      translatedText: (data.translated_text || cleanText).trim(),
      sourceLanguageCode: data.source_language_code || normalizedSource,
      targetLanguageCode,
    };
  }
}