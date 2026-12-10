import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import dotenv from "dotenv";
import express from "express";
import cors from "cors";
import mongoose from "mongoose";
import "./models/AuditLog.js";
import authRoutes from "./routes/auth.js";
import visitsRoutes from "./routes/visits.js";
import patientPortalRoutes from "./routes/patientPortal.js";
import auditAnalyticsRoutes from "./routes/auditAnalytics.js";
import { callSessionManager } from "./services/aiService.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, "..");

dotenv.config({ path: path.join(repoRoot, ".env") });
dotenv.config();

const app = express();
const PORT = Number(process.env.PORT || 5000);

app.use(cors({ origin: true, credentials: true }));
app.use(express.json({ limit: "10mb" }));
app.use(express.urlencoded({ extended: true, limit: "10mb" }));

app.get("/api/health", (_req, res) => {
  res.json({
    ok: true,
    service: "clinical-voice-assistant",
    dbState: mongoose.connection.readyState,
    activeSessions: callSessionManager.listActiveSessions().length,
  });
});

app.use("/api/auth", authRoutes);
app.use("/api/visits", visitsRoutes);
app.use("/api/patient-portal", patientPortalRoutes);
app.use("/api/audit", auditAnalyticsRoutes);
app.use("/api/analytics", auditAnalyticsRoutes);

const clientDistDir = path.join(repoRoot, "client", "dist");
if (fs.existsSync(clientDistDir)) {
  app.use(express.static(clientDistDir));
  app.get("*", (req, res, next) => {
    if (req.path.startsWith("/api")) {
      return next();
    }
    return res.sendFile(path.join(clientDistDir, "index.html"));
  });
}

app.use((_req, res) => {
  res.status(404).json({ error: "Not found" });
});

app.use((err, _req, res, _next) => {
  console.error("Unhandled server error:", err);
  res.status(err?.status || 500).json({
    error: err?.message || "Internal server error",
  });
});

async function connectDatabase() {
  const configuredUri = String(process.env.MONGODB_URI || "").trim();
  const localUri = "mongodb://127.0.0.1:27017/clinical_assistant";
  const candidates = [configuredUri, localUri].filter(Boolean);

  for (const uri of candidates) {
    try {
      await mongoose.connect(uri, {
        serverSelectionTimeoutMS: 8000,
      });
      console.log(
        `MongoDB connected: ${uri.includes("127.0.0.1") ? "local (127.0.0.1)" : "remote"}`
      );
      return;
    } catch (err) {
      console.warn(`MongoDB connection attempt failed (${uri}): ${err.message}`);
    }
  }
}

let serverInstance = null;

async function startServer() {
  await connectDatabase();
  serverInstance = app.listen(PORT, () => {
    console.log(`Server listening on http://localhost:${PORT}`);
  });
}

function shutdown(signal) {
  console.log(`Received ${signal}, cleaning up active sessions...`);
  callSessionManager.endAllSessions(`server_${signal.toLowerCase()}`);
  if (serverInstance) {
    serverInstance.close(() => {
      mongoose.connection.close(false).finally(() => process.exit(0));
    });
  } else {
    process.exit(0);
  }
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));

startServer();

export default app;