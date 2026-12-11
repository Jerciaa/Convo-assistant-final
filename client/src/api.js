const TOKEN_KEY = "convo_assistant_final_token";

export function getToken() {
  try {
    return localStorage.getItem(TOKEN_KEY) || "";
  } catch {
    return "";
  }
}

export function setToken(token) {
  try {
    if (token) {
      localStorage.setItem(TOKEN_KEY, token);
    } else {
      localStorage.removeItem(TOKEN_KEY);
    }
  } catch {
    // Ignore storage access errors
  }
}

export async function apiRequest(path, options = {}) {
  const token = getToken();
  const headers = new Headers(options.headers || {});
  if (token) {
    headers.set("Authorization", `Bearer ${token}`);
  }
  if (!(options.body instanceof FormData) && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  const normalizedPath = path.startsWith("/api/")
    ? path.slice(4)
    : path === "/api"
    ? "/"
    : path.startsWith("/")
    ? path
    : `/${path}`;

  const res = await fetch(`/api${normalizedPath}`, {
    ...options,
    headers,
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

export async function sendCallSignal(visitId, signalPayload) {
  return apiRequest(`/visits/${visitId}/signal`, {
    method: "POST",
    body: JSON.stringify(signalPayload),
  });
}

export async function pollCallSignals(visitId, role, since = 0) {
  const params = new URLSearchParams({ role, since: String(since) });
  return apiRequest(`/visits/${visitId}/signal?${params.toString()}`);
}

export async function uploadSpeechChunk({ visitId, role, blob, mimeType }) {
  const formData = new FormData();
  formData.append("audio", blob, `${role}-chunk.webm`);
  formData.append("role", role);
  formData.append("mimeType", mimeType || "audio/webm");

  return apiRequest(`/visits/${visitId}/audio-chunk`, {
    method: "POST",
    body: formData,
  });
}

export async function translateTextApi({
  text,
  targetLanguageCode = "en-IN",
  sourceLanguageCode = "auto",
  model = "mayura:v1",
}) {
  return apiRequest("/translate", {
    method: "POST",
    body: JSON.stringify({
      text,
      targetLanguageCode,
      sourceLanguageCode,
      model,
    }),
  });
}

export async function downloadPatientSoapArchive(patientId, patientCode = "patient") {
  const token = getToken();
  const res = await fetch(`/api/visits/patients/${patientId}/soap-archive`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || "Failed to download SOAP archive");
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `${patientCode}_approved_soap_notes.txt`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}