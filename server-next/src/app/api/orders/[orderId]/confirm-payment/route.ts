import { NextRequest, NextResponse } from "next/server";
import { getUserFromRequest } from "@/lib/auth";
import { getDb, serializeDoc } from "@/lib/db";
import { createG2BulkGameOrder, g2bulkCatalogue, G2BulkError, localG2BulkStatus, newG2BulkIdempotencyKey } from "@/lib/g2bulk";
import { canonicalRequestHash, dispatchOrderToSupplier, mapSupplierStatusToLocal } from "@/lib/webbuilder";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ orderId: string }> }
) {
  const admin = await getUserFromRequest(req);
  if (!admin || admin.role !== "admin") {
    return NextResponse.json({ detail: "Admin privileges required" }, { status: admin ? 403 : 401 });
  }
  const payment = (await req.json().catch(() => ({}))) as { bankReference?: string; amountCents?: number };
  const bankReference = (payment.bankReference || "").trim().toUpperCase();
  if (!/^[A-Z0-9._:-]{4,100}$/.test(bankReference) || !Number.isSafeInteger(payment.amountCents) || Number(payment.amountCents) < 1) {
    return NextResponse.json({ detail: "Enter a valid bank reference and payment amount" }, { status: 422 });
  }

  const { orderId } = await context.params;
  const db = await getDb();
  const orders = db.collection("orders");
  const order = await orders.findOne({ orderId: orderId.toUpperCase() });
  if (!order) return NextResponse.json({ detail: "Order not found" }, { status: 404 });
  if (order.paymentProvider === "khqrpay") {
    return NextResponse.json({ detail: "KHQR PAY confirms this payment" }, { status: 409 });
  }
  if (Number(order.priceSnapshotCents) !== Number(payment.amountCents)) {
    return NextResponse.json({ detail: "The bank amount does not match this order" }, { status: 422 });
  }
  const usedReference = await orders.findOne({ bankPaymentReference: bankReference, orderId: { $ne: order.orderId } });
  if (usedReference) return NextResponse.json({ detail: "This bank reference was already recorded" }, { status: 409 });
  if (order.paidAt && order.bankPaymentReference !== bankReference) {
    return NextResponse.json({ detail: "A different payment is already recorded" }, { status: 409 });
  }
  const paidAt = order.paidAt || new Date().toISOString();
  if (!order.paidAt) {
    const paymentSaved = await orders.updateOne(
      { _id: order._id, status: "pending_payment", paidAt: null },
      { $set: { paidAt, bankPaymentReference: bankReference, bankPaymentConfirmedBy: admin.email, status: "pending_fulfillment" } },
    );
    if (!paymentSaved.matchedCount) {
      return NextResponse.json({ detail: "Payment state changed. Reload this order." }, { status: 409 });
    }
  }

  if (order.supplierProvider === "g2bulk") {
    if (order.g2bulkOrderId) return NextResponse.json(serializeDoc(order as Record<string, unknown>));
    const code = String(order.g2bulkGameCode || "");
    const catalogueName = String(order.g2bulkCatalogueName || "");
    if (!code || !catalogueName) {
      await orders.updateOne({ _id: order._id }, { $set: { fulfillmentIssue: "g2bulk_package_unmapped" } });
      return NextResponse.json({ detail: "This package has no G2Bulk mapping. Review it in Packages Manager." }, { status: 409 });
    }
    let currentProduct;
    try {
      const catalogue = await g2bulkCatalogue(code, true);
      currentProduct = catalogue.find((product) => product.name === catalogueName);
    } catch {
      await orders.updateOne({ _id: order._id }, { $set: { fulfillmentIssue: "g2bulk_catalogue_unavailable" } });
      return NextResponse.json({ detail: "G2Bulk prices could not be refreshed. The order is saved for retry." }, { status: 503 });
    }
    if (!currentProduct || currentProduct.amount * 100 >= Number(order.priceSnapshotCents)) {
      await orders.updateOne({ _id: order._id }, { $set: { fulfillmentIssue: "g2bulk_price_review" } });
      return NextResponse.json({ detail: "The G2Bulk price changed. This paid order needs administrator review." }, { status: 409 });
    }

    const body = {
      catalogueName,
      userId: String(order.userId),
      zoneId: String(order.zoneId || ""),
      remark: String(order.orderId),
    };
    const bodyHash = canonicalRequestHash(body);
    if (order.g2bulkRequestHash && order.g2bulkRequestHash !== bodyHash) {
      return NextResponse.json({ detail: "The saved G2Bulk request changed. Contact support before retrying." }, { status: 409 });
    }
    let idempotencyKey = String(order.g2bulkIdempotencyKey || "");
    if (!idempotencyKey) {
      idempotencyKey = newG2BulkIdempotencyKey();
      const claimed = await orders.updateOne(
        { _id: order._id, g2bulkIdempotencyKey: { $exists: false } },
        { $set: {
          g2bulkGameCode: code,
        g2bulkCostSnapshotUsd: currentProduct.amount,
          g2bulkIdempotencyKey: idempotencyKey,
          g2bulkRequestHash: bodyHash,
          g2bulkRequestBody: body,
          fulfillmentIssue: "g2bulk_submission_pending",
        } },
      );
      if (!claimed.matchedCount) {
        const current = await orders.findOne({ _id: order._id });
        if (!current || current.g2bulkRequestHash !== bodyHash || !current.g2bulkIdempotencyKey) {
          return NextResponse.json({ detail: "Order submission is already being prepared" }, { status: 409 });
        }
        idempotencyKey = String(current.g2bulkIdempotencyKey);
      }
    } else if (order.g2bulkRequestHash !== bodyHash) {
      return NextResponse.json({ detail: "The saved G2Bulk request changed. Contact support before retrying." }, { status: 409 });
    }

    try {
      const upstream = await createG2BulkGameOrder({
        code,
        catalogueName: body.catalogueName,
        userId: body.userId,
        zoneId: body.zoneId || undefined,
        remark: body.remark,
        idempotencyKey,
      });
      const status = localG2BulkStatus(upstream.status);
      const updates: Record<string, unknown> = {
        g2bulkOrderId: upstream.order_id,
        g2bulkStatus: upstream.status,
        supplierStatus: upstream.status,
        status,
        supplierDispatch: { dispatched: true, provider: "g2bulk", orderId: upstream.order_id, status: upstream.status },
        fulfillmentIssue: null,
      };
      if (status === "completed") updates.deliveredAt = new Date().toISOString();
      if (status === "failed") updates.fulfillmentIssue = "g2bulk_failed";
      await orders.updateOne({ _id: order._id }, { $set: updates });
    } catch (error) {
      const statusCode = error instanceof G2BulkError ? error.statusCode : undefined;
      const issue = statusCode === 401 ? "g2bulk_invalid_credentials" : statusCode === 403 ? "g2bulk_access_denied" : statusCode === 429 ? "g2bulk_rate_limited" : "g2bulk_submission_uncertain";
      await orders.updateOne({ _id: order._id }, { $set: { status: "pending_fulfillment", fulfillmentIssue: issue } });
      return NextResponse.json({ detail: "G2Bulk could not confirm the order submission. It is saved for a safe retry." }, { status: 503 });
    }

    const updated = await orders.findOne({ _id: order._id });
    return NextResponse.json(serializeDoc((updated || order) as Record<string, unknown>));
  }

  const dispatch = await dispatchOrderToSupplier(
    order as Record<string, unknown>,
    order.supplierProductId as string | null,
  );
  const updates: Record<string, unknown> = { paidAt, bankPaymentReference: bankReference, bankPaymentConfirmedBy: admin.email, supplierDispatch: dispatch };
  if (dispatch.dispatched) {
    const supStatus = String(dispatch.supplierStatus || "queued");
    updates.webbuilderOrderId = dispatch.webbuilderOrderId;
    updates.supplierStatus = supStatus;
    updates.status = mapSupplierStatusToLocal(supStatus);
    if (updates.status === "completed") updates.deliveredAt = new Date().toISOString();
  } else {
    updates.status = "pending_fulfillment";
    updates.fulfillmentIssue = dispatch.reason || dispatch.error || "supplier_dispatch_failed";
  }
  await orders.updateOne({ _id: order._id }, { $set: updates });
  const updated = await orders.findOne({ _id: order._id });
  return NextResponse.json(serializeDoc((updated || order) as Record<string, unknown>));
}
