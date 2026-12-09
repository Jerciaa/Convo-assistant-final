import express from "express";
import bcrypt from "bcryptjs";
import Doctor from "../models/Doctor.js";
import Patient from "../models/Patient.js";
import { authenticate, issueToken } from "../middleware/auth.js";

const router = express.Router();

router.post("/login", async (req, res) => {
  try {
    const email = String(req.body?.email || "").trim().toLowerCase();
    const password = String(req.body?.password || "");

    if (!email || !password) {
      return res.status(400).json({ error: "Email and password are required" });
    }

    const doctor = await Doctor.findOne({ email });
    if (doctor) {
      const validDoctor = await bcrypt.compare(password, doctor.passwordHash);
      if (!validDoctor) {
        return res.status(401).json({ error: "Invalid credentials" });
      }
      const token = issueToken({
        sub: doctor._id.toString(),
        role: doctor.role || "doctor",
        name: doctor.name,
        email: doctor.email,
      });
      return res.json({
        token,
        role: doctor.role || "doctor",
        doctor: {
          id: doctor._id,
          name: doctor.name,
          specialty: doctor.specialty,
          preferredLanguage: doctor.preferredLanguage,
          email: doctor.email,
          role: doctor.role || "doctor",
        },
      });
    }

    const patient = await Patient.findOne({ email });
    if (patient) {
      const validPatient = await bcrypt.compare(password, patient.passwordHash);
      if (!validPatient) {
        return res.status(401).json({ error: "Invalid credentials" });
      }
      const token = issueToken({
        sub: patient._id.toString(),
        role: "patient",
        name: patient.name,
        email: patient.email,
      });
      return res.json({
        token,
        role: "patient",
        patient: {
          id: patient._id,
          patientCode: patient.patientCode,
          name: patient.name,
          age: patient.age,
          gender: patient.gender,
          preferredLanguage: patient.preferredLanguage,
          email: patient.email,
          availabilityStatus: patient.availabilityStatus,
          availabilityNote: patient.availabilityNote,
        },
      });
    }

    return res.status(401).json({ error: "Invalid credentials" });
  } catch (err) {
    return res.status(500).json({ error: err.message || "Login failed" });
  }
});

router.get("/me", authenticate, async (req, res) => {
  try {
    if (req.auth.role === "patient") {
      const patient = await Patient.findById(req.auth.sub).select("-passwordHash");
      if (!patient) return res.status(404).json({ error: "Patient not found" });
      return res.json({ role: "patient", patient });
    }

    const doctor = await Doctor.findById(req.auth.sub).select("-passwordHash");
    if (!doctor) return res.status(404).json({ error: "Doctor not found" });
    return res.json({ role: doctor.role || "doctor", doctor });
  } catch (err) {
    return res.status(500).json({ error: err.message || "Failed to fetch profile" });
  }
});

export default router;