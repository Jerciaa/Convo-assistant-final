import "dotenv/config";
import express from "express";
import cors from "cors";
import { connectDB } from "./config/db.js";
import authRoutes from "./routes/auth.js";
import visitsRoutes from "./routes/visits.js";
import patientPortalRoutes from "./routes/patientPortal.js";
import adminRoutes from "./routes/admin.js";

const app = express();
const PORT = process.env.PORT || 5000;

app.use(cors());
app.use(express.json({ limit: "2mb" }));

app.get("/api/health", (_req, res) => {
  return res.json({ status: "ok", service: "convo-assistant-final" });
});

app.use("/api/auth", authRoutes);
app.use("/api/visits", visitsRoutes);
app.use("/api/patient-portal", patientPortalRoutes);
app.use("/api/admin", adminRoutes);

app.use((err, _req, res, _next) => {
  return res.status(500).json({ error: err.message || "Unexpected server error" });
});

async function startServer() {
  await connectDB();
  app.listen(PORT, () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();