import React, { useEffect, useState } from "react";
import { Stethoscope, ShieldCheck, LogOut, Activity, Users, UserCheck } from "lucide-react";
import { apiRequest, getToken, setToken } from "./api.js";
import LoginPage from "./components/LoginPage.jsx";
import DoctorWorkspace from "./components/DoctorWorkspace.jsx";
import PatientPortal from "./components/PatientPortal.jsx";
import AdminAuditPage from "./components/AdminAuditPage.jsx";

export default function App() {
  const [authState, setAuthState] = useState({ loading: true, user: null, role: null });
  const [loginPortal, setLoginPortal] = useState("doctor");
  const [doctorTab, setDoctorTab] = useState("consultation");

  useEffect(() => {
    const token = getToken();
    if (!token) {
      setAuthState({ loading: false, user: null, role: null });
      return;
    }

    apiRequest("/auth/me")
      .then((data) => {
        const user = data.role === "patient" ? data.patient : data.doctor;
        setAuthState({ loading: false, user, role: data.role });
      })
      .catch(() => {
        setToken("");
        setAuthState({ loading: false, user: null, role: null });
      });
  }, []);

  function handleLoginSuccess(data) {
    setToken(data.token);
    const user = data.role === "patient" ? data.patient : data.doctor;
    setAuthState({ loading: false, user, role: data.role });
    setDoctorTab("consultation");
  }

  function handleLogout() {
    const previousRole = authState.role;
    setToken("");
    setLoginPortal(previousRole === "patient" ? "patient" : "doctor");
    setAuthState({ loading: false, user: null, role: null });
  }

  if (authState.loading) {
    return (
      <div className="loading-screen">
        <Activity className="spin" size={24} />
        <span>Loading clinical workspace...</span>
      </div>
    );
  }

  if (!authState.user) {
    return <LoginPage initialPortal={loginPortal} onLoginSuccess={handleLoginSuccess} />;
  }

  const isDoctorOrAdmin = authState.role === "doctor" || authState.role === "admin";

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand-block">
          <div className="brand-badge">
            {isDoctorOrAdmin ? <Stethoscope size={20} /> : <UserCheck size={20} />}
          </div>
          <div>
            <div className="brand-title">
              Convo Assistant · {isDoctorOrAdmin ? "Doctor Portal" : "Patient Portal"}
            </div>
            <div className="brand-sub">
              {isDoctorOrAdmin
                ? `${authState.user.name} · ${authState.user.specialty || "Doctor"}`
                : `${authState.user.name} (${authState.user.patientCode}) · Patient Portal`}
            </div>
          </div>
        </div>

        {isDoctorOrAdmin && (
          <nav className="nav-tabs">
            <button
              type="button"
              className={`nav-tab ${doctorTab === "consultation" ? "active" : ""}`}
              onClick={() => setDoctorTab("consultation")}
            >
              <Users size={16} />
              Consultation & SOAP
            </button>
            <button
              type="button"
              className={`nav-tab ${doctorTab === "admin" ? "active" : ""}`}
              onClick={() => setDoctorTab("admin")}
            >
              <ShieldCheck size={16} />
              Audit & Metrics
            </button>
          </nav>
        )}

        <button type="button" className="btn btn-ghost" onClick={handleLogout}>
          <LogOut size={16} />
          Sign Out
        </button>
      </header>

      <main className="main-content">
        {authState.role === "patient" ? (
          <PatientPortal patient={authState.user} />
        ) : doctorTab === "admin" ? (
          <AdminAuditPage />
        ) : (
          <DoctorWorkspace doctor={authState.user} />
        )}
      </main>
    </div>
  );
}