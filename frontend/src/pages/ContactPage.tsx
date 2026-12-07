import { useState } from "react";
import { Clock, MessageCircle, Send, ShieldCheck } from "lucide-react";
import { apiFetch } from "../api/client";

export function ContactPage({ telegramUrl = "https://t.me/egotopup_support" }: { telegramUrl?: string }) {
  const [name, setName] = useState("");
  const [contact, setContact] = useState("");
  const [topic, setTopic] = useState("Order Support");
  const [orderId, setOrderId] = useState("");
  const [message, setMessage] = useState("");
  const [ticketId, setTicketId] = useState("");
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    try {
      const res = await apiFetch<{ ticketId: string }>("/api/contact", {
        method: "POST",
        body: JSON.stringify({ name, contact, topic, orderId, message }),
      });
      setTicketId(res.ticketId);
      setMessage("");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="container" style={{ paddingTop: "28px", paddingBottom: "56px" }}>
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(300px, 1fr))",
          gap: "18px",
          alignItems: "start",
        }}
      >
        {/* Support Ticket Box */}
        <div className="cinema-panel cinema-panel-glow" style={{ padding: "26px" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "10px", marginBottom: "8px" }}>
            <MessageCircle size={22} color="var(--color-cinema-gold)" />
            <h1 style={{ margin: 0, fontSize: "1.45rem" }}>24/7 Cinematic Support</h1>
          </div>
          <p style={{ margin: "0 0 20px", color: "var(--color-muted-text)", fontSize: "0.9rem" }}>
            Need help with a KHQR transaction or delayed order? Submit a ticket below.
          </p>

          {ticketId ? (
            <div
              style={{
                padding: "14px",
                borderRadius: "14px",
                background: "rgba(34,197,94,0.14)",
                border: "1px solid rgba(34,197,94,0.35)",
                color: "var(--color-cinema-emerald)",
                marginBottom: "16px",
                fontWeight: 700,
              }}
            >
              Ticket {ticketId} submitted! Our support team will contact you shortly.
            </div>
          ) : null}

          <form onSubmit={handleSubmit} style={{ display: "grid", gap: "14px" }}>
            <div className="formRowTwoCol">
              <div>
                <label className="field-label">Your Name</label>
                <input
                  type="text"
                  required
                  className="field-input"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </div>
              <div>
                <label className="field-label">Telegram / Phone</label>
                <input
                  type="text"
                  required
                  className="field-input"
                  placeholder="@username or +855..."
                  value={contact}
                  onChange={(e) => setContact(e.target.value)}
                />
              </div>
            </div>

            <div className="formRowTwoCol">
              <div>
                <label className="field-label">Topic</label>
                <select className="field-input" value={topic} onChange={(e) => setTopic(e.target.value)}>
                  <option>Order Support</option>
                  <option>KHQR Payment Issue</option>
                  <option>Wallet Deposit</option>
                  <option>Partnership / Reseller</option>
                </select>
              </div>
              <div>
                <label className="field-label">Order ID (Optional)</label>
                <input
                  type="text"
                  className="field-input"
                  placeholder="EGO-XXXXXXXX"
                  value={orderId}
                  onChange={(e) => setOrderId(e.target.value)}
                />
              </div>
            </div>

            <div>
              <label className="field-label">Message</label>
              <textarea
                required
                rows={4}
                className="field-input"
                placeholder="Describe how we can help..."
                value={message}
                onChange={(e) => setMessage(e.target.value)}
              />
            </div>

            <button type="submit" className="btn btn-gold" disabled={loading}>
              <Send size={16} />
              <span>{loading ? "Sending..." : "Submit Support Ticket"}</span>
            </button>
          </form>
        </div>

        {/* Direct Channels & FAQ Box */}
        <div style={{ display: "grid", gap: "16px" }}>
          <div className="cinema-panel" style={{ padding: "22px" }}>
            <h2 style={{ margin: "0 0 12px", fontSize: "1.15rem" }}>Direct Channels</h2>
            <div style={{ display: "grid", gap: "12px" }}>
              <a
                href={telegramUrl}
                target="_blank"
                rel="noreferrer"
                className="btn btn-gold"
                style={{ justifyContent: "flex-start" }}
              >
                <Send size={16} />
                <span>Telegram Live Support (@egotopup_support)</span>
              </a>
              <div style={{ display: "flex", alignItems: "center", gap: "10px", fontSize: "0.88rem", color: "var(--color-muted-text)" }}>
                <Clock size={16} color="var(--color-cinema-gold)" />
                <span>Average response time: under 5 minutes (24/7)</span>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: "10px", fontSize: "0.88rem", color: "var(--color-muted-text)" }}>
                <ShieldCheck size={16} color="var(--color-cinema-emerald)" />
                <span>Verified Cambodia ABA KHQR Merchant</span>
              </div>
            </div>
          </div>

          <div className="cinema-panel" style={{ padding: "22px" }}>
            <h2 style={{ margin: "0 0 10px", fontSize: "1.15rem" }}>Quick FAQ</h2>
            <div style={{ display: "grid", gap: "10px", fontSize: "0.86rem", color: "var(--color-muted-text)", lineHeight: 1.5 }}>
              <div>
                <strong style={{ color: "var(--color-global-text)" }}>How fast are diamonds delivered?</strong>
                <div>Most orders are delivered automatically within 5–15 seconds after KHQR payment.</div>
              </div>
              <div>
                <strong style={{ color: "var(--color-global-text)" }}>What if I entered the wrong Player ID?</strong>
                <div>Always click &ldquo;Check ID&rdquo; before paying so you can confirm your in-game nickname.</div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
