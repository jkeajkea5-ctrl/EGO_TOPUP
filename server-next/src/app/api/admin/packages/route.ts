import { NextRequest, NextResponse } from "next/server";
import { getUserFromRequest } from "@/lib/auth";
import { invalidateCache } from "@/lib/cache";
import { getDb, serializeDoc } from "@/lib/db";
import { parseJsonBody, gameSlugSchema } from "@/lib/request-validation";
import { z } from "zod";

const createPackageSchema = z.object({
  gameSlug: gameSlugSchema,
  name: z.string().trim().min(1).max(120),
  amountLabel: z.string().trim().max(80).optional(),
  bonusLabel: z.string().trim().max(60).optional(),
  packageCategory: z.string().trim().regex(/^[a-z0-9][a-z0-9-]{0,39}$/).optional(),
  priceUsd: z.number().finite().min(0.01).max(10000),
  supplierProductId: z.union([z.string().trim().min(1).max(128), z.number().int().positive().max(Number.MAX_SAFE_INTEGER)]).nullable().optional(),
}).strict();

export async function POST(req: NextRequest) {
  const user = await getUserFromRequest(req);
  if (!user || user.role !== "admin") {
    return NextResponse.json({ detail: "Admin privileges required" }, { status: user ? 403 : 401 });
  }
  const parsed = await parseJsonBody(req, createPackageSchema);
  if ("response" in parsed) return parsed.response;
  const body = parsed.data;
  const gameSlug = body.gameSlug;
  const db = await getDb();
  const game = await db.collection("games").findOne({ slug: gameSlug });
  if (!game) return NextResponse.json({ detail: "Game not found" }, { status: 404 });

  const count = await db.collection("packages").countDocuments({ gameSlug });
  const doc: Record<string, unknown> = {
    gameSlug,
    name: body.name,
    amountLabel: body.amountLabel || body.name,
    bonusLabel: body.bonusLabel || "",
    packageCategory: body.packageCategory || "diamonds",
    priceUsd: Math.round(body.priceUsd * 100) / 100,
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
