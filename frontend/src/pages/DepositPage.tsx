import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowDownLeft, Wallet } from "lucide-react";
import { apiFetch, type GameItem } from "../api/client";
import { useAuth } from "../context/AuthContext";
import { GameCoverArt } from "../components/GameCoverArt";

interface WalletTx {
  txId?: string;
  reference: string;
  type: string;
  amountUsd: number;
  description: string;
  createdAt: string;
}

export function DepositPage({ games = [] }: { games?: GameItem[] }) {
  const { user, refreshUser } = useAuth();
  const [amount, setAmount] = useState(10);
  const [txs, setTxs] = useState<WalletTx[]>([]);
  const [loading, setLoading] = useState(false);
  const [msg, setMsg] = useState("");

  const loadTxs = () => {
    if (!user) return;
    apiFetch<WalletTx[]>("/api/wallet/transactions")
      .then(setTxs)
      .catch(() => {});
  };

  useEffect(() => {
    loadTxs();
  }, [user?.email]);

  const handleDeposit = async () => {
    setLoading(true);
    setMsg("");
    try {
      await apiFetch("/api/wallet/deposit", {
        method: "POST",
        body: JSON.stringify({ amountUsd: amount, method: "aba_khqr_v2" }),
      });
      await refreshUser();
      loadTxs();
      setMsg(`Successfully deposited $${amount.toFixed(2)} to your EGO Wallet.`);
    } catch (err: any) {
      setMsg(err.message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="container" style={{ paddingTop: "24px", paddingBottom: "56px" }}>
      {!user ? (
        <div className="cinema-panel cinema-panel-glow" style={{ padding: "32px", textAlign: "center", marginBottom: "28px" }}>
          <Wallet size={36} color="var(--color-cinema-gold)" style={{ marginBottom: "12px" }} />
          <h1 style={{ margin: "0 0 8px", fontSize: "1.5rem" }}>EGO Wallet Deposit</h1>
          <p style={{ color: "var(--color-muted-text)", marginBottom: "20px" }}>
            Sign in or create an account to deposit funds via ABA KHQR and check out in one click.
          </p>
          <Link to="/profile" className="btn btn-gold">
            Sign In / Register
          </Link>
        </div>
      ) : (
        <>
          <div className="cinema-panel cinema-panel-glow" style={{ padding: "26px", marginBottom: "22px" }}>
            <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: "16px" }}>
              <div>
                <div style={{ fontSize: "0.84rem", color: "var(--color-muted-text)" }}>Available Wallet Balance</div>
                <div style={{ fontSize: "2.2rem", fontWeight: 900, color: "var(--color-cinema-gold)" }}>
                  ${user.walletBalance.toFixed(2)}
                </div>
              </div>
              <span className="pill-badge">{user.email}</span>
            </div>

            <div style={{ marginTop: "20px" }}>
              <label className="field-label">Select Deposit Amount (USD)</label>
              <div style={{ display: "flex", flexWrap: "wrap", gap: "10px", marginBottom: "14px" }}>
                {[5, 10, 25, 50, 100].map((v) => (
                  <button
                    key={v}
                    type="button"
                    className={`category-tab ${amount === v ? "active" : ""}`}
                    onClick={() => setAmount(v)}
                  >
                    ${v}
                  </button>
                ))}
              </div>

              <div style={{ display: "flex", gap: "10px", flexWrap: "wrap" }}>
                <input
                  type="number"
                  min={1}
                  max={5000}
                  className="field-input"
                  style={{ maxWidth: "200px" }}
                  value={amount}
                  onChange={(e) => setAmount(Number(e.target.value))}
                />
                <button type="button" className="btn btn-gold" disabled={loading} onClick={handleDeposit}>
                  <ArrowDownLeft size={16} />
                  <span>{loading ? "Processing..." : `Deposit $${amount.toFixed(2)} via ABA KHQR`}</span>
                </button>
              </div>
              {msg ? <p style={{ marginTop: "12px", color: "var(--color-cinema-emerald)", fontWeight: 600 }}>{msg}</p> : null}
            </div>
          </div>

          <div className="cinema-panel" style={{ padding: "22px", marginBottom: "28px" }}>
            <h2 style={{ margin: "0 0 14px", fontSize: "1.15rem" }}>Wallet Transactions</h2>
            {txs.length === 0 ? (
              <p style={{ color: "var(--color-muted-text)" }}>No transactions yet.</p>
            ) : (
              <div style={{ display: "grid", gap: "10px" }}>
                {txs.map((t, idx) => (
                  <div
                    key={t.reference + idx}
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      padding: "12px 14px",
                      borderRadius: "12px",
                      background: "var(--color-panel-soft)",
                      border: "1px solid var(--color-border-subtle)",
                    }}
                  >
                    <div>
                      <div style={{ fontWeight: 700, fontSize: "0.92rem" }}>{t.description}</div>
                      <div style={{ fontSize: "0.78rem", color: "var(--color-muted-text)" }}>
                        {t.reference} • {new Date(t.createdAt).toLocaleString()}
                      </div>
                    </div>
                    <div
                      style={{
                        fontWeight: 800,
                        color: t.amountUsd >= 0 ? "var(--color-cinema-emerald)" : "var(--color-danger)",
                      }}
                    >
                      {t.amountUsd >= 0 ? `+$${t.amountUsd.toFixed(2)}` : `-$${Math.abs(t.amountUsd).toFixed(2)}`}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      )}

      {/* Cloned 5-Column depositGameGrid */}
      {games.length > 0 ? (
        <section>
          <h2 style={{ margin: "0 0 14px", fontSize: "1.2rem" }}>Quick Game Top-Up</h2>
          <div className="depositGameGrid">
            {games.slice(0, 10).map((g) => (
              <Link key={g.slug} to={`/games/${g.slug}`} className="depositGameCard">
                <GameCoverArt game={g} height={135} />
                <div className="game-card-body">
                  <div className="game-card-title">{g.name}</div>
                  <div className="game-card-meta">
                    <span>{g.currencyLabel}</span>
                    <span className="game-price-tag">From ${g.lowestPrice.toFixed(2)}</span>
                  </div>
                </div>
              </Link>
            ))}
          </div>
        </section>
      ) : null}
    </div>
  );
}
