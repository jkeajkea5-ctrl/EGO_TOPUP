const path = require("node:path");
const { loadEnvConfig } = require("../server-next/node_modules/@next/env");
const { MongoClient } = require("../server-next/node_modules/mongodb");

const gamesToImport = {
  "pubg-mobile": { code: "pubgm", banner: "pubg-naruto-v2.webp", currency: "UC", category: "Battle Royale", region: "Global (restrictions apply)", sortOrder: 3 },
  "honor-of-kings": { code: "hok", banner: "honor-of-kings.webp", currency: "Tokens", category: "MOBA", region: "Global", sortOrder: 4 },
};
const origin = "https://api.g2bulk.com/v1/games";

async function readSupplier(suffix = "", options = {}) {
  const response = await fetch(origin + suffix, {
    ...options, redirect: "error", signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`G2Bulk returned HTTP ${response.status}`);
  return response.json();
}

async function main() {
  const slug = process.argv[2];
  if (!Object.hasOwn(gamesToImport, slug)) throw new Error("Choose pubg-mobile or honor-of-kings");
  const { code, banner, currency, category, region, sortOrder } = gamesToImport[slug];
  loadEnvConfig(path.resolve(__dirname, "../server-next"));
  const [games, fields, catalog] = await Promise.all([
    readSupplier(),
    readSupplier("/fields", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ game: code }),
    }),
    readSupplier(`/${code}/catalogue`),
  ]);
  const game = (games.games ?? games).find((item) => item.code === code);
  const inputs = fields.info?.fields;
  if (!game?.name || !Array.isArray(inputs) || inputs.length !== 1 || inputs[0] !== "userid") {
    throw new Error("G2Bulk no longer reports the expected player-ID-only verification");
  }

  const products = catalog.catalogues;
  if (!Array.isArray(products) || !products.length) throw new Error("No game packages returned");
  const now = new Date().toISOString();
  const ids = new Set();
  const names = new Set();
  const rows = products.map((item, index) => {
    const id = Number(item.id);
    const cost = Number(item.amount);
    const name = item.name?.trim();
    if (!Number.isSafeInteger(id) || id < 1 || !Number.isFinite(cost) || cost <= 0 ||
        !name || ids.has(id) || names.has(name)) throw new Error("Invalid or duplicate game package");
    ids.add(id);
    names.add(name);
    return {
      gameSlug: slug, name: /^\d+$/.test(name) ? `${name} ${currency}` : name,
      amountLabel: /^\d+$/.test(name) ? `${name} ${currency}` : name,
      packageCategory: /prime|pass|pack|weekly|monthly/i.test(name) ? "pass" : currency.toLowerCase(),
      priceUsd: Math.round(cost * 100 + 10) / 100,
      active: true, inStock: true, sortOrder: index + 1,
      g2bulkGameCode: code, g2bulkCatalogueId: id, g2bulkCatalogueName: name,
      g2bulkCostUsd: cost, g2bulkSyncedAt: now,
    };
  });

  console.log(`${game.name}: ${rows.length} packages, player ID only, retail price = supplier cost + $0.10 rounded to cents.`);
  if (!process.argv.includes("--apply")) return;
  if (!process.env.MONGODB_URI) throw new Error("MONGODB_URI is missing");
  const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 8000 });
  try {
    const db = client.db(process.env.MONGODB_DB_NAME || "ego_topup");
    await client.withSession((session) => session.withTransaction(async () => {
      await db.collection("games").updateOne({ slug }, {
        $set: {
          name: game.name, description: fields.info.notes, category, currencyLabel: currency,
          imageUrl: "/game-banners/" + banner, region,
          userIdLabel: "Player ID", requiresZone: false, active: true, g2bulkGameCode: code,
          packageCount: rows.length, lowestPrice: Math.min(...rows.map((pkg) => pkg.priceUsd)),
        },
        $setOnInsert: { sortOrder, featured: false, createdAt: now },
      }, { upsert: true, session });
      await db.collection("packages").bulkWrite(rows.map((row) => ({
        updateOne: {
          filter: { gameSlug: slug, g2bulkGameCode: code, g2bulkCatalogueId: row.g2bulkCatalogueId },
          update: { $set: row, $setOnInsert: { createdAt: now, bonusLabel: "" } },
          upsert: true,
        },
      })), { session });
    }, { writeConcern: { w: "majority" } }));
    const count = await db.collection("packages").countDocuments({ gameSlug: slug, g2bulkGameCode: code, active: true });
    console.log(`Verified ${count} active G2Bulk ${game.name} packages in MongoDB.`);
  } finally {
    await client.close();
  }
}

main().catch((error) => {
  console.error(`G2Bulk game import failed (${error.name}).`);
  process.exitCode = 1;
});
