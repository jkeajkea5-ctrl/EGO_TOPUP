import { NextRequest, NextResponse } from "next/server";
import { getDb, serializeDoc } from "@/lib/db";
import { paymentConfigured, publicOrder, reconcileNextCheckout } from "@/lib/khqrpay";
import { parseJsonBody } from "@/lib/request-validation";
import { enforceRateLimit } from "@/lib/rate-limit";
import { requiredId } from "@/lib/request-validation";
import { z } from "zod";

const retryPaymentSchema = z.object({ previousGeneration: z.number().int().min(1).max(100000) }).strict();

export async function POST(req: NextRequest, context: { params: Promise<{ orderId: string }> }) {
  const limited = await enforceRateLimit(req, "payment-retry", { requests: 5, window: "1 m" });
  if (limited) return limited;
  if (process.env.VERCEL === "1" || !paymentConfigured()) {
    return NextResponse.json({ detail: "ABA checkout is temporarily unavailable" }, { status: 503 });
  }
  const { orderId } = await context.params;
  if (!requiredId.safeParse(orderId).success) return NextResponse.json({ detail: "Invalid order ID" }, { status: 400 });
  const parsed = await parseJsonBody(req, retryPaymentSchema);
  if ("response" in parsed) return parsed.response;
  const db = await getDb();
  const orders = db.collection("orders");
  const order = await orders.findOne({ orderId: orderId.toUpperCase(), nextKhqr: { $exists: true } });
  if (!order) return NextResponse.json({ detail: "Order not found" }, { status: 404 });

  const generation = parsed.data.previousGeneration;
  const updated = await orders.findOneAndUpdate(
    { _id: order._id, status: "pending_payment", "payment.generation": generation,
      "payment.status": { $in: ["Expired", "Failed"] } },
    { $set: { payment: { status: "Creating", generation: generation + 1 }, nextKhqr: {} },
      $unset: { nextPaymentCheckAt: "", paymentIssue: "" } },
    { returnDocument: "after" },
  );
  return NextResponse.json(serializeDoc(publicOrder(await reconcileNextCheckout(updated ?? order))));
}
