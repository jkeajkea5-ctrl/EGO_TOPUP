import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { parseJsonBody } from "@/lib/request-validation";
import { z } from "zod";

const promoSchema = z.object({
  code: z.string().trim().min(1).max(40).regex(/^[A-Za-z0-9_-]+$/),
  amountUsd: z.number().finite().min(0.01).max(10000),
}).strict();

export async function POST(req: NextRequest) {
  const parsed = await parseJsonBody(req, promoSchema);
  if ("response" in parsed) return parsed.response;
  const code = parsed.data.code.toUpperCase();
  const amountUsd = parsed.data.amountUsd;

  const db = await getDb();
  const promo = await db.collection("promos").findOne({ code, active: true });
  if (!promo) {
    return NextResponse.json({ detail: "Invalid or expired promo code" }, { status: 404 });
  }
  const discountPercent = Number(promo.discountPercent || 0);
  const discountUsd = Number((amountUsd * (discountPercent / 100)).toFixed(2));
  return NextResponse.json({
    valid: true,
    code,
    discountPercent,
    discountUsd,
    description: promo.description || "",
  });
}
