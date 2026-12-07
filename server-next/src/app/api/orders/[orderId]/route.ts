import { NextRequest, NextResponse } from "next/server";
import { getDb, serializeDoc } from "@/lib/db";
import { getG2BulkGameOrder, localG2BulkStatus } from "@/lib/g2bulk";
import { publicOrder, reconcileNextCheckout } from "@/lib/khqrpay";
import { getSupplierOrderStatus, mapSupplierStatusToLocal } from "@/lib/webbuilder";
import { enforceRateLimit } from "@/lib/rate-limit";
import { requiredId } from "@/lib/request-validation";

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ orderId: string }> }
) {
  const limited = await enforceRateLimit(_req, "order-status", { requests: 30, window: "1 m" });
  if (limited) return limited;
  const { orderId } = await context.params;
  if (!requiredId.safeParse(orderId).success) return NextResponse.json({ detail: "Invalid order ID" }, { status: 400 });
  const db = await getDb();
  let order = await db.collection("orders").findOne({ orderId: orderId.toUpperCase() });
  if (!order) {
    return NextResponse.json({ detail: "Order not found" }, { status: 404 });
  }
  if (order.nextKhqr) order = await reconcileNextCheckout(order);
  if (order.supplierProvider === "g2bulk" && order.g2bulkOrderId && ["processing", "pending_fulfillment"].includes(String(order.status))) {
    try {
      const upstream = await getG2BulkGameOrder(Number(order.g2bulkOrderId));
      const status = localG2BulkStatus(upstream.status);
      const updates: Record<string, unknown> = { g2bulkStatus: upstream.status, supplierStatus: upstream.status, status };
      if (status === "completed") updates.deliveredAt = new Date().toISOString();
      if (status === "failed") updates.fulfillmentIssue = "g2bulk_failed";
      await db.collection("orders").updateOne({ _id: order._id, status: order.status }, { $set: updates });
      order = await db.collection("orders").findOne({ _id: order._id }) || order;
    } catch {
      // Keep the saved pending status; a later receipt poll reconciles again.
    }
  }
  if (order.nextKhqr && order.webbuilderOrderId && order.status === "processing") {
    try {
      const supplierStatus = await getSupplierOrderStatus(String(order.webbuilderOrderId));
      const status = mapSupplierStatusToLocal(supplierStatus);
      await db.collection("orders").updateOne({ _id: order._id, status: "processing" }, {
        $set: { status, supplierStatus, ...(status === "completed" ? { deliveredAt: new Date().toISOString() } : {}) },
      });
      order = await db.collection("orders").findOne({ _id: order._id }) || order;
    } catch {
      // The receipt will retry on its next poll.
    }
  }
  return NextResponse.json(serializeDoc(publicOrder(order)), { headers: { "Cache-Control": "no-store" } });
}
