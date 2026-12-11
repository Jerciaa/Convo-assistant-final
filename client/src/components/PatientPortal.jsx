import React, { useEffect, useState } from "react";
import { Stethoscope, UserCheck, Lock, Mail, ArrowRight } from "lucide-react";
import { apiRequest } from "../api.js";

const DOCTOR_DEMO_ACCOUNTS = [
  {
    label: "Dr. Anjali Rao · Primary Care",
    name: "Dr. Anjali Rao",
    email: "dr.anjali@clinic.demo",
    password: "DemoPass123!",
    language: "en-IN",
  },
  {
    label: "Dr. Vikram Nair · Internal Medicine",
    name: "Dr. Vikram Nair",
    email: "dr.vikram@clinic.demo",
    password: "DemoPass123!",
    language: "en-IN",
  },
];

const PATIENT_DEMO_ACCOUNTS = [
  {
    label: "Meera Krishnan · Tamil (ta-IN)",
    name: "Meera Krishnan",
    email: "meera.krishnan@patient.demo",
    password: "DemoPass123!",
    language: "ta-IN",
  },
  {
    label: "Rahul Sharma · Hindi (hi-IN)",
    name: "Rahul Sharma",
    email: "rahul.sharma@patient.demo",
    password: "DemoPass123!",
    language: "hi-IN",
  },
  {
    label: "Arjun Menon · Malayalam (ml-IN)",
    name: "Arjun Menon",
    email: "arjun.menon@patient.demo",
    password: "DemoPass123!",
    language: "ml-IN",
  },
];

export default function LoginPage({ initialPortal = "doctor", onLoginSuccess }) {
  const [portal, setPortal] = useState(initialPortal === "patient" ? "patient" : "doctor");
  const [email, setEmail] = useState(
    initialPortal === "patient" ? "meera.krishnan@patient.demo" : "dr.anjali@clinic.demo"
  );
  const [password, setPassword] = useState("DemoPass123!");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (initialPortal === "patient" || initialPortal === "doctor") {
      setPortal(initialPortal);
      setEmail(
        initialPortal === "patient" ? "meera.krishnan@patient.demo" : "dr.anjali@clinic.demo"
      );
      setError("");
    }
  }, [initialPortal]);

  function handleSwitchPortal(nextPortal) {
    setPortal(nextPortal);
    setError("");
    if (nextPortal === "patient") {
      setEmail("meera.krishnan@patient.demo");
    } else {
      setEmail("dr.anjali@clinic.demo");
    }
    setPassword("DemoPass123!");
  }

  async function handleSubmit(e) {
    e.preventDefault();
    setError("");
    setSubmitting(true);
    try {
      const data = await apiRequest("/auth/login", {
        method: "POST",
        body: JSON.stringify({ email, password }),
      });

      const isPatientRole = data.role === "patient";
      if (portal === "patient" && !isPatientRole) {
        setError("This account is not a Patient portal account. Switch to Doctor Portal.");
        return;
      }
      if (portal === "doctor" && isPatientRole) {
        setError("This account is a Patient account. Switch to Patient Portal.");
        return;
      }

      const pool = isPatientRole ? PATIENT_DEMO_ACCOUNTS : DOCTOR_DEMO_ACCOUNTS;
      const preset = pool.find(
        (acc) => acc.email.toLowerCase() === (data.email || email).trim().toLowerCase()
      );

      onLoginSuccess({
        ...data,
        email: data.email || email.trim(),
        name: data.name || data.patientName || preset?.name || email.trim(),
        language: data.language || data.preferredLanguage || preset?.language || "en-IN",
      });
    } catch (err) {
      setError(err.message || "Unable to sign in");
    } finally {
      setSubmitting(false);
    }
  }

  const demoAccounts =
    portal === "patient" ? PATIENT_DEMO_ACCOUNTS : DOCTOR_DEMO_ACCOUNTS;

  return (
    <div className="login-shell">
      <div className="login-card">
        <div className="portal-switch" role="tablist" aria-label="Portal selection">
          <button
            type="button"
            role="tab"
            aria-selected={portal === "doctor"}
            className={`portal-btn ${portal === "doctor" ? "active" : ""}`}
            onClick={() => handleSwitchPortal("doctor")}
          >
            <Stethoscope size={16} />
            Doctor Portal
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={portal === "patient"}
            className={`portal-btn ${portal === "patient" ? "active" : ""}`}
            onClick={() => handleSwitchPortal("patient")}
          >
            <UserCheck size={16} />
            Patient Portal
          </button>
        </div>

        <div className="login-header">
          <div className="brand-badge large">
            {portal === "patient" ? <UserCheck size={24} /> : <Stethoscope size={24} />}
          </div>
          <h1>{portal === "patient" ? "Patient Portal Sign In" : "Doctor Portal Sign In"}</h1>
          <p>
            {portal === "patient"
              ? "Join live voice consultations, view subtitles in your language, manage consent, and read approved summaries."
              : "Conduct WebRTC consultations, view live multilingual subtitles, manage dual consent, and review SOAP notes."}
          </p>
        </div>

        <form onSubmit={handleSubmit} className="login-form">
          <label className="field-label">
            <span>{portal === "patient" ? "Patient Email" : "Doctor Email"}</span>
            <div className="input-wrap">
              <Mail size={16} />
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
              />
            </div>
          </label>

          <label className="field-label">
            <span>Password</span>
            <div className="input-wrap">
              <Lock size={16} />
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
              />
            </div>
          </label>

          {error && <div className="alert-error">{error}</div>}

          <button type="submit" className="btn btn-primary full-width" disabled={submitting}>
            <span>
              {submitting
                ? "Signing in..."
                : portal === "patient"
                ? "Enter Patient Portal"
                : "Enter Doctor Portal"}
            </span>
            <ArrowRight size={16} />
          </button>
        </form>

        <div className="demo-box">
          <div className="demo-title">
            {portal === "patient" ? "Demo Patient Accounts" : "Demo Doctor Accounts"}
          </div>
          <div className="demo-grid">
            {demoAccounts.map((acc) => (
              <button
                key={acc.email}
                type="button"
                className="demo-chip"
                onClick={() => {
                  setEmail(acc.email);
                  setPassword(acc.password);
                  setError("");
                }}
              >
                {acc.label}
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}