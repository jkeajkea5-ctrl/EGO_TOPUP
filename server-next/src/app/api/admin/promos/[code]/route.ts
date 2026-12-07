import { NextRequest, NextResponse } from "next/server";
import { getUserFromRequest } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { parseJsonBody } from "@/lib/request-validation";
import { z } from "zod";

const promoUpdateSchema = z.object({ active: z.boolean() }).strict();

export async function PATCH(req: NextRequest, context: { params: Promise<{ code: string }> }) {
  if ((await getUserFromRequest(req))?.role !== "admin") {
    return NextResponse.json({ detail: "Admin privileges required" }, { status: 403 });
  }
  const parsed = await parseJsonBody(req, promoUpdateSchema);
  if ("response" in parsed) return parsed.response;
  const body = parsed.data;
  const { code } = await context.params;
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(code)) return NextResponse.json({ detail: "Invalid promo code" }, { status: 400 });
  const db = await getDb();
  const result = await db.collection("promos").updateOne(
    { code: code.trim().toUpperCase() }, { $set: { active: body.active } },
  );
  if (!result.matchedCount) return NextResponse.json({ detail: "Promo code not found" }, { status: 404 });
  return NextResponse.json({ active: body.active });
}
