import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, Download, Loader2 } from "lucide-react";
import { Link } from "react-router-dom";
import type { OrderRecord } from "../api/client";
import "../styles/khqr-checkout.css";

const QR_LIFETIME_SECONDS = 600;
const TIMER_RADIUS = 9;
const TIMER_CIRCUMFERENCE = 2 * Math.PI * TIMER_RADIUS;

interface Props {
  order: OrderRecord;
  overStorefront: boolean;
  requestingQr: boolean;
  error: string;
  onRequestQr: (generation?: number) => void;
  onBackdropDismiss: () => void;
}

export function KhqrPaymentSheet({ order, overStorefront, requestingQr, error, onRequestQr, onBackdropDismiss }: Props) {
  const [now, setNow] = useState(() => Date.now());
  const [isAndroid] = useState(() => /Android/i.test(navigator.userAgent));
  const qrElement = useRef<HTMLImageElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const payment = order.payment;
  const expiresAt = payment?.expiresAt ? Date.parse(payment.expiresAt) : null;

  useEffect(() => {
    if (payment?.status !== "Pending" || expiresAt === null) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [payment?.status, expiresAt]);

  useEffect(() => {
    if (!overStorefront) return;
    closeButton.current?.focus({ preventScroll: true });
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") onBackdropDismiss();
    };
    document.addEventListener("keydown", closeOnEscape);
    return () => document.removeEventListener("keydown", closeOnEscape);
  }, [onBackdropDismiss, overStorefront]);

  const secondsLeft = expiresAt === null ? null : Math.max(0, Math.ceil((expiresAt - now) / 1000));
  const count = secondsLeft === null ? "" : Math.floor(secondsLeft / 60) + ":" + String(secondsLeft % 60).padStart(2, "0");
  const remainingFraction = Math.min(1, (secondsLeft ?? 0) / QR_LIFETIME_SECONDS);
  const review = order.paymentIssue === "underpaid" || payment?.status === "UnderPaid";
  const canPay = !review && payment?.status === "Pending" && secondsLeft !== 0;
  const qr = canPay ? payment?.qrImage : null;
  const abaLink = isAndroid
    ? payment?.abaAndroidDeepLink || payment?.abaDeepLink
    : payment?.abaDeepLink || payment?.abaAndroidDeepLink;
  const paymentLink = abaLink || payment?.checkoutUrl;
  const gamePath = "/games/" + encodeURIComponent(order.gameSlug);

  const downloadQr = () => {
    const image = qrElement.current;
    if (!image?.naturalWidth || !qr) return;
    const save = (url: string, format: string) => {
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = order.orderId + "-khqr." + format;
      anchor.click();
    };
    const saveOriginal = () => save(qr, qr.startsWith("data:image/png") ? "png" : "svg");
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 512;
    const context = canvas.getContext("2d");
    if (!context) {
      saveOriginal();
      return;
    }
    context.fillStyle = "#fff";
    context.fillRect(0, 0, 512, 512);
    context.imageSmoothingEnabled = false;
    try {
      context.drawImage(image, 16, 16, 480, 480);
      canvas.toBlob((blob) => {
        if (!blob) {
          saveOriginal();
          return;
        }
        const url = URL.createObjectURL(blob);
        save(url, "png");
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      }, "image/png");
    } catch {
      saveOriginal();
    }
  };

  return (
    <div
      className={overStorefront ? "khqr-screen khqr-screen-overlay" : "khqr-screen"}
      onClick={(event) => {
        if (event.target === event.currentTarget) onBackdropDismiss();
      }}
    >
      <section className="khqr-sheet" role={overStorefront ? "dialog" : undefined}
        aria-modal={overStorefront || undefined} aria-labelledby="khqr-payment-title">
        <header className="khqr-sheet-header">
          {overStorefront ? (
            <button type="button" ref={closeButton} className="khqr-close" onClick={onBackdropDismiss} aria-label="Close payment">
              <span aria-hidden="true" />
            </button>
          ) : (
            <Link to={gamePath} className="khqr-close" aria-label="Back to top-up">
              <span aria-hidden="true" />
            </Link>
          )}
          <h1 id="khqr-payment-title">KHQR</h1>
        </header>

        <div className="khqr-summary">
          <div>
            <span className="khqr-merchant">EGO TOPUP</span>
            <p className="khqr-amount">{order.totalUsd.toFixed(2)} <span>USD</span></p>
          </div>
          {canPay && secondsLeft !== null && (
            <div className="khqr-countdown" role="timer" aria-label={"QR expires in " + count}>
              <svg className="khqr-ring" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <circle className="khqr-ring-track" cx={12} cy={12} r={TIMER_RADIUS} strokeWidth={3} />
                <circle className="khqr-ring-progress" cx={12} cy={12} r={TIMER_RADIUS}
                  strokeWidth={3} strokeLinecap="round" transform="rotate(-90 12 12)"
                  strokeDasharray={TIMER_CIRCUMFERENCE} strokeDashoffset={TIMER_CIRCUMFERENCE * (1 - remainingFraction)} />
              </svg>
              {count}
            </div>
          )}
        </div>

        <div className="khqr-sheet-body">
          {canPay ? (
            <>
              {qr && (
                <>
                  <img className="khqr-payment-code" ref={qrElement} src={qr} alt="Scan this KHQR code to pay" />
                  <p className="khqr-scan-label">Scan to pay</p>
                </>
              )}
              {qr && (
                <div className="khqr-download-group">
                  <button type="button" className="khqr-download" onClick={downloadQr}>
                    <Download size={18} aria-hidden="true" /> Download QR
                  </button>
                  <p className="khqr-download-hint">Use the saved QR in a KHQR-enabled banking app.</p>
                </div>
              )}
              {paymentLink && (
                <a href={paymentLink} className="khqr-app-link">
                  {abaLink ? "Open ABA Mobile" : "Open ABA checkout"} <ArrowUpRight size={17} aria-hidden="true" />
                </a>
              )}
            </>
          ) : review ? (
            <p>Payment amount needs review. Contact <Link to="/contact">support</Link> before paying again.</p>
          ) : !payment || payment.status === "Expired" || payment.status === "Failed" ? (
            <>
              {payment && <p>{payment.status === "Expired" ? "This QR expired." : "The payment failed."}</p>}
              <button className="khqr-app-link" type="button" disabled={requestingQr}
                onClick={() => onRequestQr(payment?.generation)}>
                {requestingQr ? "Requesting QR…" : "Get a new QR"}
              </button>
            </>
          ) : (
            <p className="khqr-progress" role="status">
              <Loader2 size={18} aria-hidden="true" />
              {payment.status === "Creating" ? (payment.retrying ? "Retrying QR creation…" : "Preparing your QR…")
                : "Checking payment status…"}
            </p>
          )}
          {error && <p className="khqr-error" role="alert">{error}</p>}
        </div>
      </section>
    </div>
  );
}
