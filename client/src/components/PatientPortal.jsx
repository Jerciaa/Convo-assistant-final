import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  PhoneCall,
  PhoneOff,
  ShieldCheck,
  ShieldOff,
  Trash2,
  Languages,
  Calendar,
  FileCheck2,
  UserCheck,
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

export default function PatientPortal({ patient: initialPatient }) {
  const [patient, setPatient] = useState(initialPatient || null);
  const [callLogs, setCallLogs] = useState([]);
  const [appointments, setAppointments] = useState([]);
  const [languages, setLanguages] = useState(DEFAULT_LANGUAGES);
  const [selectedCallId, setSelectedCallId] = useState("");
  const [targetLanguage, setTargetLanguage] = useState("en-IN");
  const [subtitleMode, setSubtitleMode] = useState("codemix");
  const [availabilityStatus, setAvailabilityStatus] = useState(
    initialPatient?.availabilityStatus || "AVAILABLE_NOW"
  );
  const [availabilityNote, setAvailabilityNote] = useState(
    initialPatient?.availabilityNote || ""
  );
  const [inVoiceCall, setInVoiceCall] = useState(false);
  const [busyAction, setBusyAction] = useState("");
  const [statusMessage, setStatusMessage] = useState("");
  const [errorMessage, setErrorMessage] = useState("");

  const callStreamRef = useRef(null);
  const pcRef = useRef(null);
  const remoteAudioRef = useRef(null);
  const mediaRecorderRef = useRef(null);
  const chunkIntervalRef = useRef(null);
  const appliedOfferRef = useRef("");
  const appliedCandidateCountRef = useRef(0);
  const selectedCallIdRef = useRef("");
  const inVoiceCallRef = useRef(false);

  useEffect(() => {
    selectedCallIdRef.current = selectedCallId || "";
  }, [selectedCallId]);

  useEffect(() => {
    inVoiceCallRef.current = inVoiceCall;
  }, [inVoiceCall]);

  const stopSubtitleRecorder = useCallback(() => {
    if (chunkIntervalRef.current) {
      clearInterval(chunkIntervalRef.current);
      chunkIntervalRef.current = null;
    }
    if (
      mediaRecorderRef.current &&
      mediaRecorderRef.current.state !== "inactive"
    ) {
      try {
        mediaRecorderRef.current.stop();
      } catch {
        // Ignore recorder stop errors
      }
    }
    mediaRecorderRef.current = null;
  }, []);

  const teardownVoiceCall = useCallback(() => {
    stopSubtitleRecorder();
    if (pcRef.current) {
      pcRef.current.close();
      pcRef.current = null;
    }
    if (callStreamRef.current) {
      callStreamRef.current.getTracks().forEach((track) => track.stop());
      callStreamRef.current = null;
    }
    if (remoteAudioRef.current) {
      remoteAudioRef.current.srcObject = null;
    }
    appliedOfferRef.current = "";
    appliedCandidateCountRef.current = 0;
    setInVoiceCall(false);
  }, [stopSubtitleRecorder]);

  const activeCall =
    callLogs.find((c) => String(c.id) === String(selectedCallId)) ||
    callLogs[0] ||
    null;

  const patientConsentState = activeCall?.patientConsent || "PENDING";
  const doctorConsentState = activeCall?.doctorConsent || "PENDING";
  const dualConsentActive = Boolean(
    activeCall &&
      activeCall.consentStatus === "GRANTED" &&
      doctorConsentState === "GRANTED" &&
      patientConsentState === "GRANTED"
  );
  const callIsActive = Boolean(activeCall?.callActive || inVoiceCall);

  const sendPatientSubtitleChunk = useCallback(
    async (visitId, blob) => {
      if (!visitId || !blob || blob.size === 0) return;
      if (!dualConsentActive) return;

      const formData = new FormData();
      formData.append("audio", blob, "patient-turn.webm");
      formData.append("speaker", "Patient");
      formData.append("languageCode", "unknown");
      formData.append("targetLanguage", targetLanguage);
      formData.append("mode", subtitleMode);
      formData.append("timestampMs", String(Date.now()));

      try {
        const res = await apiRequest(
          `/patient-portal/visits/${visitId}/subtitle-chunk`,
          {
            method: "POST",
            body: formData,
          }
        );
        if (res?.stored === false) return;
        if (Array.isArray(res?.subtitles)) {
          setCallLogs((prev) =>
            prev.map((item) =>
              String(item.id) === String(visitId)
                ? {
                    ...item,
                    subtitles: res.subtitles,
                    dialogues: res.dialogues || item.dialogues,
                    detectedLanguages:
                      res.detectedLanguages || item.detectedLanguages,
                  }
                : item
            )
          );
        }
      } catch {
        // Ignore single-chunk upload errors
      }
    },
    [dualConsentActive, targetLanguage, subtitleMode]
  );

  const startStreamSubtitleRecorder = useCallback(
    (visitId, stream) => {
      stopSubtitleRecorder();
      if (!stream || typeof MediaRecorder === "undefined") return;

      const mimeType = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
        ? "audio/webm;codecs=opus"
        : "audio/webm";
      const recorder = new MediaRecorder(stream, { mimeType });
      mediaRecorderRef.current = recorder;

      recorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0 && dualConsentActive) {
          sendPatientSubtitleChunk(visitId, event.data);
        }
      };

      recorder.start();
      chunkIntervalRef.current = setInterval(() => {
        if (
          mediaRecorderRef.current &&
          mediaRecorderRef.current.state === "recording"
        ) {
          mediaRecorderRef.current.requestData();
        }
      }, 3500);
    },
    [stopSubtitleRecorder, dualConsentActive, sendPatientSubtitleChunk]
  );

  const loadDashboard = useCallback(async () => {
    const data = await apiRequest("/patient-portal/dashboard");
    if (data.patient) {
      setPatient(data.patient);
      setAvailabilityStatus(data.patient.availabilityStatus || "AVAILABLE_NOW");
      setAvailabilityNote(data.patient.availabilityNote || "");
    }
    const logs = Array.isArray(data.callLogs) ? data.callLogs : [];
    setCallLogs(logs);
    setAppointments(Array.isArray(data.appointments) ? data.appointments : []);

    const currentId = selectedCallIdRef.current;
    if (currentId) {
      const match = logs.find((item) => String(item.id) === String(currentId));
      if (match && !match.callActive && inVoiceCallRef.current) {
        teardownVoiceCall();
        setStatusMessage("Call cut. Both portals are now disconnected.");
      }
    } else if (logs.length > 0) {
      setSelectedCallId(String(logs[0].id));
    }
  }, [teardownVoiceCall]);

  useEffect(() => {
    apiRequest("/patient-portal/languages")
      .then((res) => {
        if (Array.isArray(res.languages) && res.languages.length > 0) {
          setLanguages(res.languages);
        }
      })
      .catch(() => {});

    loadDashboard().catch((err) => setErrorMessage(err.message));

    return () => {
      teardownVoiceCall();
    };
  }, [loadDashboard, teardownVoiceCall]);

  useEffect(() => {
    const timer = setInterval(() => {
      loadDashboard().catch(() => {});
    }, 2500);
    return () => clearInterval(timer);
  }, [loadDashboard]);

  // Keep live subtitle chunk capture synced with active call + dual consent state
  useEffect(() => {
    if (!activeCall?.id || !callIsActive || !dualConsentActive) {
      stopSubtitleRecorder();
      return;
    }
    if (
      callStreamRef.current &&
      (!mediaRecorderRef.current || mediaRecorderRef.current.state === "inactive")
    ) {
      startStreamSubtitleRecorder(activeCall.id, callStreamRef.current);
    }
  }, [
    activeCall?.id,
    callIsActive,
    dualConsentActive,
    startStreamSubtitleRecorder,
    stopSubtitleRecorder,
  ]);

  // Apply WebRTC offer & ICE candidates from doctor when call becomes active
  useEffect(() => {
    if (!activeCall?.callActive || !pcRef.current) return;
    const offer = activeCall.webrtcOffer;
    const offerKey = offer ? JSON.stringify(offer) : "";
    if (offer && appliedOfferRef.current !== offerKey) {
      appliedOfferRef.current = offerKey;
      pcRef.current
        .setRemoteDescription(new RTCSessionDescription(offer))
        .then(() => pcRef.current.createAnswer())
        .then((answer) => pcRef.current.setLocalDescription(answer).then(() => answer))
        .then((answer) =>
          apiRequest(`/patient-portal/visits/${activeCall.id}/answer`, {
            method: "POST",
            body: JSON.stringify({ answer }),
          })
        )
        .catch(() => {});
    }

    const candidates = activeCall.doctorIceCandidates || [];
    if (
      pcRef.current.remoteDescription &&
      candidates.length > appliedCandidateCountRef.current
    ) {
      const fresh = candidates.slice(appliedCandidateCountRef.current);
      appliedCandidateCountRef.current = candidates.length;
      fresh.forEach((cand) => {
        pcRef.current.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
      });
    }
  }, [activeCall]);

  async function startImmediateTwoWayVoice(visitId) {
    const localStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
      video: false,
    });
    callStreamRef.current = localStream;

    const pc = new RTCPeerConnection(RTC_CONFIG);
    pcRef.current = pc;
    appliedOfferRef.current = "";
    appliedCandidateCountRef.current = 0;

    localStream.getTracks().forEach((track) => pc.addTrack(track, localStream));

    pc.ontrack = (event) => {
      if (remoteAudioRef.current && event.streams[0]) {
        remoteAudioRef.current.srcObject = event.streams[0];
        remoteAudioRef.current.play().catch(() => {});
      }
    };

    pc.onicecandidate = (event) => {
      if (event.candidate) {
        apiRequest(`/patient-portal/visits/${visitId}/call/ice`, {
          method: "POST",
          body: JSON.stringify({ candidate: event.candidate }),
        }).catch(() => {});
      }
    };

    if (activeCall?.webrtcOffer) {
      appliedOfferRef.current = JSON.stringify(activeCall.webrtcOffer);
      await pc.setRemoteDescription(
        new RTCSessionDescription(activeCall.webrtcOffer)
      );
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      await apiRequest(`/patient-portal/visits/${visitId}/answer`, {
        method: "POST",
        body: JSON.stringify({ answer }),
      });
    } else {
      await apiRequest(`/patient-portal/visits/${visitId}/call/toggle`, {
        method: "POST",
        body: JSON.stringify({ active: true }),
      });
    }

    setInVoiceCall(true);
    if (dualConsentActive) {
      startStreamSubtitleRecorder(visitId, localStream);
    }
  }

  // Single merged Call / Cut Call button
  async function handleToggleCall() {
    if (!activeCall?.id || busyAction) return;
    setErrorMessage("");
    setBusyAction("call");

    const currentlyConnected = Boolean(activeCall.callActive || inVoiceCall);

    try {
      if (!currentlyConnected) {
        await startImmediateTwoWayVoice(activeCall.id);
        await loadDashboard();
        setStatusMessage("Call connected immediately. Two-way voice audio is live.");
      } else {
        teardownVoiceCall();
        await apiRequest(`/patient-portal/visits/${activeCall.id}/hangup`, {
          method: "POST",
        });
        await loadDashboard();
        setStatusMessage("Call cut for both Patient and Doctor portals.");
      }
    } catch (err) {
      if (!currentlyConnected) {
        teardownVoiceCall();
      }
      setErrorMessage(err.message || "Failed to update call state");
    } finally {
      setBusyAction("");
    }
  }

  // Merged Consent / Revoke / Re-Consent toggle independent of call connection
  async function handleToggleConsent() {
    if (!activeCall?.id || busyAction) return;
    setErrorMessage("");
    setBusyAction("consent");

    const shouldGrant = patientConsentState !== "GRANTED";
    const endpoint = shouldGrant ? "consent/grant" : "consent/revoke";

    try {
      await apiRequest(
        `/patient-portal/visits/${activeCall.id}/${endpoint}`,
        { method: "POST" }
      );
      if (!shouldGrant) {
        stopSubtitleRecorder();
        setStatusMessage(
          "Consent revoked. Voice call stays connected while transcript & SOAP storage is off (zero storage)."
        );
      } else {
        setStatusMessage(
          "Patient consent granted/re-enabled. Recording & subtitles run when both sides have consented."
        );
      }
      await loadDashboard();
    } catch (err) {
      setErrorMessage(err.message || "Failed to update consent");
    } finally {
      setBusyAction("");
    }
  }

  async function handleWithdrawVisit() {
    if (!activeCall?.id || busyAction) return;
    setErrorMessage("");
    setBusyAction("withdraw");
    try {
      teardownVoiceCall();
      await apiRequest(`/patient-portal/visits/${activeCall.id}/consent/withdraw`, {
        method: "POST",
      });
      setSelectedCallId("");
      setStatusMessage("Consent withdrawn and visit data purged.");
      await loadDashboard();
    } catch (err) {
      setErrorMessage(err.message || "Failed to withdraw consent");
    } finally {
      setBusyAction("");
    }
  }

  async function handleSaveAvailability(e) {
    e.preventDefault();
    setErrorMessage("");
    try {
      const res = await apiRequest("/patient-portal/availability", {
        method: "POST",
        body: JSON.stringify({ availabilityStatus, availabilityNote }),
      });
      if (res.patient) setPatient(res.patient);
      setStatusMessage("Availability updated.");
    } catch (err) {
      setErrorMessage(err.message || "Failed to save availability");
    }
  }

  function getTurnRoleLabel(sub) {
    const raw = String(sub?.speaker || sub?.role || sub?.label || "").toLowerCase();
    return raw === "doctor" ? "Doctor:" : "Patient:";
  }

  function renderSubtitleLine(sub) {
    if (subtitleMode === "english") {
      return sub.englishText || sub.translatedEnglish || sub.originalText || sub.text || "";
    }
    if (subtitleMode === "target_lang") {
      return sub.translatedText || sub.originalText || sub.text || "";
    }
    const primary = sub.originalText || sub.text || "";
    const secondary = sub.translatedText || sub.translatedEnglish || "";
    if (secondary && secondary !== primary) {
      return `${primary}  —  ${secondary}`;
    }
    return primary;
  }

  const visibleSubtitles = dualConsentActive ? activeCall?.subtitles || [] : [];

  return (
    <div className="workspace-grid">
      <audio ref={remoteAudioRef} autoPlay playsInline />

      <aside className="sidebar-panel">
        <div className="card">
          <h2>
            <UserCheck size={18} /> Patient Status
          </h2>
          <p className="muted">
            {patient?.name || "Patient"} ({patient?.patientCode || "PT"})
          </p>

          <form onSubmit={handleSaveAvailability} className="stack-form">
            <label className="field-label">
              <span>Availability</span>
              <select
                value={availabilityStatus}
                onChange={(e) => setAvailabilityStatus(e.target.value)}
              >
                <option value="AVAILABLE_NOW">Available Now</option>
                <option value="BUSY">Busy</option>
                <option value="REQUEST_CALLBACK">Request Callback</option>
              </select>
            </label>

            <label className="field-label">
              <span>Note</span>
              <input
                type="text"
                value={availabilityNote}
                onChange={(e) => setAvailabilityNote(e.target.value)}
                placeholder="Optional availability note"
              />
            </label>

            <button type="submit" className="btn btn-primary full-width">
              Save Availability
            </button>
          </form>
        </div>

        <div className="card">
          <h2>Consultation Calls</h2>
          <div className="visit-list">
            {callLogs.map((c) => (
              <button
                key={c.id}
                type="button"
                className={`visit-item ${
                  String(activeCall?.id) === String(c.id) ? "selected" : ""
                }`}
                onClick={() => setSelectedCallId(String(c.id))}
              >
                <div className="visit-item-top">
                  <strong>{c.doctorName}</strong>
                  <span className={`badge badge-${String(c.status || "").toLowerCase()}`}>
                    {c.callActive ? "IN CALL" : c.status}
                  </span>
                </div>
                <div className="visit-item-sub">
                  {c.visitType} · Consent: {c.consentStatus}
                </div>
              </button>
            ))}
          </div>
        </div>

        <div className="card">
          <h2>
            <Calendar size={18} /> Follow-Up Appointments
          </h2>
          {appointments.length === 0 ? (
            <p className="muted">No follow-up appointments recorded yet.</p>
          ) : (
            <ul className="stack-list">
              {appointments.map((apt) => (
                <li key={apt.id} className="info-tile">
                  <strong>{apt.doctorName}</strong> ({apt.visitType})
                  <div>{apt.appointmentDetails}</div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </aside>

      <section className="main-panel">
        {statusMessage && <div className="alert-info">{statusMessage}</div>}
        {errorMessage && <div className="alert-error">{errorMessage}</div>}

        {!activeCall ? (
          <div className="card empty-state">
            <h3>No consultation selected</h3>
            <p>Your consultation calls and live subtitles will appear here.</p>
          </div>
        ) : (
          <>
            <div className="card">
              <div className="visit-header">
                <div>
                  <h2>
                    {activeCall.doctorName} ({activeCall.doctorSpecialty})
                  </h2>
                  <p className="muted">
                    {activeCall.visitType} · Autonomous Per-Turn Language Detection
                  </p>
                </div>

                <div className="status-group">
                  <span className="badge">
                    Call: {callIsActive ? "CONNECTED" : "DISCONNECTED"}
                  </span>
                  <span className="badge">Patient Consent: {patientConsentState}</span>
                  <span className="badge">Doctor Consent: {doctorConsentState}</span>
                  <span
                    className={`badge ${
                      dualConsentActive ? "badge-granted" : "badge-pending"
                    }`}
                  >
                    SOAP Storage: {dualConsentActive ? "ACTIVE" : "ZERO STORAGE"}
                  </span>
                </div>
              </div>

              <div className="action-bar">
                {/* Single merged Call / Cut Call button */}
                <button
                  type="button"
                  className={`btn ${callIsActive ? "btn-danger" : "btn-secondary"}`}
                  onClick={handleToggleCall}
                  disabled={busyAction === "call"}
                >
                  {callIsActive ? <PhoneOff size={15} /> : <PhoneCall size={15} />}
                  {busyAction === "call"
                    ? callIsActive
                      ? "Cutting Call..."
                      : "Connecting..."
                    : callIsActive
                    ? "Cut Call"
                    : "Call"}
                </button>

                {/* Merged Consent / Revoke / Re-Consent toggle independent of call connection */}
                <button
                  type="button"
                  className={`btn ${
                    patientConsentState === "GRANTED" ? "btn-ghost" : "btn-success"
                  }`}
                  onClick={handleToggleConsent}
                  disabled={busyAction === "consent"}
                >
                  {patientConsentState === "GRANTED" ? (
                    <ShieldOff size={15} />
                  ) : (
                    <ShieldCheck size={15} />
                  )}
                  {busyAction === "consent"
                    ? "Updating Consent..."
                    : patientConsentState === "GRANTED"
                    ? "Revoke Consent"
                    : patientConsentState === "REVOKED"
                    ? "Re-Consent"
                    : "Grant Consent"}
                </button>

                <button
                  type="button"
                  className="btn btn-danger"
                  onClick={handleWithdrawVisit}
                  disabled={busyAction === "withdraw"}
                >
                  <Trash2 size={15} />
                  Withdraw & Purge
                </button>
              </div>
            </div>

            <div className="card">
              <div className="card-head-row">
                <h3>
                  <Languages size={18} /> Live Bidirectional Subtitles (Doctor & Patient)
                </h3>
                <div className="inline-controls">
                  <select
                    aria-label="Target subtitle translation language"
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
                    aria-label="Subtitle display mode"
                    value={subtitleMode}
                    onChange={(e) => setSubtitleMode(e.target.value)}
                  >
                    <option value="codemix">Original + Translated</option>
                    <option value="english">English Normalized</option>
                    <option value="target_lang">Selected Target Language</option>
                  </select>
                </div>
              </div>

              {(activeCall.detectedLanguages || []).length > 0 && dualConsentActive && (
                <div className="lang-tags">
                  {(activeCall.detectedLanguages || []).map((code) => (
                    <span key={code} className="badge">
                      Detected: {code}
                    </span>
                  ))}
                </div>
              )}

              <div className="subtitle-feed">
                {!dualConsentActive || visibleSubtitles.length === 0 ? (
                  <div className="muted">
                    {!dualConsentActive
                      ? "Consent is off: zero transcript or SOAP data is collected or stored while consent is pending or revoked."
                      : "No active subtitles yet. Spoken turns appear labeled as Doctor: or Patient:."}
                  </div>
                ) : (
                  visibleSubtitles.map((sub, idx) => {
                    const roleLabel = getTurnRoleLabel(sub);
                    return (
                      <div key={idx} className="subtitle-row">
                        <div className="subtitle-meta">
                          <strong>{roleLabel}</strong>
                          <span>
                            Auto-Lang: {sub.detectedLanguage || "unknown"} →{" "}
                            {sub.targetLanguage || targetLanguage}
                          </span>
                        </div>
                        <div className="subtitle-original">
                          <strong>{roleLabel}</strong> {renderSubtitleLine(sub)}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>

            <div className="card">
              <h3>
                <FileCheck2 size={18} /> Approved Visit Summary
              </h3>
              <p>{activeCall.summary}</p>
              {activeCall.isSummaryApproved && activeCall.dialogueSummary && (
                <pre className="info-tile" style={{ whiteSpace: "pre-wrap" }}>
                  {activeCall.dialogueSummary}
                </pre>
              )}
              {activeCall.nextAppointment && (
                <p className="muted">
                  <strong>Next Appointment:</strong> {activeCall.nextAppointment}
                </p>
              )}
            </div>
          </>
        )}
      </section>
    </div>
  );
}