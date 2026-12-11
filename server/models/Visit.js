import mongoose from "mongoose";

if (!mongoose.models.User) {
  mongoose.model(
    "User",
    new mongoose.Schema(
      {
        name: { type: String, default: "" },
        email: { type: String, default: "" },
        role: { type: String, default: "doctor" },
        specialty: { type: String, default: "" },
      },
      { strict: false, timestamps: true }
    )
  );
}

const SubtitleTurnSchema = new mongoose.Schema(
  {
    speaker: { type: String, default: "Doctor" },
    role: { type: String, default: "doctor" },
    originalText: { type: String, default: "" },
    englishText: { type: String, default: "" },
    translatedText: { type: String, default: "" },
    detectedLanguage: { type: String, default: "en-IN" },
    targetLanguage: { type: String, default: "en-IN" },
    timestampMs: { type: Number, default: 0 },
  },
  { _id: false }
);

const SoapSectionSchema = new mongoose.Schema(
  {
    subjective: { type: String, default: "" },
    objective: { type: String, default: "" },
    assessment: { type: String, default: "" },
    plan: { type: String, default: "" },
    verifyFlags: { type: [String], default: [] },
  },
  { _id: false }
);

const VisitSchema = new mongoose.Schema(
  {
    patientId: { type: mongoose.Schema.Types.ObjectId, ref: "Patient", required: true },
    patientName: { type: String, default: "" },
    doctorId: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    visitType: { type: String, default: "Primary Care Follow-up" },
    status: {
      type: String,
      enum: ["DRAFT", "APPROVED", "REJECTED"],
      default: "DRAFT",
    },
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
      enum: ["PENDING", "GRANTED", "REVOKED"],
      default: "PENDING",
    },
    callActive: { type: Boolean, default: false },
    callStatus: {
      type: String,
      enum: ["IDLE", "RINGING", "CONNECTED"],
      default: "IDLE",
    },
    webrtcOffer: { type: mongoose.Schema.Types.Mixed, default: null },
    webrtcAnswer: { type: mongoose.Schema.Types.Mixed, default: null },
    doctorIceCandidates: { type: [mongoose.Schema.Types.Mixed], default: [] },
    patientIceCandidates: { type: [mongoose.Schema.Types.Mixed], default: [] },
    signaling: {
      offer: { type: mongoose.Schema.Types.Mixed, default: null },
      answer: { type: mongoose.Schema.Types.Mixed, default: null },
    },
    transcript: { type: String, default: "" },
    dialogueSummary: { type: String, default: "" },
    subtitles: { type: [SubtitleTurnSchema], default: [] },
    dialogues: { type: [SubtitleTurnSchema], default: [] },
    detectedLanguages: { type: [String], default: [] },
    soapDraft: { type: SoapSectionSchema, default: () => ({}) },
    soapFinal: {
      subjective: { type: String, default: "" },
      objective: { type: String, default: "" },
      assessment: { type: String, default: "" },
      plan: { type: String, default: "" },
    },
    patientSummary: { type: String, default: "" },
    nextAppointment: { type: String, default: "" },
    qualityScore: { type: Number, default: 0 },
    generationTimeMs: { type: Number, default: 0 },
    withinLatencySla: { type: Boolean, default: true },
    aiFallbackUsed: { type: Boolean, default: false },
    fallbackReason: { type: String, default: "" },
  },
  { timestamps: true }
);

export default mongoose.models.Visit || mongoose.model("Visit", VisitSchema);