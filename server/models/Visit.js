import mongoose from "mongoose";

const subtitleSchema = new mongoose.Schema(
  {
    speaker: {
      type: String,
      enum: ["Doctor", "Patient"],
      default: "Doctor",
    },
    detectedLanguage: {
      type: String,
      default: "unknown",
    },
    languageProbability: {
      type: Number,
      default: 0,
    },
    targetLanguage: {
      type: String,
      default: "en-IN",
    },
    originalText: {
      type: String,
      default: "",
    },
    englishText: {
      type: String,
      default: "",
    },
    translatedText: {
      type: String,
      default: "",
    },
    timestampMs: {
      type: Number,
      default: 0,
    },
  },
  { _id: false }
);

const dialogueTurnSchema = new mongoose.Schema(
  {
    role: {
      type: String,
      enum: ["Doctor", "Patient"],
      default: "Doctor",
    },
    sourcePortal: {
      type: String,
      enum: ["doctor", "patient"],
      default: "doctor",
    },
    detectedLanguage: {
      type: String,
      default: "unknown",
    },
    originalText: {
      type: String,
      default: "",
    },
    englishText: {
      type: String,
      default: "",
    },
    translatedText: {
      type: String,
      default: "",
    },
    timestampMs: {
      type: Number,
      default: 0,
    },
  },
  { _id: false }
);

const iceCandidateSchema = new mongoose.Schema(
  {
    role: {
      type: String,
      enum: ["doctor", "patient"],
      default: "doctor",
    },
    candidate: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    createdAt: {
      type: Date,
      default: Date.now,
    },
  },
  { _id: false }
);

const soapSectionSchema = new mongoose.Schema(
  {
    subjective: { type: String, default: "" },
    objective: { type: String, default: "" },
    assessment: { type: String, default: "" },
    plan: { type: String, default: "" },
  },
  { _id: false }
);

const visitSchema = new mongoose.Schema(
  {
    callId: {
      type: String,
      default: "",
      index: true,
    },
    callActive: {
      type: Boolean,
      default: false,
    },
    patientId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Patient",
      default: null,
      index: true,
    },
    patientCode: {
      type: String,
      default: "",
      trim: true,
    },
    patientName: {
      type: String,
      default: "Patient",
      trim: true,
    },
    doctorId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Doctor",
      default: null,
      index: true,
    },
    doctorName: {
      type: String,
      default: "Doctor",
      trim: true,
    },
    visitType: {
      type: String,
      default: "Primary Care Follow-up",
      trim: true,
    },
    targetLanguage: {
      type: String,
      default: "en-IN",
      trim: true,
    },
    doctorConsent: {
      type: String,
      enum: ["GRANTED", "REVOKED", "PENDING"],
      default: "PENDING",
    },
    patientConsent: {
      type: String,
      enum: ["GRANTED", "REVOKED", "PENDING"],
      default: "PENDING",
    },
    consentStatus: {
      type: String,
      enum: ["GRANTED", "REVOKED", "PENDING"],
      default: "PENDING",
      index: true,
    },
    status: {
      type: String,
      enum: ["DRAFT", "IN_PROGRESS", "PENDING_REVIEW", "APPROVED", "REJECTED", "COMPLETED"],
      default: "DRAFT",
      index: true,
    },
    transcript: {
      type: String,
      default: "",
    },
    dialogueSummary: {
      type: String,
      default: "",
    },
    subtitles: {
      type: [subtitleSchema],
      default: [],
    },
    dialogues: {
      type: [dialogueTurnSchema],
      default: [],
    },
    detectedLanguages: {
      type: [String],
      default: [],
    },
    soapDraft: {
      subjective: { type: String, default: "" },
      objective: { type: String, default: "" },
      assessment: { type: String, default: "" },
      plan: { type: String, default: "" },
      verifyFlags: { type: [String], default: [] },
    },
    soapFinal: {
      type: soapSectionSchema,
      default: () => ({
        subjective: "",
        objective: "",
        assessment: "",
        plan: "",
      }),
    },
    patientSummary: {
      type: String,
      default: "",
    },
    nextAppointment: {
      type: String,
      default: "",
    },
    aiFallbackUsed: {
      type: Boolean,
      default: false,
      index: true,
    },
    fallbackReason: {
      type: String,
      default: "",
    },
    qualityScore: {
      type: Number,
      default: 0,
    },
    generationTimeMs: {
      type: Number,
      default: 0,
    },
    withinLatencySla: {
      type: Boolean,
      default: true,
    },
    signaling: {
      offer: { type: mongoose.Schema.Types.Mixed, default: null },
      answer: { type: mongoose.Schema.Types.Mixed, default: null },
      iceCandidates: { type: [iceCandidateSchema], default: [] },
    },
    approvedAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

export default mongoose.models.Visit || mongoose.model("Visit", visitSchema);