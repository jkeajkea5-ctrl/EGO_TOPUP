import { useState } from "react";
import { Link } from "react-router-dom";
import { LogOut, Shield, User, Wallet } from "lucide-react";
import { apiFetch, type UserProfile } from "../api/client";
import { useAuth } from "../context/AuthContext";

export function ProfilePage() {
  const { user, loginWithToken, logout } = useAuth();
  const [mode, setMode] = useState<"login" | "register">("login");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setLoading(true);
    try {
      const endpoint = mode === "login" ? "/api/auth/login" : "/api/auth/register";
      const body = mode === "login" ? { email, password } : { name, email, phone, password };
      const res = await apiFetch<{ accessToken: string; user: UserProfile }>(endpoint, {
        method: "POST",
        body: JSON.stringify(body),
      });
      loginWithToken(res.accessToken, res.user);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  if (user) {
    return (
      <div className="container" style={{ paddingTop: "32px", paddingBottom: "56px", maxWidth: "620px" }}>
        <div className="cinema-panel cinema-panel-glow" style={{ padding: "28px" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "14px", marginBottom: "20px" }}>
            <div
              style={{
                width: 52,
                height: 52,
                borderRadius: 16,
                background: "var(--ego-gold-gradient)",
                color: "#07090f",
                display: "grid",
                placeItems: "center",
                fontWeight: 900,
                fontSize: "1.25rem",
              }}
            >
              {user.name.slice(0, 1).toUpperCase()}
            </div>
            <div>
              <h1 style={{ margin: 0, fontSize: "1.4rem" }}>{user.name}</h1>
              <div style={{ color: "var(--color-muted-text)", fontSize: "0.88rem" }}>{user.email}</div>
            </div>
          </div>

          <div
            style={{
              padding: "18px",
              borderRadius: "16px",
              background: "var(--color-panel-soft)",
              border: "1px solid var(--color-border-subtle)",
              marginBottom: "20px",
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
            }}
          >
            <div>
              <div style={{ fontSize: "0.8rem", color: "var(--color-muted-text)" }}>EGO Wallet Balance</div>
              <div style={{ fontSize: "1.7rem", fontWeight: 900, color: "var(--color-cinema-gold)" }}>
                ${user.walletBalance.toFixed(2)}
              </div>
            </div>
            <Link to="/deposit" className="btn btn-gold">
              <Wallet size={16} />
              <span>Deposit</span>
            </Link>
          </div>

          <div style={{ display: "flex", flexWrap: "wrap", gap: "10px" }}>
            <Link to="/orders" className="btn btn-ghost">
              My Orders
            </Link>
            {user.role === "admin" ? (
              <Link to="/admin" className="btn btn-ghost">
                <Shield size={16} />
                <span>Admin Studio</span>
              </Link>
            ) : null}
            <button type="button" className="btn btn-crimson" onClick={logout} style={{ marginLeft: "auto" }}>
              <LogOut size={16} />
              <span>Sign Out</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="container" style={{ paddingTop: "36px", paddingBottom: "56px", maxWidth: "460px" }}>
      <div className="cinema-panel cinema-panel-glow" style={{ padding: "28px" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "10px", marginBottom: "18px" }}>
          <User size={22} color="var(--color-cinema-gold)" />
          <h1 style={{ margin: 0, fontSize: "1.4rem" }}>
            {mode === "login" ? "Sign In to EGO TOPUP" : "Create Account"}
          </h1>
        </div>

        <div style={{ display: "flex", gap: "8px", marginBottom: "20px" }}>
          <button
            type="button"
            className={`category-tab ${mode === "login" ? "active" : ""}`}
            onClick={() => setMode("login")}
            style={{ flex: 1 }}
          >
            Sign In
          </button>
          <button
            type="button"
            className={`category-tab ${mode === "register" ? "active" : ""}`}
            onClick={() => setMode("register")}
            style={{ flex: 1 }}
          >
            Register
          </button>
        </div>

        <form onSubmit={handleSubmit} style={{ display: "grid", gap: "14px" }}>
          {mode === "register" ? (
            <>
              <div>
                <label className="field-label">Full Name</label>
                <input
                  type="text"
                  required
                  className="field-input"
                  placeholder="Your name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </div>
              <div>
                <label className="field-label">Phone / Telegram</label>
                <input
                  type="text"
                  className="field-input"
                  placeholder="+855 12 345 678"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                />
              </div>
            </>
          ) : null}

          <div>
            <label className="field-label">Email</label>
            <input
              type="email"
              required
              className="field-input"
              placeholder="you@example.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>

          <div>
            <label className="field-label">Password</label>
            <input
              type="password"
              required
              className="field-input"
              placeholder="••••••••"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>

          {error ? (
            <div style={{ color: "var(--color-danger)", fontSize: "0.86rem", fontWeight: 600 }}>{error}</div>
          ) : null}

          <button type="submit" className="btn btn-gold" disabled={loading} style={{ width: "100%" }}>
            {loading ? "Please wait..." : mode === "login" ? "Sign In" : "Create Account"}
          </button>
        </form>
      </div>
    </div>
  );
}
