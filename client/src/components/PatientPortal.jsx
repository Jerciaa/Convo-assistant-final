import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Mic,
  Square,
  Upload,
  Download,
  PhoneCall,
  PhoneOff,
  FileText,
  Languages,
  ShieldCheck,
  ShieldOff,
  CheckCircle2,
  UserCheck,
  MessageSquareText,
} from "lucide-react";
import { apiRequest, downloadPatientSoapArchive } from "../api.js";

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
  const [profile, setProfile] = useState(initialPatient || null);
  const [visits, setVisits] = useState([]);
  const [selectedVisitId, setSelectedVisitId] = useState("");
  const [activeVisit, setActiveVisit] = useState(null);
  const [languages, setLanguages] = useState(DEFAULT_LANGUAGES);
  const [targetLanguage, setTargetLanguage] = useState(initialPatient?.language || "en-IN");
  const [subtitleMode, setSubtitleMode] = useState("codemix");
  const [availabilityStatus, setAvailabilityStatus] = useState(
    initialPatient?.availabilityStatus || "AVAILABLE"
  );
  const [availabilityNote, setAvailabilityNote] = useState(
    initialPatient?.availabilityNote || ""
  );
  const [isRecording, setIsRecording] = useState(false);
  const [callPhase, setCallPhase] = useState("idle");
  const [busyAction, setBusyAction] = useState("");
  const [statusMessage, setStatusMessage] = useState("");
  const [errorMessage, setErrorMessage] = useState("");

  const mediaRecorderRef = useRef(null);
  const chunksRef = useRef([]);
  const recordStreamRef = useRef(null);
  const callStreamRef = useRef(null);
  const inboundStreamRef = useRef(null);
  const pcRef = useRef(null);
  const remoteAudioRef = useRef(null);
  const appliedOfferRef = useRef("");
  const appliedCandidateCountRef = useRef(0);
  const queuedCandidatesRef = useRef([]);
  const activeVisitIdRef = useRef("");
  const callPhaseRef = useRef("idle");
  const callActionInFlightRef = useRef(false);
  const purgedVisitIdsRef = useRef(new Set());

  useEffect(() => {
    activeVisitIdRef.current = activeVisit?._id ? String(activeVisit._id) : "";
  }, [activeVisit?._id]);

  useEffect(() => {
    callPhaseRef.current = callPhase;
  }, [callPhase]);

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

  const teardownLocalMediaAndPeer = useCallback(() => {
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
    callPhaseRef.current = "idle";
    setCallPhase("idle");
  }, []);

  const sendPatientSignal = useCallback(async (visitId, type, payload = null) => {
    try {
      return await apiRequest(`/patient-portal/visits/${visitId}/signal`, {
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

  const sanitizeVisitForPatient = useCallback((v) => {
    if (!v) return null;
    const id = String(v._id || "");
    const isPurged =
      purgedVisitIdsRef.current.has(id) ||
      v.consentStatus === "REVOKED" ||
      v.patientConsent === "REVOKED";

    if (!isPurged) return v;

    return {
      ...v,
      consentStatus: "REVOKED",
      patientConsent:
        v.patientConsent === "GRANTED" ? "REVOKED" : v.patientConsent || "REVOKED",
      transcript: "",
      dialogueSummary: "",
      subtitles: [],
      dialogues: [],
      soapDraft: {
        subjective: "",
        objective: "",
        assessment: "",
        plan: "",
        verifyFlags: [],
      },
    };
  }, []);

  const syncVisitState = useCallback(
    (rawVisit) => {
      const visit = sanitizeVisitForPatient(rawVisit);
      setActiveVisit(visit);
      if (!visit) {
        if (!pcRef.current) {
          callPhaseRef.current = "idle";
          setCallPhase("idle");
        }
        return;
      }
      setSelectedVisitId(String(visit._id));

      if (!visit.callActive && !pcRef.current) {
        callPhaseRef.current = "idle";
        setCallPhase("idle");
      } else if (visit.webrtcAnswer) {
        callPhaseRef.current = "connected";
        setCallPhase("connected");
      } else if (visit.callActive && visit.webrtcOffer) {
        callPhaseRef.current = "ringing";
        setCallPhase("ringing");
      }
    },
    [sanitizeVisitForPatient]
  );

  const refreshPortal = useCallback(
    async (preferredVisitId = null) => {
      const [meRes, visitRes] = await Promise.all([
        apiRequest("/patient-portal/me").catch(() => ({ patient: initialPatient })),
        apiRequest("/patient-portal/visits"),
      ]);

      if (meRes?.patient) {
        setProfile(meRes.patient);
        setAvailabilityStatus(meRes.patient.availabilityStatus || "AVAILABLE");
        setAvailabilityNote(meRes.patient.availabilityNote || "");
        if (meRes.patient.language) {
          setTargetLanguage((prev) => prev || meRes.patient.language);
        }
      }

      const loadedVisits = (visitRes.visits || []).map(sanitizeVisitForPatient);
      setVisits(loadedVisits);

      const targetId = String(
        preferredVisitId || activeVisitIdRef.current || loadedVisits[0]?._id || ""
      );
      if (targetId) {
        const matched = loadedVisits.find((v) => String(v._id) === targetId);
        if (matched) {
          if (
            matched.callActive === false &&
            callPhaseRef.current !== "idle" &&
            !callActionInFlightRef.current
          ) {
            teardownLocalMediaAndPeer();
            stopRecordingStream();
          }
          syncVisitState(matched);
        }
      }
    },
    [
      initialPatient,
      sanitizeVisitForPatient,
      teardownLocalMediaAndPeer,
      stopRecordingStream,
      syncVisitState,
    ]
  );

  useEffect(() => {
    apiRequest("/patient-portal/languages")
      .then((res) => {
        if (Array.isArray(res.languages) && res.languages.length > 0) {
          setLanguages(res.languages);
        }
      })
      .catch(() => {});

    refreshPortal().catch((err) => setErrorMessage(err.message));

    return () => {
      teardownLocalMediaAndPeer();
      stopRecordingStream();
    };
  }, [refreshPortal, teardownLocalMediaAndPeer, stopRecordingStream]);

  useEffect(() => {
    const timer = setInterval(() => {
      if (callActionInFlightRef.current) return;
      apiRequest("/patient-portal/visits")
        .then((res) => {
          const list = (res.visits || []).map(sanitizeVisitForPatient);
          setVisits(list);
          const currentId = activeVisitIdRef.current || String(list[0]?._id || "");
          if (!currentId) return;
          const current = list.find((v) => String(v._id) === currentId);
          if (!current) return;

          if (
            current.callActive === false &&
            callPhaseRef.current !== "idle" &&
            !callActionInFlightRef.current
          ) {
            teardownLocalMediaAndPeer();
            stopRecordingStream();
            setStatusMessage("Call ended by doctor.");
          } else if (
            current.callActive &&
            current.webrtcOffer &&
            !current.webrtcAnswer &&
            callPhaseRef.current === "idle"
          ) {
            callPhaseRef.current = "ringing";
            setCallPhase("ringing");
          } else if (
            current.callActive &&
            current.webrtcAnswer &&
            callPhaseRef.current === "ringing"
          ) {
            callPhaseRef.current = "connected";
            setCallPhase("connected");
          }

          setActiveVisit((prev) => {
            if (!prev) return current;
            const prevSubCount = prev.subtitles?.length || 0;
            const nextSubCount = current.subtitles?.length || 0;
            const prevCandCount = prev.doctorIceCandidates?.length || 0;
            const nextCandCount = current.doctorIceCandidates?.length || 0;
            if (
              prev.status !== current.status ||
              prev.callActive !== current.callActive ||
              prev.consentStatus !== current.consentStatus ||
              prev.doctorConsent !== current.doctorConsent ||
              prev.patientConsent !== current.patientConsent ||
              prev.dialogueSummary !== current.dialogueSummary ||
              prev.patientSummary !== current.patientSummary ||
              prev.nextAppointment !== current.nextAppointment ||
              prevSubCount !== nextSubCount ||
              prevCandCount !== nextCandCount ||
              Boolean(prev.webrtcOffer) !== Boolean(current.webrtcOffer) ||
              Boolean(prev.webrtcAnswer) !== Boolean(current.webrtcAnswer)
            ) {
              return current;
            }
            return prev;
          });
        })
        .catch(() => {});
    }, 2000);
    return () => clearInterval(timer);
  }, [sanitizeVisitForPatient, teardownLocalMediaAndPeer, stopRecordingStream]);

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

  async function handleAnswerCall() {
    if (!activeVisit || busyAction) return;
    setErrorMessage("");
    setBusyAction("answer");
    callActionInFlightRef.current = true;
    const visitId = activeVisit._id;

    try {
      let localStream = null;
      if (navigator.mediaDevices?.getUserMedia) {
        try {
          localStream = await navigator.mediaDevices.getUserMedia({
            audio: {
              echoCancellation: true,
              noiseSuppression: true,
              autoGainControl: true,
            },
            video: false,
          });
        } catch {
          localStream = null;
        }
      }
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
      appliedCandidateCountRef.current = 0;
      queuedCandidatesRef.current = [];

      if (localStream) {
        localStream.getAudioTracks().forEach((track) => {
          track.enabled = true;
          pc.addTrack(track, localStream);
        });
      }

      pc.ontrack = (event) => {
        if (event.track) inboundStream.addTrack(event.track);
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

      const offer = activeVisit.webrtcOffer;
      let answerPayload = { type: "answer", accepted: true };

      if (offer && offer.type && offer.sdp) {
        appliedOfferRef.current = JSON.stringify(offer);
        await pc.setRemoteDescription(new RTCSessionDescription(offer));
        while (queuedCandidatesRef.current.length > 0) {
          const cand = queuedCandidatesRef.current.shift();
          await pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
        }
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        answerPayload = pc.localDescription || answer;
      }

      const res = await sendPatientSignal(visitId, "answer", answerPayload);
      callPhaseRef.current = "connected";
      setCallPhase("connected");
      if (remoteAudioRef.current) {
        remoteAudioRef.current.play().catch(() => {});
      }
      if (res?.visit) {
        syncVisitState(res.visit);
      }
      await refreshPortal(visitId);
      setStatusMessage("Connected to doctor voice call.");
    } catch (err) {
      teardownLocalMediaAndPeer();
      setErrorMessage(err.message || "Unable to answer call");
    } finally {
      callActionInFlightRef.current = false;
      setBusyAction("");
    }
  }

  async function handleDeclineOrEndCall(isDecline = false) {
    if (!activeVisit || busyAction) return;
    setErrorMessage("");
    setBusyAction("hangup");
    callActionInFlightRef.current = true;
    const visitId = activeVisit._id;

    try {
      stopRecordingStream();
      teardownLocalMediaAndPeer();
      await sendPatientSignal(visitId, isDecline ? "decline" : "hangup", null);
      await refreshPortal(visitId);
      setStatusMessage(isDecline ? "Incoming call declined." : "Call ended.");
    } catch (err) {
      setErrorMessage(err.message || "Call action failed");
    } finally {
      callActionInFlightRef.current = false;
      setBusyAction("");
    }
  }

  async function handleTogglePatientConsent() {
    if (!activeVisit || busyAction) return;
    setErrorMessage("");
    setBusyAction("consent");
    const nextConsent =
      activeVisit.patientConsent === "GRANTED" ? "REVOKED" : "GRANTED";

    if (nextConsent === "REVOKED") {
      purgedVisitIdsRef.current.add(String(activeVisit._id));
      stopRecordingStream();
    } else {
      purgedVisitIdsRef.current.delete(String(activeVisit._id));
    }

    try {
      const res = await apiRequest(`/patient-portal/visits/${activeVisit._id}/consent`, {
        method: "POST",
        body: JSON.stringify({
          patientConsent: nextConsent,
          actorRole: "patient",
        }),
      });
      syncVisitState(res.visit);
      await refreshPortal(res.visit._id);
      setStatusMessage(
        nextConsent === "GRANTED"
          ? "Patient consent granted."
          : "Patient consent revoked. Zero-storage mode active."
      );
    } catch (err) {
      setErrorMessage(err.message);
    } finally {
      setBusyAction("");
    }
  }

  async function handleSaveAvailability(e) {
    e.preventDefault();
    setErrorMessage("");
    setBusyAction("availability");
    try {
      const res = await apiRequest("/patient-portal/me/availability", {
        method: "PATCH",
        body: JSON.stringify({
          availabilityStatus,
          availabilityNote,
          language: targetLanguage,
        }),
      });
      if (res?.patient) {
        setProfile(res.patient);
      }
      setStatusMessage("Availability and language preferences saved.");
    } catch (err) {
      setErrorMessage(err.message);
    } finally {
      setBusyAction("");
    }
  }

  async function sendPatientAudioChunk(blob) {
    if (!activeVisit || !blob || blob.size === 0) return;
    const formData = new FormData();
    formData.append("audio", blob, "patient-chunk.webm");
    formData.append("speaker", "Patient");
    formData.append("role", "patient");
    formData.append("languageCode", targetLanguage);
    formData.append("targetLanguage", targetLanguage);
    formData.append("mode", subtitleMode);
    formData.append("timestampMs", String(Date.now()));

    const res = await apiRequest(`/patient-portal/visits/${activeVisit._id}/audio-chunk`, {
      method: "POST",
      body: formData,
    });
    if (res?.stored === false) {
      setStatusMessage("Consent inactive: zero-storage mode active.");
      return;
    }
    if (res?.visit) {
      syncVisitState(res.visit);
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
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      recordStreamRef.current = stream;
      chunksRef.current = [];

      const mimeType = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"].find((t) =>
        MediaRecorder.isTypeSupported(t)
      );
      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream);
      mediaRecorderRef.current = recorder;

      recorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) {
          chunksRef.current.push(event.data);
          sendPatientAudioChunk(event.data).catch((err) => setErrorMessage(err.message));
        }
      };

      recorder.start(3500);
      setIsRecording(true);
      setStatusMessage("Patient mic capture active.");
    } catch (err) {
      setErrorMessage(err.message || "Microphone permission denied");
    }
  }

  async function handleAudioUpload(e) {
    const file = e.target.files?.[0];
    if (!file || !activeVisit) return;
    setErrorMessage("");
    setBusyAction("upload");
    try {
      await sendPatientAudioChunk(file);
      setStatusMessage("Audio chunk uploaded.");
    } catch (err) {
      setErrorMessage(err.message);
    } finally {
      setBusyAction("");
      e.target.value = "";
    }
  }

  async function handleDownloadApprovedSummary(visit) {
    if (!visit?._id) return;
    setErrorMessage("");
    try {
      const token =
        window.localStorage.getItem("convo_assistant_final_token") ||
        window.localStorage.getItem("token") ||
        "";
      const headers = new Headers();
      if (token) headers.set("Authorization", `Bearer ${token}`);

      const res = await fetch(
        `/api/patient-portal/visits/${visit._id}/summary/download?_ts=${Date.now()}`,
        { method: "GET", headers, cache: "no-store" }
      );
      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        throw new Error(errBody?.error || "Unable to download summary");
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `visit_${visit._id}_summary.txt`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      setErrorMessage(err.message);
    }
  }

  const doctorConsentState = activeVisit?.doctorConsent || "PENDING";
  const patientConsentState = activeVisit?.patientConsent || "PENDING";
  const dualConsentActive = Boolean(
    activeVisit &&
      activeVisit.consentStatus === "GRANTED" &&
      doctorConsentState === "GRANTED" &&
      patientConsentState === "GRANTED"
  );
  const incomingCall = Boolean(
    activeVisit?.callActive && !activeVisit?.webrtcAnswer && callPhase !== "connected"
  );
  const callConnected = Boolean(
    callPhase === "connected" || (activeVisit?.callActive && activeVisit?.webrtcAnswer)
  );
  const approvedNote =
    activeVisit?.status === "APPROVED"
      ? activeVisit.soapFinal?.subjective
        ? activeVisit.soapFinal
        : activeVisit.soapDraft || {}
      : null;

  return (
    <div className="workspace-grid">
      <audio ref={remoteAudioRef} autoPlay playsInline />

      <aside className="sidebar-panel">
        <div className="card">
          <h2>
            <UserCheck size={18} /> Patient Profile
          </h2>
          <p className="muted">
            {profile?.name || "Patient"} ({profile?.patientCode || "PT"})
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
              <span>Preferred Language</span>
              <select
                value={targetLanguage}
                onChange={(e) => setTargetLanguage(e.target.value)}
              >
                {languages.map((lang) => (
                  <option key={lang.code} value={lang.code}>
                    {lang.label} ({lang.code})
                  </option>
                ))}
              </select>
            </label>
            <label className="field-label">
              <span>Availability Note</span>
              <input
                type="text"
                value={availabilityNote}
                onChange={(e) => setAvailabilityNote(e.target.value)}
                placeholder="Optional note for care team"
              />
            </label>
            <button
              type="submit"
              className="btn btn-primary full-width"
              disabled={busyAction === "availability"}
            >
              Save Preferences
            </button>
          </form>
        </div>

        <div className="card">
          <div className="card-head-row">
            <h2>My Visits</h2>
            {profile?._id && (
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={() =>
                  downloadPatientSoapArchive(profile._id, profile.patientCode).catch((err) =>
                    setErrorMessage(err.message)
                  )
                }
              >
                <Download size={14} />
                Archive
              </button>
            )}
          </div>
          <div className="visit-list">
            {visits.map((v) => (
              <button
                key={v._id}
                type="button"
                className={`visit-item ${
                  String(v._id) === String(selectedVisitId || activeVisit?._id)
                    ? "selected"
                    : ""
                }`}
                onClick={() => syncVisitState(v)}
              >
                <div className="visit-item-top">
                  <strong>{v.visitType || "Consultation"}</strong>
                  <span className="badge">{v.status}</span>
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

        {!activeVisit ? (
          <div className="card empty-state">
            <FileText size={32} />
            <h3>No consultation visits yet</h3>
            <p>Your visits and doctor call invitations will appear here.</p>
          </div>
        ) : (
          <>
            <div className="card">
              <div className="visit-header">
                <div>
                  <h2>{activeVisit.visitType || "Consultation"}</h2>
                  <p className="muted">
                    Doctor: {activeVisit.doctorId?.name || "Doctor"} · Call:{" "}
                    <strong>
                      {callConnected ? "CONNECTED" : incomingCall ? "RINGING" : "IDLE"}
                    </strong>
                  </p>
                </div>
                <div className="status-group">
                  <span className="badge">Doctor Consent: {doctorConsentState}</span>
                  <span className="badge">Patient Consent: {patientConsentState}</span>
                  <span
                    className={`badge ${dualConsentActive ? "badge-granted" : "badge-pending"}`}
                  >
                    {dualConsentActive ? "DUAL CONSENT ACTIVE" : "ZERO STORAGE"}
                  </span>
                </div>
              </div>

              <div className="action-bar">
                {incomingCall && (
                  <>
                    <button
                      type="button"
                      className="btn btn-success"
                      onClick={handleAnswerCall}
                      disabled={busyAction === "answer"}
                    >
                      <PhoneCall size={15} />
                      Answer Call
                    </button>
                    <button
                      type="button"
                      className="btn btn-danger"
                      onClick={() => handleDeclineOrEndCall(true)}
                      disabled={busyAction === "hangup"}
                    >
                      <PhoneOff size={15} />
                      Decline
                    </button>
                  </>
                )}

                {callConnected && (
                  <button
                    type="button"
                    className="btn btn-danger"
                    onClick={() => handleDeclineOrEndCall(false)}
                    disabled={busyAction === "hangup"}
                  >
                    <PhoneOff size={15} />
                    End Call
                  </button>
                )}

                <button
                  type="button"
                  className={`btn ${patientConsentState === "GRANTED" ? "btn-ghost" : "btn-primary"}`}
                  onClick={handleTogglePatientConsent}
                  disabled={busyAction === "consent"}
                >
                  {patientConsentState === "GRANTED" ? (
                    <ShieldOff size={15} />
                  ) : (
                    <ShieldCheck size={15} />
                  )}
                  {patientConsentState === "GRANTED"
                    ? "Revoke Patient Consent"
                    : "Grant Patient Consent"}
                </button>

                {activeVisit.status === "APPROVED" && (
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => handleDownloadApprovedSummary(activeVisit)}
                  >
                    <Download size={15} />
                    Download Summary
                  </button>
                )}
              </div>
            </div>

            <div className="card">
              <div className="card-head-row">
                <h3>
                  <Languages size={18} /> Live Subtitles
                </h3>
                <div className="inline-controls">
                  <select
                    aria-label="Subtitle mode"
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
                    {isRecording ? "Stop Mic" : "Speak"}
                  </button>
                  <label className="btn btn-ghost">
                    <Upload size={15} />
                    Upload Audio
                    <input
                      type="file"
                      accept="audio/*"
                      hidden
                      disabled={!dualConsentActive || busyAction === "upload"}
                      onChange={handleAudioUpload}
                    />
                  </label>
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
                  (activeVisit.subtitles || []).map((sub, idx) => {
                    const orig = stripSpeakerPrefix(sub.originalText);
                    const eng = stripSpeakerPrefix(sub.englishText);
                    const trans = stripSpeakerPrefix(sub.translatedText);
                    const displayText =
                      subtitleMode === "english"
                        ? eng || orig
                        : subtitleMode === "target_lang"
                        ? trans || orig
                        : trans && trans !== orig
                        ? `${orig} — ${trans}`
                        : orig;

                    return (
                      <div key={idx} className="subtitle-row">
                        <strong>{sub.speaker || "Speaker"}:</strong> {displayText}
                      </div>
                    );
                  })
                )}
              </div>
            </div>

            <div className="card">
              <h3>
                <MessageSquareText size={18} /> Approved Visit Summary
              </h3>
              {activeVisit.status !== "APPROVED" || !approvedNote ? (
                <p className="muted">
                  Your care summary and next steps will appear here once your doctor approves the visit note.
                </p>
              ) : (
                <div className="stack-list">
                  <div className="info-tile">
                    <CheckCircle2 size={15} />{" "}
                    <strong>Summary:</strong>{" "}
                    {activeVisit.patientSummary || "Approved visit summary available."}
                  </div>
                  {approvedNote.plan && (
                    <div className="info-tile">
                      <strong>Care Plan:</strong> {approvedNote.plan}
                    </div>
                  )}
                  <div className="info-tile">
                    <strong>Next Appointment:</strong>{" "}
                    {activeVisit.nextAppointment || "As advised by doctor"}
                  </div>
                </div>
              )}
            </div>
          </>
        )}
      </section>
    </div>
  );
}