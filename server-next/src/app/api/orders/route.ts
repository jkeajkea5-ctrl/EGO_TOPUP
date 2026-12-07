import crypto from "node:crypto";
import { ObjectId } from "mongodb";
import { NextRequest, NextResponse } from "next/server";
import { getUserFromRequest } from "@/lib/auth";
import { getDb, serializeDoc } from "@/lib/db";
import { canonicalRequestHash, makeIdempotencyKey } from "@/lib/webbuilder";
import { g2bulkCatalogue, g2bulkGameCode, guessG2BulkCatalogue } from "@/lib/g2bulk";
import { syncSupplierProducts } from "@/lib/webbuilder";

function buildKhqrPayload(orderId: string, amountUsd: number): string {
  const amt = amountUsd.toFixed(2);
  return `00020101021229370016abaakhqrmerchant0113EGO_TOPUP_KH52045999530384054${String(amt.length).padStart(2, "0")}${amt}5802KH5909EGO TOPUP6010Phnom Penh62${String(orderId.length + 4).padStart(2, "0")}01${String(orderId.length).padStart(2, "0")}${orderId}6304A1B2`;
}

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const q = (searchParams.get("q") || "").trim();
  const db = await getDb();

  if (q) {
    const orders = await db
      .collection("orders")
      .find({
        $or: [
          { orderId: { $regex: q, $options: "i" } },
          { userId: { $regex: q, $options: "i" } },
          { contactPhone: { $regex: q, $options: "i" } },
        ],
      })
      .sort({ createdAt: -1 })
      .limit(30)
      .toArray();
    return NextResponse.json(orders.map((o) => serializeDoc(o as Record<string, unknown>)));
  }

  const user = await getUserFromRequest(req);
  if (user) {
    const orders = await db
      .collection("orders")
      .find({ userEmail: user.email })
      .sort({ createdAt: -1 })
      .limit(50)
      .toArray();
    return NextResponse.json(orders.map((o) => serializeDoc(o as Record<string, unknown>)));
  }

  const orders = await db.collection("orders").find({}).sort({ createdAt: -1 }).limit(15).toArray();
  return NextResponse.json(orders.map((o) => serializeDoc(o as Record<string, unknown>)));
}

export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => ({}))) as {
    gameSlug?: string;
    packageId?: string;
    userId?: string;
    zoneId?: string;
    nickname?: string;
    paymentMethod?: string;
    promoCode?: string;
    contactPhone?: string;
    verificationId?: string;
    expectedTotalCents?: number;
  };

  const db = await getDb();
  const game = await db.collection("games").findOne({ slug: body.gameSlug, active: true });
  if (!game) {
    return NextResponse.json({ detail: "Game not found" }, { status: 404 });
  }

  let pkg = await db.collection("packages").findOne({ gameSlug: body.gameSlug, name: body.packageId });
  if (!pkg && body.packageId && ObjectId.isValid(body.packageId)) {
    pkg = await db.collection("packages").findOne({ _id: new ObjectId(body.packageId), gameSlug: body.gameSlug });
  }
  if (!pkg && body.packageId) {
    pkg = await db.collection("packages").findOne({ _id: body.packageId, gameSlug: body.gameSlug } as never);
  }
  if (!pkg) {
    return NextResponse.json({ detail: "Package not found" }, { status: 404 });
  }
  if (pkg.inStock === false) {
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
  if (!verification || body.expectedTotalCents !== Math.round(finalPrice * 100)) {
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
  const prefix = (process.env.ORDER_PREFIX || "EGO").trim().toUpperCase();
  const orderId = `${prefix}-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
  const idemKey = makeIdempotencyKey(orderId);
  const priceSnapshotCents = Math.round(finalPrice * 100);
  const reqHash = canonicalRequestHash({
    gameSlug: game.slug,
    packageName: pkg.name,
    userId: (body.userId || "").trim(),
    zoneId: (body.zoneId || "").trim(),
    priceSnapshotCents,
  });

  const now = new Date();
  const expiresAt = new Date(now.getTime() + 15 * 60 * 1000).toISOString();
  const paymentMethod = body.paymentMethod || "aba_khqr_v2";
  const user = await getUserFromRequest(req);

  let status = "pending_payment";
  let paidAt: string | null = null;
  let deliveredAt: string | null = null;

  if (paymentMethod === "ego_wallet") {
    if (!user) {
      return NextResponse.json({ detail: "Sign in to pay with EGO Wallet" }, { status: 401 });
    }
    const balance = Number(user.walletBalance || 0);
    if (balance < finalPrice) {
      return NextResponse.json(
        { detail: `Insufficient wallet balance ($${balance.toFixed(2)} available, $${finalPrice.toFixed(2)} required)` },
        { status: 400 }
      );
    }
    await db.collection("users").updateOne({ email: user.email }, { $inc: { walletBalance: -finalPrice } });
    await db.collection("wallet_transactions").insertOne({
      userEmail: user.email,
      type: "purchase",
      amountUsd: -finalPrice,
      reference: orderId,
      description: `${game.name} — ${pkg.name}`,
      createdAt: now.toISOString(),
    });
    status = "completed";
    paidAt = now.toISOString();
    deliveredAt = now.toISOString();
  }

  const orderDoc: Record<string, unknown> = {
    orderId,
    idempotencyKey: idemKey,
    requestHash: reqHash,
    priceSnapshotCents,
    webbuilderOrderId: null,
    supplierStatus: null,
    supplierProvider,
    supplierProductId: supplierProvider === "g2bulk" ? null : webbuilderProductId,
    g2bulkGameCode: g2bulkCode,
    g2bulkCatalogueName: g2bulkProduct?.name || null,
    g2bulkCatalogueId: g2bulkProduct?.id ?? null,
    g2bulkCostUsd: g2bulkProduct?.amount ?? null,
    gameSlug: game.slug,
    gameName: game.name,
    packageName: pkg.name,
    amountLabel: pkg.amountLabel || pkg.name,
    userId: (body.userId || "").trim(),
    zoneId: (body.zoneId || "").trim(),
    nickname: verification.nickname,
    playerVerificationHash: verificationHash,
    paymentMethod,
    promoCode: appliedPromo,
    basePriceUsd: basePrice,
    discountUsd,
    totalUsd: finalPrice,
    status,
    khqrString: paymentMethod === "aba_khqr_v2" ? buildKhqrPayload(orderId, finalPrice) : "",
    contactPhone: (body.contactPhone || "").trim(),
    userEmail: user ? user.email : null,
    createdAt: now.toISOString(),
    expiresAt,
    paidAt,
    deliveredAt,
  };

  await db.collection("orders").insertOne(orderDoc);
  return NextResponse.json(serializeDoc(orderDoc));
}
