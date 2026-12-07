import { NextRequest, NextResponse } from "next/server";
import { getUserFromRequest } from "@/lib/auth";
import { getDb, serializeDoc } from "@/lib/db";

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ orderId: string }> }
) {
  const user = await getUserFromRequest(req);
  if (!user || user.role !== "admin") {
    return NextResponse.json({ detail: "Admin privileges required" }, { status: user ? 403 : 401 });
  }
  const { orderId } = await context.params;
  const body = (await req.json().catch(() => ({}))) as { status?: string };
  const db = await getDb();
  const order = await db.collection("orders").findOne({ orderId: orderId.toUpperCase() });
  if (!order) return NextResponse.json({ detail: "Order not found" }, { status: 404 });

  const updates: Record<string, unknown> = { status: body.status || order.status };
  if (updates.status === "completed") {
    const now = new Date().toISOString();
    updates.paidAt = order.paidAt || now;
    updates.deliveredAt = now;
  }
  await db.collection("orders").updateOne({ orderId: order.orderId }, { $set: updates });
  const updated = await db.collection("orders").findOne({ orderId: order.orderId });
  return NextResponse.json(serializeDoc((updated || order) as Record<string, unknown>));
}
