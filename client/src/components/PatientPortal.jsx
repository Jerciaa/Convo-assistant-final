import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Mic,
  Square,
  PhoneCall,
  PhoneOff,
  ShieldCheck,
  ShieldOff,
  Languages,
  MessageSquareText,
  FileText,
  Download,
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

const AVAILABILITY_OPTIONS = ["AVAILABLE", "IN_CALL", "BUSY", "OFFLINE"];

const RTC_CONFIG = {
  iceServers: [
    { urls: "stun:stun.l.google.com:19302" },
    { urls: "stun:stun1.l.google.com:19302" },
  ],
};

function stripSpeakerPrefix(text) {
  return String(text || "").replace(/^(Doctor|Patient)\s*:\s*/i, "").trim();
}

export default function PatientPortal({ patient: initialPatient }) {
  const [patient, setPatient] = useState(initialPatient || null);
  const [visits, setVisits] = useState([]);
  const [languages, setLanguages] = useState(DEFAULT_LANGUAGES);
  const [selectedVisitId, setSelectedVisitId] = useState("");
  const [targetLanguage, setTargetLanguage] = useState(initialPatient?.language || "en-IN");
  const [subtitleMode, setSubtitleMode] = useState("codemix");
  const [availabilityStatus, setAvailabilityStatus] = useState(
    initialPatient?.availabilityStatus || "AVAILABLE"
  );
  const [availabilityNote, setAvailabilityNote] = useState(
    initialPatient?.availabilityNote || ""
  );
  const [isRecording, setIsRecording] = useState(false);
  const [inVoiceCall, setInVoiceCall] = useState(false);
  const [busyAction, setBusyAction] = useState("");
  const [statusMessage, setStatusMessage] = useState("");
  const [errorMessage, setErrorMessage] = useState("");

  const mediaRecorderRef = useRef(null);
  const recordStreamRef = useRef(null);
  const callStreamRef = useRef(null);
  const inboundStreamRef = useRef(null);
  const pcRef = useRef(null);
  const remoteAudioRef = useRef(null);
  const appliedOfferRef = useRef("");
  const appliedCandidateCountRef = useRef(0);
  const queuedCandidatesRef = useRef([]);
  const selectedVisitIdRef = useRef("");
  const inVoiceCallRef = useRef(false);

  useEffect(() => {
    selectedVisitIdRef.current = selectedVisitId;
  }, [selectedVisitId]);

  useEffect(() => {
    inVoiceCallRef.current = inVoiceCall;
  }, [inVoiceCall]);

  useEffect(() => {
    if (initialPatient?.language) {
      setTargetLanguage(initialPatient.language);
    }
    if (initialPatient) {
      setPatient((prev) => ({ ...(prev || {}), ...initialPatient }));
    }
  }, [initialPatient]);

  const stopRecordingStream = useCallback(() => {
    setIsRecording(false);
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
      try {
        mediaRecorderRef.current.stop();
      } catch {
        // Ignore recorder stop errors
      }
    }
    mediaRecorderRef.current = null;
    if (recordStreamRef.current) {
      recordStreamRef.current.getTracks().forEach((t) => t.stop());
      recordStreamRef.current = null;
    }
  }, []);

  const teardownCallMedia = useCallback(() => {
    if (pcRef.current) {
      try {
        pcRef.current.ontrack = null;
        pcRef.current.onicecandidate = null;
        pcRef.current.close();
      } catch {
        // Ignore peer connection close errors
      }
      pcRef.current = null;
    }
    if (callStreamRef.current) {
      callStreamRef.current.getTracks().forEach((t) => t.stop());
      callStreamRef.current = null;
    }
    if (inboundStreamRef.current) {
      inboundStreamRef.current.getTracks().forEach((t) => {
        try {
          inboundStreamRef.current.removeTrack(t);
        } catch {
          // Ignore track removal errors
        }
      });
    }
    if (remoteAudioRef.current) {
      remoteAudioRef.current.srcObject = null;
    }
    appliedOfferRef.current = "";
    appliedCandidateCountRef.current = 0;
    queuedCandidatesRef.current = [];
    inVoiceCallRef.current = false;
    setInVoiceCall(false);
  }, []);

  const sendPatientSignal = useCallback(async (visitId, type, payload = null) => {
    try {
      return await apiRequest(`/visits/${visitId}/signal`, {
        method: "POST",
        body: JSON.stringify({ type, payload, role: "patient" }),
      });
    } catch {
      if (type === "answer") {
        return apiRequest(`/patient-portal/visits/${visitId}/call/answer`, {
          method: "POST",
          body: JSON.stringify({ answer: payload }),
        });
      }
      if (type === "ice-candidate") {
        return apiRequest(`/patient-portal/visits/${visitId}/call/ice`, {
          method: "POST",
          body: JSON.stringify({ candidate: payload, role: "patient" }),
        });
      }
      if (type === "hangup" || type === "decline") {
        return apiRequest(`/patient-portal/visits/${visitId}/call/end`, {
          method: "POST",
        });
      }
      return null;
    }
  }, []);

  const activeVisit =
    visits.find((v) => String(v._id) === String(selectedVisitId)) || visits[0] || null;

  const flushQueuedIceCandidates = useCallback(async (pc) => {
    if (!pc || pc.signalingState === "closed" || !pc.remoteDescription || !pc.remoteDescription.type) {
      return;
    }
    while (queuedCandidatesRef.current.length > 0) {
      const cand = queuedCandidatesRef.current.shift();
      try {
        await pc.addIceCandidate(new RTCIceCandidate(cand));
      } catch {
        // Ignore stale candidate errors
      }
    }
  }, []);

  const applyRemoteOfferIfNeeded = useCallback(
    async (pc, visitId, offer) => {
      if (!pc || pc.signalingState === "closed" || !visitId || !offer) return;
      const serialized = JSON.stringify(offer);
      if (appliedOfferRef.current === serialized) return;

      appliedOfferRef.current = serialized;
      await pc.setRemoteDescription(new RTCSessionDescription(offer));
      await flushQueuedIceCandidates(pc);
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      await sendPatientSignal(visitId, "answer", pc.localDescription || answer);
    },
    [flushQueuedIceCandidates, sendPatientSignal]
  );

  const refreshPatientData = useCallback(
    async (preferredVisitId = null) => {
      const [meRes, langRes, visitRes] = await Promise.all([
        apiRequest("/patient-portal/me").catch(() => ({ patient: initialPatient })),
        apiRequest("/patient-portal/languages").catch(() => ({ languages: DEFAULT_LANGUAGES })),
        apiRequest("/patient-portal/visits").catch((err) => {
          const msg = String(err?.message || "").toLowerCase();
          if (msg.includes("not found")) {
            return { visits: [] };
          }
          throw err;
        }),
      ]);

      if (meRes?.patient) {
        setPatient((prev) => ({ ...(prev || {}), ...meRes.patient }));
        if (meRes.patient.availabilityStatus) {
          setAvailabilityStatus(meRes.patient.availabilityStatus);
        }
        if (typeof meRes.patient.availabilityNote === "string") {
          setAvailabilityNote(meRes.patient.availabilityNote);
        }
      }
      if (Array.isArray(langRes?.languages) && langRes.languages.length > 0) {
        setLanguages(langRes.languages);
      }

      const list = visitRes.visits || [];
      setVisits(list);
      const nextId =
        preferredVisitId ||
        selectedVisitIdRef.current ||
        (list[0]?._id ? String(list[0]._id) : "");
      if (nextId) {
        setSelectedVisitId(nextId);
        const current = list.find((v) => String(v._id) === String(nextId));
        if (current && current.callActive === false && inVoiceCallRef.current && !pcRef.current) {
          teardownCallMedia();
          stopRecordingStream();
        }
      }
    },
    [initialPatient, teardownCallMedia, stopRecordingStream]
  );

  useEffect(() => {
    refreshPatientData().catch((err) => setErrorMessage(err.message));
    return () => {
      stopRecordingStream();
      teardownCallMedia();
    };
  }, [refreshPatientData, stopRecordingStream, teardownCallMedia]);

  useEffect(() => {
    const timer = setInterval(() => {
      apiRequest("/patient-portal/visits")
        .then((res) => {
          const list = res.visits || [];
          setVisits(list);
          const curId = selectedVisitIdRef.current;
          const current = list.find((v) => String(v._id) === String(curId));
          if (
            current &&
            current.callActive === false &&
            inVoiceCallRef.current &&
            pcRef.current &&
            pcRef.current.connectionState !== "connecting"
          ) {
            teardownCallMedia();
            stopRecordingStream();
            setStatusMessage("Call ended.");
          }
        })
        .catch(() => {});
    }, 2000);
    return () => clearInterval(timer);
  }, [teardownCallMedia, stopRecordingStream]);

  useEffect(() => {
    const pc = pcRef.current;
    const offer = activeVisit?.webrtcOffer;
    if (!pc || !offer || !activeVisit?._id) return;

    applyRemoteOfferIfNeeded(pc, activeVisit._id, offer).catch((err) => {
      console.error("[Patient WebRTC Offer Error]", err);
    });
  }, [activeVisit?._id, activeVisit?.webrtcOffer, applyRemoteOfferIfNeeded]);

  useEffect(() => {
    const pc = pcRef.current;
    const candidates = activeVisit?.doctorIceCandidates || [];
    if (!pc || pc.signalingState === "closed" || candidates.length <= appliedCandidateCountRef.current) {
      return;
    }
    const fresh = candidates.slice(appliedCandidateCountRef.current);
    appliedCandidateCountRef.current = candidates.length;

    if (!pc.remoteDescription || !pc.remoteDescription.type) {
      queuedCandidatesRef.current.push(...fresh);
      return;
    }

    fresh.forEach((cand) => {
      pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
    });
  }, [activeVisit?.doctorIceCandidates]);

  async function handleSaveAvailability(e) {
    e.preventDefault();
    setErrorMessage("");
    setBusyAction("availability");
    try {
      const res = await apiRequest("/patient-portal/me/availability", {
        method: "PATCH",
        body: JSON.stringify({ availabilityStatus, availabilityNote }),
      });
      if (res.patient) setPatient((prev) => ({ ...(prev || {}), ...res.patient }));
      setStatusMessage("Availability status updated.");
    } catch (err) {
      setErrorMessage(err.message);
    } finally {
      setBusyAction("");
    }
  }

  async function handleTogglePatientConsent() {
    if (!activeVisit || busyAction) return;
    setErrorMessage("");
    setBusyAction("consent");
    const nextPatientConsent =
      activeVisit.patientConsent === "GRANTED" ? "REVOKED" : "GRANTED";

    if (nextPatientConsent !== "GRANTED") {
      stopRecordingStream();
    }

    try {
      const res = await apiRequest(`/visits/${activeVisit._id}/consent`, {
        method: "PATCH",
        body: JSON.stringify({
          patientConsent: nextPatientConsent,
          actorRole: "patient",
        }),
      });
      await refreshPatientData(activeVisit._id);
      if (nextPatientConsent === "GRANTED") {
        setStatusMessage(
          res.visit?.consentStatus === "GRANTED"
            ? "Dual consent active: subtitles and SOAP generation enabled."
            : "Patient consent granted; waiting for doctor consent."
        );
      } else {
        setStatusMessage(
          "Patient consent revoked: active call remains connected while unapproved transcript/SOAP buffers are purged (zero storage)."
        );
      }
    } catch (err) {
      setErrorMessage(err.message);
    } finally {
      setBusyAction("");
    }
  }

  async function answerPatientVoiceCall() {
    if (!activeVisit) return;
    const visitId = activeVisit._id;
    teardownCallMedia();

    const localStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
      video: false,
    });
    callStreamRef.current = localStream;

    const inboundStream = new MediaStream();
    inboundStreamRef.current = inboundStream;
    if (remoteAudioRef.current) {
      remoteAudioRef.current.srcObject = inboundStream;
      remoteAudioRef.current.muted = false;
      remoteAudioRef.current.volume = 1.0;
    }

    const pc = new RTCPeerConnection(RTC_CONFIG);
    pcRef.current = pc;
    appliedOfferRef.current = "";
    appliedCandidateCountRef.current = 0;
    queuedCandidatesRef.current = [];

    localStream.getAudioTracks().forEach((track) => {
      track.enabled = true;
      pc.addTrack(track, localStream);
    });

    pc.ontrack = (event) => {
      if (event.track) {
        inboundStream.addTrack(event.track);
      }
      if (event.streams && event.streams[0]) {
        event.streams[0].getAudioTracks().forEach((t) => {
          if (!inboundStream.getTracks().some((existing) => existing.id === t.id)) {
            inboundStream.addTrack(t);
          }
        });
      }
      if (remoteAudioRef.current) {
        remoteAudioRef.current.srcObject = inboundStream;
        remoteAudioRef.current.muted = false;
        remoteAudioRef.current.volume = 1.0;
        remoteAudioRef.current.play().catch(() => {});
      }
    };

    pc.onicecandidate = (event) => {
      if (event.candidate) {
        sendPatientSignal(visitId, "ice-candidate", event.candidate).catch(() => {});
      }
    };

    inVoiceCallRef.current = true;
    setInVoiceCall(true);

    let latestVisit = activeVisit;
    if (!latestVisit.webrtcOffer) {
      const freshRes = await apiRequest(`/patient-portal/visits/${visitId}`).catch(() => null);
      if (freshRes?.visit) {
        latestVisit = freshRes.visit;
      }
    }

    if (latestVisit?.webrtcOffer) {
      await applyRemoteOfferIfNeeded(pc, visitId, latestVisit.webrtcOffer);
      const existingCandidates = latestVisit.doctorIceCandidates || [];
      appliedCandidateCountRef.current = existingCandidates.length;
      for (const cand of existingCandidates) {
        await pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
      }
    }

    if (remoteAudioRef.current) {
      remoteAudioRef.current.play().catch(() => {});
    }

    await refreshPatientData(visitId);
    setStatusMessage("Connected to two-way consultation call.");
  }

  async function hangupPatientCall(reasonMessage = "Call ended.") {
    if (!activeVisit) return;
    const visitId = activeVisit._id;
    stopRecordingStream();
    teardownCallMedia();
    await sendPatientSignal(visitId, "hangup", null);
    await refreshPatientData(visitId);
    setStatusMessage(reasonMessage);
  }

  async function handleCallButtonClick() {
    if (!activeVisit || busyAction) return;
    setErrorMessage("");
    setBusyAction("call");

    try {
      if (inVoiceCallRef.current || inVoiceCall) {
        await hangupPatientCall("Call ended.");
      } else {
        await answerPatientVoiceCall();
      }
    } catch (err) {
      teardownCallMedia();
      setErrorMessage(err.message || "Call action failed");
    } finally {
      setBusyAction("");
    }
  }

  async function handleDeclineIncomingCall() {
    if (!activeVisit || busyAction) return;
    setErrorMessage("");
    setBusyAction("call");
    try {
      await hangupPatientCall("Incoming call declined.");
    } catch (err) {
      setErrorMessage(err.message || "Failed to decline call");
    } finally {
      setBusyAction("");
    }
  }

  async function sendPatientChunk(blob) {
    if (!activeVisit || !blob || blob.size === 0) return;
    const formData = new FormData();
    formData.append("audio", blob, "patient-chunk.webm");
    formData.append("speaker", "Patient");
    formData.append("role", "patient");
    formData.append("languageCode", "unknown");
    formData.append("targetLanguage", targetLanguage);
    formData.append("mode", subtitleMode);
    formData.append("timestampMs", String(Date.now()));

    const res = await apiRequest(`/visits/${activeVisit._id}/audio-chunk`, {
      method: "POST",
      body: formData,
    });
    if (res.stored === false) {
      setStatusMessage("Consent inactive: zero-storage mode active.");
      return;
    }
    if (res.visit) {
      setVisits((prev) =>
        prev.map((v) => (String(v._id) === String(res.visit._id) ? res.visit : v))
      );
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
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      recordStreamRef.current = stream;

      const mimeType = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"].find((t) =>
        MediaRecorder.isTypeSupported(t)
      );
      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream);
      mediaRecorderRef.current = recorder;

      recorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) {
          sendPatientChunk(event.data).catch((err) => setErrorMessage(err.message));
        }
      };

      recorder.start(3500);
      setIsRecording(true);
      setStatusMessage("Patient mic capture active with autonomous language detection.");
    } catch (err) {
      setErrorMessage(err.message || "Microphone access denied");
    }
  }

  async function handleDownloadSummary() {
    if (!activeVisit?._id) return;
    try {
      const token =
        localStorage.getItem("convo_assistant_final_token") ||
        localStorage.getItem("token") ||
        localStorage.getItem("authToken") ||
        localStorage.getItem("patientToken") ||
        "";
      const res = await fetch(`/api/patient-portal/visits/${activeVisit._id}/summary/download`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || "Summary not yet approved by doctor");
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `visit_${activeVisit._id}_summary.txt`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setErrorMessage(err.message);
    }
  }

  async function handleDownloadArchive() {
    try {
      const token =
        localStorage.getItem("convo_assistant_final_token") ||
        localStorage.getItem("token") ||
        localStorage.getItem("authToken") ||
        localStorage.getItem("patientToken") ||
        "";
      const res = await fetch("/api/patient-portal/soap-archive/download", {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || "Failed to download SOAP archive");
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${patient?.patientCode || "patient"}_soap_archive.txt`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setErrorMessage(err.message);
    }
  }

  const dualConsentActive = Boolean(
    activeVisit &&
      activeVisit.consentStatus === "GRANTED" &&
      activeVisit.doctorConsent === "GRANTED" &&
      activeVisit.patientConsent === "GRANTED"
  );
  const isIncomingRinging = Boolean(activeVisit?.callActive && !inVoiceCall);
  const callIsActive = Boolean(inVoiceCall || activeVisit?.callActive);
  const isApproved = activeVisit?.status === "APPROVED";
  const finalNote =
    activeVisit?.soapFinal?.subjective ? activeVisit.soapFinal : activeVisit?.soapDraft || {};

  function getTurnRoleLabel(sub) {
    const raw = String(sub?.speaker || sub?.role || sub?.label || "").toLowerCase();
    return raw === "patient" ? "Patient:" : "Doctor:";
  }

  function renderSubtitleLine(sub) {
    const orig = stripSpeakerPrefix(sub.originalText);
    const eng = stripSpeakerPrefix(sub.englishText);
    const trans = stripSpeakerPrefix(sub.translatedText);

    if (subtitleMode === "english") return eng || orig;
    if (subtitleMode === "target_lang") return trans || orig;
    if (trans && trans !== orig) {
      return `${orig}  —  ${trans}`;
    }
    return orig;
  }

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
                {AVAILABILITY_OPTIONS.map((opt) => (
                  <option key={opt} value={opt}>
                    {opt}
                  </option>
                ))}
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
              Update Availability
            </button>
          </form>
        </div>

        <div className="card">
          <div className="card-head-row">
            <h2>My Visits</h2>
            <button type="button" className="btn btn-sm btn-ghost" onClick={handleDownloadArchive}>
              <Download size={14} />
              Archive
            </button>
          </div>
          <div className="visit-list">
            {visits.map((v) => (
              <button
                key={v._id}
                type="button"
                className={`visit-item ${String(v._id) === String(activeVisit?._id) ? "selected" : ""}`}
                onClick={() => setSelectedVisitId(String(v._id))}
              >
                <div className="visit-item-top">
                  <strong>{v.visitType}</strong>
                  <span className={`badge badge-${String(v.status || "").toLowerCase()}`}>
                    {v.status}
                  </span>
                </div>
                <div className="visit-item-sub">
                  Doctor: {v.doctorId?.name || "Doctor"} · Consent: {v.consentStatus}
                </div>
              </button>
            ))}
          </div>
        </div>
      </aside>

      <section className="main-panel">
        {statusMessage && <div className="alert-info">{statusMessage}</div>}
        {errorMessage && <div className="alert-error">{errorMessage}</div>}

        {isIncomingRinging && activeVisit && (
          <div className="card incoming-call-banner" role="alert">
            <div>
              <strong>
                <PhoneCall size={16} /> Incoming Consultation Call — Ringing...
              </strong>
              <p className="muted">
                {activeVisit.doctorId?.name || "Doctor"} is calling for{" "}
                {activeVisit.visitType || "Consultation"}.
              </p>
            </div>
            <div className="action-bar">
              <button
                type="button"
                className="btn btn-success"
                onClick={handleCallButtonClick}
                disabled={busyAction === "call"}
              >
                <PhoneCall size={15} />
                Accept Call
              </button>
              <button
                type="button"
                className="btn btn-danger"
                onClick={handleDeclineIncomingCall}
                disabled={busyAction === "call"}
              >
                <PhoneOff size={15} />
                Decline
              </button>
            </div>
          </div>
        )}

        {!activeVisit ? (
          <div className="card empty-state">
            <FileText size={32} />
            <h3>No consultation visits yet</h3>
            <p>Your scheduled or active visits with your doctor will appear here.</p>
          </div>
        ) : (
          <>
            <div className="card">
              <div className="visit-header">
                <div>
                  <h2>{activeVisit.visitType}</h2>
                  <p className="muted">
                    Doctor: {activeVisit.doctorId?.name || "Doctor"} · Autonomous Language Detection
                  </p>
                </div>
                <div className="status-group">
                  <span className="badge">
                    {isIncomingRinging
                      ? "Call: RINGING"
                      : inVoiceCall
                      ? "Call: CONNECTED"
                      : "Call: IDLE"}
                  </span>
                  <span className="badge">
                    {activeVisit.patientConsent === "GRANTED" ? (
                      <ShieldCheck size={13} />
                    ) : (
                      <ShieldOff size={13} />
                    )}
                    Patient Consent: {activeVisit.patientConsent}
                  </span>
                  <span className="badge">
                    {activeVisit.doctorConsent === "GRANTED" ? (
                      <ShieldCheck size={13} />
                    ) : (
                      <ShieldOff size={13} />
                    )}
                    Doctor Consent: {activeVisit.doctorConsent}
                  </span>
                  <span className={`badge ${dualConsentActive ? "badge-granted" : "badge-pending"}`}>
                    {dualConsentActive ? "DUAL CONSENT ACTIVE" : "ZERO STORAGE"}
                  </span>
                </div>
              </div>

              <div className="action-bar">
                <button
                  type="button"
                  className={`btn ${callIsActive ? "btn-danger" : "btn-secondary"}`}
                  onClick={handleCallButtonClick}
                  disabled={busyAction === "call"}
                >
                  {inVoiceCall ? <PhoneOff size={15} /> : <PhoneCall size={15} />}
                  {inVoiceCall
                    ? "End Call"
                    : isIncomingRinging
                    ? "Accept Call"
                    : "Join / Answer Call"}
                </button>

                <button
                  type="button"
                  className={`btn ${
                    activeVisit.patientConsent === "GRANTED" ? "btn-ghost" : "btn-success"
                  }`}
                  onClick={handleTogglePatientConsent}
                  disabled={busyAction === "consent"}
                >
                  {activeVisit.patientConsent === "GRANTED" ? (
                    <ShieldOff size={15} />
                  ) : (
                    <ShieldCheck size={15} />
                  )}
                  {activeVisit.patientConsent === "GRANTED"
                    ? "Revoke My Consent"
                    : activeVisit.patientConsent === "REVOKED"
                    ? "Re-Grant Consent"
                    : "Grant My Consent"}
                </button>

                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={handleDownloadSummary}
                  disabled={!isApproved}
                >
                  <Download size={15} />
                  Download Approved Summary
                </button>
              </div>
            </div>

            <div className="card">
              <div className="card-head-row">
                <h3>
                  <Languages size={18} /> Live Subtitles
                </h3>
                <div className="inline-controls">
                  <select
                    aria-label="Subtitle language"
                    value={targetLanguage}
                    onChange={(e) => setTargetLanguage(e.target.value)}
                  >
                    {languages.map((lang) => (
                      <option key={lang.code} value={lang.code}>
                        {lang.label} ({lang.code})
                      </option>
                    ))}
                  </select>

                  <select
                    aria-label="Subtitle display mode"
                    value={subtitleMode}
                    onChange={(e) => setSubtitleMode(e.target.value)}
                  >
                    <option value="codemix">Original + Translated</option>
                    <option value="english">English</option>
                    <option value="target_lang">Selected Language</option>
                  </select>

                  <button
                    type="button"
                    className={`btn ${isRecording ? "btn-danger" : "btn-primary"}`}
                    disabled={!dualConsentActive}
                    onClick={handleToggleRecording}
                  >
                    {isRecording ? <Square size={15} /> : <Mic size={15} />}
                    {isRecording ? "Stop Mic" : "Speak (Live Mic)"}
                  </button>
                </div>
              </div>

              <div className="subtitle-feed">
                {!dualConsentActive || (activeVisit.subtitles || []).length === 0 ? (
                  <div className="muted">
                    {!dualConsentActive
                      ? "Zero-storage active: no transcript or SOAP data is stored while dual consent is not granted."
                      : "No live subtitles yet."}
                  </div>
                ) : (
                  (activeVisit.subtitles || []).map((sub, idx) => (
                    <div key={idx} className="subtitle-row">
                      <div className="subtitle-meta">
                        <strong>{getTurnRoleLabel(sub)}</strong>
                        <span>
                          Detected: {sub.detectedLanguage || "unknown"} →{" "}
                          {sub.targetLanguage || targetLanguage}
                        </span>
                      </div>
                      <div className="subtitle-original">
                        <strong>{getTurnRoleLabel(sub)}</strong> {renderSubtitleLine(sub)}
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>

            <div className="card">
              <div className="card-head-row">
                <h3>
                  <MessageSquareText size={18} /> Dialogue Summary
                </h3>
                <span className="badge">Read-Only</span>
              </div>
              <textarea
                rows={4}
                readOnly
                value={dualConsentActive ? activeVisit.dialogueSummary || "" : ""}
                placeholder={"Doctor: ...\nPatient: ..."}
              />
            </div>

            <div className="card">
              <h3>
                <FileText size={18} /> Approved Visit Summary & Care Plan
              </h3>
              {!isApproved ? (
                <p className="muted">
                  Your visit summary and care plan will appear here once your doctor approves the note.
                </p>
              ) : (
                <div className="stack-list">
                  <div className="info-tile">
                    <strong>Summary:</strong> {activeVisit.patientSummary || "Approved visit complete."}
                  </div>
                  {activeVisit.nextAppointment && (
                    <div className="info-tile">
                      <strong>Next Appointment:</strong> {activeVisit.nextAppointment}
                    </div>
                  )}
                  {finalNote?.plan && (
                    <div className="info-tile">
                      <strong>Care Plan:</strong> {finalNote.plan}
                    </div>
                  )}
                </div>
              )}
            </div>
          </>
        )}
      </section>
    </div>
  );
}