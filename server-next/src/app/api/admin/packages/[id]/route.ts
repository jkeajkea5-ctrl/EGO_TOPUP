import { ObjectId } from "mongodb";
import { NextRequest, NextResponse } from "next/server";
import { getUserFromRequest } from "@/lib/auth";
import { invalidateCache } from "@/lib/cache";
import { getDb } from "@/lib/db";
import { parseJsonBody, requiredId } from "@/lib/request-validation";
import { z } from "zod";

const updatePackageSchema = z.object({
  name: z.string().trim().min(1).max(120),
  amountLabel: z.string().trim().min(1).max(80),
  packageCategory: z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/),
  bonusLabel: z.string().max(60),
  active: z.boolean(),
  priceUsd: z.number().finite().min(0.01).max(10000),
  sortOrder: z.number().int().min(0).max(100000),
  iconUrl: z.string().max(2048),
}).strict();

type Context = { params: Promise<{ id: string }> };

async function findPackage(context: Context) {
  const { id } = await context.params;
  const db = await getDb();
  const packages = db.collection<{ _id: string | ObjectId; [key: string]: unknown }>("packages");
  // WebBuilder imports retain their string IDs. Other packages can use MongoDB ObjectIds.
  const exact = await packages.findOne({ _id: id });
  const pkg = exact ?? (ObjectId.isValid(id) ? await packages.findOne({ _id: new ObjectId(id) }) : null);
  return { db, packages, pkg };
}

export async function GET(req: NextRequest, context: Context) {
  if ((await getUserFromRequest(req))?.role !== "admin") {
    return NextResponse.json({ detail: "Admin privileges required" }, { status: 403 });
  }
  if (!requiredId.safeParse((await context.params).id).success) return NextResponse.json({ detail: "Invalid package ID" }, { status: 400 });
  const { db, pkg } = await findPackage(context);
  if (!pkg) return NextResponse.json({ detail: "Package not found" }, { status: 404 });
  const productId = pkg.webbuilderProductId ?? pkg.supplierProductId;
  const isG2Bulk = pkg.g2bulkCatalogueId != null;
  const product = !isG2Bulk && productId != null
    ? await db.collection("supplier_products").findOne({ id: productId })
    : null;
  const cost = isG2Bulk ? Number(pkg.g2bulkCostUsd) * 100 : Number(product?.price_cents);
  return NextResponse.json({
    name: pkg.name, amountLabel: pkg.amountLabel ?? pkg.name, packageCategory: pkg.packageCategory ?? "diamonds",
    priceUsd: Number(pkg.priceUsd), bonusLabel: pkg.bonusLabel ?? "", sortOrder: pkg.sortOrder ?? 0,
    active: pkg.active !== false, iconUrl: pkg.iconUrl ?? "",
    supplierCostCents: Number.isFinite(cost) && cost > 0 ? cost : null,
    supplier: isG2Bulk ? "G2Bulk" : productId != null ? "WebBuilder" : null,
  });
}

export async function PUT(req: NextRequest, context: Context) {
  if ((await getUserFromRequest(req))?.role !== "admin") {
    return NextResponse.json({ detail: "Admin privileges required" }, { status: 403 });
  }
  if (!requiredId.safeParse((await context.params).id).success) return NextResponse.json({ detail: "Invalid package ID" }, { status: 400 });
  const { db, packages, pkg } = await findPackage(context);
  if (!pkg) return NextResponse.json({ detail: "Package not found" }, { status: 404 });
  const parsed = await parseJsonBody(req, updatePackageSchema);
  if ("response" in parsed) return parsed.response;
  const body = parsed.data;
  if (body.iconUrl !== "" && body.iconUrl !== (pkg.iconUrl ?? "")) {
    return NextResponse.json({ detail: "Check the package fields before saving" }, { status: 422 });
  }
  const name = body.name;
  const amountLabel = body.amountLabel;
  await packages.updateOne({ _id: pkg._id }, { $set: {
    name, amountLabel, packageCategory: body.packageCategory, bonusLabel: body.bonusLabel.trim(),
    active: body.active, sortOrder: body.sortOrder, priceUsd: Math.round(body.priceUsd * 100) / 100,
    iconUrl: body.iconUrl,
  } });
  const summary = await packages.aggregate([
    { $match: { gameSlug: pkg.gameSlug, active: true } },
    { $group: { _id: null, packageCount: { $sum: 1 }, lowestPrice: { $min: "$priceUsd" } } },
  ]).next();
  await db.collection("games").updateOne({ slug: pkg.gameSlug }, { $set: {
    packageCount: summary?.packageCount ?? 0, lowestPrice: summary?.lowestPrice ?? 0,
  } });
  invalidateCache();
  return NextResponse.json({ id: String(pkg._id) });
}
