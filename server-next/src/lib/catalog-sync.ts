import { randomUUID } from "node:crypto";
import { MongoServerError, type Document } from "mongodb";
import { invalidateCache } from "./cache";
import { getDb } from "./db";
import { g2bulkCatalogue, g2bulkGameCode } from "./g2bulk";
import { fetchWebBuilderProducts, syncSupplierProducts } from "./webbuilder";

export type Supplier = "g2bulk" | "webbuilder";
type Product = { id: string | number; name: string; costUsd: number; orderable: boolean; requiresZone: boolean };
type Catalog = { slug: string; products: Product[] };

function comparableName(name: unknown) {
  return String(name ?? "").normalize("NFKC").trim().toLowerCase()
    .replace(/^([\d,.]+)\s*(?:diamonds?|uc|tokens?|stars?|coins?)$/, "$1");
}

export async function syncStorefrontCatalog(supplier: Supplier, maxAgeMs = 0) {
  const db = await getDb();
  const jobs = db.collection<{ _id: Supplier; leaseUntil?: Date; owner?: string; lastSuccessAt?: Date }>("catalog_sync_jobs");
  const owner = randomUUID();
  const now = new Date();
  if (maxAgeMs > 0 && await jobs.findOne({ _id: supplier, lastSuccessAt: { $gt: new Date(now.getTime() - maxAgeMs) } })) {
    return null;
  }
  try {
    await jobs.updateOne(
      { _id: supplier, $or: [{ leaseUntil: { $exists: false } }, { leaseUntil: { $lte: now } }] },
      { $set: { owner, leaseUntil: new Date(now.getTime() + 5 * 60_000) } },
      { upsert: true },
    );
  } catch (error) {
    if (error instanceof MongoServerError && error.code === 11000) return null;
    throw error;
  }
  try {
    const result = await reconcileStorefrontCatalog(supplier);
    await jobs.updateOne({ _id: supplier, owner }, { $set: { lastSuccessAt: new Date() } });
    return result;
  } finally {
    await jobs.updateOne({ _id: supplier, owner }, { $unset: { owner: "", leaseUntil: "" } });
  }
}

async function reconcileStorefrontCatalog(supplier: Supplier) {
  const db = await getDb();
  const games = db.collection("games");
  const packages = db.collection("packages");
  const activeGames = await games.find({ active: true }).toArray();
  let catalogs: Catalog[];
  let webbuilderSnapshot: Record<string, unknown>[] | undefined;

  if (supplier === "g2bulk") {
    // Telegram is a supported G2Bulk catalog but may not have been added to
    // this storefront yet. Only create the game after the live supplier
    // confirms that its Telegram catalog contains usable products.
    const existingTelegram = await games.findOne({ slug: "telegram" });
    if (!activeGames.some((game) => game.slug === "telegram")) {
      const telegramProducts = await g2bulkCatalogue("Telegram", true);
      if (telegramProducts.length) {
        const telegramGame = {
          slug: "telegram",
          name: "Telegram",
          category: "Digital Services",
          currencyLabel: "Stars",
          region: "Global",
          requiresZone: false,
          userIdLabel: "Telegram Username",
          zoneIdLabel: "",
          description: "Telegram Stars and services supplied by G2Bulk.",
          accentFrom: "#f5c451",
          accentTo: "#e11d48",
          shortCode: "TELE",
          featured: false,
          popular: false,
          badge: "NEW",
          active: true,
          manualContact: false,
          sortOrder: activeGames.length + 1,
          packageCount: 0,
          lowestPrice: 0,
          g2bulkGameCode: "Telegram",
          createdAt: new Date().toISOString(),
        };
        try {
          await games.insertOne(telegramGame);
        } catch (error) {
          if (!(error instanceof MongoServerError && error.code === 11000)) throw error;
        }
        if (existingTelegram && existingTelegram.active !== true) {
          await games.updateOne({ _id: existingTelegram._id }, { $set: { active: true } });
        }
      }
    }
    const currentActiveGames = await games.find({ active: true }).toArray();
    catalogs = await Promise.all(currentActiveGames.flatMap((game) => {
      const code = g2bulkGameCode(game.slug);
      if (!code) return [];
      return [g2bulkCatalogue(code, true).then((items) => ({
        slug: game.slug as string,
        products: items.map((item) => ({
          id: Number(item.id), name: String(item.name ?? "").trim(), costUsd: Number(item.amount),
          orderable: true, requiresZone: Boolean(game.requiresZone),
        })),
      }))];
    }));
  } else {
    // The storefront has an explicit WebBuilder mapping for Free Fire KH/SG/MY.
    const game = activeGames.find((item) => item.slug === "free-fire");
    if (!game) return { added: 0, updated: 0, hidden: 0, games: 0 };
    const items = await fetchWebBuilderProducts();
    webbuilderSnapshot = items;
    catalogs = [{
      slug: game.slug,
      products: items.filter((item) => item.game_code === "khsgmy" && item.region === "KH/SG/MY" &&
        String(item.currency).toUpperCase() === "USD").map((item) => ({
        id: item.id as string | number, name: String(item.name).trim(),
        costUsd: Number(item.price_cents) / 100,
        orderable: Boolean(item.orderable ?? item.is_orderable), requiresZone: Boolean(item.requires_zone),
      })),
    }];
  }
  for (const catalog of catalogs) {
    if (!catalog.products.length || new Set(catalog.products.map((p) => p.id)).size !== catalog.products.length ||
        catalog.products.some((p) => typeof p.id === "number" && (!Number.isSafeInteger(p.id) || p.id < 1) ||
          !p.name || !Number.isFinite(p.costUsd) || p.costUsd < 0 ||
          (supplier === "g2bulk" && p.costUsd <= 0))) {
      throw new Error("Supplier returned an invalid or empty game catalog");
    }
  }

  if (webbuilderSnapshot) await syncSupplierProducts(true, webbuilderSnapshot);
  const now = new Date().toISOString();
  const summary = await db.client.withSession((session) => session.withTransaction(async () => {
    const counts = { added: 0, updated: 0, hidden: 0, games: catalogs.length };
    for (const catalog of catalogs) {
      const game = await games.findOne({ slug: catalog.slug, active: true }, { session });
      if (!game) throw new Error("Game changed during catalog sync");
      const code = g2bulkGameCode(catalog.slug);
      const existing = await packages.find({ gameSlug: catalog.slug }, { session }).toArray();
      const supplierId = (pkg: Document) => supplier === "g2bulk" ? pkg.g2bulkCatalogueId :
        pkg.webbuilderProductId ?? pkg.supplierProductId;
      const owned = existing.filter((pkg) => supplier === "g2bulk"
        ? pkg.g2bulkGameCode === code && pkg.g2bulkCatalogueId != null
        : pkg.g2bulkCatalogueId == null && supplierId(pkg) != null);
      const available = new Set(catalog.products.map((product) => product.id));
      const used = new Set<string>();
      let nextSort = existing.reduce((max, pkg) => Math.max(max, Number(pkg.sortOrder) || 0), 0);

      for (const product of catalog.products) {
        const exact = owned.find((pkg) => supplierId(pkg) === product.id);
        const sameName = comparableName(product.name);
        const replacements = owned.filter((pkg) => !available.has(supplierId(pkg)) && !used.has(String(pkg._id)) &&
          comparableName((supplier === "g2bulk" ? pkg.g2bulkCatalogueName : pkg.webbuilderCatalogueName) ?? pkg.name) === sameName);
        const uniqueName = catalog.products.filter((item) => comparableName(item.name) === sameName).length === 1;
        const local = exact ?? (uniqueName && replacements.length === 1 ? replacements[0] : undefined);
        if (!local && !product.orderable) continue;
        if (local) used.add(String(local._id));
        const name = /^\d[\d,.]*$/.test(product.name)
          ? `${product.name} ${game.currencyLabel || "Items"}` : product.name;
        const fields = {
          name, amountLabel: name,
          priceUsd: Math.round(product.costUsd * 100 + 10) / 100,
          supplierAvailable: product.orderable, supplierRemoved: false, requiresZone: product.requiresZone,
          ...(supplier === "g2bulk"
            ? { g2bulkGameCode: code, g2bulkCatalogueId: product.id, g2bulkCatalogueName: product.name,
                g2bulkCostUsd: product.costUsd, g2bulkSyncedAt: now }
            : { webbuilderProductId: product.id, webbuilderCatalogueName: product.name,
                webbuilderCostCents: Math.round(product.costUsd * 100), webbuilderSyncedAt: now }),
        };
        if (local) {
          await packages.updateOne({ _id: local._id }, { $set: fields }, { session });
          counts.updated += 1;
        } else {
          await packages.insertOne({
            ...fields, gameSlug: catalog.slug, active: true, inStock: true, createdAt: now, sortOrder: ++nextSort,
            packageCategory: /prime|pass|pack|weekly|monthly/i.test(name) ? "pass" : "diamonds",
          }, { session });
          counts.added += 1;
        }
      }
      const missing = owned.filter((pkg) => !used.has(String(pkg._id)) && pkg.supplierRemoved !== true);
      if (missing.length) {
        await packages.updateMany({ _id: { $in: missing.map((pkg) => pkg._id) } },
          { $set: { supplierRemoved: true, supplierAvailable: false } }, { session });
        counts.hidden += missing.length;
      }
      const stats = await packages.aggregate([
        { $match: { gameSlug: catalog.slug, active: true, supplierRemoved: { $ne: true } } },
        { $group: { _id: null, count: { $sum: 1 }, lowest: { $min: "$priceUsd" } } },
      ], { session }).next();
      await games.updateOne({ _id: game._id },
        { $set: { packageCount: stats?.count ?? 0, lowestPrice: stats?.lowest ?? 0 } }, { session });
    }
    return counts;
  }, { writeConcern: { w: "majority" } }));
  invalidateCache();
  return summary;
}
