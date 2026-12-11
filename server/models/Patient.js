import mongoose from "mongoose";

const PatientSchema = new mongoose.Schema(
  {
    patientCode: { type: String, required: true, unique: true, trim: true },
    name: { type: String, required: true, trim: true },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    passwordHash: { type: String, default: "", select: false },
    language: { type: String, default: "en-IN" },
    availabilityStatus: {
      type: String,
      enum: ["AVAILABLE", "IN_CALL", "BUSY", "OFFLINE"],
      default: "AVAILABLE",
    },
    availabilityNote: { type: String, default: "" },
  },
  { timestamps: true }
);

export default mongoose.models.Patient || mongoose.model("Patient", PatientSchema);