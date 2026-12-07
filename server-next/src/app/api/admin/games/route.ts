import { NextRequest, NextResponse } from "next/server";
import { getUserFromRequest } from "@/lib/auth";
import { invalidateCache } from "@/lib/cache";
import { getDb, serializeDoc } from "@/lib/db";

export async function POST(req: NextRequest) {
  const user = await getUserFromRequest(req);
  if (!user || user.role !== "admin") {
    return NextResponse.json({ detail: "Admin privileges required" }, { status: user ? 403 : 401 });
  }
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const slug = String(body.slug || "").trim().toLowerCase();
  const name = String(body.name || "").trim();
  if (!slug || !name) {
    return NextResponse.json({ detail: "Name and slug are required" }, { status: 400 });
  }

  const db = await getDb();
  if (await db.collection("games").findOne({ slug })) {
    return NextResponse.json({ detail: "Game slug already exists" }, { status: 409 });
  }
  const count = await db.collection("games").countDocuments({});
  const doc: Record<string, unknown> = {
    slug,
    name,
    category: String(body.category || "MOBA").trim(),
    currencyLabel: String(body.currencyLabel || "Diamonds").trim(),
    region: String(body.region || "Global").trim(),
    requiresZone: Boolean(body.requiresZone),
    userIdLabel: "User ID",
    zoneIdLabel: body.requiresZone ? "Zone ID" : "",
    description: String(body.description || "").trim(),
    accentFrom: "#f5c451",
    accentTo: "#e11d48",
    shortCode: name.slice(0, 4).toUpperCase(),
    featured: false,
    popular: false,
    badge: "NEW",
    active: true,
    manualContact: false,
    sortOrder: count + 1,
    packageCount: 0,
    lowestPrice: 0.0,
    createdAt: new Date().toISOString(),
  };
  await db.collection("games").insertOne(doc);
  invalidateCache();
  return NextResponse.json(serializeDoc(doc));
}
