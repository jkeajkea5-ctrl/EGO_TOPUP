import crypto from "node:crypto";
import { MongoServerError, ObjectId } from "mongodb";
import { NextRequest, NextResponse } from "next/server";
import { getUserFromRequest } from "@/lib/auth";
import { getDb, serializeDoc } from "@/lib/db";
import { canonicalRequestHash, makeIdempotencyKey } from "@/lib/webbuilder";
import { g2bulkCallbackUrl, g2bulkCatalogue, g2bulkGameCode, guessG2BulkCatalogue } from "@/lib/g2bulk";
import { syncSupplierProducts } from "@/lib/webbuilder";
import { paymentConfigured, publicOrder, reconcileNextCheckout } from "@/lib/khqrpay";
import { enforceRateLimit } from "@/lib/rate-limit";
import { parseJsonBody, gameSlugSchema } from "@/lib/request-validation";
import { z } from "zod";

const createOrderSchema = z.object({
  gameSlug: gameSlugSchema,
  // Package IDs are opaque catalog values and are used only as scalar `_id`
  // equality filters below; do not assume every legacy ID is alphanumeric.
  packageId: z.string().trim().min(1).max(128).refine((value) => !/[\u0000-\u001f\u007f]/.test(value)),
  userId: z.string().trim().min(3).max(80),
  zoneId: z.string().trim().max(80).optional().default(""),
  verificationId: z.string().trim().regex(/^[a-f0-9]{64}$/),
  promoCode: z.string().trim().max(40).optional(),
  contactPhone: z.string().trim().max(32).optional(),
}).strict();

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  if ([...searchParams.keys()].some((key) => key !== "q") || searchParams.getAll("q").length > 1) {
    return NextResponse.json({ detail: "Invalid order search" }, { status: 400 });
  }
  const rawQuery = searchParams.get("q") || "";
  const query = z.string().trim().max(100).safeParse(rawQuery);
  if (!query.success) return NextResponse.json({ detail: "Invalid order search" }, { status: 400 });
  const q = query.data;
  const db = await getDb();
  const user = await getUserFromRequest(req);

  if (user?.role === "admin" && q) {
    const safeQuery = q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const orders = await db.collection("orders").find({
      $or: [
        { orderId: { $regex: safeQuery, $options: "i" } },
        { userId: { $regex: safeQuery, $options: "i" } },
        { contactPhone: { $regex: safeQuery, $options: "i" } },
      ],
    }).sort({ createdAt: -1 }).limit(30).toArray();
    return NextResponse.json(orders.map((o) => serializeDoc(o as Record<string, unknown>)), { headers: { "Cache-Control": "private, no-store" } });
  }

  if (user && user.role !== "admin") {
    const qFilter = q ? { $or: [
      { orderId: { $regex: q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" } },
      { userId: { $regex: q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" } },
    ] } : {};
    const orders = await db
      .collection("orders")
      .find({ userEmail: user.email, ...qFilter })
      .sort({ createdAt: -1 })
      .limit(50)
      .toArray();
    return NextResponse.json(orders.map((o) => serializeDoc(o as Record<string, unknown>)), { headers: { "Cache-Control": "private, no-store" } });
  }
  if (user?.role === "admin") {
    const orders = await db.collection("orders").find({}).sort({ createdAt: -1 }).limit(50).toArray();
    return NextResponse.json(orders.map((o) => serializeDoc(o as Record<string, unknown>)), { headers: { "Cache-Control": "private, no-store" } });
  }
  return NextResponse.json({ detail: "Sign in to view orders" }, { status: 401 });
}

export async function POST(req: NextRequest) {
  const limited = await enforceRateLimit(req, "orders-create", { requests: 6, window: "1 m" });
  if (limited) return limited;
  if (process.env.VERCEL === "1") {
    return NextResponse.json({ detail: "Checkout is disabled in the Next.js preview" }, { status: 503 });
  }
  const parsed = await parseJsonBody(req, createOrderSchema);
  if ("response" in parsed) return parsed.response;
  const body = parsed.data;

  const db = await getDb();
  const storefront = await db.collection("storefront").findOne({ key: "main" });
  if (storefront?.maintenanceMode || storefront?.khqrEnabled === false || !paymentConfigured()) {
    return NextResponse.json({ detail: "ABA checkout is temporarily unavailable" }, { status: 503 });
  }
  const game = await db.collection("games").findOne({ slug: body.gameSlug, active: true });
  if (!game) {
    return NextResponse.json({ detail: "Game not found" }, { status: 404 });
  }

  let pkg = body.packageId && ObjectId.isValid(body.packageId)
    ? await db.collection("packages").findOne({ _id: new ObjectId(body.packageId), gameSlug: body.gameSlug })
    : null;
  if (!pkg && body.packageId) {
    pkg = await db.collection("packages").findOne({ _id: body.packageId, gameSlug: body.gameSlug } as never);
  }
  if (!pkg) {
    return NextResponse.json({ detail: "Package not found" }, { status: 404 });
  }
  if (pkg.active !== true || pkg.inStock === false || pkg.supplierRemoved === true || pkg.supplierAvailable === false) {
    return NextResponse.json({ detail: "Selected package is currently out of stock" }, { status: 400 });
  }
  if ((game.requiresZone || pkg.requiresZone) && !(body.zoneId || "").trim()) {
    return NextResponse.json({ detail: "Enter the zone or server ID" }, { status: 422 });
  }

  const basePrice = Number(pkg.priceUsd || 0);
  let discountUsd = 0;
  let appliedPromo = "";
  if (body.promoCode) {
    const code = body.promoCode.trim().toUpperCase();
    const promo = await db.collection("promos").findOne({ code, active: true });
    if (promo) {
      discountUsd = Number((basePrice * (Number(promo.discountPercent || 0) / 100)).toFixed(2));
      appliedPromo = code;
    }
  }

  const finalPrice = Math.max(0.01, Number((basePrice - discountUsd).toFixed(2)));
  const verificationId = (body.verificationId || "").trim();
  if (!/^[a-f0-9]{64}$/.test(verificationId)) {
    return NextResponse.json({ detail: "Check your player ID before paying" }, { status: 422 });
  }
  const verificationHash = crypto.createHash("sha256").update(verificationId).digest("hex");
  const verification = await db.collection<{
    _id: string; gameSlug: string; packageId: string; userId: string; zoneId: string;
    expiresAt: Date; nickname: string; productId?: unknown; provider?: string;
    g2bulkGameCode?: string; g2bulkCatalogueName?: string; g2bulkCatalogueId?: number; g2bulkCostUsd?: number;
    webbuilderScope?: { gameCode?: string; regions?: string[]; requiresZone?: boolean };
  }>("webbuilder_verifications").findOne({
    _id: verificationHash,
    gameSlug: game.slug,
    userId: (body.userId || "").trim(),
    zoneId: (body.zoneId || "").trim(),
    expiresAt: { $gt: new Date() },
  });
  if (!verification) {
    return NextResponse.json({ detail: "Your player check expired or the order details changed. Check the player again." }, { status: 409 });
  }
  const supplierProvider = verification.provider || "webbuilder";
  let webbuilderProductId: unknown = null;
  let g2bulkCode: string | null = null;
  let g2bulkProduct: { id: number; name: string; amount: number } | null = null;
  if (supplierProvider === "g2bulk") {
    g2bulkCode = g2bulkGameCode(game.slug);
    if (!g2bulkCode) return NextResponse.json({ detail: "This game's G2Bulk mapping is unavailable" }, { status: 409 });
    try {
      const catalogue = await g2bulkCatalogue(g2bulkCode);
      g2bulkProduct = pkg.g2bulkGameCode === g2bulkCode && pkg.g2bulkCatalogueName
        ? catalogue.find((product) => product.name === pkg.g2bulkCatalogueName) || null
        : guessG2BulkCatalogue(String(pkg.name || ""), String(pkg.amountLabel || ""), catalogue);
    } catch {
      return NextResponse.json({ detail: "G2Bulk catalogue is temporarily unavailable" }, { status: 503 });
    }
    if (!g2bulkProduct || g2bulkProduct.amount >= finalPrice) {
      return NextResponse.json({ detail: "This package has no safe G2Bulk price match. Choose another package." }, { status: 409 });
    }
  } else {
    webbuilderProductId = pkg.webbuilderProductId ?? pkg.supplierProductId;
    if (webbuilderProductId === undefined || webbuilderProductId === null) {
      return NextResponse.json({ detail: "This package is not mapped to WebBuilder" }, { status: 409 });
    }
    try {
      await syncSupplierProducts(false);
      const product = await db.collection("supplier_products").findOne({ id: webbuilderProductId });
      if (!product || !(product.orderable ?? product.is_orderable) || String(product.currency).toUpperCase() !== "USD") {
        return NextResponse.json({ detail: "This package is currently unavailable" }, { status: 409 });
      }
      const regions = new Set<string>(Array.isArray(product.regions) ? product.regions.map(String) : []);
      if (product.region) regions.add(String(product.region));
      const currentScope = { gameCode: String(product.game_code || ""), regions: [...regions].sort(), requiresZone: Boolean(product.requires_zone) };
      const verifiedScope = verification.webbuilderScope;
      if (!verifiedScope || verifiedScope.gameCode !== currentScope.gameCode
          || JSON.stringify([...(verifiedScope.regions || [])].sort()) !== JSON.stringify(currentScope.regions)
          || Boolean(verifiedScope.requiresZone) !== currentScope.requiresZone) {
        return NextResponse.json({ detail: "The package belongs to another game or region. Check the player again." }, { status: 409 });
      }
    } catch {
      return NextResponse.json({ detail: "WebBuilder is temporarily unavailable" }, { status: 503 });
    }
  }
  const priceSnapshotCents = Math.round(finalPrice * 100);
  if (!Number.isSafeInteger(priceSnapshotCents) || priceSnapshotCents < 1 || priceSnapshotCents > 1_000_000) {
    return NextResponse.json({ detail: "The order amount cannot be paid with ABA KHQR" }, { status: 422 });
  }
  const checkoutHash = canonicalRequestHash({ verificationHash, packageId: String(pkg._id) });
  const prefix = /^[A-Z0-9]{1,12}$/.test(process.env.ORDER_PREFIX || "") ? process.env.ORDER_PREFIX : "EGO";
  const orderId = `${prefix}-${checkoutHash.slice(0, 32).toUpperCase()}`;
  const idemKey = makeIdempotencyKey(orderId);
  const reqHash = canonicalRequestHash({
    gameSlug: game.slug,
    packageName: pkg.name,
    userId: (body.userId || "").trim(),
    zoneId: (body.zoneId || "").trim(),
    priceSnapshotCents,
  });

  const now = new Date();
  const user = await getUserFromRequest(req);
  const supplierCostUsd = g2bulkProduct?.amount != null
    ? Number(Number(g2bulkProduct.amount).toFixed(2))
    : pkg.supplierCostCents != null
      ? Number((Number(pkg.supplierCostCents) / 100).toFixed(2))
      : Number((basePrice * 0.86).toFixed(2));
  const profitUsd = Number((finalPrice - supplierCostUsd).toFixed(2));

  const orderDoc: Record<string, unknown> = {
    orderId,
    idempotencyKey: idemKey,
    requestHash: reqHash,
    priceSnapshotCents,
    supplierStatus: null,
    supplierProvider,
    supplierProductId: supplierProvider === "g2bulk" ? null : webbuilderProductId,
    g2bulkGameCode: g2bulkCode,
    g2bulkCatalogueName: g2bulkProduct?.name || null,
    g2bulkCatalogueId: g2bulkProduct?.id ?? null,
    ...(g2bulkProduct ? { g2bulkCallbackUrl: g2bulkCallbackUrl() ?? null } : {}),
    g2bulkCostUsd: g2bulkProduct?.amount ?? null,
    gameSlug: game.slug,
    gameName: game.name,
    packageName: pkg.name,
    amountLabel: pkg.amountLabel || pkg.name,
    userId: (body.userId || "").trim(),
    zoneId: (body.zoneId || "").trim(),
    nickname: verification.nickname,
    playerVerificationHash: verificationHash,
    paymentMethod: "aba_khqr_v2",
    promoCode: appliedPromo,
    basePriceUsd: basePrice,
    discountUsd,
    totalUsd: finalPrice,
    supplierCostUsd,
    profitUsd,
    status: "pending_payment",
    paymentProvider: "khqrpay",
    managedByWebBuilder: supplierProvider === "webbuilder",
    payment: { status: "Creating", generation: 1 },
    nextKhqr: {},
    contactPhone: (body.contactPhone || "").trim(),
    userEmail: user ? user.email : null,
    createdAt: now.toISOString(),
    paidAt: null,
    deliveredAt: null,
  };

  const orders = db.collection("orders");
  const id = new ObjectId(checkoutHash.slice(0, 24));
  // The sparse unique index accepts multiple missing supplier IDs but only one explicit null.
  try {
    await orders.updateOne({ _id: id }, { $setOnInsert: orderDoc }, { upsert: true });
  } catch (error) {
    if (!(error instanceof MongoServerError && error.code === 11000)) {
      return NextResponse.json({ detail: "Could not save the order. Try again shortly." }, { status: 503 });
    }
  }
  const order = await orders.findOne({ _id: id });
  if (!order || order.requestHash !== reqHash || order.userEmail !== orderDoc.userEmail) {
    return NextResponse.json({ detail: "Order details changed. Check your player again." }, { status: 409 });
  }
  return NextResponse.json(serializeDoc(publicOrder(await reconcileNextCheckout(order))));
}
