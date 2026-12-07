import { createHmac, timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { recordSupplierEvent } from "@/lib/supplier-events";
import { z } from "zod";

const g2bulkEventSchema = z.object({
  event_id: z.string().min(1).max(200),
  event: z.enum(["topup.completed", "topup.failed"]),
  order_id: z.number().int().positive().safe(),
  status: z.enum(["COMPLETED", "FAILED"]),
}).passthrough().refine((payload) => payload.event === "topup.completed" ? payload.status === "COMPLETED" : payload.status === "FAILED");

export async function POST(req: NextRequest) {
  const raw = Buffer.from(await req.arrayBuffer());
  if (raw.length > 32 * 1024) return NextResponse.json({ detail: "Payload too large" }, { status: 413 });
  const id = req.headers.get("webhook-id") ?? "";
  const timestamp = req.headers.get("webhook-timestamp") ?? "";
  const secret = process.env.G2BULK_CALLBACK_SECRET?.trim() ?? "";
  if (!/^[!-~]{1,200}$/.test(id) || !/^\d{1,12}$/.test(timestamp) ||
      Math.abs(Date.now() / 1000 - Number(timestamp)) > 300 || !/^whsec_[A-Za-z0-9+/]+={0,2}$/.test(secret)) {
    return NextResponse.json({ detail: "Invalid webhook authentication" }, { status: 401 });
  }
  const digest = createHmac("sha256", Buffer.from(secret.slice(6), "base64"))
    .update(id + "." + timestamp + ".").update(raw).digest();
  const signatures = (req.headers.get("webhook-signature") ?? "").split(/\s+/);
  if (!signatures.some((signature) => {
    if (!/^v1,[A-Za-z0-9+/]{43}=$/.test(signature)) return false;
    return timingSafeEqual(digest, Buffer.from(signature.slice(3), "base64"));
  })) return NextResponse.json({ detail: "Invalid webhook authentication" }, { status: 401 });

  const rawPayload = await new Response(raw.toString("utf8")).json().catch(() => null);
  const parsed = g2bulkEventSchema.safeParse(rawPayload);
  if (!parsed.success || parsed.data.event_id !== id) {
    return NextResponse.json({ detail: "Invalid top-up event" }, { status: 400 });
  }
  const payload = parsed.data;
  const completed = payload.event === "topup.completed";
  return recordSupplierEvent({ supplierProvider: "g2bulk", g2bulkOrderId: payload.order_id },
    "g2bulk:" + id, payload.status, completed ? "completed" : "failed", { g2bulkStatus: payload.status });
}
