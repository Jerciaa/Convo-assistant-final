import mongoose from "mongoose";

const patientSchema = new mongoose.Schema(
  {
    patientCode: { type: String, required: true, unique: true, trim: true },
    name: { type: String, required: true, trim: true },
    age: { type: Number, required: true },
    gender: { type: String, default: "Other", trim: true },
    preferredLanguage: { type: String, default: "en-IN", trim: true },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    passwordHash: { type: String, required: true },
    pastMedicalHistory: [{ type: String, trim: true }],
    activeMedications: [{ type: String, trim: true }],
    allergies: [{ type: String, trim: true }],
    availabilityStatus: {
      type: String,
      enum: ["AVAILABLE_NOW", "BUSY", "REQUEST_CALLBACK"],
      default: "AVAILABLE_NOW",
    },
    availabilityNote: { type: String, default: "", trim: true },
  },
  { timestamps: true }
);

export default mongoose.model("Patient", patientSchema);