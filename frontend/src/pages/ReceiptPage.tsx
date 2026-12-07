import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { QRCodeSVG } from "qrcode.react";
import { AlertCircle, CheckCircle2, Clock } from "lucide-react";
import { apiFetch, type OrderRecord } from "../api/client";
import { KhqrPaymentSheet } from "../components/KhqrPaymentSheet";
import "../styles/receipt.css";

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
  const isPaid = Boolean(order.paidAt) || order.payment?.status === "Paid";
  const needsAttention = ["failed", "cancelled", "manual_review"].includes(order.status);
  const StatusIcon = isCompleted ? CheckCircle2 : needsAttention ? AlertCircle : Clock;
  const status = isCompleted ? "Delivered" : order.status.replaceAll("_", " ");
  const timestamp = new Date(order.createdAt);
  const createdAt = Number.isFinite(timestamp.getTime())
    ? new Intl.DateTimeFormat("en-US", {
        timeZone: "Asia/Bangkok", dateStyle: "medium", timeStyle: "medium",
      }).format(timestamp)
    : "Unavailable";
  const details = [
    ["Order ID", order.orderId],
    ["Game", order.gameName],
    ["Package", order.packageName],
    ["Player ID", order.zoneId ? `${order.userId} (${order.zoneId})` : order.userId],
    ["Nickname", order.nickname || "?"],
    ["Created At", createdAt],
  ];

  return (
    <div className="receiptPage">
      <article className="receiptCard" aria-labelledby="receipt-title">
        <header className="receiptHeader">
          <img className="receiptLogo" src="/branding/ego-logo.png" alt="EGO TOPUP" width={76} height={76} />
          <h1 id="receipt-title">Order Receipt</h1>
          <span className="receiptStatus" data-tone={isCompleted ? "success" : needsAttention ? "attention" : "pending"}>
            <StatusIcon size={15} aria-hidden="true" /> {status}
          </span>
        </header>

        <div className="receiptAmount">
          <span>{isPaid ? "Total Paid" : "Amount Due"}</span>
          <strong>{order.totalUsd.toLocaleString("en-US", { style: "currency", currency: "USD" })}</strong>
          {order.discountUsd > 0 && <small>Includes a ${order.discountUsd.toLocaleString("en-US", { style: "currency", currency: "USD" })} discount</small>}
        </div>

        <dl className="receiptDetails">
          {details.map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>

        {error && <p className="receiptMessage" role="status">Connection interrupted. Retrying the order status.</p>}
        {order.status === "pending_payment" && (
          <div className="receiptPayment">
            {order.khqrString && <div className="receiptQr"><QRCodeSVG value={order.khqrString} size={200} /></div>}
            <p>After paying, send your order ID and bank transaction reference to <Link to="/contact">support</Link>.</p>
          </div>
        )}
        <footer className="receiptActions">
          <Link to={`/games/${encodeURIComponent(order.gameSlug)}`} className="btn btn-gold">Top Up Again</Link>
        </footer>
      </article>
    </div>
  );
}
