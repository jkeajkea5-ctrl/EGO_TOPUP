import { NextRequest, NextResponse } from "next/server";
import { getUserFromRequest } from "@/lib/auth";
import { getDb, serializeDoc } from "@/lib/db";
import { getSupplierBalance } from "@/lib/webbuilder";

export async function GET(req: NextRequest) {
  const user = await getUserFromRequest(req);
  if (!user || user.role !== "admin") {
    return NextResponse.json({ detail: "Admin privileges required" }, { status: user ? 403 : 401 });
  }

  const db = await getDb();
  const [games, orders, tickets, storefront, supplier] = await Promise.all([
    db.collection("games").find({}).sort({ sortOrder: 1 }).limit(200).toArray(),
    db.collection("orders").find({}).sort({ createdAt: -1 }).limit(50).toArray(),
    db.collection("tickets").find({}).sort({ createdAt: -1 }).limit(30).toArray(),
    db.collection("storefront").findOne({ key: "main" }),
    getSupplierBalance(),
  ]);

  const totalRevenueUsd = orders
    .filter((o) => o.status === "completed")
    .reduce((sum, o) => sum + Number(o.totalUsd || 0), 0);

  return NextResponse.json({
    stats: {
      totalGames: games.length,
      totalOrders: orders.length,
      completedOrders: orders.filter((o) => o.status === "completed").length,
      totalRevenueUsd: Number(totalRevenueUsd.toFixed(2)),
    },
    supplier,
    slides: (storefront as Record<string, unknown> | null)?.slides || [],
    games: games.map((g) => serializeDoc(g as Record<string, unknown>)),
    orders: orders.map((o) => serializeDoc(o as Record<string, unknown>)),
    tickets: tickets.map((t) => serializeDoc(t as Record<string, unknown>)),
  });
}
