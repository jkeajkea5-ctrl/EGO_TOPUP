import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";

export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => ({}))) as { code?: string; amountUsd?: number };
  const code = (body.code || "").trim().toUpperCase();
  const amountUsd = Number(body.amountUsd || 0);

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
