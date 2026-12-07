const { loadEnvConfig } = require("../server-next/node_modules/@next/env");
const { MongoClient } = require("../server-next/node_modules/mongodb");
const path = require("node:path");

const GAME_SLUG = "mobile-legends";
const G2BULK_GAME_CODE = "mlbb";
const RETAIL_MARKUP_USD = 0.10;
const target = { gameSlug: GAME_SLUG, g2bulkGameCode: G2BULK_GAME_CODE };

function displayName(name) {
  return /^\d[\d,.]*$/.test(name) ? `${name} Diamonds` : name;
}

function packageCategory(name) {
  return /weekly|monthly|twilight|pass|pack/i.test(name) ? "pass" : "diamonds";
}

async function main() {
  loadEnvConfig(path.resolve(__dirname, "../server-next"));
  const uri = (process.env.MONGODB_URI || "").trim();
  if (!uri) throw new Error("MONGODB_URI is missing");
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 8000 });
  await client.connect();
  try {
    const db = client.db((process.env.MONGODB_DB_NAME || "ego_topup").trim());
    const response = await fetch(`https://api.g2bulk.com/v1/games/${G2BULK_GAME_CODE}/catalogue`, { signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error("G2Bulk catalogue request failed");
    const payload = await response.json();
    const products = payload.catalogues;
    if (!Array.isArray(products) || products.length === 0) throw new Error("G2Bulk returned an empty catalogue");
    const ids = products.map((product) => Number(product.id));
    if (new Set(ids).size !== ids.length || ids.some((id) => !Number.isSafeInteger(id) || id < 1) ||
        products.some((product) => typeof product.name !== "string" || !product.name.trim() ||
          !Number.isFinite(Number(product.amount)) || Number(product.amount) <= 0)) {
      throw new Error("G2Bulk catalogue contains invalid or duplicate products");
    }

    const packages = db.collection("packages");
    const now = new Date().toISOString();
    const newPackages = products.map((product, index) => {
      const retailPrice = Math.round((Number(product.amount) + RETAIL_MARKUP_USD) * 100) / 100;
      return {
        gameSlug: GAME_SLUG,
        name: displayName(String(product.name).trim()),
        amountLabel: displayName(String(product.name).trim()),
        bonusLabel: "",
        packageCategory: packageCategory(String(product.name)),
        priceUsd: retailPrice,
        inStock: true,
        active: true,
        sortOrder: index + 1,
        g2bulkGameCode: G2BULK_GAME_CODE,
        g2bulkCatalogueName: String(product.name).trim(),
        g2bulkCatalogueId: Number(product.id),
        g2bulkCostUsd: Number(product.amount),
        g2bulkSyncedAt: now,
        createdAt: now,
      };
    });

    process.stdout.write(`Source: G2Bulk ${G2BULK_GAME_CODE} catalogue (${products.length} products)\n`);
    process.stdout.write(`Current G2Bulk Mobile Legends packages to archive: ${await packages.countDocuments(target)}\n`);
    process.stdout.write(`New retail prices: G2Bulk cost + $${RETAIL_MARKUP_USD.toFixed(2)}\n`);
    if (!process.argv.includes("--apply")) {
      process.stdout.write("Dry run only. Add --apply to archive the old rows and replace them.\n");
      return;
    }

    const archiveCount = await client.withSession((session) => session.withTransaction(async () => {
      const oldPackages = await packages.find(target, { session }).toArray();
      if (oldPackages.length) {
        await db.collection("g2bulk_package_archives").insertMany(oldPackages.map((pkg) => ({
          originalPackageId: String(pkg._id),
          archivedAt: now,
          reason: "Replaced by the refreshed G2Bulk Mobile Legends catalogue",
          package: pkg,
        })), { session });
        await packages.deleteMany(target, { session });
      }
      await packages.insertMany(newPackages.map((pkg) => ({ ...pkg })), { session });
      const prices = await packages.aggregate([
        { $match: { gameSlug: GAME_SLUG, active: true } },
        { $group: { _id: null, count: { $sum: 1 }, lowest: { $min: "$priceUsd" } } },
      ], { session }).next();
      const game = await db.collection("games").updateOne(
        { slug: GAME_SLUG },
        { $set: { g2bulkGameCode: G2BULK_GAME_CODE, requiresZone: true, packageCount: prices.count, lowestPrice: prices.lowest } },
        { session },
      );
      if (!game.matchedCount) throw new Error("Mobile Legends game is missing");
      return oldPackages.length;
    }, { writeConcern: { w: "majority" } }));
    process.stdout.write(`Archived ${archiveCount} old packages and imported ${newPackages.length} G2Bulk packages.\n`);
  } finally {
    await client.close();
  }
}

main().catch((error) => {
  process.stderr.write(`Mobile Legends package rebuild failed (${error.name || "Error"}).\n`);
  process.exitCode = 1;
});
