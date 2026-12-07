import { NextRequest, NextResponse } from "next/server";
import { getUserFromRequest } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { g2bulkCatalogue, g2bulkGameCode, guessG2BulkCatalogue } from "@/lib/g2bulk";

export async function POST(req: NextRequest) {
  const user = await getUserFromRequest(req);
  if (!user || user.role !== "admin") {
    return NextResponse.json({ detail: "Admin privileges required" }, { status: user ? 403 : 401 });
  }

  const db = await getDb();
  const games = await db.collection("games").find({ active: true }).sort({ sortOrder: 1 }).toArray();
  const summary: Array<{ game: string; matched: number; unmatched: number }> = [];

  try {
    for (const game of games) {
      const code = g2bulkGameCode(String(game.slug));
      if (!code) continue;
      const catalogue = await g2bulkCatalogue(code);
      const packages = await db.collection("packages").find({ gameSlug: game.slug, active: true }).toArray();
      let matched = 0;
      for (const pkg of packages) {
        const product = guessG2BulkCatalogue(
          String(pkg.name || ""),
          String(pkg.amountLabel || ""),
          catalogue,
        );
        if (!product) continue;
        await db.collection("packages").updateOne(
          { _id: pkg._id },
          { $set: {
            g2bulkGameCode: code,
            g2bulkCatalogueName: product.name,
            g2bulkCatalogueId: product.id,
            g2bulkCostUsd: product.amount,
            g2bulkSyncedAt: new Date().toISOString(),
          } },
        );
        matched += 1;
      }
      summary.push({ game: String(game.name), matched, unmatched: packages.length - matched });
    }
  } catch {
    return NextResponse.json({ detail: "G2Bulk catalogue is temporarily unavailable" }, { status: 503 });
  }

  return NextResponse.json({ success: true, games: summary });
}
