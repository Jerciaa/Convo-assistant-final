// server/models/AuditLog.js
import mongoose from "mongoose";

const auditLogSchema = new mongoose.Schema(
  {
    action: {
      type: String,
      enum: [
        "CONSENT_GRANTED",
        "CONSENT_REVOKED_PURGED",
        "CONSENT_WITHDRAWN_PURGED",
        "DIALOGUE_SUMMARY_GENERATED",
        "TRANSCRIPT_GENERATED",
        "SOAP_DRAFT_GENERATED",
        "SOAP_EDITED",
        "SOAP_APPROVED",
        "SOAP_REJECTED",
        "AI_FALLBACK_TRIGGERED",
        "ARCHIVE_EXPORTED",
      ],
      required: true,
    },
    visitId: { type: mongoose.Schema.Types.ObjectId, ref: "Visit", default: null },
    patientId: { type: mongoose.Schema.Types.ObjectId, ref: "Patient", default: null },
    patientName: { type: String, default: "" },
    actorRole: { type: String, enum: ["doctor", "patient", "admin", "system"], required: true },
    details: { type: String, default: "" },
  },
  { timestamps: true }
);

export default mongoose.models.AuditLog || mongoose.model("AuditLog", auditLogSchema);