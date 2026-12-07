import crypto from "node:crypto";
import { ObjectId, type Document } from "mongodb";
import { NextRequest, NextResponse } from "next/server";
import { appendTransactionLog, auditHash } from "@/lib/transaction-log";
import { getDb } from "@/lib/db";
import { syncSupplierProducts, WebBuilderError } from "@/lib/webbuilder";
import { checkG2BulkPlayer, g2bulkCatalogue, g2bulkGameCode, guessG2BulkCatalogue, G2BulkError } from "@/lib/g2bulk";
import { enforceRateLimit } from "@/lib/rate-limit";
import { parseJsonBody, gameSlugSchema } from "@/lib/request-validation";
import { z } from "zod";
import { syncStorefrontCatalog } from "@/lib/catalog-sync";

const verifySchema = z.object({
  gameSlug: gameSlugSchema,
  userId: z.string().trim().min(3).max(80),
  zoneId: z.string().trim().max(80).optional().default(""),
  // Free Fire verification happens before the shopper chooses a package.
  // IDs are only used as scalar `_id` equality values, so allow opaque IDs
  // from existing catalogs (including punctuation) without accepting controls.
  packageId: z.string().trim().min(1).max(128).refine((value) => !/[\u0000-\u001f\u007f]/.test(value)).optional(),
}).strict();

function unavailable(message: string, status = 503) {
  return NextResponse.json({ detail: message }, { status });
}

export async function POST(req: NextRequest) {
  const limited = await enforceRateLimit(req, "verify-account", { requests: 10, window: "1 m" });
  if (limited) return limited;
  const parsed = await parseJsonBody(req, verifySchema);
  if ("response" in parsed) return parsed.response;
  const body = parsed.data;
  const userId = body.userId;
  const zoneId = body.zoneId;
  const gameSlug = body.gameSlug;

  const db = await getDb();
  const game = await db.collection("games").findOne({ slug: gameSlug, active: true });
  if (!game) return unavailable("Game not found", 404);

  let pkg: Document | null = null;
  if (body.packageId) {
    if (ObjectId.isValid(body.packageId)) {
      pkg = await db.collection("packages").findOne({ _id: new ObjectId(body.packageId), gameSlug, active: true });
    }
    if (!pkg) pkg = await db.collection("packages").findOne({ _id: body.packageId, gameSlug, active: true } as never);
  }
  if (pkg?.inStock === false || pkg?.active === false) return unavailable("Select an active package", 404);

  if (gameSlug !== "free-fire") {
    if (!pkg) return unavailable("Select an active package", 404);
    const selectedPkg = pkg;
    const code = g2bulkGameCode(gameSlug);
    if (!code) return unavailable("Player verification is not configured for this game", 409);
    if ((game.requiresZone || selectedPkg.requiresZone) && !zoneId) {
      return NextResponse.json({ detail: "Enter the zone or server ID" }, { status: 422 });
    }
    try {
      const catalogue = await g2bulkCatalogue(code);
      const item = selectedPkg.g2bulkGameCode === code && selectedPkg.g2bulkCatalogueName
        ? catalogue.find((candidate) => candidate.name === selectedPkg.g2bulkCatalogueName) || null
        : guessG2BulkCatalogue(String(selectedPkg.name || ""), String(selectedPkg.amountLabel || ""), catalogue);
      if (!item) {
        return unavailable("This package has no exact G2Bulk catalogue match. Ask an admin to sync package suggestions.", 409);
      }
      const player = await checkG2BulkPlayer({ game: code, userId, zoneId });
      const verificationId = crypto.randomBytes(32).toString("hex");
      await db.collection<{
        _id: string; gameSlug: string; packageId: string; userId: string; zoneId: string;
        nickname: string; region: string; expiresAt: Date; provider?: string; productId?: unknown;
        g2bulkGameCode?: string; g2bulkCatalogueName?: string; g2bulkCatalogueId?: number; g2bulkCostUsd?: number;
      }>("webbuilder_verifications").insertOne({
        _id: crypto.createHash("sha256").update(verificationId).digest("hex"),
        provider: "g2bulk",
        gameSlug,
        packageId: String(selectedPkg._id),
        g2bulkGameCode: code,
        g2bulkCatalogueName: item.name,
        g2bulkCatalogueId: item.id,
        g2bulkCostUsd: item.amount,
        userId,
        zoneId,
        nickname: player.name,
        region: player.region || String(game.region || "Global"),
        expiresAt: new Date(Date.now() + 10 * 60 * 1000),
      });
      return NextResponse.json({
        verified: true,
        verificationId,
        gameSlug,
        userId,
        zoneId,
        nickname: player.name,
        region: player.region || String(game.region || "Global"),
        totalCents: Math.round(Number(pkg.priceUsd || 0) * 100),
        currency: "USD",
        source: "g2bulk",
      });
    } catch (error) {
      if (error instanceof G2BulkError && [400, 404, 422].includes(error.statusCode || 0)) {
        return NextResponse.json({ detail: "មិនអាចផ្ទៀងផ្ទាត់លេខសម្គាល់នេះបានទេ។" }, { status: 422 });
      }
      if (error instanceof G2BulkError && error.statusCode === 429) {
        return NextResponse.json({ detail: "Player verification is busy. Try again shortly." }, { status: 429 });
      }
      return unavailable("G2Bulk player verification is temporarily unavailable");
    }
  }

  const apiKey = (process.env.WEBBUILDER_API_KEY || "").trim();
  if (!apiKey) return unavailable("Player verification is temporarily unavailable");

  // Ensure Free Fire's live WebBuilder product IDs are mapped locally before
  // checking the account. This also supports verification before package selection.
  if (!pkg || (pkg.webbuilderProductId ?? pkg.supplierProductId) == null) {
    try {
      await syncStorefrontCatalog("webbuilder");
      if (body.packageId) {
        if (ObjectId.isValid(body.packageId)) {
          pkg = await db.collection("packages").findOne({ _id: new ObjectId(body.packageId), gameSlug, active: true });
        }
        if (!pkg) pkg = await db.collection("packages").findOne({ _id: body.packageId, gameSlug, active: true } as never);
      } else {
        pkg = await db.collection("packages").findOne({ gameSlug, active: true, supplierRemoved: { $ne: true },
          inStock: { $ne: false }, webbuilderProductId: { $exists: true } }, { sort: { sortOrder: 1 } });
      }
    } catch {
      return unavailable("Free Fire products could not be refreshed from WebBuilder. Try again shortly.");
    }
  }
  if (!pkg || pkg.inStock === false || pkg.active === false) return unavailable("No active Free Fire WebBuilder package was found", 409);

  // Keep the supplier's opaque product ID unchanged; both field names exist in saved catalogs.
  const productId = pkg.webbuilderProductId ?? pkg.supplierProductId;
  if (productId === undefined || productId === null || productId === "") {
    return unavailable("Player verification is not configured for this package", 409);
  }

  if ((game.requiresZone || pkg.requiresZone) && !zoneId) {
    return NextResponse.json({ detail: "Enter the zone or server ID" }, { status: 422 });
  }

  try {
    await syncSupplierProducts(false);
    let product = await db.collection("supplier_products").findOne({ id: productId });
    if (!product) {
      await syncSupplierProducts(true);
      product = await db.collection("supplier_products").findOne({ id: productId });
    }
    if (!product || !(product.orderable ?? product.is_orderable) || String(product.currency).toUpperCase() !== "USD") {
      return unavailable("This package is not currently available from WebBuilder", 409);
    }

    const baseUrl = (process.env.WEBBUILDER_BASE_URL || "https://webbuilderservice.dev/v1").replace(/\/+$/, "");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12_000);
    let response: Response;
    const checkPayload = { product_id: productId, player_id: userId, ...(zoneId ? { zone_id: zoneId } : {}) };
    const requestHash = auditHash(JSON.stringify(checkPayload));
    const startedAt = Date.now();
    try {
      response = await fetch(`${baseUrl}/players/check`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          Accept: "application/json",
          "Content-Type": "application/json",
        },
        body: JSON.stringify(checkPayload),
        signal: controller.signal,
      });
    } catch (error) {
      await appendTransactionLog({ kind: "supplier_api", provider: "webbuilder", action: "POST /players/check",
        outcome: "network_error", requestHash, metadata: { durationMs: Date.now() - startedAt } }).catch(() => undefined);
      throw error;
    } finally {
      clearTimeout(timer);
    }

    const rawResponse = await response.text();
    await appendTransactionLog({ kind: "supplier_api", provider: "webbuilder", action: "POST /players/check",
      outcome: response.ok ? "response" : "http_error", httpStatus: response.status, requestHash,
      responseHash: auditHash(rawResponse), metadata: { durationMs: Date.now() - startedAt } });
    let parsedResponse: unknown;
    try { parsedResponse = rawResponse ? JSON.parse(rawResponse) : {}; } catch { parsedResponse = {}; }
    const result = (parsedResponse && typeof parsedResponse === "object" ? parsedResponse : {}) as Record<string, unknown>;
    const data = (result.data && typeof result.data === "object" ? result.data : result) as Record<string, unknown>;
    if (response.status === 401) return unavailable("Player verification is temporarily unavailable", 503);
    if (response.status === 403) return unavailable("Player verification is temporarily unavailable", 503);
    if (response.status === 404 || response.status === 400 || response.status === 422) {
      return NextResponse.json({ detail: "មិនអាចផ្ទៀងផ្ទាត់លេខសម្គាល់នេះបានទេ។" }, { status: 422 });
    }
    if (response.status === 429) {
      return NextResponse.json({ detail: "Player verification is busy. Try again shortly." }, {
        status: 429,
        headers: { "Retry-After": response.headers.get("retry-after") || "2" },
      });
    }
    if (!response.ok) return unavailable("WebBuilder is temporarily unavailable");

    const username = String(data.username || data.nickname || "").trim();
    const region = String(data.detected_region || data.region || "").trim();
    if (data.found === false || data.verified === false || !username || !region) {
      return NextResponse.json({ detail: "មិនអាចផ្ទៀងផ្ទាត់លេខសម្គាល់នេះបានទេ។" }, { status: 422 });
    }

    const verificationId = crypto.randomBytes(32).toString("hex");
    await db.collection<{
      _id: string; gameSlug: string; packageId: string; productId: unknown; userId: string;
      zoneId: string; nickname: string; region: string; expiresAt: Date;
      webbuilderScope?: { gameCode: string; regions: string[]; requiresZone: boolean };
    }>("webbuilder_verifications").insertOne({
      _id: crypto.createHash("sha256").update(verificationId).digest("hex"),
      gameSlug,
      packageId: String(pkg._id),
      productId,
      userId,
      zoneId,
      nickname: username,
      region,
      webbuilderScope: {
        gameCode: String(product.game_code || ""),
        regions: [...new Set([...(Array.isArray(product.regions) ? product.regions.map(String) : []), ...(product.region ? [String(product.region)] : [])])].sort(),
        requiresZone: Boolean(product.requires_zone),
      },
      expiresAt: new Date(Date.now() + 10 * 60 * 1000),
    });
    return NextResponse.json({ verified: true, verificationId, gameSlug, userId, zoneId, nickname: username, region, source: "webbuilderservice" });
  } catch (error) {
    if (error instanceof WebBuilderError) {
      if (error.statusCode === 401 || error.statusCode === 403) return unavailable("Player verification is temporarily unavailable");
    }
    return unavailable("WebBuilder is temporarily unavailable");
  }

}
