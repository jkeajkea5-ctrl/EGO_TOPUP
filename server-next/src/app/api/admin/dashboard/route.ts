import { NextRequest, NextResponse } from "next/server";
import { getUserFromRequest } from "@/lib/auth";
import { getDb, serializeDoc } from "@/lib/db";
import { getSupplierBalance } from "@/lib/webbuilder";
import { getMainAdminEmail } from "@/lib/admin-access";
import { getOrderMetrics, type OrderMetricRange } from "@/lib/admin-metrics";
import { z } from "zod";

const dashboardQuerySchema = z.object({
  include_supplier: z.enum(["true", "false"]).optional(),
  range: z.enum(["today", "7d", "1m", "all"]).optional(),
}).strict();

export async function GET(req: NextRequest) {
  const user = await getUserFromRequest(req);
  if (!user || user.role !== "admin") {
    return NextResponse.json({ detail: "Admin privileges required" }, { status: user ? 403 : 401 });
  }
  const searchParams = req.nextUrl.searchParams;
  const filters = dashboardQuerySchema.safeParse({
    include_supplier: searchParams.get("include_supplier") ?? undefined,
    range: searchParams.get("range") ?? undefined,
  });
  if (!filters.success || [...searchParams.keys()].some((key) => key !== "include_supplier" && key !== "range") ||
      searchParams.getAll("include_supplier").length > 1 || searchParams.getAll("range").length > 1) {
    return NextResponse.json({ detail: "Invalid dashboard filters" }, { status: 400 });
  }
  const includeSupplier = filters.data.include_supplier !== "false";
  const range = (filters.data.range || "today") as OrderMetricRange;

  const db = await getDb();
  const [games, orders, tickets, storefront, supplier, packages, promos, users, metrics, totalGames] = await Promise.all([
    db.collection("games").find({}).sort({ sortOrder: 1 }).limit(200).toArray(),
    db.collection("orders").find({}).sort({ createdAt: -1 }).limit(50).toArray(),
    db.collection("tickets").find({}).sort({ createdAt: -1 }).limit(30).toArray(),
    db.collection("storefront").findOne({ key: "main" }),
    includeSupplier ? getSupplierBalance() : undefined,
    db.collection("packages").find({}, { projection: { gameSlug: 1, name: 1, priceUsd: 1, packageCategory: 1, active: 1, inStock: 1, supplierRemoved: 1, supplierAvailable: 1 } }).limit(1000).toArray(),
    db.collection("promos").find({}, { projection: { code: 1, description: 1, discountPercent: 1, active: 1 } }).limit(200).toArray(),
    db.collection("users").find({}, { projection: { email: 1, name: 1, role: 1 } }).sort({ createdAt: -1 }).limit(200).toArray(),
    getOrderMetrics(db, range),
    db.collection("games").countDocuments({ active: true }),
  ]);

  const completed = orders.filter((o) => o.status === "completed");
  const totalCostUsd = Number(
    completed
      .reduce((sum, o) => sum + Number(o.supplierCostUsd ?? o.g2bulkCostUsd ?? Number(o.totalUsd || 0) * 0.86), 0)
      .toFixed(2)
  );
  const totalProfitUsd = Number((Number(metrics.totalRevenueUsd || 0) - totalCostUsd).toFixed(2));

  return NextResponse.json({
    canManageAdmins: user.email === getMainAdminEmail(),
    settings: {
      khqrEnabled: storefront?.khqrEnabled !== false,
      maintenanceMode: Boolean(storefront?.maintenanceMode),
      telegramUrl: storefront?.telegramUrl || "",
    },
    packages: packages.map(serializeDoc),
    promos: promos.map(serializeDoc),
    users: users.map(serializeDoc),
    stats: { totalGames, ...metrics, totalCostUsd, totalProfitUsd },
    supplier,
    slides: (storefront as Record<string, unknown> | null)?.slides || [],
    games: games.map((g) => serializeDoc(g as Record<string, unknown>)),
    orders: orders.map((o) => serializeDoc(o as Record<string, unknown>)),
    tickets: tickets.map((t) => serializeDoc(t as Record<string, unknown>)),
  }, { headers: { "Cache-Control": "no-store" } });
}
