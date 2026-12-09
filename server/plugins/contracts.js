export class TranscriptionPlugin {
  async transcribeChunk(_params) {
    throw new Error("transcribeChunk() not implemented");
  }
}

export class TranslationPlugin {
  async translateText(_params) {
    throw new Error("translateText() not implemented");
  }
}

export class SubtitleStreamPlugin {
  buildSubtitleEntry(_params) {
    throw new Error("buildSubtitleEntry() not implemented");
  }

  formatTranscriptFromSubtitles(_subtitles) {
    throw new Error("formatTranscriptFromSubtitles() not implemented");
  }
}

export class SoapGeneratorPlugin {
  async generateSoap(_params) {
    throw new Error("generateSoap() not implemented");
  }
}