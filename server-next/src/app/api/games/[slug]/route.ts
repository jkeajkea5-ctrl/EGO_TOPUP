import { NextRequest, NextResponse } from "next/server";
import { getCached, setCached } from "@/lib/cache";
import { getDb, serializeDoc } from "@/lib/db";
import { g2bulkCatalogue, g2bulkGameCode, guessG2BulkCatalogue } from "@/lib/g2bulk";
import { gameSlugSchema } from "@/lib/request-validation";

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ slug: string }> }
) {
  const { slug } = await context.params;
  if (!gameSlugSchema.safeParse(slug).success) return NextResponse.json({ detail: "Invalid game slug" }, { status: 400 });
  const cacheKey = `game:${slug}`;
  const cached = getCached<Record<string, unknown>>(cacheKey);
  if (cached) {
    return NextResponse.json(cached);
  }

  const db = await getDb();
  const game = await db.collection("games").findOne({ slug, active: true });
  if (!game) {
    return NextResponse.json({ detail: "Game not found" }, { status: 404 });
  }

  let packages = (
    await db.collection("packages").find({ gameSlug: slug, active: true, supplierRemoved: { $ne: true } }).sort({ sortOrder: 1 }).limit(200).toArray()
  ).map((p) => ({ ...serializeDoc(p as Record<string, unknown>), inStock: p.inStock !== false && p.supplierAvailable !== false }) as Record<string, unknown>);

  const g2Code = g2bulkGameCode(slug);
  if (g2Code) {
    try {
      const catalogue = await g2bulkCatalogue(g2Code);
      packages = packages.map((pkg) => {
        const match = pkg.g2bulkGameCode === g2Code && pkg.g2bulkCatalogueName
          ? catalogue.find((item) => item.name === pkg.g2bulkCatalogueName) || null
          : guessG2BulkCatalogue(String(pkg.name || ""), String(pkg.amountLabel || ""), catalogue);
        const inMargin = Boolean(match && Number(match.amount) < Number(pkg.priceUsd || 0));
        return { ...pkg, inStock: pkg.inStock !== false && inMargin };
      });
    } catch {
      packages = packages.map((pkg) => ({ ...pkg, inStock: false }));
    }
  }

  const storefront = (await db.collection("storefront").findOne({ key: "main" })) || {};
  const payload = {
    game: serializeDoc(game as Record<string, unknown>),
    packages,
    currency: (storefront as Record<string, unknown>).currency || "USD",
    maintenanceMode: Boolean((storefront as Record<string, unknown>).maintenanceMode),
    paymentMethods: (storefront as Record<string, unknown>).paymentMethods || [],
  };
  setCached(cacheKey, payload, 60_000);
  return NextResponse.json(payload);
}
