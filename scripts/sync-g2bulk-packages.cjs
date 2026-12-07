const { loadEnvConfig } = require("../server-next/node_modules/@next/env");
const { MongoClient } = require("../server-next/node_modules/mongodb");
const path = require("node:path");

const GAME_CODES = {
  "mobile-legends": "mlbb",
  "pubg-mobile": "pubgm",
  "honor-of-kings": "hok",
  "magic-chess-go-go": "magic_chess_gogo",
  "8-ball-pool": "8_ball_pool",
  telegram: "Telegram",
};

function normalize(value) {
  return String(value || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\b(diamonds?|tokens?|uc|stars?|coins?)\b/g, "")
    .replace(/[^a-z0-9]/g, "");
}

async function main() {
  loadEnvConfig(path.resolve(__dirname, "../server-next"));
  const uri = (process.env.MONGODB_URI || "").trim();
  if (!uri) throw new Error("MONGODB_URI is missing");
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 8000 });
  await client.connect();
  try {
    const db = client.db((process.env.MONGODB_DB_NAME || "ego_topup").trim());
    const games = await db.collection("games").find({ active: true }).sort({ sortOrder: 1 }).toArray();
    const summary = [];
    for (const game of games) {
      const code = GAME_CODES[game.slug];
      if (!code) continue;
      const response = await fetch(`https://api.g2bulk.com/v1/games/${encodeURIComponent(code)}/catalogue`, { signal: AbortSignal.timeout(10000) });
      if (!response.ok) throw new Error("G2Bulk catalogue sync failed");
      const payload = await response.json();
      const catalogue = payload.catalogues;
      if (!Array.isArray(catalogue)) throw new Error("G2Bulk returned an invalid catalogue");
      const packages = await db.collection("packages").find({ gameSlug: game.slug, active: true }).toArray();
      let matched = 0;
      let ambiguous = 0;
      for (const pkg of packages) {
        const names = new Set([normalize(pkg.name), normalize(pkg.amountLabel)].filter(Boolean));
        const candidates = new Map();
        for (const product of catalogue) {
          if (names.has(normalize(product.name))) candidates.set(product.id, product);
        }
        if (candidates.size === 1) {
          const product = [...candidates.values()][0];
          if (process.argv.includes("--apply")) {
            await db.collection("packages").updateOne({ _id: pkg._id }, { $set: {
              g2bulkGameCode: code,
              g2bulkCatalogueName: product.name,
              g2bulkCatalogueId: product.id,
              g2bulkCostUsd: product.amount,
              g2bulkSyncedAt: new Date().toISOString(),
            } });
          }
          matched += 1;
        } else if (candidates.size > 1) {
          ambiguous += 1;
        }
      }
      summary.push({ game: game.name, matched, unmatched: packages.length - matched - ambiguous, ambiguous });
    }
    for (const row of summary) {
      process.stdout.write(`${row.game}: ${row.matched} matched, ${row.unmatched} unmatched, ${row.ambiguous} ambiguous\n`);
    }
    process.stdout.write(process.argv.includes("--apply") ? "G2Bulk package mappings applied.\n" : "Dry run only. Add --apply to save exact matches.\n");
  } finally {
    await client.close();
  }
}

main().catch((error) => {
  process.stderr.write(`${error.message || "G2Bulk package sync failed"}\n`);
  process.exitCode = 1;
});
