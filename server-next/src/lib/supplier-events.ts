import type { Document, Filter } from "mongodb";
import { NextResponse } from "next/server";
import { getDb } from "./db";

export async function recordSupplierEvent(
  match: Filter<Document>, eventId: string, supplierStatus: string,
  status: "completed" | "failed" | "manual_review", fields: Document = {},
) {
  const orders = (await getDb()).collection("orders");
  const paid = { $and: [match, { paidAt: { $exists: true, $nin: [null, ""] } }] };
  const result = await orders.updateOne({
    ...paid,
    status: { $in: ["pending_fulfillment", "processing", ...(status !== "manual_review" ? ["manual_review"] : [])] },
    supplierEventIds: { $ne: eventId },
  }, {
    $set: {
      status, supplierStatus, ...fields, deliverySource: "webhook",
      fulfillmentIssue: status === "completed" ? null : supplierStatus,
      ...(status === "completed" ? { deliveredAt: new Date().toISOString() } : {}),
    },
    $addToSet: { supplierEventIds: eventId },
  });
  if (result.matchedCount) return NextResponse.json({ ok: true });
  // Polling may have recorded this outcome before the callback arrived.
  await orders.updateOne({ ...paid, status, deliverySource: { $ne: "webhook" }, supplierEventIds: { $ne: eventId } }, {
    $set: { deliverySource: "webhook" },
    $addToSet: { supplierEventIds: eventId },
  });
  if (await orders.findOne(paid, { projection: { _id: 1 } })) {
    return NextResponse.json({ ok: true, ignored: true });
  }
  // The event can arrive before the fulfillment response is saved. Let the supplier retry.
  return NextResponse.json({ detail: "Order is not ready for reconciliation" }, { status: 503 });
}
