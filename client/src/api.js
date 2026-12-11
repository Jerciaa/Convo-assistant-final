const PRIMARY_TOKEN_KEY = "convo_assistant_final_token";
const TOKEN_KEYS = [
  PRIMARY_TOKEN_KEY,
  "token",
  "authToken",
  "doctorToken",
  "patientToken",
];

export function getToken() {
  if (typeof window === "undefined" || !window.localStorage) return "";
  for (const key of TOKEN_KEYS) {
    const val = window.localStorage.getItem(key);
    if (val) return val;
  }
  return "";
}

export function setToken(token) {
  if (typeof window === "undefined" || !window.localStorage) return;
  if (!token) {
    clearToken();
    return;
  }
  window.localStorage.setItem(PRIMARY_TOKEN_KEY, token);
  window.localStorage.setItem("token", token);
}

export function clearToken() {
  if (typeof window === "undefined" || !window.localStorage) return;
  for (const key of TOKEN_KEYS) {
    window.localStorage.removeItem(key);
  }
}

function buildApiUrl(path) {
  const normalized = path.startsWith("/") ? path : `/${path}`;
  if (normalized.startsWith("/api/")) return normalized;
  return `/api${normalized}`;
}

function appendCacheBuster(url) {
  const sep = url.includes("?") ? "&" : "?";
  return `${url}${sep}_ts=${Date.now()}`;
}

export async function apiRequest(path, options = {}) {
  const method = String(options.method || "GET").toUpperCase();
  const rawUrl = buildApiUrl(path);
  const url = method === "GET" ? appendCacheBuster(rawUrl) : rawUrl;

  const headers = new Headers(options.headers || {});
  const token = getToken();
  if (token && !headers.has("Authorization")) {
    headers.set("Authorization", `Bearer ${token}`);
  }

  const isFormData =
    typeof FormData !== "undefined" && options.body instanceof FormData;
  if (!isFormData && options.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  if (method === "GET" && !headers.has("Cache-Control")) {
    headers.set("Cache-Control", "no-cache");
  }

  const response = await fetch(url, {
    ...options,
    method,
    headers,
    cache: method === "GET" ? "no-store" : options.cache,
  });

  const contentType = response.headers.get("content-type") || "";
  const isJson = contentType.includes("application/json");
  const payload = isJson
    ? await response.json().catch(() => ({}))
    : await response.text().catch(() => "");

  if (!response.ok) {
    const message =
      (isJson && (payload?.error || payload?.message)) ||
      (typeof payload === "string" && payload.trim()) ||
      `Request failed with status ${response.status}`;
    const err = new Error(message);
    err.status = response.status;
    err.payload = payload;
    throw err;
  }

  return payload;
}

export async function downloadPatientSoapArchive(patientId, patientCode = "patient") {
  if (!patientId) {
    throw new Error("Missing patient ID for SOAP archive download");
  }

  const token = getToken();
  const headers = new Headers();
  if (token) {
    headers.set("Authorization", `Bearer ${token}`);
  }

  const candidates = [
    `/api/visits/patients/${patientId}/soap-archive/download`,
    `/api/patient-portal/soap-archive/download?patientId=${encodeURIComponent(patientId)}`,
  ];

  let lastError = null;
  for (const endpoint of candidates) {
    try {
      const res = await fetch(appendCacheBuster(endpoint), {
        method: "GET",
        headers,
        cache: "no-store",
      });
      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson?.error || `Download failed (${res.status})`);
      }

      const blob = await res.blob();
      const objectUrl = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = objectUrl;
      anchor.download = `${patientCode || "patient"}_soap_archive.txt`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
      return;
    } catch (err) {
      lastError = err;
    }
  }

  throw lastError || new Error("Unable to download SOAP archive");
}