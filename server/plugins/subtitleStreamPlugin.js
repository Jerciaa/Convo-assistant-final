import { SubtitleStreamPlugin } from "./contracts.js";

export class DefaultSubtitleStreamPlugin extends SubtitleStreamPlugin {
  buildSubtitleEntry({
    speaker = "Patient",
    detectedLanguage = "unknown",
    languageProbability = null,
    targetLanguage = "en-IN",
    originalText = "",
    englishText = "",
    translatedText = "",
    timestampMs = 0,
  }) {
    const cleanOriginal = (originalText || "").trim();
    const cleanEnglish = (englishText || cleanOriginal).trim();
    const cleanTranslated = (translatedText || cleanEnglish).trim();

    return {
      speaker: speaker === "Doctor" ? "Doctor" : "Patient",
      detectedLanguage: detectedLanguage || "unknown",
      languageProbability:
        typeof languageProbability === "number" ? languageProbability : null,
      targetLanguage: targetLanguage || "en-IN",
      originalText: cleanOriginal,
      englishText: cleanEnglish,
      translatedText: cleanTranslated,
      timestampMs: Number.isFinite(timestampMs) ? timestampMs : 0,
      createdAt: new Date(),
    };
  }

  formatTranscriptFromSubtitles(subtitles = []) {
    return subtitles
      .filter((item) => item && (item.originalText || item.englishText))
      .map((item) => {
        const langTag =
          item.detectedLanguage && item.detectedLanguage !== "unknown"
            ? ` [${item.detectedLanguage}]`
            : "";
        const orig = (item.originalText || "").trim();
        const eng = (item.englishText || "").trim();
        if (eng && eng.toLowerCase() !== orig.toLowerCase()) {
          return `${item.speaker}${langTag}: ${orig} (EN: ${eng})`;
        }
        return `${item.speaker}${langTag}: ${orig || eng}`;
      })
      .join("\n");
  }
}