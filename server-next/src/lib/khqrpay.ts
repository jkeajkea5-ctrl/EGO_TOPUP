import { type WithId, type Document } from "mongodb";
import { getDb } from "./db";
import { createG2BulkGameOrder, g2bulkCatalogue, localG2BulkStatus, newG2BulkIdempotencyKey } from "./g2bulk";
import { dispatchOrderToSupplier, mapSupplierStatusToLocal } from "./webbuilder";
import { appendTransactionLog } from "./transaction-log";

type Order = WithId<Document>;
const statuses = new Set(["Pending", "Paid", "Expired", "Failed", "UnderPaid"]);

class PaymentRequestError extends Error {
  constructor(readonly retryMs: number) {
    super("KHQR PAY request failed");
  }
}

export function paymentConfigured() {
  return Boolean((process.env.KHQRPAY_API_KEY || process.env.KHQR_PAY_ABA_API_KEY)?.trim());
}

function apiKey() {
  return (process.env.KHQRPAY_API_KEY || process.env.KHQR_PAY_ABA_API_KEY || "").trim();
}

async function request(path: string, init: RequestInit = {}) {
  const response = await fetch("https://khqrpay.site/api/v1/" + path, {
    ...init,
    headers: {
      Accept: "application/json",
      Authorization: "Bearer " + apiKey(),
      ...init.headers,
    },
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  });
  if (response.status === 429 || response.status === 503) {
    const retryAfter = response.headers.get("Retry-After")?.trim();
    const delay = retryAfter && /^\d+$/.test(retryAfter)
      ? Number(retryAfter) * 1000
      : Date.parse(retryAfter || "") - Date.now();
    throw new PaymentRequestError(Number.isFinite(delay) ? Math.max(15_000, delay) : 15_000);
  }
  const data = await response.json();
  if (!response.ok || data?.ok !== true) throw new Error("KHQR PAY request failed");
  return data;
}

function httpsLink(value: unknown, host: string, pathname: string) {
  if (typeof value !== "string" || value.length > 8192) return undefined;
  try {
    const url = new URL(value);
    if (url.origin === "https://" + host && !url.username && !url.password &&
        url.pathname.startsWith(pathname)) return url.href;
  } catch {
    return undefined;
  }
}

function paymentFields(data: Document) {
  const id = String(data.id ?? "");
  const amount = String(data.amount ?? "");
  if (!/^\d{12}$/.test(id) || data.type !== "aba" || !statuses.has(data.status) ||
      !/^\d{1,5}(?:\.\d{1,2})?$/.test(amount)) throw new Error("Invalid KHQR PAY response");
  return { id, amountCents: Math.round(Number(amount) * 100), status: data.status };
}

export function publicOrder(order: Order) {
  const { nextKhqr, nextPaymentCheckAt, nextDispatchAt, paymentTxnId, ...rest } = order;
  void nextKhqr;
  void nextPaymentCheckAt;
  void nextDispatchAt;
  void paymentTxnId;
  return rest;
}

export async function reconcileNextCheckout(order: Order): Promise<Order> {
  if (!order.nextKhqr || !paymentConfigured()) return order;
  const orders = (await getDb()).collection("orders");
  const reload = async () => (await orders.findOne({ _id: order._id })) ?? order;
  const generation = order.payment.generation;

  if (order.status === "pending_payment" && ["Creating", "Pending"].includes(order.payment.status)) {
    const claimed = await orders.updateOne(
      { _id: order._id, status: order.status, "payment.generation": generation, "payment.status": order.payment.status,
        $or: [{ nextPaymentCheckAt: { $exists: false } }, { nextPaymentCheckAt: { $lte: new Date() } }] },
      { $set: { nextPaymentCheckAt: new Date(Date.now() + 12_000) } },
    );
    if (!claimed.modifiedCount) return reload();
    let retryMs = 3000;
    try {
      if (order.payment.status === "Creating") {
        // Retries always use the same amount and key for this QR generation.
        const webhookUrl = process.env.KHQR_PAY_ABA_WEBHOOK_URL?.trim() || process.env.KHQRPAY_WEBHOOK_URL?.trim();
        if (webhookUrl) {
          const parsedWebhookUrl = new URL(webhookUrl);
          if (parsedWebhookUrl.protocol !== "https:" || parsedWebhookUrl.username || parsedWebhookUrl.password) {
            throw new Error("Invalid KHQR webhook URL configuration");
          }
        }
        const data = await request("aba/create", {
          method: "POST",
          headers: { "Content-Type": "application/json", "Idempotency-Key": `qr:${order.orderId}:${generation}` },
          body: JSON.stringify({ amount: order.priceSnapshotCents / 100, ...(webhookUrl ? { webhook: webhookUrl } : {}) }),
        });
        const payment = paymentFields(data);
        const expiry = Date.parse(data.expires_at);
        if (!Number.isFinite(expiry) || payment.amountCents !== order.priceSnapshotCents) throw new Error("QR mismatch");
        const qrImage = typeof data.qr_image === "string" && data.qr_image.length <= 500_000 &&
          /^data:image\/(?:png|svg\+xml)[;,]/.test(data.qr_image) ? data.qr_image : null;
        const checkoutUrl = httpsLink(data.checkout_url, "khqrpay.site", "/pay/");
        if (payment.status === "Pending" && !qrImage && !checkoutUrl) throw new Error("QR missing");
        await orders.updateOne({ _id: order._id, "payment.generation": generation, "payment.status": "Creating" },
          { $set: {
            "nextKhqr.providerId": payment.id,
            payment: { status: "Pending", generation, expiresAt: new Date(expiry).toISOString(), qrImage,
              checkoutUrl: checkoutUrl ?? null,
              abaDeepLink: httpsLink(data.aba_deeplink, "link.payway.com.kh", "/") ??
                httpsLink(data.aba_deeplink, "ababank.com", "/deep-link") ?? null },
          } });
      } else {
        const id = String(order.nextKhqr.providerId);
        const data = await request("payment?id=" + encodeURIComponent(id));
        const result = paymentFields(data.payment);
        if (result.id !== id) throw new Error("Mismatched payment");
        const filter = { _id: order._id, status: "pending_payment", "payment.generation": generation, "payment.status": "Pending" };
        if (result.status === "Paid" && result.amountCents === order.priceSnapshotCents) {
          await appendTransactionLog({ eventId: `payment:khqrpay:${id}:${generation}:paid`, kind: "payment",
            provider: "khqrpay", action: "payment.verified", orderId: String(order.orderId), outcome: "Paid",
            metadata: { amountCents: result.amountCents } });
          await orders.findOneAndUpdate(filter, { $set: {
            "payment.status": "Paid", paidAt: new Date().toISOString(), paymentTxnId: id, status: "pending_fulfillment",
          } }, { returnDocument: "after" });
        } else if (result.status === "Paid" || result.status === "UnderPaid") {
          await appendTransactionLog({ eventId: `payment:khqrpay:${id}:${generation}:underpaid`, kind: "payment",
            provider: "khqrpay", action: "payment.manual_review", orderId: String(order.orderId), outcome: "UnderPaid",
            metadata: { amountCents: result.amountCents, expectedAmountCents: Number(order.priceSnapshotCents) } });
          await orders.updateOne(filter, { $set: { "payment.status": "UnderPaid", paymentIssue: "underpaid" } });
        } else if (result.status !== "Pending") {
          await orders.updateOne(filter, { $set: { "payment.status": result.status } });
        }
      }
    } catch (error) {
      retryMs = error instanceof PaymentRequestError ? error.retryMs : 15_000;
      if (order.payment.status === "Creating") {
        await orders.updateOne({ _id: order._id, "payment.generation": generation, "payment.status": "Creating" },
          { $set: { "payment.retrying": true } });
      }
    } finally {
      await orders.updateOne({ _id: order._id, "payment.generation": generation },
        { $set: { nextPaymentCheckAt: new Date(Date.now() + retryMs) } });
    }
    order = await reload();
  }

  if (order.status !== "pending_fulfillment" || order.payment.status !== "Paid") return order;
  const g2bulkKey = order.supplierProvider === "g2bulk" ? newG2BulkIdempotencyKey() : undefined;
  const claimed = await orders.updateOne(
    { _id: order._id, status: "pending_fulfillment", "payment.status": "Paid", nextDispatchAt: { $exists: false } },
    { $set: { nextDispatchAt: new Date(), fulfillmentIssue: "supplier_submission_started",
      ...(g2bulkKey ? { g2bulkIdempotencyKey: g2bulkKey } : {}) } },
  );
  if (!claimed.modifiedCount) return reload();
  try {
    let updates: Document;
    if (g2bulkKey) {
      const catalogue = await g2bulkCatalogue(order.g2bulkGameCode, true);
      const product = catalogue.find(item => item.id === order.g2bulkCatalogueId && item.name === order.g2bulkCatalogueName);
      if (!product || Math.round(product.amount * 100) >= order.priceSnapshotCents) {
        await orders.updateOne({ _id: order._id }, { $set: { fulfillmentIssue: "g2bulk_price_review" } });
        return reload();
      }
      const upstream = await createG2BulkGameOrder({
        code: order.g2bulkGameCode, catalogueName: product.name, userId: order.userId,
        zoneId: order.zoneId || undefined, remark: order.orderId, idempotencyKey: g2bulkKey,
        callbackUrl: order.g2bulkCallbackUrl || undefined,
      });
      updates = { g2bulkOrderId: upstream.order_id, g2bulkStatus: upstream.status,
        status: localG2BulkStatus(upstream.status), supplierStatus: upstream.status };
    } else {
      const upstream = await dispatchOrderToSupplier(order, order.supplierProductId);
      if (!upstream.dispatched || !upstream.webbuilderOrderId) throw new Error("Unconfirmed submission");
      updates = { webbuilderOrderId: upstream.webbuilderOrderId, supplierStatus: upstream.supplierStatus,
        status: mapSupplierStatusToLocal(String(upstream.supplierStatus)) };
    }
    if (updates.status === "completed") updates.deliveredAt = new Date().toISOString();
    updates.fulfillmentIssue = updates.status === "failed" ? "supplier_failed" : null;
    await orders.updateOne({ _id: order._id, status: "pending_fulfillment" }, { $set: updates });
  } catch {
    await orders.updateOne({ _id: order._id, status: "pending_fulfillment" },
      { $set: { fulfillmentIssue: "supplier_submission_needs_review" } });
  }
  return reload();
}
