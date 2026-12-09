import "dotenv/config";
import bcrypt from "bcryptjs";
import { connectDB } from "./config/db.js";
import Doctor from "./models/Doctor.js";
import Patient from "./models/Patient.js";
import Visit from "./models/Visit.js";
import AuditLog from "./models/AuditLog.js";

async function runSeed() {
  await connectDB();

  const passwordHash = await bcrypt.hash("DemoPass123!", 10);

  await Doctor.deleteMany({});
  await Patient.deleteMany({});
  await Visit.deleteMany({});
  await AuditLog.deleteMany({});

  const doctors = await Doctor.insertMany([
    {
      name: "Dr. Anjali Rao",
      specialty: "Primary Care",
      preferredLanguage: "en-IN",
      email: "dr.anjali@clinic.demo",
      passwordHash,
      role: "doctor",
    },
    {
      name: "Dr. Vikram Nair",
      specialty: "Internal Medicine",
      preferredLanguage: "en-IN",
      email: "dr.vikram@clinic.demo",
      passwordHash,
      role: "doctor",
    },
  ]);

  const patients = await Patient.insertMany([
    {
      patientCode: "PAT-101",
      name: "Rahul Sharma",
      age: 34,
      gender: "Male",
      preferredLanguage: "hi-IN",
      email: "rahul.sharma@patient.demo",
      passwordHash,
      pastMedicalHistory: ["Hypertension"],
      activeMedications: ["Amlodipine 5mg"],
      allergies: ["Penicillin"],
      availabilityStatus: "AVAILABLE_NOW",
      availabilityNote: "Ready for live consultation call.",
    },
    {
      patientCode: "PAT-102",
      name: "Meera Krishnan",
      age: 41,
      gender: "Female",
      preferredLanguage: "ta-IN",
      email: "meera.krishnan@patient.demo",
      passwordHash,
      pastMedicalHistory: ["Type 2 Diabetes"],
      activeMedications: ["Metformin 500mg"],
      allergies: ["NKDA"],
      availabilityStatus: "AVAILABLE_NOW",
      availabilityNote: "Available now in Tamil or English.",
    },
    {
      patientCode: "PAT-103",
      name: "Arjun Menon",
      age: 29,
      gender: "Male",
      preferredLanguage: "ml-IN",
      email: "arjun.menon@patient.demo",
      passwordHash,
      pastMedicalHistory: ["Seasonal Allergic Rhinitis"],
      activeMedications: ["Cetirizine 10mg"],
      allergies: ["Sulfa drugs"],
      availabilityStatus: "AVAILABLE_NOW",
      availabilityNote: "Ready on voice call.",
    },
    {
      patientCode: "PAT-104",
      name: "Priya Nair",
      age: 38,
      gender: "Female",
      preferredLanguage: "en-IN",
      email: "priya.nair@patient.demo",
      passwordHash,
      pastMedicalHistory: ["Hypothyroidism"],
      activeMedications: ["Levothyroxine 50mcg"],
      allergies: ["NKDA"],
      availabilityStatus: "BUSY",
      availabilityNote: "In a meeting until 3:00 PM.",
    },
    {
      patientCode: "PAT-105",
      name: "Suresh Iyer",
      age: 52,
      gender: "Male",
      preferredLanguage: "ta-IN",
      email: "suresh.iyer@patient.demo",
      passwordHash,
      pastMedicalHistory: ["Dyslipidemia"],
      activeMedications: ["Atorvastatin 10mg"],
      allergies: ["NKDA"],
      availabilityStatus: "REQUEST_CALLBACK",
      availabilityNote: "Please call after evening walk.",
    },
    {
      patientCode: "PAT-106",
      name: "Kavita Desai",
      age: 45,
      gender: "Female",
      preferredLanguage: "hi-IN",
      email: "kavita.desai@patient.demo",
      passwordHash,
      pastMedicalHistory: ["Migraine"],
      activeMedications: ["Sumatriptan 50mg PRN"],
      allergies: ["Aspirin"],
      availabilityStatus: "AVAILABLE_NOW",
      availabilityNote: "Available now.",
    },
  ]);

  const dialogueSummary = [
    "Doctor: How has your blood sugar been over the past week?",
    "Patient: I had mild dizziness in the morning and took my medicine regularly.",
  ].join("\n");

  const sampleVisit = await Visit.create({
    patientId: patients[1]._id,
    doctorId: doctors[0]._id,
    visitType: "Primary Care Follow-up",
    doctorConsent: "GRANTED",
    patientConsent: "GRANTED",
    consentStatus: "GRANTED",
    consentGrantedAt: new Date(),
    status: "APPROVED",
    callActive: false,
    detectedLanguages: ["en-IN", "ta-IN"],
    subtitles: [
      {
        speaker: "Doctor",
        detectedLanguage: "en-IN",
        languageProbability: 0.99,
        targetLanguage: "ta-IN",
        originalText: "How has your blood sugar been over the past week?",
        englishText: "How has your blood sugar been over the past week?",
        translatedText: "கடந்த ஒரு வாரமாக உங்கள் இரத்த சர்க்கரை அளவு எப்படி இருந்தது?",
        timestampMs: 1200,
      },
      {
        speaker: "Patient",
        detectedLanguage: "ta-IN",
        languageProbability: 0.96,
        targetLanguage: "en-IN",
        originalText: "காலையில் லேசான தலைசுற்றல் இருந்தது, மருந்து தவறாமல் எடுத்தேன்.",
        englishText: "I had mild dizziness in the morning and took my medicine regularly.",
        translatedText: "I had mild dizziness in the morning and took my medicine regularly.",
        timestampMs: 5400,
      },
    ],
    dialogues: [
      {
        role: "Doctor",
        sourcePortal: "doctor",
        detectedLanguage: "en-IN",
        originalText: "How has your blood sugar been over the past week?",
        englishText: "How has your blood sugar been over the past week?",
        translatedText: "கடந்த ஒரு வாரமாக உங்கள் இரத்த சர்க்கரை அளவு எப்படி இருந்தது?",
        timestampMs: 1200,
      },
      {
        role: "Patient",
        sourcePortal: "patient",
        detectedLanguage: "ta-IN",
        originalText: "காலையில் லேசான தலைசுற்றல் இருந்தது, மருந்து தவறாமல் எடுத்தேன்.",
        englishText: "I had mild dizziness in the morning and took my medicine regularly.",
        translatedText: "I had mild dizziness in the morning and took my medicine regularly.",
        timestampMs: 5400,
      },
    ],
    dialogueSummary,
    transcript:
      "Doctor [en-IN]: How has your blood sugar been over the past week?\nPatient [ta-IN]: காலையில் லேசான தலைசுற்றல் இருந்தது, மருந்து தவறாமல் எடுத்தேன். (EN: I had mild dizziness in the morning and took my medicine regularly.)",
    englishTranscript: dialogueSummary,
    soapDraft: {
      subjective:
        "Follow-up for Type 2 Diabetes. Patient reported mild morning dizziness and adherent Metformin 500mg intake.",
      objective:
        "Known Type 2 Diabetes; active medication Metformin 500mg; allergies NKDA. [VERIFY: In-clinic fasting/postprandial glucose and BP readings pending]",
      assessment:
        "Type 2 Diabetes follow-up with reported morning dizziness. [VERIFY: Rule out hypoglycemia or orthostatic cause]",
      plan:
        "Continue Metformin 500mg as prescribed; log fasting blood sugar and report worsening dizziness. [VERIFY: Confirm follow-up appointment date]",
      verifyFlags: [
        "[VERIFY: Confirm exact fasting blood glucose readings]",
        "[VERIFY: Confirm follow-up visit date]",
      ],
    },
    soapFinal: {
      subjective:
        "Follow-up for Type 2 Diabetes. Patient reported mild morning dizziness and adherent Metformin 500mg intake.",
      objective:
        "Known Type 2 Diabetes; active medication Metformin 500mg; allergies NKDA. [VERIFY: In-clinic fasting/postprandial glucose and BP readings pending]",
      assessment:
        "Type 2 Diabetes follow-up with reported morning dizziness. [VERIFY: Rule out hypoglycemia or orthostatic cause]",
      plan:
        "Continue Metformin 500mg as prescribed; log fasting blood sugar and report worsening dizziness. [VERIFY: Confirm follow-up appointment date]",
      verifyFlags: [
        "[VERIFY: Confirm exact fasting blood glucose readings]",
        "[VERIFY: Confirm follow-up visit date]",
      ],
    },
    soapEdited: false,
    reviewedAt: new Date(),
    patientSummary:
      "Your doctor reviewed your diabetes follow-up and noted your morning dizziness. Keep taking your prescribed medicine and track your morning blood sugar.",
    nextAppointment: "Follow-up check in 1 week",
    aiFallbackUsed: false,
    fallbackReason: "",
    generationTimeMs: 4200,
    estimatedCostUsd: 0.0012,
    qualityScore: 88,
    withinLatencySla: true,
  });

  await AuditLog.insertMany([
    {
      action: "CONSENT_GRANTED",
      visitId: sampleVisit._id,
      patientId: patients[1]._id,
      patientName: patients[1].name,
      actorRole: "patient",
      details: "Seeded consultation consent granted.",
    },
    {
      action: "SOAP_APPROVED",
      visitId: sampleVisit._id,
      patientId: patients[1]._id,
      patientName: patients[1].name,
      actorRole: "doctor",
      details: "Seeded English SOAP note approved and shared with patient.",
    },
  ]);

  console.log("Seed completed successfully");
  process.exit(0);
}

runSeed().catch((err) => {
  console.error("Seed error:", err);
  process.exit(1);
});