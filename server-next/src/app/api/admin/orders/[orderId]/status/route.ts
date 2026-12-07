import { NextRequest, NextResponse } from "next/server";
import { getUserFromRequest } from "@/lib/auth";
import { getDb, serializeDoc } from "@/lib/db";
import { parseJsonBody } from "@/lib/request-validation";
import { z } from "zod";

const orderStatusSchema = z.object({
  status: z.enum(["pending_payment", "pending_fulfillment", "processing", "manual_review", "failed", "cancelled"]),
}).strict();

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ orderId: string }> }
) {
  const user = await getUserFromRequest(req);
  if (!user || user.role !== "admin") {
    return NextResponse.json({ detail: "Admin privileges required" }, { status: user ? 403 : 401 });
  }
  const { orderId } = await context.params;
  if (!/^[-A-Z0-9]{4,100}$/i.test(orderId)) return NextResponse.json({ detail: "Invalid order ID" }, { status: 400 });
  const parsed = await parseJsonBody(req, orderStatusSchema);
  if ("response" in parsed) return parsed.response;
  const body = parsed.data;
  const db = await getDb();
  const order = await db.collection("orders").findOne({ orderId: orderId.toUpperCase() });
  if (!order) return NextResponse.json({ detail: "Order not found" }, { status: 404 });
  if (order.nextKhqr || order.paymentProvider === "khqrpay" || order.supplierProvider ||
      order.managedByWebBuilder || order.webbuilderOrderId || order.g2bulkOrderId) {
    return NextResponse.json({ detail: "Payment and delivery status are confirmed by the providers for this order" }, { status: 409 });
  }

  const updates: Record<string, unknown> = { status: body.status };
  await db.collection("orders").updateOne({ orderId: order.orderId }, { $set: updates });
  const updated = await db.collection("orders").findOne({ orderId: order.orderId });
  return NextResponse.json(serializeDoc((updated || order) as Record<string, unknown>));
}
