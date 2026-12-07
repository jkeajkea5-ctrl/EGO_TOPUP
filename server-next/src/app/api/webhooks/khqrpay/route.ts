import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { MongoServerError } from "mongodb";
import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { paymentConfigured, reconcileNextCheckout } from "@/lib/khqrpay";
import { z } from "zod";
import { appendTransactionLog } from "@/lib/transaction-log";

const allowedStatuses = new Set(["Paid", "Expired", "Failed", "UnderPaid"]);
const khqrEventSchema = z.object({
  event: z.literal("payment.update"),
  id: z.string().regex(/^\d{12}$/),
  type: z.literal("aba"),
  status: z.enum(["Paid", "Expired", "Failed", "UnderPaid"]),
  amount: z.union([z.number().finite(), z.string().regex(/^\d{1,5}(?:\.\d{1,2})?$/)]),
  md5: z.string().max(128).optional(),
  time: z.union([z.string().max(80), z.number().finite()]).optional(),
}).passthrough();

export async function POST(req: NextRequest) {
  const raw = Buffer.from(await req.arrayBuffer());
  if (raw.length > 32 * 1024) return NextResponse.json({ detail: "Payload too large" }, { status: 413 });

  const deliveryId = req.headers.get("x-webhook-delivery") ?? "";
  const signature = req.headers.get("x-webhook-signature") ?? "";
  const secret = process.env.KHQR_PAY_ABA_WEBHOOK_SECRET?.trim() || process.env.KHQRPAY_WEBHOOK_SECRET?.trim() || "";
  const supplied = /^sha256=([a-f\d]{64})$/i.exec(signature)?.[1];
  if (!/^[A-Za-z0-9._:-]{8,128}$/.test(deliveryId) || !supplied || !secret) {
    return NextResponse.json({ detail: "Invalid webhook authentication" }, { status: 401 });
  }
  const expected = createHmac("sha256", secret).update(raw).digest();
  if (!timingSafeEqual(expected, Buffer.from(supplied, "hex"))) {
    return NextResponse.json({ detail: "Invalid webhook authentication" }, { status: 401 });
  }

  let rawPayload: unknown;
  try {
    rawPayload = JSON.parse(raw.toString("utf8"));
  } catch {
    return NextResponse.json({ detail: "Invalid JSON" }, { status: 400 });
  }
  const parsed = khqrEventSchema.safeParse(rawPayload);
  if (!parsed.success) return NextResponse.json({ detail: "Invalid payment event" }, { status: 400 });
  const payload = parsed.data;
  const id = payload.id;
  const amountText = String(payload.amount);
  const status = payload.status;
  const amountCents = Math.round(Number(amountText) * 100);
  if (!Number.isSafeInteger(amountCents) || amountCents < 1 || !allowedStatuses.has(status)) {
    return NextResponse.json({ detail: "Invalid payment amount" }, { status: 400 });
  }

  const db = await getDb();
  const events = db.collection<{
    _id: string; deliveryId: string; payloadHash: string; paymentId: string;
    receivedAt: Date; orderId?: string; processedAt?: Date; result?: string;
  }>("khqr_webhook_events");
  const payloadHash = createHash("sha256").update(raw).digest("hex");
  try {
    await events.insertOne({ _id: deliveryId, deliveryId, payloadHash, paymentId: id, receivedAt: new Date() });
  } catch (error) {
    if (!(error instanceof MongoServerError && error.code === 11000)) throw error;
    const prior = await events.findOne({ _id: deliveryId });
    if (!prior || prior.payloadHash !== payloadHash) {
      return NextResponse.json({ detail: "Webhook delivery ID conflict" }, { status: 409 });
    }
  }

  const orders = db.collection("orders");
  const order = await orders.findOne({ paymentProvider: "khqrpay", "nextKhqr.providerId": id });
  if (!order) return NextResponse.json({ detail: "Payment order not found" }, { status: 404 });

  const isPaidForExactAmount = status === "Paid" && amountCents === Number(order.priceSnapshotCents);
  const nextPaymentStatus = status === "Paid" && !isPaidForExactAmount ? "UnderPaid" : status;
  await appendTransactionLog({ eventId: `payment:khqrpay:${id}:${order.payment?.generation}:${status}:${deliveryId}`,
    kind: "payment", provider: "khqrpay", action: isPaidForExactAmount ? "payment.verified" : "payment.webhook_status",
    orderId: String(order.orderId), outcome: nextPaymentStatus,
    metadata: { amountCents, expectedAmountCents: Number(order.priceSnapshotCents) } });
  const update = isPaidForExactAmount
    ? { $set: { paymentTxnId: id, "payment.status": "Paid", paidAt: new Date().toISOString(), status: "pending_fulfillment" } }
    : { $set: { "payment.status": nextPaymentStatus,
        ...(nextPaymentStatus === "UnderPaid"
          ? { paymentTxnId: id, paymentIssue: "underpaid", status: "manual_review" }
          : {}) } };

  let transitioned;
  try {
    transitioned = await orders.findOneAndUpdate(
      { _id: order._id, status: "pending_payment", "payment.status": "Pending", "payment.generation": order.payment?.generation },
      update,
      { returnDocument: "after" },
    );
  } catch (error) {
    if (!(error instanceof MongoServerError && error.code === 11000)) throw error;
    await orders.updateOne({ _id: order._id, status: "pending_payment" }, {
      $set: { status: "manual_review", paymentIssue: "payment_txn_id_conflict" },
    });
    await events.updateOne({ _id: deliveryId }, { $set: { orderId: order.orderId, processedAt: new Date(), result: "transaction_conflict" } });
    return NextResponse.json({ ok: true });
  }

  const saved = transitioned ?? await orders.findOne({ _id: order._id });
  await events.updateOne({ _id: deliveryId }, {
    $set: { orderId: order.orderId, processedAt: new Date(), result: transitioned ? "applied" : "already_processed" },
  });
  if (saved && saved.payment?.status === "Paid" && saved.status === "pending_fulfillment" && paymentConfigured()) {
    await reconcileNextCheckout(saved).catch(() => undefined);
  }
  return NextResponse.json({ ok: true });
}
