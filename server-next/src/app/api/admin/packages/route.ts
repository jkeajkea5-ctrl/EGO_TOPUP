import { NextRequest, NextResponse } from "next/server";
import { getUserFromRequest } from "@/lib/auth";
import { invalidateCache } from "@/lib/cache";
import { getDb, serializeDoc } from "@/lib/db";

export async function POST(req: NextRequest) {
  const user = await getUserFromRequest(req);
  if (!user || user.role !== "admin") {
    return NextResponse.json({ detail: "Admin privileges required" }, { status: user ? 403 : 401 });
  }
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const gameSlug = String(body.gameSlug || "").trim();
  const db = await getDb();
  const game = await db.collection("games").findOne({ slug: gameSlug });
  if (!game) return NextResponse.json({ detail: "Game not found" }, { status: 404 });

  const count = await db.collection("packages").countDocuments({ gameSlug });
  const doc: Record<string, unknown> = {
    gameSlug,
    name: String(body.name || "").trim(),
    amountLabel: String(body.amountLabel || body.name || "").trim(),
    bonusLabel: String(body.bonusLabel || "").trim(),
    packageCategory: String(body.packageCategory || "diamonds").trim(),
    priceUsd: Number(Number(body.priceUsd || 0).toFixed(2)),
    supplierProductId: body.supplierProductId || null,
    inStock: true,
    active: true,
    sortOrder: count + 1,
  };
  await db.collection("packages").insertOne(doc);

  const pkgs = await db.collection("packages").find({ gameSlug, active: true }).toArray();
  const lowestPrice = pkgs.length ? Math.min(...pkgs.map((p) => Number(p.priceUsd || 0))) : 0;
  await db.collection("games").updateOne({ slug: gameSlug }, { $set: { packageCount: pkgs.length, lowestPrice } });

  invalidateCache();
  return NextResponse.json(serializeDoc(doc));
}
