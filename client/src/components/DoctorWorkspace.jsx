import React, { useEffect, useRef, useState } from "react";
import {
  Mic,
  Square,
  Upload,
  CheckCircle2,
  XCircle,
  Trash2,
  Download,
  PhoneCall,
  PhoneOff,
  FileText,
  Languages,
  ShieldCheck,
  ShieldOff,
  MessageSquareText,
  AlertTriangle,
} from "lucide-react";
import { apiRequest, downloadPatientSoapArchive } from "../api.js";

const VISIT_TYPES = [
  "Primary Care Follow-up",
  "Acute Symptom Triage",
  "Chronic Disease Review",
  "Medication Reconciliation",
  "Mental Health Check-in",
];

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

export default function DoctorWorkspace({ doctor }) {
  const [patients, setPatients] = useState([]);
  const [visits, setVisits] = useState([]);
  const [languages, setLanguages] = useState(DEFAULT_LANGUAGES);
  const [selectedPatientId, setSelectedPatientId] = useState("");
  const [visitType, setVisitType] = useState(VISIT_TYPES[0]);
  const [activeVisit, setActiveVisit] = useState(null);
  const [targetLanguage, setTargetLanguage] = useState("en-IN");
  const [subtitleMode, setSubtitleMode] = useState("codemix");
  const [isRecording, setIsRecording] = useState(false);
  const [inVoiceCall, setInVoiceCall] = useState(false);
  const [statusMessage, setStatusMessage] = useState("");
  const [errorMessage, setErrorMessage] = useState("");
  const [soapForm, setSoapForm] = useState({
    subjective: "",
    objective: "",
    assessment: "",
    plan: "",
    dialogueSummary: "",
    patientSummary: "",
    nextAppointment: "",
  });

  const mediaRecorderRef = useRef(null);
  const chunksRef = useRef([]);
  const recordStreamRef = useRef(null);
  const callStreamRef = useRef(null);
  const pcRef = useRef(null);
  const remoteAudioRef = useRef(null);
  const appliedAnswerRef = useRef("");
  const appliedCandidateCountRef = useRef(0);
  const activeVisitIdRef = useRef("");

  useEffect(() => {
    activeVisitIdRef.current = activeVisit?._id || "";
  }, [activeVisit?._id]);

  function teardownLocalMediaAndPeer() {
    if (pcRef.current) {
      pcRef.current.close();
      pcRef.current = null;
    }
    if (callStreamRef.current) {
      callStreamRef.current.getTracks().forEach((t) => t.stop());
      callStreamRef.current = null;
    }
    if (remoteAudioRef.current) {
      remoteAudioRef.current.srcObject = null;
    }
    appliedAnswerRef.current = "";
    appliedCandidateCountRef.current = 0;
    setInVoiceCall(false);
  }

  function stopRecordingStream() {
    setIsRecording(false);
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
      mediaRecorderRef.current.stop();
    }
    if (recordStreamRef.current) {
      recordStreamRef.current.getTracks().forEach((t) => t.stop());
      recordStreamRef.current = null;
    }
  }

  function formatDialoguesFromTurns(turns = []) {
    return (turns || [])
      .filter((t) => t && (t.englishText || t.originalText))
      .map(
        (t) =>
          `${t.role === "Doctor" ? "Doctor" : "Patient"}: ${t.englishText || t.originalText}`
      )
      .join("\n");
  }

  function syncVisitState(visit) {
    setActiveVisit(visit);
    const note = visit?.soapFinal?.subjective ? visit.soapFinal : visit?.soapDraft || {};
    const computedDialogue =
      visit?.dialogueSummary || formatDialoguesFromTurns(visit?.dialogues || []);
    setSoapForm((prev) => ({
      subjective: note.subjective || "",
      objective: note.objective || "",
      assessment: note.assessment || "",
      plan: note.plan || "",
      dialogueSummary: computedDialogue,
      patientSummary: visit?.patientSummary ?? prev.patientSummary ?? "",
      nextAppointment: visit?.nextAppointment ?? prev.nextAppointment ?? "",
    }));
  }

  async function refreshWorkspace(preferredVisitId = null) {
    const [patientRes, visitRes] = await Promise.all([
      apiRequest("/visits/patients"),
      apiRequest("/visits"),
    ]);
    const loadedPatients = patientRes.patients || [];
    const loadedVisits = visitRes.visits || [];
    setPatients(loadedPatients);
    setVisits(loadedVisits);

    if (!selectedPatientId && loadedPatients.length > 0) {
      setSelectedPatientId(loadedPatients[0]._id);
    }

    const targetId = preferredVisitId || activeVisitIdRef.current;
    if (targetId) {
      const updated = loadedVisits.find((v) => v._id === targetId);
      if (updated) {
        if (!updated.callActive) {
          teardownLocalMediaAndPeer();
        }
        syncVisitState(updated);
      }
    }
  }

  useEffect(() => {
    apiRequest("/visits/languages")
      .then((res) => {
        if (Array.isArray(res.languages) && res.languages.length > 0) {
          setLanguages(res.languages);
        }
      })
      .catch(() => {});

    refreshWorkspace().catch((err) => setErrorMessage(err.message));

    return () => {
      teardownLocalMediaAndPeer();
      stopRecordingStream();
    };
  }, []);

  useEffect(() => {
    const timer = setInterval(() => {
      apiRequest("/visits")
        .then((res) => {
          const list = res.visits || [];
          setVisits(list);
          const currentId = activeVisitIdRef.current;
          if (!currentId) return;
          const current = list.find((v) => v._id === currentId);
          if (current) {
            if (!current.callActive && inVoiceCall) {
              teardownLocalMediaAndPeer();
              stopRecordingStream();
              setStatusMessage(
                "Call ended. Consented dialogue summary is ready in Doctor: / Patient: format."
              );
            }
            setActiveVisit((prev) => {
              if (!prev) return current;
              const prevSubCount = prev.subtitles?.length || 0;
              const nextSubCount = current.subtitles?.length || 0;
              const prevDlgCount = prev.dialogues?.length || 0;
              const nextDlgCount = current.dialogues?.length || 0;
              if (
                prev.status !== current.status ||
                prev.callActive !== current.callActive ||
                prev.consentStatus !== current.consentStatus ||
                prev.doctorConsent !== current.doctorConsent ||
                prev.patientConsent !== current.patientConsent ||
                prev.dialogueSummary !== current.dialogueSummary ||
                prevSubCount !== nextSubCount ||
                prevDlgCount !== nextDlgCount ||
                Boolean(prev.webrtcAnswer) !== Boolean(current.webrtcAnswer)
              ) {
                if (current.dialogueSummary) {
                  setSoapForm((form) => ({
                    ...form,
                    dialogueSummary: current.dialogueSummary,
                  }));
                }
                return current;
              }
              return prev;
            });
          }
        })
        .catch(() => {});
    }, 2500);
    return () => clearInterval(timer);
  }, [inVoiceCall]);

  useEffect(() => {
    const pc = pcRef.current;
    const answer = activeVisit?.webrtcAnswer;
    if (!pc || !answer || appliedAnswerRef.current === JSON.stringify(answer)) return;

    appliedAnswerRef.current = JSON.stringify(answer);
    pc.setRemoteDescription(new RTCSessionDescription(answer)).catch(() => {});
  }, [activeVisit?.webrtcAnswer]);

  useEffect(() => {
    const pc = pcRef.current;
    const candidates = activeVisit?.patientIceCandidates || [];
    if (!pc || !pc.remoteDescription || candidates.length <= appliedCandidateCountRef.current) {
      return;
    }

    const fresh = candidates.slice(appliedCandidateCountRef.current);
    appliedCandidateCountRef.current = candidates.length;
    fresh.forEach((cand) => {
      pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
    });
  }, [activeVisit?.patientIceCandidates]);

  async function handleCreateVisit(e) {
    e.preventDefault();
    setErrorMessage("");
    setStatusMessage("");
    try {
      const res = await apiRequest("/visits", {
        method: "POST",
        body: JSON.stringify({ patientId: selectedPatientId, visitType }),
      });
      setStatusMessage("New consultation visit created.");
      await refreshWorkspace(res.visit._id);
      syncVisitState(res.visit);
    } catch (err) {
      setErrorMessage(err.message);
    }
  }

  async function handleGrantOrReconsent() {
    if (!activeVisit) return;
    setErrorMessage("");
    try {
      const res = await apiRequest(`/visits/${activeVisit._id}/consent/grant`, {
        method: "POST",
      });
      syncVisitState(res.visit);
      await refreshWorkspace(res.visit._id);
      setStatusMessage(
        res.visit.consentStatus === "GRANTED"
          ? "Dual consent active on both Doctor and Patient sides. Transcription & SOAP capture enabled."
          : "Doctor consent recorded/re-enabled. Awaiting Patient consent for active dual-consent capture."
      );
    } catch (err) {
      setErrorMessage(err.message);
    }
  }

  async function handleRevokeConsentMidCall() {
    if (!activeVisit) return;
    setErrorMessage("");
    try {
      const res = await apiRequest(`/visits/${activeVisit._id}/consent/revoke`, {
        method: "POST",
      });
      syncVisitState(res.visit);
      await refreshWorkspace(res.visit._id);
      setStatusMessage(
        "Recording/SOAP consent revoked. Voice call stays connected while unconsented/draft SOAP & transcription buffers are purged."
      );
    } catch (err) {
      setErrorMessage(err.message);
    }
  }

  async function handleWithdrawConsent() {
    if (!activeVisit) return;
    setErrorMessage("");
    try {
      stopRecordingStream();
      teardownLocalMediaAndPeer();
      await apiRequest(`/visits/${activeVisit._id}/consent/withdraw`, {
        method: "POST",
      });
      setActiveVisit(null);
      setStatusMessage("Consent withdrawn; visit data and audit logs purged.");
      await refreshWorkspace(null);
    } catch (err) {
      setErrorMessage(err.message);
    }
  }

  async function handleStartCall() {
    if (!activeVisit) return;
    setErrorMessage("");
    try {
      const localStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      callStreamRef.current = localStream;

      const pc = new RTCPeerConnection(RTC_CONFIG);
      pcRef.current = pc;
      appliedAnswerRef.current = "";
      appliedCandidateCountRef.current = 0;

      localStream.getTracks().forEach((track) => pc.addTrack(track, localStream));

      pc.ontrack = (event) => {
        if (remoteAudioRef.current && event.streams[0]) {
          remoteAudioRef.current.srcObject = event.streams[0];
        }
      };

      pc.onicecandidate = (event) => {
        if (event.candidate) {
          apiRequest(`/visits/${activeVisit._id}/call/ice`, {
            method: "POST",
            body: JSON.stringify({ candidate: event.candidate }),
          }).catch(() => {});
        }
      };

      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);

      const res = await apiRequest(`/visits/${activeVisit._id}/call/start`, {
        method: "POST",
        body: JSON.stringify({ offer }),
      });
      setInVoiceCall(true);
      syncVisitState(res.visit);
      setStatusMessage("WebRTC voice call started. Confirm recording/SOAP consent on both sides.");
    } catch (err) {
      teardownLocalMediaAndPeer();
      setErrorMessage(err.message || "Could not start WebRTC call");
    }
  }

  async function handleHangupCall() {
    if (!activeVisit) return;
    stopRecordingStream();
    teardownLocalMediaAndPeer();
    try {
      const res = await apiRequest(`/visits/${activeVisit._id}/call/hangup`, {
        method: "POST",
      });
      syncVisitState(res.visit);
      await refreshWorkspace(res.visit._id);
      setStatusMessage(
        "Voice call ended across both portals. Role-labeled Doctor:/Patient: summary generated for consented turns."
      );
    } catch (err) {
      setErrorMessage(err.message);
    }
  }

  async function sendSubtitleChunk(blob) {
    if (!activeVisit || !blob || blob.size === 0) return;
    const formData = new FormData();
    formData.append("audio", blob, "chunk.webm");
    formData.append("speaker", "Doctor");
    formData.append("languageCode", "unknown");
    formData.append("targetLanguage", targetLanguage);
    formData.append("mode", subtitleMode);
    formData.append("timestampMs", String(Date.now()));

    const res = await apiRequest(`/visits/${activeVisit._id}/subtitle-chunk`, {
      method: "POST",
      body: formData,
    });
    if (res.stored === false) {
      setStatusMessage("Consent inactive: audio processed in RAM only and not stored.");
      return;
    }
    if (res.visit) {
      setActiveVisit(res.visit);
      if (res.visit.dialogueSummary) {
        setSoapForm((prev) => ({ ...prev, dialogueSummary: res.visit.dialogueSummary }));
      }
    }
  }

  async function handleToggleRecording() {
    if (!activeVisit) return;
    setErrorMessage("");

    if (isRecording) {
      stopRecordingStream();
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      recordStreamRef.current = stream;
      chunksRef.current = [];

      const recorder = new MediaRecorder(stream);
      mediaRecorderRef.current = recorder;

      recorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) {
          chunksRef.current.push(event.data);
          sendSubtitleChunk(event.data).catch((err) => setErrorMessage(err.message));
        }
      };

      recorder.onstop = async () => {
        const fullBlob = new Blob(chunksRef.current, { type: recorder.mimeType || "audio/webm" });
        if (fullBlob.size > 0) {
          await processFullAudioBlob(fullBlob, "consultation.webm");
        }
      };

      recorder.start(3500);
      setIsRecording(true);
      setStatusMessage("Live Doctor audio capture running with autonomous language identification.");
    } catch (err) {
      setErrorMessage(err.message || "Microphone access denied");
    }
  }

  async function processFullAudioBlob(blob, filename = "upload.webm") {
    if (!activeVisit) return;
    setErrorMessage("");
    setStatusMessage("Running transcription, translation, dialogue summary, and grounded SOAP draft...");
    const formData = new FormData();
    formData.append("audio", blob, filename);
    formData.append("speaker", "Doctor");
    formData.append("languageCode", "unknown");
    formData.append("targetLanguage", targetLanguage);

    const res = await apiRequest(`/visits/${activeVisit._id}/process-audio`, {
      method: "POST",
      body: formData,
    });
    if (res.stored === false) {
      setStatusMessage("Consent was not active; zero transcript or SOAP data was stored.");
      return;
    }
    syncVisitState(res.visit);
    await refreshWorkspace(res.visit._id);
    setStatusMessage("SOAP draft and Doctor/Patient dialogue summary ready for review.");
  }

  async function handleFileUpload(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      await processFullAudioBlob(file, file.name);
    } catch (err) {
      setErrorMessage(err.message);
    } finally {
      e.target.value = "";
    }
  }

  async function handleReviewDecision(decision) {
    if (!activeVisit) return;
    setErrorMessage("");
    try {
      const res = await apiRequest(`/visits/${activeVisit._id}/review`, {
        method: "POST",
        body: JSON.stringify({
          decision,
          soapFinal: {
            subjective: soapForm.subjective,
            objective: soapForm.objective,
            assessment: soapForm.assessment,
            plan: soapForm.plan,
          },
          patientSummary: soapForm.patientSummary,
          nextAppointment: soapForm.nextAppointment,
        }),
      });
      syncVisitState(res.visit);
      await refreshWorkspace(res.visit._id);
      setStatusMessage(
        decision === "APPROVED"
          ? "SOAP note approved and published to patient summary."
          : "SOAP draft marked as rejected."
      );
    } catch (err) {
      setErrorMessage(err.message);
    }
  }

  async function handleExportArchive() {
    const pid = activeVisit?.patientId?._id || selectedPatientId;
    const pcode = activeVisit?.patientId?.patientCode || "patient";
    if (!pid) return;
    try {
      await downloadPatientSoapArchive(pid, pcode);
    } catch (err) {
      setErrorMessage(err.message);
    }
  }

  const doctorConsentState = activeVisit?.doctorConsent || "PENDING";
  const patientConsentState = activeVisit?.patientConsent || "PENDING";
  const dualConsentActive =
    activeVisit?.consentStatus === "GRANTED" &&
    doctorConsentState === "GRANTED" &&
    patientConsentState === "GRANTED";
  const callIsActive = Boolean(activeVisit?.callActive || inVoiceCall);
  const verifyFlags = activeVisit?.soapDraft?.verifyFlags || [];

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

  return (
    <div className="workspace-grid">
      <audio ref={remoteAudioRef} autoPlay playsInline />

      <aside className="sidebar-panel">
        <div className="card">
          <h2>New Consultation</h2>
          <form onSubmit={handleCreateVisit} className="stack-form">
            <label className="field-label">
              <span>Patient</span>
              <select
                value={selectedPatientId}
                onChange={(e) => setSelectedPatientId(e.target.value)}
              >
                {patients.map((p) => (
                  <option key={p._id} value={p._id}>
                    {p.patientCode} · {p.name} · {p.availabilityStatus}
                  </option>
                ))}
              </select>
            </label>

            <label className="field-label">
              <span>Visit Type</span>
              <select value={visitType} onChange={(e) => setVisitType(e.target.value)}>
                {VISIT_TYPES.map((vt) => (
                  <option key={vt} value={vt}>
                    {vt}
                  </option>
                ))}
              </select>
            </label>

            <button type="submit" className="btn btn-primary full-width">
              Start Visit Session
            </button>
          </form>
        </div>

        <div className="card">
          <div className="card-head-row">
            <h2>Recent Visits</h2>
            <button type="button" className="btn btn-sm btn-ghost" onClick={handleExportArchive}>
              <Download size={14} />
              SOAP Archive
            </button>
          </div>
          <div className="visit-list">
            {visits.map((v) => (
              <button
                key={v._id}
                type="button"
                className={`visit-item ${activeVisit?._id === v._id ? "selected" : ""}`}
                onClick={() => syncVisitState(v)}
              >
                <div className="visit-item-top">
                  <strong>{v.patientId?.name || "Patient"}</strong>
                  <span className={`badge badge-${v.status.toLowerCase()}`}>{v.status}</span>
                </div>
                <div className="visit-item-sub">
                  {v.visitType} · Dual Consent: {v.consentStatus}
                </div>
              </button>
            ))}
          </div>
        </div>
      </aside>

      <section className="main-panel">
        {statusMessage && <div className="alert-info">{statusMessage}</div>}
        {errorMessage && <div className="alert-error">{errorMessage}</div>}

        {!activeVisit ? (
          <div className="card empty-state">
            <FileText size={32} />
            <h3>Select or create a visit</h3>
            <p>Choose a patient on the left to start a consultation session.</p>
          </div>
        ) : (
          <>
            <div className="card">
              <div className="visit-header">
                <div>
                  <h2>
                    {activeVisit.patientId?.name} ({activeVisit.patientId?.patientCode})
                  </h2>
                  <p className="muted">
                    {activeVisit.visitType} · Auto Language Detection Active · Doctor:{" "}
                    {activeVisit.doctorId?.name || doctor.name}
                  </p>
                </div>
                <div className="status-group">
                  <span className="badge">Doctor Consent: {doctorConsentState}</span>
                  <span className="badge">Patient Consent: {patientConsentState}</span>
                  <span
                    className={`badge ${dualConsentActive ? "badge-granted" : "badge-pending"}`}
                  >
                    SOAP Capture: {dualConsentActive ? "ACTIVE" : "PAUSED / ZERO-STORAGE"}
                  </span>
                  {Number(activeVisit.qualityScore || 0) > 0 && (
                    <span className="badge">Quality: {activeVisit.qualityScore}/100</span>
                  )}
                  {Number(activeVisit.generationTimeMs || 0) > 0 && (
                    <span className="badge">
                      Latency: {(activeVisit.generationTimeMs / 1000).toFixed(1)}s (
                      {activeVisit.withinLatencySla !== false ? "<=90s SLA" : "Over 90s"})
                    </span>
                  )}
                  <span className={`badge badge-${activeVisit.status.toLowerCase()}`}>
                    {activeVisit.status}
                  </span>
                </div>
              </div>

              <div className="action-bar">
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={handleStartCall}
                  disabled={callIsActive}
                >
                  <PhoneCall size={15} />
                  {callIsActive ? "Voice Call Connected" : "Start Voice Call"}
                </button>

                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={handleHangupCall}
                  disabled={!callIsActive && activeVisit.status !== "CALL_RINGING"}
                >
                  <PhoneOff size={15} />
                  End Voice Call
                </button>

                <button
                  type="button"
                  className="btn btn-success"
                  onClick={handleGrantOrReconsent}
                >
                  <ShieldCheck size={15} />
                  {doctorConsentState === "GRANTED"
                    ? "Doctor Consent Active"
                    : doctorConsentState === "REVOKED"
                    ? "Doctor Re-Consent"
                    : "Grant Doctor Consent"}
                </button>

                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={handleRevokeConsentMidCall}
                >
                  <ShieldOff size={15} />
                  Revoke Recording Consent (Keep Call)
                </button>

                <button
                  type="button"
                  className="btn btn-danger"
                  onClick={handleWithdrawConsent}
                >
                  <Trash2 size={15} />
                  Withdraw & Purge Visit
                </button>
              </div>
            </div>

            {activeVisit.aiFallbackUsed && (
              <div className="alert-info">
                <strong>Fallback Path Used (R11):</strong>{" "}
                {activeVisit.fallbackReason ||
                  "Resilient clinical fallback generated without blocking clinician review."}
              </div>
            )}

            {verifyFlags.length > 0 && (
              <div className="card">
                <h3>
                  <AlertTriangle size={18} /> Uncertainty & Verification Flags for Clinician Review (R6)
                </h3>
                <ul className="stack-list">
                  {verifyFlags.map((flag, i) => (
                    <li key={i} className="info-tile">
                      {flag}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <div className="card">
              <div className="card-head-row">
                <h3>
                  <Languages size={18} /> Live Multilingual Subtitles & Language Switcher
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

                  <button
                    type="button"
                    className={`btn ${isRecording ? "btn-danger" : "btn-primary"}`}
                    disabled={!dualConsentActive}
                    onClick={handleToggleRecording}
                  >
                    {isRecording ? <Square size={15} /> : <Mic size={15} />}
                    {isRecording ? "Stop & Generate SOAP" : "Live Mic Capture"}
                  </button>

                  <label className="btn btn-secondary upload-btn">
                    <Upload size={15} />
                    Upload Audio
                    <input
                      type="file"
                      accept="audio/*"
                      disabled={!dualConsentActive}
                      onChange={handleFileUpload}
                      hidden
                    />
                  </label>
                </div>
              </div>

              {(activeVisit.detectedLanguages || []).length > 0 && (
                <div className="lang-tags">
                  {(activeVisit.detectedLanguages || []).map((code) => (
                    <span key={code} className="badge">
                      Detected: {code}
                    </span>
                  ))}
                </div>
              )}

              <div className="subtitle-feed">
                {(activeVisit.subtitles || []).length === 0 ? (
                  <div className="muted">
                    No active consented subtitles stored. Both Doctor and Patient consent must be
                    active to record subtitles or SOAP notes.
                  </div>
                ) : (
                  (activeVisit.subtitles || []).map((sub, idx) => (
                    <div key={idx} className="subtitle-row">
                      <div className="subtitle-meta">
                        <strong>{sub.speaker}</strong>
                        <span>
                          Auto-Lang: {sub.detectedLanguage || "unknown"} →{" "}
                          {sub.targetLanguage || targetLanguage}
                        </span>
                      </div>
                      <div className="subtitle-original">{renderSubtitleLine(sub)}</div>
                    </div>
                  ))
                )}
              </div>
            </div>

            <div className="card">
              <div className="card-head-row">
                <h3>
                  <MessageSquareText size={18} /> Role-Labeled Dialogue Summary (Read-Only Record)
                </h3>
                <span className="badge">Non-Editable</span>
              </div>
              <textarea
                rows={4}
                readOnly
                aria-readonly="true"
                placeholder={"Doctor: ...\nPatient: ..."}
                value={soapForm.dialogueSummary}
              />
            </div>

            <div className="card">
              <div className="card-head-row">
                <h3>Doctor SOAP Review & Approval (Editable English SOAP)</h3>
                <div className="inline-controls">
                  <button
                    type="button"
                    className="btn btn-danger"
                    onClick={() => handleReviewDecision("REJECTED")}
                  >
                    <XCircle size={15} />
                    Reject
                  </button>
                  <button
                    type="button"
                    className="btn btn-success"
                    onClick={() => handleReviewDecision("APPROVED")}
                  >
                    <CheckCircle2 size={15} />
                    Approve & Publish
                  </button>
                </div>
              </div>

              <div className="soap-grid">
                <label className="field-label">
                  <span>Subjective (S)</span>
                  <textarea
                    rows={3}
                    value={soapForm.subjective}
                    onChange={(e) => setSoapForm({ ...soapForm, subjective: e.target.value })}
                  />
                </label>

                <label className="field-label">
                  <span>Objective (O)</span>
                  <textarea
                    rows={3}
                    value={soapForm.objective}
                    onChange={(e) => setSoapForm({ ...soapForm, objective: e.target.value })}
                  />
                </label>

                <label className="field-label">
                  <span>Assessment (A)</span>
                  <textarea
                    rows={3}
                    value={soapForm.assessment}
                    onChange={(e) => setSoapForm({ ...soapForm, assessment: e.target.value })}
                  />
                </label>

                <label className="field-label">
                  <span>Plan (P)</span>
                  <textarea
                    rows={3}
                    value={soapForm.plan}
                    onChange={(e) => setSoapForm({ ...soapForm, plan: e.target.value })}
                  />
                </label>
              </div>

              <div className="soap-grid">
                <label className="field-label">
                  <span>Patient Summary (Shown after Doctor Approval)</span>
                  <textarea
                    rows={2}
                    value={soapForm.patientSummary}
                    onChange={(e) => setSoapForm({ ...soapForm, patientSummary: e.target.value })}
                  />
                </label>

                <label className="field-label">
                  <span>Next Appointment</span>
                  <input
                    type="text"
                    value={soapForm.nextAppointment}
                    onChange={(e) =>
                      setSoapForm({ ...soapForm, nextAppointment: e.target.value })
                    }
                  />
                </label>
              </div>
            </div>
          </>
        )}
      </section>
    </div>
  );
}