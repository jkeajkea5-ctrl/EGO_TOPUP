import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { QRCodeSVG } from "qrcode.react";
import { CheckCircle2, Clock, Printer, ReceiptText } from "lucide-react";
import { apiFetch, type OrderRecord } from "../api/client";
import { KhqrPaymentSheet } from "../components/KhqrPaymentSheet";

export function ReceiptPage({ overStorefront = false }: { overStorefront?: boolean }) {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const orderId = params.get("orderId") || "";
  const [order, setOrder] = useState<OrderRecord | null>(null);
  const [error, setError] = useState("");
  const [paymentError, setPaymentError] = useState("");
  const [requestingPayment, setRequestingPayment] = useState(false);
  const gameSlug = order?.gameSlug;
  const orderPath = `/api/orders/${encodeURIComponent(orderId)}`;

  useEffect(() => {
    if (!orderId) return;
    let cancelled = false;
    let retry: ReturnType<typeof setTimeout>;
    const load = async () => {
      try {
        const current = await apiFetch<OrderRecord>(orderPath);
        if (cancelled) return;
        if (overStorefront && current.status !== "pending_payment") {
          navigate(`/receipt?orderId=${encodeURIComponent(orderId)}`, { replace: true, state: null });
          return;
        }
        setError("");
        setOrder(current);
        if (current.status === "pending_payment" || current.status === "pending_fulfillment" || current.status === "processing") {
          retry = setTimeout(load, current.status === "pending_payment" && current.paymentProvider === "khqrpay" ? 3000 : 5000);
        }
      } catch (err) {
        if (!cancelled) {
          setError((err as Error).message);
          retry = setTimeout(load, 5000);
        }
      }
    };
    load();
    return () => {
      cancelled = true;
      clearTimeout(retry);
    };
  }, [navigate, orderId, orderPath, overStorefront]);

  const requestQr = async (previousGeneration?: number) => {
    setPaymentError("");
    setRequestingPayment(true);
    try {
      const updated = await apiFetch<OrderRecord>(`${orderPath}/payment`, {
        method: "POST",
        body: JSON.stringify({ previousGeneration }),
      });
      setOrder(updated);
    } catch (err) {
      setPaymentError((err as Error).message);
    } finally {
      setRequestingPayment(false);
    }
  };

  const confirmClosePayment = useCallback(() => {
    if (!window.confirm("Close the payment screen? Your order will stay open.")) return;
    if (overStorefront) navigate(-1);
    else if (gameSlug) navigate(`/games/${encodeURIComponent(gameSlug)}`);
  }, [gameSlug, navigate, overStorefront]);

  if (!orderId) {
    return (
      <div className="container" style={{ padding: "56px 18px", textAlign: "center" }}>
        <h2>No Order ID Provided</h2>
        <Link to="/orders" className="btn btn-gold">
          Go to Order Lookup
        </Link>
      </div>
    );
  }

  if (error && !order && !overStorefront) {
    return (
      <div className="container" style={{ padding: "56px 18px", textAlign: "center" }}>
        <h2>Receipt Not Found</h2>
        <p style={{ color: "var(--color-muted-text)" }}>{error}</p>
        <Link to="/orders" className="btn btn-gold">
          Track Orders
        </Link>
      </div>
    );
  }

  if (!order) {
    if (overStorefront) {
      return (
        <div className="khqr-screen khqr-screen-overlay" onClick={(event) => {
          if (event.target === event.currentTarget) confirmClosePayment();
        }}>
          <section className="khqr-sheet khqr-sheet-body" aria-label="ABA payment">
            <p role="status">{error || "Preparing your payment…"}</p>
            <button type="button" className="khqr-app-link" onClick={confirmClosePayment}>Back to top-up</button>
          </section>
        </div>
      );
    }
    return (
      <div className="container" style={{ padding: "56px 18px", textAlign: "center" }}>
        Loading receipt...
      </div>
    );
  }

  if (order.status === "pending_payment" && order.paymentProvider === "khqrpay") {
    return (
      <KhqrPaymentSheet
        order={order}
        overStorefront={overStorefront}
        requestingQr={requestingPayment}
        onRequestQr={requestQr}
        onBackdropDismiss={confirmClosePayment}
        error={paymentError || (error ? "Connection interrupted. Retrying payment status." : "")}
      />
    );
  }

  const isCompleted = order.status === "completed";

  return (
    <div className="container" style={{ paddingTop: "32px", paddingBottom: "64px", maxWidth: "660px" }}>
      <div className="cinema-panel cinema-panel-glow" style={{ padding: "28px" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "18px" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
            <ReceiptText size={22} color="var(--color-cinema-gold)" />
            <h1 style={{ margin: 0, fontSize: "1.35rem" }}>Order Receipt</h1>
          </div>
          <span
            className="pill-badge"
            style={{
              background: isCompleted ? "rgba(34,197,94,0.16)" : "rgba(245,196,81,0.16)",
              color: isCompleted ? "var(--color-cinema-emerald)" : "var(--color-cinema-gold)",
              borderColor: isCompleted ? "rgba(34,197,94,0.35)" : "rgba(245,196,81,0.35)",
            }}
          >
            {isCompleted ? <CheckCircle2 size={14} /> : <Clock size={14} />}
            <span style={{ textTransform: "uppercase" }}>{order.status.replaceAll("_", " ")}</span>
          </span>
        </div>

        <div
          style={{
            display: "grid",
            gap: "12px",
            padding: "18px",
            borderRadius: "16px",
            background: "var(--color-panel-soft)",
            border: "1px solid var(--color-border-subtle)",
            marginBottom: "20px",
          }}
        >
          {[
            ["Order ID", order.orderId],
            ["Game", order.gameName],
            ["Package", order.packageName],
            ["Player ID", order.zoneId ? `${order.userId} (${order.zoneId})` : order.userId],
            ["Nickname", order.nickname],
            ["Region", order.region || "—"],
            ["Payment Method", order.paymentMethod.toUpperCase()],
            ["Discount", order.discountUsd > 0 ? `-$${order.discountUsd.toFixed(2)} (${order.promoCode})` : "$0.00"],
            [order.paidAt ? "Total Paid" : "Amount Due", `$${order.totalUsd.toFixed(2)}`],
            ["Created At", new Date(order.createdAt).toLocaleString()],
          ].map(([k, v]) => (
            <div key={k} style={{ display: "flex", justifyContent: "space-between", gap: "12px", fontSize: "0.92rem" }}>
              <span style={{ color: "var(--color-muted-text)" }}>{k}</span>
              <span style={{ fontWeight: 700, textAlign: "right" }}>{v}</span>
            </div>
          ))}
        </div>

        {error && <p role="status">Connection interrupted. Retrying the order status.</p>}
        {order.status === "pending_payment" && (
          <>
            {order.khqrString && <QRCodeSVG value={order.khqrString} size={200} />}
            <p>After paying, send your order ID and bank transaction reference to <Link to="/contact">support</Link>.</p>
          </>
        )}
        <div style={{ display: "flex", flexWrap: "wrap", gap: "12px" }}>
          <button type="button" className="btn btn-ghost" onClick={() => window.print()}>
            <Printer size={16} />
            <span>Print Receipt</span>
          </button>
          <Link to={`/games/${order.gameSlug}`} className="btn btn-gold">
            Top Up Again
          </Link>
        </div>
      </div>
    </div>
  );
}
