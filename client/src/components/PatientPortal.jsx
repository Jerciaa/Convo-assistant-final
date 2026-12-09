import React, { useEffect, useRef, useState } from "react";
import {
  PhoneIncoming,
  PhoneOff,
  Calendar,
  Trash2,
  CheckCircle,
  Mic,
  Square,
  ShieldCheck,
  ShieldOff,
  Languages,
  MessageSquareText,
} from "lucide-react";
import { apiRequest } from "../api.js";

const DEFAULT_LANGUAGES = [
  { code: "en-IN", label: "English" },
  { code: "hi-IN", label: "Hindi" },
  { code: "ta-IN", label: "Tamil" },
  { code: "ml-IN", label: "Malayalam" },
  { code: "te-IN", label: "Telugu" },
  { code: "kn-IN", label: "Kannada" },
  { code: "bn-IN", label: "Bengali" },
  { code: "mr-IN", label: "Marathi" },
  { code: "gu-IN", label: "Gujarati" },
  { code: "pa-IN", label: "Punjabi" },
];

const RTC_CONFIG = {
  iceServers: [{ urls: "stun:stun.l.google.com:19302" }],
};

export default function PatientPortal({ patient }) {
  const [dashboard, setDashboard] = useState({
    patient,
    callLogs: [],
    appointments: [],
  });
  const [languages, setLanguages] = useState(DEFAULT_LANGUAGES);
  const [targetLanguage, setTargetLanguage] = useState("en-IN");
  const [subtitleMode, setSubtitleMode] = useState("codemix");
  const [availabilityStatus, setAvailabilityStatus] = useState(
    patient?.availabilityStatus || "AVAILABLE_NOW"
  );
  const [availabilityNote, setAvailabilityNote] = useState(patient?.availabilityNote || "");
  const [inCallVisitId, setInCallVisitId] = useState(null);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [statusMessage, setStatusMessage] = useState("");
  const [errorMessage, setErrorMessage] = useState("");

  const pcRef = useRef(null);
  const localStreamRef = useRef(null);
  const speechStreamRef = useRef(null);
  const speechRecorderRef = useRef(null);
  const remoteAudioRef = useRef(null);
  const appliedCandidateCountRef = useRef(0);
  const inCallVisitIdRef = useRef(null);

  useEffect(() => {
    inCallVisitIdRef.current = inCallVisitId;
  }, [inCallVisitId]);

  function stopPatientSpeechCapture() {
    setIsSpeaking(false);
    if (speechRecorderRef.current && speechRecorderRef.current.state !== "inactive") {
      speechRecorderRef.current.stop();
    }
    if (speechStreamRef.current) {
      speechStreamRef.current.getTracks().forEach((t) => t.stop());
      speechStreamRef.current = null;
    }
  }

  function cleanupPatientCallMedia() {
    stopPatientSpeechCapture();
    if (pcRef.current) {
      pcRef.current.close();
      pcRef.current = null;
    }
    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach((t) => t.stop());
      localStreamRef.current = null;
    }
    if (remoteAudioRef.current) {
      remoteAudioRef.current.srcObject = null;
    }
    appliedCandidateCountRef.current = 0;
    setInCallVisitId(null);
  }

  async function loadDashboard() {
    const data = await apiRequest("/patient-portal/dashboard");
    setDashboard(data);
    if (data.patient?.availabilityStatus) {
      setAvailabilityStatus(data.patient.availabilityStatus);
    }
    if (typeof data.patient?.availabilityNote === "string") {
      setAvailabilityNote(data.patient.availabilityNote);
    }

    const activeId = inCallVisitIdRef.current;
    if (activeId) {
      const currentCall = (data.callLogs || []).find((c) => String(c.id) === String(activeId));
      if (!currentCall || !currentCall.callActive) {
        cleanupPatientCallMedia();
        setStatusMessage("Call ended.");
      }
    }
  }

  useEffect(() => {
    apiRequest("/patient-portal/languages")
      .then((res) => {
        if (Array.isArray(res.languages) && res.languages.length > 0) {
          setLanguages(res.languages);
        }
      })
      .catch(() => {});

    loadDashboard().catch((err) => setErrorMessage(err.message));
    const timer = setInterval(() => {
      loadDashboard().catch(() => {});
    }, 2500);

    return () => {
      clearInterval(timer);
      cleanupPatientCallMedia();
    };
  }, []);

  useEffect(() => {
    if (!inCallVisitId) return;
    const visit = (dashboard.callLogs || []).find((v) => String(v.id) === String(inCallVisitId));
    const candidates = visit?.doctorIceCandidates || [];
    const pc = pcRef.current;
    if (!pc || !pc.remoteDescription || candidates.length <= appliedCandidateCountRef.current) {
      return;
    }

    const fresh = candidates.slice(appliedCandidateCountRef.current);
    appliedCandidateCountRef.current = candidates.length;
    fresh.forEach((cand) => {
      pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
    });
  }, [dashboard.callLogs, inCallVisitId]);

  async function handleSaveAvailability(e) {
    e.preventDefault();
    setErrorMessage("");
    try {
      await apiRequest("/patient-portal/availability", {
        method: "POST",
        body: JSON.stringify({ availabilityStatus, availabilityNote }),
      });
      setStatusMessage("Availability status updated.");
      await loadDashboard();
    } catch (err) {
      setErrorMessage(err.message);
    }
  }

  async function handleAnswerCall(callItem) {
    setErrorMessage("");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      localStreamRef.current = stream;

      const pc = new RTCPeerConnection(RTC_CONFIG);
      pcRef.current = pc;
      appliedCandidateCountRef.current = 0;

      stream.getTracks().forEach((track) => pc.addTrack(track, stream));
      pc.ontrack = (event) => {
        if (remoteAudioRef.current && event.streams[0]) {
          remoteAudioRef.current.srcObject = event.streams[0];
        }
      };
      pc.onicecandidate = (event) => {
        if (event.candidate) {
          apiRequest(`/patient-portal/visits/${callItem.id}/call/ice`, {
            method: "POST",
            body: JSON.stringify({ candidate: event.candidate }),
          }).catch(() => {});
        }
      };

      let answer = null;
      if (callItem.webrtcOffer) {
        await pc.setRemoteDescription(new RTCSessionDescription(callItem.webrtcOffer));
        answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
      }

      await apiRequest(`/patient-portal/visits/${callItem.id}/answer`, {
        method: "POST",
        body: JSON.stringify({ answer }),
      });

      setInCallVisitId(callItem.id);
      setStatusMessage("Connected to two-way Doctor call. Please grant or confirm recording/SOAP consent.");
      await loadDashboard();
    } catch (err) {
      cleanupPatientCallMedia();
      setErrorMessage(err.message || "Could not answer call");
    }
  }

  async function handlePatientGrantConsent(visitId) {
    setErrorMessage("");
    try {
      await apiRequest(`/patient-portal/visits/${visitId}/consent/grant`, {
        method: "POST",
      });
      setStatusMessage("Patient recording/SOAP consent granted.");
      await loadDashboard();
    } catch (err) {
      setErrorMessage(err.message);
    }
  }

  async function handlePatientRevokeConsent(visitId) {
    setErrorMessage("");
    try {
      await apiRequest(`/patient-portal/visits/${visitId}/consent/revoke`, {
        method: "POST",
      });
      setStatusMessage(
        "Recording/SOAP consent revoked. Your voice call stays connected while unconsented/draft SOAP & subtitle data are purged."
      );
      await loadDashboard();
    } catch (err) {
      setErrorMessage(err.message);
    }
  }

  async function sendPatientChunk(visitId, blob) {
    if (!blob || blob.size === 0) return;
    const formData = new FormData();
    formData.append("audio", blob, "patient-chunk.webm");
    formData.append("languageCode", "unknown");
    formData.append("targetLanguage", targetLanguage);
    formData.append("mode", subtitleMode);
    formData.append("timestampMs", String(Date.now()));

    const res = await apiRequest(`/patient-portal/visits/${visitId}/subtitle-chunk`, {
      method: "POST",
      body: formData,
    });
    if (res.stored === false) {
      setStatusMessage("Consent inactive: speech processed in RAM only and not stored.");
      return;
    }
    await loadDashboard();
  }

  async function handleTogglePatientMic(visitId) {
    setErrorMessage("");
    if (isSpeaking) {
      stopPatientSpeechCapture();
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      speechStreamRef.current = stream;
      const recorder = new MediaRecorder(stream);
      speechRecorderRef.current = recorder;

      recorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) {
          sendPatientChunk(visitId, event.data).catch((err) => setErrorMessage(err.message));
        }
      };

      recorder.start(3500);
      setIsSpeaking(true);
      setStatusMessage("Patient live subtitle capture active with automatic language identification.");
    } catch (err) {
      setErrorMessage(err.message || "Microphone access denied");
    }
  }

  async function handleHangup(visitId) {
    cleanupPatientCallMedia();
    await apiRequest(`/patient-portal/visits/${visitId}/hangup`, { method: "POST" });
    await loadDashboard();
    setStatusMessage("Call ended across both portals.");
  }

  async function handleWithdrawConsent(visitId) {
    setErrorMessage("");
    try {
      await apiRequest(`/patient-portal/visits/${visitId}/consent/withdraw`, {
        method: "POST",
      });
      if (String(inCallVisitId) === String(visitId)) {
        cleanupPatientCallMedia();
      }
      setStatusMessage("Consent withdrawn; consultation data purged.");
      await loadDashboard();
    } catch (err) {
      setErrorMessage(err.message);
    }
  }

  function renderSubtitleLine(sub) {
    if (subtitleMode === "english") {
      return sub.englishText || sub.originalText;
    }
    if (subtitleMode === "target_lang") {
      return sub.translatedText || sub.originalText;
    }
    if (sub.translatedText && sub.translatedText !== sub.originalText) {
      return `${sub.originalText}  —  ${sub.translatedText}`;
    }
    return sub.originalText;
  }

  const incomingCall = (dashboard.callLogs || []).find(
    (c) => c.callActive && c.status === "CALL_RINGING" && c.webrtcOffer
  );

  return (
    <div className="patient-layout">
      <audio ref={remoteAudioRef} autoPlay playsInline />

      {statusMessage && <div className="alert-info">{statusMessage}</div>}
      {errorMessage && <div className="alert-error">{errorMessage}</div>}

      {incomingCall && (
        <div className="card incoming-call-banner">
          <div>
            <strong>Incoming Call from {incomingCall.doctorName}</strong>
            <div className="muted">
              {incomingCall.doctorSpecialty} · {incomingCall.visitType}
            </div>
          </div>
          <div className="inline-controls">
            <button
              type="button"
              className="btn btn-success"
              onClick={() => handleAnswerCall(incomingCall)}
            >
              <PhoneIncoming size={16} />
              Answer Voice Call
            </button>
            <button
              type="button"
              className="btn btn-danger"
              onClick={() =>
                apiRequest(`/patient-portal/visits/${incomingCall.id}/decline`, {
                  method: "POST",
                }).then(() => {
                  cleanupPatientCallMedia();
                  return loadDashboard();
                })
              }
            >
              <PhoneOff size={16} />
              Decline
            </button>
          </div>
        </div>
      )}

      <div className="card">
        <div className="card-head-row">
          <h3>
            <Languages size={18} /> Subtitle Translation & Display Mode (Autonomous Speech ID)
          </h3>
          <div className="inline-controls">
            <select
              aria-label="Patient subtitle translation target"
              value={targetLanguage}
              onChange={(e) => setTargetLanguage(e.target.value)}
            >
              {languages.map((lang) => (
                <option key={lang.code} value={lang.code}>
                  Translate to: {lang.label} ({lang.code})
                </option>
              ))}
            </select>

            <select
              aria-label="Patient subtitle display mode"
              value={subtitleMode}
              onChange={(e) => setSubtitleMode(e.target.value)}
            >
              <option value="codemix">Original + Translated</option>
              <option value="target_lang">Selected Target Language</option>
              <option value="english">English</option>
            </select>
          </div>
        </div>
      </div>

      <div className="patient-grid">
        <div className="card">
          <h2>Availability Status</h2>
          <form onSubmit={handleSaveAvailability} className="stack-form">
            <label className="field-label">
              <span>Status</span>
              <select
                value={availabilityStatus}
                onChange={(e) => setAvailabilityStatus(e.target.value)}
              >
                <option value="AVAILABLE_NOW">AVAILABLE_NOW</option>
                <option value="BUSY">BUSY</option>
                <option value="REQUEST_CALLBACK">REQUEST_CALLBACK</option>
              </select>
            </label>

            <label className="field-label">
              <span>Note for Doctor</span>
              <input
                type="text"
                value={availabilityNote}
                onChange={(e) => setAvailabilityNote(e.target.value)}
                placeholder="Optional note"
              />
            </label>

            <button type="submit" className="btn btn-primary">
              Save Availability
            </button>
          </form>
        </div>

        <div className="card">
          <h2>
            <Calendar size={18} /> Follow-up Appointments
          </h2>
          {(dashboard.appointments || []).length === 0 ? (
            <p className="muted">No scheduled follow-up notes yet.</p>
          ) : (
            <div className="stack-list">
              {dashboard.appointments.map((apt) => (
                <div key={apt.id} className="info-tile">
                  <strong>{apt.appointmentDetails}</strong>
                  <div className="muted">
                    {apt.doctorName} · {apt.visitType}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="card">
        <h2>Consultations, Dual Consent, Live Subtitles & Approved Summaries</h2>
        <div className="stack-list">
          {(dashboard.callLogs || []).map((item) => {
            const dualActive =
              item.consentStatus === "GRANTED" &&
              item.doctorConsent === "GRANTED" &&
              item.patientConsent === "GRANTED";
            const activeOnThisCall = Boolean(
              item.callActive || String(inCallVisitId) === String(item.id)
            );

            return (
              <div key={item.id} className="visit-card">
                <div className="visit-header">
                  <div>
                    <strong>
                      {item.visitType} — {item.doctorName}
                    </strong>
                    <div className="muted">
                      Call/Visit: {item.status} · Doctor Consent: {item.doctorConsent} · Patient
                      Consent: {item.patientConsent} · Dual Consent: {item.consentStatus}
                    </div>
                  </div>
                  <div className="inline-controls">
                    {activeOnThisCall && (
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => handleHangup(item.id)}
                      >
                        <PhoneOff size={14} />
                        End Call
                      </button>
                    )}

                    <button
                      type="button"
                      className="btn btn-success btn-sm"
                      onClick={() => handlePatientGrantConsent(item.id)}
                    >
                      <ShieldCheck size={14} />
                      {item.patientConsent === "GRANTED"
                        ? "Patient Consent Active"
                        : item.patientConsent === "REVOKED"
                        ? "Re-Consent for SOAP"
                        : "Grant Recording Consent"}
                    </button>

                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => handlePatientRevokeConsent(item.id)}
                    >
                      <ShieldOff size={14} />
                      Revoke Consent (Keep Call)
                    </button>

                    <button
                      type="button"
                      className={`btn btn-sm ${isSpeaking ? "btn-danger" : "btn-primary"}`}
                      disabled={!dualActive}
                      onClick={() => handleTogglePatientMic(item.id)}
                    >
                      {isSpeaking ? <Square size={14} /> : <Mic size={14} />}
                      {isSpeaking ? "Stop Speaking" : "Speak for Subtitles"}
                    </button>

                    <button
                      type="button"
                      className="btn btn-danger btn-sm"
                      onClick={() => handleWithdrawConsent(item.id)}
                    >
                      <Trash2 size={14} />
                      Withdraw & Purge
                    </button>
                  </div>
                </div>

                {(item.subtitles || []).length > 0 && (
                  <div className="subtitle-feed">
                    {(item.subtitles || []).map((sub, idx) => (
                      <div key={idx} className="subtitle-row">
                        <div className="subtitle-meta">
                          <strong>{sub.speaker}</strong>
                          <span>Auto-Detected: {sub.detectedLanguage || "unknown"}</span>
                        </div>
                        <div className="subtitle-original">{renderSubtitleLine(sub)}</div>
                      </div>
                    ))}
                  </div>
                )}

                <div className="summary-box">
                  <div className="summary-label">
                    {item.isSummaryApproved ? (
                      <>
                        <CheckCircle size={15} /> Doctor-Approved Summary
                      </>
                    ) : (
                      "Pending Doctor Approval"
                    )}
                  </div>
                  <p>{item.summary}</p>
                  {item.isSummaryApproved && item.dialogueSummary && (
                    <div className="dialogue-summary-block">
                      <div className="summary-label">
                        <MessageSquareText size={14} /> Dialogue Summary (Doctor: / Patient:)
                      </div>
                      <pre className="dialogue-pre">{item.dialogueSummary}</pre>
                    </div>
                  )}
                  {item.isSummaryApproved && item.nextAppointment && (
                    <div className="muted">Next Appointment: {item.nextAppointment}</div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}