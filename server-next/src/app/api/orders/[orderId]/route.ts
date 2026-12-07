import { NextRequest, NextResponse } from "next/server";
import { getDb, serializeDoc } from "@/lib/db";
import { getG2BulkGameOrder, localG2BulkStatus } from "@/lib/g2bulk";

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ orderId: string }> }
) {
  const { orderId } = await context.params;
  const db = await getDb();
  let order = await db.collection("orders").findOne({ orderId: orderId.toUpperCase() });
  if (!order) {
    return NextResponse.json({ detail: "Order not found" }, { status: 404 });
  }
  if (order.supplierProvider === "g2bulk" && order.g2bulkOrderId && ["processing", "pending_fulfillment"].includes(String(order.status))) {
    try {
      const upstream = await getG2BulkGameOrder(Number(order.g2bulkOrderId));
      const status = localG2BulkStatus(upstream.status);
      const updates: Record<string, unknown> = { g2bulkStatus: upstream.status, supplierStatus: upstream.status, status };
      if (status === "completed") updates.deliveredAt = new Date().toISOString();
      if (status === "failed") updates.fulfillmentIssue = "g2bulk_failed";
      await db.collection("orders").updateOne({ _id: order._id }, { $set: updates });
      order = await db.collection("orders").findOne({ _id: order._id }) || order;
    } catch {
      // Keep the saved pending status; a later receipt poll reconciles again.
    }
  }
  return NextResponse.json(serializeDoc(order as Record<string, unknown>));
}
