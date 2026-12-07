import { useEffect, useRef, useState, type FormEvent } from "react";
import { Navigate, Outlet, useLocation, useNavigate } from "react-router-dom";
import { Eye, EyeOff, LockKeyhole, Mail } from "lucide-react";
import { apiFetch, type UserProfile } from "../api/client";
import { useAuth } from "../context/AuthContext";
import "../styles/admin-login.css";

export function AdminIpGate() {
  const { key } = useLocation();
  const [decision, setDecision] = useState<{ key: string; allowed: boolean } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const check = async () => {
      try {
        const result = await fetch("/api/admin/access", { cache: "no-store", signal: controller.signal });
        if (!controller.signal.aborted) setDecision({ key, allowed: result.status === 204 });
      } catch {
        if (!controller.signal.aborted) setDecision({ key, allowed: false });
      }
    };
    void check();
    const poll = window.setInterval(check, 5000);
    return () => {
      controller.abort();
      window.clearInterval(poll);
    };
  }, [key]);

  if (decision?.key !== key) return null;
  return decision.allowed ? <Outlet /> : <Navigate to="/" replace />;
}

export function AdminSessionGate() {
  const { user, loading } = useAuth();
  if (loading) return null;
  return user?.role === "admin" ? <Outlet /> : <Navigate to="/admin/login" replace />;
}

export function AdminLoginPage() {
  const { user, loading, loginWithToken } = useAuth();
  const navigate = useNavigate();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  if (loading) return null;
  if (user?.role === "admin") return <Navigate to="/admin" replace />;

  const signIn = async (event: FormEvent) => {
    event.preventDefault();
    setError("");
    setBusy(true);
    try {
      const result = await apiFetch<{ accessToken: string; user: UserProfile }>("/api/admin/login", {
        method: "POST",
        body: JSON.stringify({ email, password }),
      });
      loginWithToken(result.accessToken, result.user);
      navigate("/admin", { replace: true });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="adminLoginScreen">
      <section className="adminLoginCard" aria-labelledby="admin-login-title">
        <header className="adminLoginHeading">
          <img className="adminLoginLogo" src="/branding/ego-logo.png" alt="EGO TOPUP" width={144} height={144} />
          <h1 id="admin-login-title">Welcome back</h1>
          <p>Sign in to your admin dashboard.</p>
        </header>
        <form className="adminLoginForm" onSubmit={signIn}>
          <div className="adminLoginField">
            <label htmlFor="admin-email">Admin email</label>
            <div className="adminLoginInput">
              <span className="adminLoginIcon"><Mail size={19} aria-hidden="true" /></span>
              <input id="admin-email" required type="email" autoComplete="username" placeholder="you@example.com"
                value={email} onChange={(event) => setEmail(event.target.value)} />
            </div>
          </div>
          <div className="adminLoginField">
            <label htmlFor="admin-password">Password</label>
            <div className="adminLoginInput">
              <span className="adminLoginIcon"><LockKeyhole size={19} aria-hidden="true" /></span>
              <input id="admin-password" required type={showPassword ? "text" : "password"}
                autoComplete="current-password" placeholder="Enter your password"
                value={password} onChange={(event) => setPassword(event.target.value)} />
              <button type="button" className="adminLoginReveal" aria-label={showPassword ? "Hide password" : "Show password"}
                onClick={() => setShowPassword(!showPassword)}>
                {showPassword ? <EyeOff size={19} aria-hidden="true" /> : <Eye size={19} aria-hidden="true" />}
              </button>
            </div>
          </div>
          {error && <p className="adminLoginError" role="alert">{error}</p>}
          <button className="adminLoginSubmit" type="submit" disabled={busy}>{busy ? "Signing in…" : "Sign in"}</button>
        </form>
      </section>
    </div>
  );
}

export function AdminInvitePage() {
  const { hash } = useLocation();
  const navigate = useNavigate();
  const [error, setError] = useState("");
  const redemption = useRef<{ token: string; result: Promise<unknown> } | null>(null);

  useEffect(() => {
    const token = hash.slice(1);
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) {
      navigate("/", { replace: true });
      return;
    }
    if (redemption.current?.token !== token) {
      redemption.current = {
        token,
        result: apiFetch("/api/admin-invites/redeem", {
          method: "POST",
          body: JSON.stringify({ token }),
        }),
      };
    }
    let current = true;
    redemption.current.result.then(
      () => { if (current) navigate("/admin/login", { replace: true }); },
      () => { if (current) setError("This invite could not be used. Ask the main admin for a new link."); },
    );
    return () => { current = false; };
  }, [hash, navigate]);

  return (
    <div className="container" style={{ maxWidth: 460, marginBlock: "clamp(32px, 12vh, 112px) 48px" }}>
      <section className="cinema-panel" style={{ padding: 26 }}>
        <h1 style={{ margin: "0 0 14px", fontSize: "1.45rem" }}>Admin invitation</h1>
        <p role={error ? "alert" : "status"}>{error || "Approving your network address…"}</p>
        {error && <button type="button" className="btn btn-ghost" onClick={() => navigate("/", { replace: true })}>Back to home</button>}
      </section>
    </div>
  );
}
