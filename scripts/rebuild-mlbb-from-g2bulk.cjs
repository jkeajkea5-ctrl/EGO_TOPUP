const { loadEnvConfig } = require("../server-next/node_modules/@next/env");
const { MongoClient } = require("../server-next/node_modules/mongodb");
const path = require("node:path");

const GAME_SLUG = "mobile-legends";
const G2BULK_GAME_CODE = "mlbb";
const RETAIL_MARKUP_USD = 0.10;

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
    const ids = products.map((product) => product.id);
    if (new Set(ids).size !== ids.length || products.some((product) => !product.name || !Number.isFinite(Number(product.amount)) || Number(product.amount) <= 0)) {
      throw new Error("G2Bulk catalogue contains invalid or duplicate products");
    }

    const oldPackages = await db.collection("packages").find({ gameSlug: GAME_SLUG }).toArray();
    const archiveCount = oldPackages.length;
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
    process.stdout.write(`Current Mobile Legends package rows to archive: ${archiveCount}\n`);
    process.stdout.write(`New retail prices: G2Bulk cost + $${RETAIL_MARKUP_USD.toFixed(2)}\n`);
    if (!process.argv.includes("--apply")) {
      process.stdout.write("Dry run only. Add --apply to archive the old rows and replace them.\n");
      return;
    }

    if (oldPackages.length) {
      await db.collection("g2bulk_package_archives").insertMany(oldPackages.map((pkg) => ({
        originalPackageId: String(pkg._id),
        archivedAt: now,
        reason: "Replaced by the G2Bulk Mobile Legends catalogue at the owner's request",
        package: pkg,
      })));
    }
    await db.collection("packages").deleteMany({ gameSlug: GAME_SLUG });
    await db.collection("packages").insertMany(newPackages);
    await db.collection("games").updateOne(
      { slug: GAME_SLUG },
      { $set: {
        g2bulkGameCode: G2BULK_GAME_CODE,
        requiresZone: true,
        packageCount: newPackages.length,
        lowestPrice: Math.min(...newPackages.map((pkg) => pkg.priceUsd)),
      } },
    );
    process.stdout.write(`Archived ${archiveCount} old packages and imported ${newPackages.length} G2Bulk packages.\n`);
  } finally {
    await client.close();
  }
}

main().catch((error) => {
  process.stderr.write(`${error.message || "Mobile Legends package rebuild failed"}\n`);
  process.exitCode = 1;
});
