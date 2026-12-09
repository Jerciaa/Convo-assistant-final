import { SoapGeneratorPlugin } from "./contracts.js";

const SARVAM_CHAT_URL =
  process.env.SARVAM_CHAT_URL || "https://api.sarvam.ai/v2/chat/completions";
const SARVAM_SOAP_MODEL = process.env.SARVAM_SOAP_MODEL || "sarvam-105b";

function buildFallbackSoap(transcript, patient, visitType) {
  const patientName = patient?.name || "Patient";
  const history = (patient?.pastMedicalHistory || []).join(", ") || "None documented";
  const meds = (patient?.activeMedications || []).join(", ") || "None documented";
  const allergies = (patient?.allergies || []).join(", ") || "NKDA";
  const excerpt = (transcript || "").slice(0, 600);

  return {
    soapDraft: {
      subjective: `${patientName} attended a ${visitType} consultation. [VERIFY] Confirm chief complaint, symptom onset, and duration from multilingual consultation excerpt: ${excerpt || "No speech captured."}`,
      objective: `Prior history: ${history}. Active medications: ${meds}. Allergies: ${allergies}. [VERIFY] Record vitals, physical exam findings, and diagnostic observations.`,
      assessment: `[VERIFY] Clinical assessment pending doctor confirmation for ${visitType}. Review spoken symptoms and differential diagnosis.`,
      plan: `[VERIFY] Confirm medication changes, lab or imaging orders, red-flag precautions, and follow-up schedule with ${patientName}.`,
      verifyFlags: [
        "[VERIFY] Chief complaint, symptom duration, and severity require doctor confirmation.",
        "[VERIFY] Objective vitals and exam findings were not directly measured in audio.",
        "[VERIFY] Treatment plan, dosages, and follow-up timeline require doctor sign-off.",
      ],
    },
    patientSummary: `Thank you for speaking with your doctor today regarding your ${visitType}. Your doctor is reviewing your visit notes and will share confirmed instructions and next steps shortly.`,
    nextAppointment: "[VERIFY] Follow-up date to be confirmed by your doctor.",
    fallbackUsed: true,
  };
}

function parseJsonPayload(rawText = "") {
  const trimmed = rawText.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  return JSON.parse(candidate);
}

export class SarvamSoapGeneratorPlugin extends SoapGeneratorPlugin {
  constructor({
    apiKey = process.env.SARVAM_API_KEY,
    chatUrl = SARVAM_CHAT_URL,
    model = SARVAM_SOAP_MODEL,
  } = {}) {
    super();
    this.apiKey = apiKey;
    this.chatUrl = chatUrl;
    this.model = model;
  }

  async generateSoap({
    transcript = "",
    englishNormalizedTranscript = "",
    patient = {},
    visitType = "Primary Care Follow-up",
  }) {
    const sourceText = (englishNormalizedTranscript || transcript || "").trim();
    if (!this.apiKey || !sourceText) {
      return buildFallbackSoap(sourceText || transcript, patient, visitType);
    }

    const systemPrompt = [
      "You are a clinical documentation assistant synthesizing a Doctor-Patient consultation into a structured, grounded English SOAP note.",
      "Rules:",
      "1. Write subjective, objective, assessment, plan, patientSummary, and nextAppointment in clear clinical English.",
      "2. Ground every statement strictly in the provided transcript and patient chart. Do not invent vitals, labs, diagnoses, or drug dosages.",
      "3. Whenever any clinical detail, dosage, symptom timeline, allergy, or observation is ambiguous, unstated, or needs doctor verification, include [VERIFY] and list it in verifyFlags.",
      "4. Keep patientSummary clear, warm, and jargon-free for the patient portal.",
      "5. Return only valid JSON with keys: subjective, objective, assessment, plan, verifyFlags, patientSummary, nextAppointment.",
    ].join("\n");

    const userPayload = {
      visitType,
      patientContext: {
        name: patient?.name || "Patient",
        age: patient?.age || null,
        gender: patient?.gender || null,
        pastMedicalHistory: patient?.pastMedicalHistory || [],
        activeMedications: patient?.activeMedications || [],
        allergies: patient?.allergies || [],
      },
      speakerLabeledTranscript: transcript,
      englishNormalizedTranscript: englishNormalizedTranscript || transcript,
    };

    try {
      const res = await fetch(this.chatUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "api-subscription-key": this.apiKey,
          Authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify({
          model: this.model,
          temperature: 0.2,
          max_tokens: 2048,
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: JSON.stringify(userPayload) },
          ],
        }),
      });

      if (!res.ok) {
        const detail = await res.text().catch(() => "");
        throw new Error(`Sarvam Chat (${res.status}): ${detail || res.statusText}`);
      }

      const data = await res.json();
      const rawContent = data?.choices?.[0]?.message?.content || "{}";
      const parsed = parseJsonPayload(rawContent);

      const flags = Array.isArray(parsed.verifyFlags)
        ? parsed.verifyFlags.map((item) => String(item).trim()).filter(Boolean)
        : [];

      return {
        soapDraft: {
          subjective: String(parsed.subjective || "").trim(),
          objective: String(parsed.objective || "").trim(),
          assessment: String(parsed.assessment || "").trim(),
          plan: String(parsed.plan || "").trim(),
          verifyFlags: flags,
        },
        patientSummary: String(parsed.patientSummary || "").trim(),
        nextAppointment: String(parsed.nextAppointment || "").trim(),
        fallbackUsed: false,
      };
    } catch {
      return buildFallbackSoap(sourceText, patient, visitType);
    }
  }
}