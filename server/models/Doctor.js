import mongoose from "mongoose";

const doctorSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    specialty: { type: String, default: "Primary Care", trim: true },
    preferredLanguage: { type: String, default: "en-IN", trim: true },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    passwordHash: { type: String, required: true },
    role: { type: String, enum: ["doctor", "admin"], default: "doctor" },
  },
  { timestamps: true }
);

export default mongoose.model("Doctor", doctorSchema);