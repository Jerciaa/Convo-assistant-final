import React, { useCallback, useEffect, useRef, useState } from "react";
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

const ALLOWED_LOGIN_PATIENTS = [
  {
    name: "Meera Krishnan",
    email: "meera.krishnan@patient.demo",
    language: "ta-IN",
  },
  {
    name: "Rahul Sharma",
    email: "rahul.sharma@patient.demo",
    language: "hi-IN",
  },
  {
    name: "Arjun Menon",
    email: "arjun.menon@patient.demo",
    language: "ml-IN",
  },
];

function isAllowedLoginPatient(patient) {
  const name = String(patient?.name || "").trim().toLowerCase();
  const email = String(patient?.email || "").trim().toLowerCase();
  return ALLOWED_LOGIN_PATIENTS.some(
    (allowed) =>
      allowed.name.toLowerCase() === name ||
      (email && allowed.email.toLowerCase() === email)
  );
}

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
  iceServers: [
    { urls: "stun:stun.l.google.com:19302" },
    { urls: "stun:stun1.l.google.com:19302" },
  ],
};

function stripSpeakerPrefix(text) {
  return String(text || "").replace(/^(Doctor|Patient)\s*:\s*/i, "").trim();
}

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
  const [callPhase, setCallPhase] = useState("idle");
  const [busyAction, setBusyAction] = useState("");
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
  const inboundStreamRef = useRef(null);
  const pcRef = useRef(null);
  const remoteAudioRef = useRef(null);
  const appliedAnswerRef = useRef("");
  const appliedCandidateCountRef = useRef(0);
  const queuedCandidatesRef = useRef([]);
  const activeVisitIdRef = useRef("");
  const selectedPatientIdRef = useRef("");
  const callPhaseRef = useRef("idle");
  const callActionInFlightRef = useRef(false);
  const purgedVisitIdsRef = useRef(new Set());

  useEffect(() => {
    activeVisitIdRef.current = activeVisit?._id ? String(activeVisit._id) : "";
  }, [activeVisit?._id]);

  useEffect(() => {
    selectedPatientIdRef.current = selectedPatientId ? String(selectedPatientId) : "";
  }, [selectedPatientId]);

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
    appliedAnswerRef.current = "";
    appliedCandidateCountRef.current = 0;
    queuedCandidatesRef.current = [];
    callPhaseRef.current = "idle";
    setCallPhase("idle");
  }, []);

  const sendDoctorSignal = useCallback(async (visitId, type, payload = null) => {
    try {
      return await apiRequest(`/visits/${visitId}/signal`, {
        method: "POST",
        body: JSON.stringify({ type, payload, role: "doctor" }),
      });
    } catch {
      if (type === "offer") {
        return apiRequest(`/visits/${visitId}/call/start`, {
          method: "POST",
          body: JSON.stringify({ offer: payload }),
        });
      }
      if (type === "hangup" || type === "decline") {
        return apiRequest(`/visits/${visitId}/call/hangup`, { method: "POST" });
      }
      if (type === "ice-candidate") {
        return apiRequest(`/visits/${visitId}/call/ice`, {
          method: "POST",
          body: JSON.stringify({ candidate: payload, role: "doctor" }),
        });
      }
      return null;
    }
  }, []);

  const sanitizeVisitForDoctor = useCallback((v) => {
    if (!v) return null;
    const id = String(v._id || "");
    const isPurged =
      purgedVisitIdsRef.current.has(id) ||
      v.consentStatus === "REVOKED" ||
      v.doctorConsent === "REVOKED";

    if (!isPurged) return v;

    return {
      ...v,
      consentStatus: "REVOKED",
      doctorConsent: v.doctorConsent === "GRANTED" ? "REVOKED" : v.doctorConsent || "REVOKED",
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

  function formatDialoguesFromTurns(turns = []) {
    return (turns || [])
      .filter((t) => t && (t.englishText || t.originalText))
      .map((t) => {
        const speakerLabel =
          String(t.role || t.speaker || "").toLowerCase() === "patient"
            ? "Patient"
            : "Doctor";
        const body = stripSpeakerPrefix(t.englishText || t.originalText);
        return `${speakerLabel}: ${body}`;
      })
      .join("\n");
  }

  const syncVisitState = useCallback(
    (rawVisit) => {
      const visit = sanitizeVisitForDoctor(rawVisit);
      setActiveVisit(visit);
      if (!visit) {
        if (!pcRef.current) {
          callPhaseRef.current = "idle";
          setCallPhase("idle");
        }
        setSoapForm({
          subjective: "",
          objective: "",
          assessment: "",
          plan: "",
          dialogueSummary: "",
          patientSummary: "",
          nextAppointment: "",
        });
        return;
      }

      if (!visit.callActive && !pcRef.current) {
        callPhaseRef.current = "idle";
        setCallPhase("idle");
      } else if (visit.webrtcAnswer) {
        callPhaseRef.current = "connected";
        setCallPhase("connected");
      } else if (visit.callActive) {
        callPhaseRef.current = "ringing";
        setCallPhase("ringing");
      }

      const consentActive =
        visit.consentStatus === "GRANTED" &&
        visit.doctorConsent === "GRANTED" &&
        visit.patientConsent === "GRANTED";
      const note = consentActive
        ? visit.soapFinal?.subjective
          ? visit.soapFinal
          : visit.soapDraft || {}
        : {};
      const computedDialogue = consentActive
        ? visit.dialogueSummary || formatDialoguesFromTurns(visit.dialogues || [])
        : "";

      setSoapForm((prev) => ({
        subjective: note.subjective || "",
        objective: note.objective || "",
        assessment: note.assessment || "",
        plan: note.plan || "",
        dialogueSummary: computedDialogue,
        patientSummary: consentActive ? visit.patientSummary ?? prev.patientSummary ?? "" : "",
        nextAppointment: consentActive ? visit.nextAppointment ?? prev.nextAppointment ?? "" : "",
      }));
    },
    [sanitizeVisitForDoctor]
  );

  const refreshWorkspace = useCallback(
    async (preferredVisitId = null) => {
      const [patientRes, visitRes] = await Promise.all([
        apiRequest("/visits/patients"),
        apiRequest(`/visits?_t=${Date.now()}`),
      ]);
      const loadedPatients = (patientRes.patients || []).filter(isAllowedLoginPatient);
      const allowedIds = new Set(loadedPatients.map((p) => String(p._id)));
      const loadedVisits = (visitRes.visits || [])
        .filter((v) => {
          const pid = v?.patientId?._id || v?.patientId;
          if (!pid) return true;
          return allowedIds.has(String(pid)) || isAllowedLoginPatient(v.patientId);
        })
        .map(sanitizeVisitForDoctor);

      setPatients(loadedPatients);
      setVisits(loadedVisits);

      if (
        (!selectedPatientIdRef.current || !allowedIds.has(selectedPatientIdRef.current)) &&
        loadedPatients.length > 0
      ) {
        setSelectedPatientId(loadedPatients[0]._id);
      }

      const targetId = preferredVisitId ? String(preferredVisitId) : activeVisitIdRef.current;
      if (targetId) {
        const updated = loadedVisits.find((v) => String(v._id) === targetId);
        if (updated) {
          if (
            updated.callActive === false &&
            callPhaseRef.current === "connected" &&
            !callActionInFlightRef.current
          ) {
            teardownLocalMediaAndPeer();
            stopRecordingStream();
          }
          syncVisitState(updated);
        } else if (preferredVisitId === null) {
          setActiveVisit(null);
        }
      }
    },
    [sanitizeVisitForDoctor, teardownLocalMediaAndPeer, stopRecordingStream, syncVisitState]
  );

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
  }, [refreshWorkspace, teardownLocalMediaAndPeer, stopRecordingStream]);

  useEffect(() => {
    const timer = setInterval(() => {
      if (callActionInFlightRef.current) return;
      apiRequest(`/visits?_t=${Date.now()}`)
        .then((res) => {
          const list = (res.visits || []).map(sanitizeVisitForDoctor);
          setVisits(list);
          const currentId = activeVisitIdRef.current;
          if (!currentId) return;
          const current = list.find((v) => String(v._id) === currentId);
          if (!current) return;

          if (
            current.callActive === false &&
            callPhaseRef.current === "connected" &&
            !callActionInFlightRef.current
          ) {
            teardownLocalMediaAndPeer();
            stopRecordingStream();
            setStatusMessage(
              "Call ended. Consented dialogue summary is ready in Doctor: / Patient: format."
            );
          } else if (
            current.callActive &&
            current.webrtcAnswer &&
            callPhaseRef.current === "ringing"
          ) {
            callPhaseRef.current = "connected";
            setCallPhase("connected");
            setStatusMessage("Patient answered. Two-way voice call connected.");
          }

          setActiveVisit((prev) => {
            if (!prev) return current;
            const prevSubCount = prev.subtitles?.length || 0;
            const nextSubCount = current.subtitles?.length || 0;
            const prevDlgCount = prev.dialogues?.length || 0;
            const nextDlgCount = current.dialogues?.length || 0;
            const prevCandCount = prev.patientIceCandidates?.length || 0;
            const nextCandCount = current.patientIceCandidates?.length || 0;
            if (
              prev.status !== current.status ||
              prev.callActive !== current.callActive ||
              prev.consentStatus !== current.consentStatus ||
              prev.doctorConsent !== current.doctorConsent ||
              prev.patientConsent !== current.patientConsent ||
              prev.dialogueSummary !== current.dialogueSummary ||
              prevSubCount !== nextSubCount ||
              prevDlgCount !== nextDlgCount ||
              prevCandCount !== nextCandCount ||
              Boolean(prev.webrtcAnswer) !== Boolean(current.webrtcAnswer)
            ) {
              if (
                current.consentStatus === "GRANTED" &&
                current.doctorConsent === "GRANTED" &&
                current.patientConsent === "GRANTED" &&
                current.dialogueSummary
              ) {
                setSoapForm((form) => ({
                  ...form,
                  dialogueSummary: current.dialogueSummary,
                }));
              }
              return current;
            }
            return prev;
          });
        })
        .catch(() => {});
    }, 2000);
    return () => clearInterval(timer);
  }, [sanitizeVisitForDoctor, teardownLocalMediaAndPeer, stopRecordingStream]);

  useEffect(() => {
    const pc = pcRef.current;
    const answer = activeVisit?.webrtcAnswer;
    if (!pc || pc.signalingState === "closed" || !answer) return;
    const serialized = JSON.stringify(answer);
    if (appliedAnswerRef.current === serialized) return;

    appliedAnswerRef.current = serialized;
    pc.setRemoteDescription(new RTCSessionDescription(answer))
      .then(async () => {
        if (!pcRef.current || pcRef.current.signalingState === "closed") return;
        while (queuedCandidatesRef.current.length > 0) {
          const cand = queuedCandidatesRef.current.shift();
          await pcRef.current.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
        }
        callPhaseRef.current = "connected";
        setCallPhase("connected");
        if (remoteAudioRef.current) {
          remoteAudioRef.current.play().catch(() => {});
        }
        setStatusMessage("Patient answered. Two-way voice audio is live.");
      })
      .catch(() => {});
  }, [activeVisit?.webrtcAnswer]);

  useEffect(() => {
    const pc = pcRef.current;
    const candidates = activeVisit?.patientIceCandidates || [];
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
  }, [activeVisit?.patientIceCandidates]);

  async function handleCreateVisit(e) {
    e.preventDefault();
    setErrorMessage("");
    setStatusMessage("");
    try {
      const res = await apiRequest("/visits", {
        method: "POST",
        body: JSON.stringify({
          patientId: selectedPatientId,
          visitType,
          doctorConsent: "PENDING",
          patientConsent: "PENDING",
        }),
      });
      setStatusMessage("New consultation visit created.");
      await refreshWorkspace(res.visit._id);
      syncVisitState(res.visit);
    } catch (err) {
      setErrorMessage(err.message);
    }
  }

  async function handleToggleConsent() {
    if (!activeVisit || busyAction) return;
    setErrorMessage("");
    setBusyAction("consent");
    const nextDoctorConsent =
      activeVisit.doctorConsent === "GRANTED" ? "REVOKED" : "GRANTED";

    if (nextDoctorConsent === "REVOKED") {
      purgedVisitIdsRef.current.add(String(activeVisit._id));
      stopRecordingStream();
    } else {
      purgedVisitIdsRef.current.delete(String(activeVisit._id));
    }

    try {
      const res = await apiRequest(`/visits/${activeVisit._id}/consent`, {
        method: "PATCH",
        body: JSON.stringify({
          doctorConsent: nextDoctorConsent,
          actorRole: "doctor",
        }),
      });
      syncVisitState(res.visit);
      await refreshWorkspace(res.visit._id);
      if (nextDoctorConsent === "GRANTED") {
        setStatusMessage(
          res.visit.consentStatus === "GRANTED"
            ? "Dual consent active on both Doctor and Patient sides. Transcription & SOAP capture enabled."
            : "Doctor consent granted. Awaiting Patient consent for active dual-consent capture."
        );
      } else {
        setStatusMessage(
          "Consent revoked. Unapproved SOAP & transcript data purged (zero storage)."
        );
      }
    } catch (err) {
      setErrorMessage(err.message);
    } finally {
      setBusyAction("");
    }
  }

  async function handleWithdrawConsent() {
    if (!activeVisit || busyAction) return;
    setErrorMessage("");
    setBusyAction("withdraw");
    const visitId = String(activeVisit._id);
    purgedVisitIdsRef.current.add(visitId);

    try {
      stopRecordingStream();
      teardownLocalMediaAndPeer();
      await apiRequest(`/visits/${visitId}/withdraw`, {
        method: "POST",
        body: JSON.stringify({ actorRole: "doctor" }),
      });
      setActiveVisit(null);
      setStatusMessage("Consent withdrawn; visit data and audit logs purged.");
      await refreshWorkspace(null);
    } catch (err) {
      setErrorMessage(err.message);
    } finally {
      setBusyAction("");
    }
  }

  async function startRingingCall() {
    if (!activeVisit) return null;
    const visitId = activeVisit._id;
    teardownLocalMediaAndPeer();
    callPhaseRef.current = "ringing";
    setCallPhase("ringing");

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
    appliedAnswerRef.current = "";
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
        sendDoctorSignal(visitId, "ice-candidate", event.candidate).catch(() => {});
      }
    };

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);

    const res = await sendDoctorSignal(visitId, "offer", pc.localDescription || offer);
    const updated = sanitizeVisitForDoctor(
      res?.visit || {
        ...activeVisit,
        callActive: true,
        webrtcOffer: pc.localDescription || offer,
        webrtcAnswer: null,
      }
    );
    setActiveVisit(updated);
    setVisits((prev) =>
      prev.map((v) => (String(v._id) === String(visitId) ? updated : v))
    );
    setStatusMessage("Calling patient...");
    return updated;
  }

  async function hangupDoctorCall(reasonMessage = "Call ended.") {
    if (!activeVisit) return;
    const visitId = activeVisit._id;
    stopRecordingStream();
    teardownLocalMediaAndPeer();

    await sendDoctorSignal(visitId, "hangup", null);
    setVisits((prev) =>
      prev.map((v) =>
        String(v._id) === String(visitId)
          ? {
              ...v,
              callActive: false,
              webrtcOffer: null,
              webrtcAnswer: null,
            }
          : v
      )
    );
    await refreshWorkspace(visitId);
    setStatusMessage(reasonMessage);
  }

  async function handleToggleCall() {
    if (!activeVisit || busyAction) return;
    setErrorMessage("");
    setBusyAction("call");
    callActionInFlightRef.current = true;
    const currentlyCalling = Boolean(activeVisit.callActive || callPhaseRef.current !== "idle");

    try {
      if (currentlyCalling) {
        await hangupDoctorCall("Call ended.");
      } else {
        await startRingingCall();
      }
    } catch (err) {
      if (!currentlyCalling) {
        teardownLocalMediaAndPeer();
      }
      setErrorMessage(err.message || "Call toggle failed");
    } finally {
      callActionInFlightRef.current = false;
      setBusyAction("");
    }
  }

  async function sendSubtitleChunk(blob) {
    if (!activeVisit || !blob || blob.size === 0) return;
    const formData = new FormData();
    formData.append("audio", blob, "chunk.webm");
    formData.append("speaker", "Doctor");
    formData.append("role", "doctor");
    formData.append("languageCode", "unknown");
    formData.append("targetLanguage", targetLanguage);
    formData.append("mode", subtitleMode);
    formData.append("timestampMs", String(Date.now()));

    const res = await apiRequest(`/visits/${activeVisit._id}/audio-chunk`, {
      method: "POST",
      body: formData,
    });
    if (res.stored === false) {
      setStatusMessage("Consent inactive: zero transcript or SOAP data stored.");
      return;
    }
    if (res.visit) {
      const cleaned = sanitizeVisitForDoctor(res.visit);
      setActiveVisit(cleaned);
      setVisits((prev) =>
        prev.map((v) => (String(v._id) === String(cleaned._id) ? cleaned : v))
      );
      if (cleaned.dialogueSummary) {
        setSoapForm((prev) => ({ ...prev, dialogueSummary: cleaned.dialogueSummary }));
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
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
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
          sendSubtitleChunk(event.data).catch((err) => setErrorMessage(err.message));
        }
      };

      recorder.onstop = async () => {
        const fullBlob = new Blob(chunksRef.current, {
          type: recorder.mimeType || "audio/webm",
        });
        if (fullBlob.size > 0) {
          await processFullAudioBlob(fullBlob, "consultation.webm");
        }
      };

      recorder.start(3500);
      setIsRecording(true);
      setStatusMessage("Live Doctor audio capture running with autonomous language detection.");
    } catch (err) {
      setErrorMessage(err.message || "Microphone access denied");
    }
  }

  async function processFullAudioBlob(blob, filename = "upload.webm") {
    if (!activeVisit) return;
    setErrorMessage("");
    setStatusMessage(
      "Running transcription, translation, dialogue summary, and grounded SOAP draft..."
    );
    const formData = new FormData();
    formData.append("audio", blob, filename);
    formData.append("speaker", "Doctor");
    formData.append("languageCode", "unknown");
    formData.append("targetLanguage", targetLanguage);

    const res = await apiRequest(`/visits/${activeVisit._id}/audio-chunk`, {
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
      const approve = decision === "APPROVED";
      const res = await apiRequest(`/visits/${activeVisit._id}/soap`, {
        method: "PATCH",
        body: JSON.stringify({
          approve,
          soapDraft: {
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
        approve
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
  const isRinging = Boolean(
    callPhase === "ringing" ||
      (activeVisit?.callActive && !activeVisit?.webrtcAnswer && callPhase !== "connected")
  );
  const callIsActive = Boolean(callPhase === "connected" || isRinging || activeVisit?.callActive);
  const verifyFlags = activeVisit?.soapDraft?.verifyFlags || [];

  function getTurnRoleLabel(sub) {
    const raw = String(sub?.speaker || sub?.role || sub?.label || "").toLowerCase();
    return raw === "patient" ? "Patient:" : "Doctor:";
  }

  function renderSubtitleLine(sub) {
    const orig = stripSpeakerPrefix(sub.originalText);
    const eng = stripSpeakerPrefix(sub.englishText);
    const trans = stripSpeakerPrefix(sub.translatedText);

    if (subtitleMode === "english") {
      return eng || orig;
    }
    if (subtitleMode === "target_lang") {
      return trans || orig;
    }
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
                  <strong>{v.patientId?.name || v.patientName || "Patient"}</strong>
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
                    {activeVisit.patientId?.name || activeVisit.patientName} (
                    {activeVisit.patientId?.patientCode || "PT"})
                  </h2>
                  <p className="muted">
                    {activeVisit.visitType} · Autonomous Language Detection · Doctor:{" "}
                    {activeVisit.doctorId?.name || doctor?.name}
                  </p>
                </div>
                <div className="status-group">
                  <span className="badge">
                    {callIsActive ? <PhoneCall size={13} /> : <PhoneOff size={13} />}
                    Call:{" "}
                    {isRinging
                      ? "RINGING"
                      : callPhase === "connected" || activeVisit?.webrtcAnswer
                      ? "CONNECTED"
                      : "DISCONNECTED"}
                  </span>
                  <span className="badge">
                    {doctorConsentState === "GRANTED" ? (
                      <ShieldCheck size={13} />
                    ) : (
                      <ShieldOff size={13} />
                    )}
                    Doctor Consent: {doctorConsentState}
                  </span>
                  <span className="badge">
                    {patientConsentState === "GRANTED" ? (
                      <ShieldCheck size={13} />
                    ) : (
                      <ShieldOff size={13} />
                    )}
                    Patient Consent: {patientConsentState}
                  </span>
                  <span
                    className={`badge ${dualConsentActive ? "badge-granted" : "badge-pending"}`}
                  >
                    SOAP Storage: {dualConsentActive ? "ACTIVE" : "ZERO STORAGE"}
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
                  className={`btn ${callIsActive ? "btn-danger" : "btn-secondary"}`}
                  onClick={handleToggleCall}
                  disabled={busyAction === "call"}
                >
                  {callIsActive ? <PhoneOff size={15} /> : <PhoneCall size={15} />}
                  {busyAction === "call"
                    ? callIsActive
                      ? "Ending Call..."
                      : "Ringing..."
                    : isRinging
                    ? "Cancel Ring"
                    : callPhase === "connected" || activeVisit?.webrtcAnswer
                    ? "Cut Call"
                    : "Call"}
                </button>

                <button
                  type="button"
                  className={`btn ${doctorConsentState === "GRANTED" ? "btn-ghost" : "btn-success"}`}
                  onClick={handleToggleConsent}
                  disabled={busyAction === "consent"}
                >
                  {doctorConsentState === "GRANTED" ? (
                    <ShieldOff size={15} />
                  ) : (
                    <ShieldCheck size={15} />
                  )}
                  {busyAction === "consent"
                    ? "Updating Consent..."
                    : doctorConsentState === "GRANTED"
                    ? "Revoke Consent"
                    : doctorConsentState === "REVOKED"
                    ? "Re-Consent"
                    : "Grant Consent"}
                </button>

                <button
                  type="button"
                  className="btn btn-danger"
                  onClick={handleWithdrawConsent}
                  disabled={busyAction === "withdraw"}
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

              {(activeVisit.detectedLanguages || []).length > 0 && dualConsentActive && (
                <div className="lang-tags">
                  {(activeVisit.detectedLanguages || []).map((code) => (
                    <span key={code} className="badge">
                      Detected: {code}
                    </span>
                  ))}
                </div>
              )}

              <div className="subtitle-feed">
                {!dualConsentActive || (activeVisit.subtitles || []).length === 0 ? (
                  <div className="muted">
                    {!dualConsentActive
                      ? "Consent is off: zero transcript or SOAP data is stored while consent is pending or revoked."
                      : "No subtitles yet. Both Doctor and Patient turns appear labeled as Doctor: or Patient:."}
                  </div>
                ) : (
                  (activeVisit.subtitles || []).map((sub, idx) => (
                    <div key={idx} className="subtitle-row">
                      <div className="subtitle-meta">
                        <strong>{getTurnRoleLabel(sub)}</strong>
                        <span>
                          Auto-Lang: {sub.detectedLanguage || "unknown"} →{" "}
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
                  <MessageSquareText size={18} /> Role-Labeled Dialogue Summary (Read-Only Record)
                </h3>
                <span className="badge">Non-Editable</span>
              </div>
              <textarea
                rows={4}
                readOnly
                aria-readonly="true"
                placeholder={"Doctor: ...\nPatient: ..."}
                value={dualConsentActive ? soapForm.dialogueSummary : ""}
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
                    onChange={(e) => setSoapForm({ ...soapForm, nextAppointment: e.target.value })}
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