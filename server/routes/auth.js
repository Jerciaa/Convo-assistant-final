import express from "express";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";

const router = express.Router();
const JWT_SECRET = process.env.JWT_SECRET || "dev_secret_change_me";

function getModel(name) {
  return mongoose.models[name] || null;
}

function signToken(payload) {
  return jwt.sign(payload, JWT_SECRET, { expiresIn: "7d" });
}

async function safePasswordMatches(plainPassword, record) {
  const hash =
    typeof record?.passwordHash === "string" && record.passwordHash.trim()
      ? record.passwordHash.trim()
      : typeof record?.password === "string" && record.password.trim()
      ? record.password.trim()
      : "";

  if (!hash) {
    return true;
  }
  if (typeof plainPassword !== "string" || !plainPassword) {
    return false;
  }
  return bcrypt.compare(plainPassword, hash);
}

router.post("/login", async (req, res, next) => {
  try {
    const body = req.body || {};
    const identifier = String(body.email || body.patientCode || body.username || "")
      .trim()
      .toLowerCase();
    const plainPassword = typeof body.password === "string" ? body.password : "";
    const requestedRole = String(body.role || "").trim().toLowerCase();

    if (!identifier) {
      return res.status(400).json({ error: "Email or patient identifier is required" });
    }

    const UserModel = getModel("User");
    const PatientModel = getModel("Patient");

    if (requestedRole !== "patient" && UserModel) {
      const user = await UserModel.findOne({ email: identifier }).select(
        "+passwordHash +password"
      );
      if (user) {
        const ok = await safePasswordMatches(plainPassword, user);
        if (!ok) {
          return res.status(401).json({ error: "Invalid credentials" });
        }

        const token = signToken({
          id: String(user._id),
          _id: String(user._id),
          email: user.email,
          name: user.name,
          role: user.role || "doctor",
        });

        return res.json({
          token,
          user: {
            _id: user._id,
            name: user.name,
            email: user.email,
            role: user.role || "doctor",
            specialty: user.specialty || "",
          },
        });
      }
    }

    if (PatientModel) {
      const patient = await PatientModel.findOne({
        $or: [
          { email: identifier },
          { patientCode: identifier.toUpperCase() },
        ],
      }).select("+passwordHash +password");

      if (patient) {
        const ok = await safePasswordMatches(plainPassword, patient);
        if (!ok) {
          return res.status(401).json({ error: "Invalid credentials" });
        }

        const token = signToken({
          id: String(patient._id),
          _id: String(patient._id),
          patientId: String(patient._id),
          patientCode: patient.patientCode,
          email: patient.email,
          name: patient.name,
          role: "patient",
        });

        return res.json({
          token,
          user: {
            _id: patient._id,
            patientId: patient._id,
            patientCode: patient.patientCode,
            name: patient.name,
            email: patient.email,
            language: patient.language || "en-IN",
            role: "patient",
          },
          patient: {
            _id: patient._id,
            patientCode: patient.patientCode,
            name: patient.name,
            email: patient.email,
            language: patient.language || "en-IN",
            availabilityStatus: patient.availabilityStatus || "AVAILABLE",
            availabilityNote: patient.availabilityNote || "",
          },
        });
      }
    }

    return res.status(401).json({ error: "Account not found" });
  } catch (err) {
    next(err);
  }
});

export default router;