import { NextRequest, NextResponse } from "next/server";
import { getUserFromRequest } from "@/lib/auth";
import { getDb, serializeDoc } from "@/lib/db";
import { getSupplierBalance, syncSupplierProducts } from "@/lib/webbuilder";

export async function GET(req: NextRequest) {
  const user = await getUserFromRequest(req);
  if (!user || user.role !== "admin") {
    return NextResponse.json({ detail: "Admin privileges required" }, { status: user ? 403 : 401 });
  }
  await syncSupplierProducts(false);
  const db = await getDb();
  const [balance, products] = await Promise.all([
    getSupplierBalance(),
    db.collection("supplier_products").find({}).limit(50).toArray(),
  ]);
  const productCount = await db.collection("supplier_products").countDocuments({});
  return NextResponse.json({
    balance,
    productCount,
    products: products.map((p) => serializeDoc(p as Record<string, unknown>)),
  });
}
