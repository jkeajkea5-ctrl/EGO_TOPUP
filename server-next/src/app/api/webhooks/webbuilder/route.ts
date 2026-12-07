import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { mapSupplierStatusToLocal, verifyWebhookSignature } from "@/lib/webbuilder";

export async function POST(req: NextRequest) {
  const rawBuffer = Buffer.from(await req.arrayBuffer());
  const secret = (process.env.WEBBUILDER_WEBHOOK_SECRET || "").trim();
  const sigHeader = req.headers.get("x-webbuilder-signature") || "";
  const tsHeader = req.headers.get("x-webbuilder-timestamp") || "";
  const eventId = (req.headers.get("x-webbuilder-event") || "").trim();

  const check = verifyWebhookSignature(secret, tsHeader, sigHeader, rawBuffer);
  if (!check.ok) {
    return NextResponse.json({ detail: check.reason }, { status: 401 });
  }

  const db = await getDb();
  if (eventId) {
    const existing = await db.collection("webhook_events").findOne({ eventId });
    if (existing) {
      return NextResponse.json({ ok: true, duplicate: true, eventId });
    }
  }

  const payload = JSON.parse(rawBuffer.toString("utf8")) as Record<string, unknown>;
  const eventType = String(payload.event || payload.type || "");
  const data = (typeof payload.data === "object" && payload.data !== null ? payload.data : payload) as Record<
    string,
    unknown
  >;
  const wbOrderId = String(data.id || data.order_id || "");
  const refOrderId = String(data.reference || data.external_order_id || "").toUpperCase();

  const statusMap: Record<string, string> = {
    "order.succeeded": "succeeded",
    "order.failed": "failed",
    "order.manual_review": "manual_review",
  };
  const supStatus = statusMap[eventType] || String(data.status || "pending");
  const localStatus = mapSupplierStatusToLocal(supStatus);

  const query = wbOrderId ? { webbuilderOrderId: wbOrderId } : { orderId: refOrderId };
  const updates: Record<string, unknown> = {
    supplierStatus: supStatus,
    status: localStatus,
    supplierWebhook: payload,
  };
  if (localStatus === "completed") updates.deliveredAt = new Date().toISOString();

  await db.collection("orders").updateOne(query, { $set: updates });

  if (eventId) {
    await db.collection("webhook_events").insertOne({
      eventId,
      eventType,
      webbuilderOrderId: wbOrderId,
      receivedAt: new Date().toISOString(),
    });
  }

  return NextResponse.json({ ok: true, eventId, status: localStatus });
}
