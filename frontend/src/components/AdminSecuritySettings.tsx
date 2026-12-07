import { useCallback, useEffect, useState, type FormEvent } from "react";
import { apiFetch } from "../api/client";

interface AdminAccount {
  email: string;
  name: string;
  owner: boolean;
  allowedIps: string[];
}

export function AdminSecuritySettings() {
  const [admins, setAdmins] = useState<AdminAccount[]>([]);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [recipient, setRecipient] = useState("");
  const [link, setLink] = useState("");
  const [duration, setDuration] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const load = useCallback(async () => {
    const result = await apiFetch<{ admins: AdminAccount[] }>("/api/admin/security");
    setAdmins(result.admins);
  }, []);

  useEffect(() => {
    apiFetch<{ admins: AdminAccount[] }>("/api/admin/security")
      .then((result) => setAdmins(result.admins))
      .catch((err) => setError(err.message));
  }, []);

  const addAdmin = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const account = await apiFetch<{ email: string }>("/api/admin/security/admins", {
        method: "POST",
        body: JSON.stringify({ name, email, password }),
      });
      setName("");
      setEmail("");
      setPassword("");
      setRecipient(account.email);
      setNotice("Administrator added. Create an access link for their IP.");
      await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const createInvite = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    setNotice("");
    setLink("");
    try {
      const invite = await apiFetch<{ token: string; expiresInMinutes: number }>("/api/admin/security/invites", {
        method: "POST",
        body: JSON.stringify({ email: recipient }),
      });
      setLink(window.location.origin + "/admin-invite#" + invite.token);
      setDuration(invite.expiresInMinutes);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="cinema-panel" style={{ padding: 20, maxWidth: 560, marginTop: 16 }}>
      <h2 style={{ margin: "0 0 14px", fontSize: "1.15rem" }}>Admin access</h2>
      {error && <p role="alert" style={{ color: "#fda4af" }}>{error}</p>}
      {notice && <p role="status">{notice}</p>}
      <form onSubmit={addAdmin} style={{ display: "grid", gap: 10 }}>
        <label><span className="field-label">Name</span>
          <input required maxLength={120} className="field-input" value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label><span className="field-label">Admin email</span>
          <input required type="email" className="field-input" value={email} onChange={(e) => setEmail(e.target.value)} />
        </label>
        <label><span className="field-label">Initial password</span>
          <input required type="password" minLength={14} maxLength={72} autoComplete="new-password"
            className="field-input" value={password} onChange={(e) => setPassword(e.target.value)} />
        </label>
        <button className="btn btn-gold" type="submit" disabled={busy}>Add admin</button>
      </form>
      <form onSubmit={createInvite} style={{ display: "grid", gap: 10, marginTop: 20 }}>
        <label><span className="field-label">Admin for the one-time access link</span>
          <select required className="field-input" value={recipient} onChange={(e) => { setRecipient(e.target.value); setLink(""); }}>
            <option value="">Select an admin</option>
            {admins.map((admin) => <option key={admin.email} value={admin.email}>{admin.email}</option>)}
          </select>
        </label>
        <button className="btn btn-ghost" type="submit" disabled={busy || !recipient}>Create access link</button>
      </form>
      {link && (
        <div style={{ marginTop: 12 }}>
          <label><span className="field-label">One-time link · expires in {duration} minutes</span>
            <input readOnly className="field-input" value={link} onFocus={(e) => e.target.select()} />
          </label>
          <button type="button" className="btn btn-ghost" style={{ marginTop: 8 }} onClick={async () => {
            try {
              await navigator.clipboard.writeText(link);
              setNotice("Access link copied.");
            } catch {
              setNotice("Select the access link to copy it.");
            }
          }}>Copy link</button>
        </div>
      )}
      {admins.length > 0 && (
        <ul style={{ margin: "20px 0 0", paddingLeft: 18, overflowWrap: "anywhere" }}>
          {admins.map((admin) => (
            <li key={admin.email}>{admin.email}{admin.owner ? " (main admin)" : ""}
              {admin.allowedIps.length > 0 && <div>{admin.allowedIps.join(", ")}</div>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
