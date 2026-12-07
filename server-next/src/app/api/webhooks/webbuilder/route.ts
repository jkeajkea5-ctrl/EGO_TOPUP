import { NextRequest, NextResponse } from "next/server";
import { recordSupplierEvent } from "@/lib/supplier-events";
import { verifyWebhookSignature } from "@/lib/webbuilder";
import { z } from "zod";

const webbuilderEventSchema = z.object({
  event: z.string().optional(),
  type: z.string().optional(),
  data: z.object({
    order_id: z.union([z.string().trim().min(1).max(128), z.number().int().safe()]).optional(),
    id: z.union([z.string().trim().min(1).max(128), z.number().int().safe()]).optional(),
  }).passthrough().optional(),
  order_id: z.union([z.string().trim().min(1).max(128), z.number().int().safe()]).optional(),
  id: z.union([z.string().trim().min(1).max(128), z.number().int().safe()]).optional(),
}).passthrough();

const events = {
  "order.succeeded": ["succeeded", "completed"],
  "order.failed": ["failed", "failed"],
  "order.manual_review": ["manual_review", "manual_review"],
} as const;

export async function POST(req: NextRequest) {
  const raw = Buffer.from(await req.arrayBuffer());
  if (raw.length > 32 * 1024) return NextResponse.json({ detail: "Payload too large" }, { status: 413 });
  const eventId = req.headers.get("x-webbuilder-event") ?? "";
  const timestamp = req.headers.get("x-webbuilder-timestamp") ?? "";
  if (!/^[0-9]{1,12}$/.test(timestamp) || !/^[!-~]{1,200}$/.test(eventId) ||
      !verifyWebhookSignature(process.env.WEBBUILDER_WEBHOOK_SECRET?.trim() ?? "", timestamp,
        req.headers.get("x-webbuilder-signature") ?? "", raw).ok) {
    return NextResponse.json({ detail: "Invalid webhook authentication" }, { status: 401 });
  }
  const rawPayload = await new Response(raw.toString("utf8")).json().catch(() => null);
  const parsed = webbuilderEventSchema.safeParse(rawPayload);
  if (!parsed.success) return NextResponse.json({ detail: "Invalid webhook payload" }, { status: 400 });
  const payload = parsed.data;
  const event = payload?.event ?? payload?.type;
  if (typeof event !== "string" || !Object.hasOwn(events, event)) {
    return NextResponse.json({ detail: "Unsupported WebBuilder event" }, { status: 400 });
  }
  const data = payload.data ?? payload;
  const id = data.order_id ?? data.id;
  if ((typeof id !== "string" && !Number.isSafeInteger(id)) || !String(id).trim()) {
    return NextResponse.json({ detail: "Missing supplier order ID" }, { status: 400 });
  }
  const [upstream, status] = events[event as keyof typeof events];
  const ids = [id, String(id)];
  if (/^\d+$/.test(String(id)) && Number.isSafeInteger(Number(id))) ids.push(Number(id));
  return recordSupplierEvent({ webbuilderOrderId: { $in: ids }, supplierProvider: { $ne: "g2bulk" } },
    "webbuilder:" + eventId, upstream, status, { webbuilderStatus: upstream });
}
