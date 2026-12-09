import mongoose from "mongoose";

const subtitleItemSchema = new mongoose.Schema(
  {
    speaker: { type: String, enum: ["Doctor", "Patient"], required: true },
    detectedLanguage: { type: String, default: "unknown" },
    languageProbability: { type: Number, default: 0 },
    targetLanguage: { type: String, default: "en-IN" },
    originalText: { type: String, default: "" },
    englishText: { type: String, default: "" },
    translatedText: { type: String, default: "" },
    timestampMs: { type: Number, default: 0 },
  },
  { _id: false }
);

const dialogueTurnSchema = new mongoose.Schema(
  {
    role: { type: String, enum: ["Doctor", "Patient"], required: true },
    sourcePortal: { type: String, enum: ["doctor", "patient"], required: true },
    detectedLanguage: { type: String, default: "unknown" },
    originalText: { type: String, default: "" },
    englishText: { type: String, default: "" },
    translatedText: { type: String, default: "" },
    timestampMs: { type: Number, default: 0 },
  },
  { _id: false }
);

const soapNoteSchema = new mongoose.Schema(
  {
    subjective: { type: String, default: "" },
    objective: { type: String, default: "" },
    assessment: { type: String, default: "" },
    plan: { type: String, default: "" },
    verifyFlags: [{ type: String }],
  },
  { _id: false }
);

const visitSchema = new mongoose.Schema(
  {
    patientId: { type: mongoose.Schema.Types.ObjectId, ref: "Patient", required: true },
    doctorId: { type: mongoose.Schema.Types.ObjectId, ref: "Doctor", required: true },
    visitType: { type: String, required: true, trim: true },
    doctorConsent: {
      type: String,
      enum: ["PENDING", "GRANTED", "REVOKED"],
      default: "PENDING",
    },
    patientConsent: {
      type: String,
      enum: ["PENDING", "GRANTED", "REVOKED"],
      default: "PENDING",
    },
    consentStatus: {
      type: String,
      enum: ["PENDING", "GRANTED", "REVOKED", "WITHDRAWN"],
      default: "PENDING",
    },
    consentGrantedAt: { type: Date, default: null },
    status: {
      type: String,
      enum: [
        "CONSENT_REQUIRED",
        "READY_TO_RECORD",
        "CALL_RINGING",
        "IN_CALL",
        "CALL_ENDED",
        "DRAFT_READY",
        "MANUAL_FALLBACK",
        "APPROVED",
        "REJECTED",
      ],
      default: "CONSENT_REQUIRED",
    },
    callActive: { type: Boolean, default: false },
    webrtcOffer: { type: mongoose.Schema.Types.Mixed, default: null },
    webrtcAnswer: { type: mongoose.Schema.Types.Mixed, default: null },
    doctorIceCandidates: [{ type: mongoose.Schema.Types.Mixed }],
    patientIceCandidates: [{ type: mongoose.Schema.Types.Mixed }],
    callStartedAt: { type: Date, default: null },
    callEndedAt: { type: Date, default: null },
    detectedLanguages: [{ type: String }],
    subtitles: [subtitleItemSchema],
    dialogues: [dialogueTurnSchema],
    dialogueSummary: { type: String, default: "" },
    transcript: { type: String, default: "" },
    englishTranscript: { type: String, default: "" },
    soapDraft: { type: soapNoteSchema, default: () => ({}) },
    soapFinal: { type: soapNoteSchema, default: () => ({}) },
    soapEdited: { type: Boolean, default: false },
    reviewedAt: { type: Date, default: null },
    patientSummary: { type: String, default: "" },
    nextAppointment: { type: String, default: "" },
    aiFallbackUsed: { type: Boolean, default: false },
    fallbackReason: { type: String, default: "" },
    generationTimeMs: { type: Number, default: 0 },
    estimatedCostUsd: { type: Number, default: 0 },
    qualityScore: { type: Number, default: 0 },
    withinLatencySla: { type: Boolean, default: true },
  },
  { timestamps: true }
);

export default mongoose.model("Visit", visitSchema);