import { NextRequest, NextResponse } from "next/server";
import { getUserFromRequest } from "@/lib/auth";
import { invalidateCache } from "@/lib/cache";
import { getDb, serializeDoc } from "@/lib/db";
import { parseJsonBody } from "@/lib/request-validation";
import { z } from "zod";

const createGameSchema = z.object({
  slug: z.string().trim().toLowerCase().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(80),
  name: z.string().trim().min(1).max(100),
  category: z.string().trim().max(50).optional(),
  currencyLabel: z.string().trim().max(40).optional(),
  region: z.string().trim().max(80).optional(),
  requiresZone: z.boolean().optional(),
  description: z.string().trim().max(500).optional(),
  imageUrl: z.string().trim().max(500).refine(
    (v) => !v || v.startsWith("/uploads/") || /^https?:\/\//i.test(v),
    "Invalid image URL"
  ).optional(),
}).strict();

export async function POST(req: NextRequest) {
  const user = await getUserFromRequest(req);
  if (!user || user.role !== "admin") {
    return NextResponse.json({ detail: "Admin privileges required" }, { status: user ? 403 : 401 });
  }
  const parsed = await parseJsonBody(req, createGameSchema);
  if ("response" in parsed) return parsed.response;
  const body = parsed.data;
  const slug = body.slug;
  const name = body.name;

  const db = await getDb();
  if (await db.collection("games").findOne({ slug })) {
    return NextResponse.json({ detail: "Game slug already exists" }, { status: 409 });
  }
  const count = await db.collection("games").countDocuments({});
  const doc: Record<string, unknown> = {
    slug,
    name,
    category: body.category || "MOBA",
    currencyLabel: body.currencyLabel || "Diamonds",
    region: body.region || "Global",
    requiresZone: body.requiresZone ?? false,
    userIdLabel: "User ID",
    zoneIdLabel: body.requiresZone ? "Zone ID" : "",
    description: body.description || "",
    accentFrom: "#f5c451",
    accentTo: "#e11d48",
    shortCode: name.slice(0, 4).toUpperCase(),
    imageUrl: body.imageUrl || "",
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
