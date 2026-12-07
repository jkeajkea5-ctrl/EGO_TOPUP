import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { getUserFromRequest } from "@/lib/auth";
import { invalidateCache } from "@/lib/cache";
import { getDb } from "@/lib/db";

export async function POST(req: NextRequest) {
  const user = await getUserFromRequest(req);
  if (!user || user.role !== "admin") {
    return NextResponse.json({ detail: "Admin privileges required" }, { status: user ? 403 : 401 });
  }
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const db = await getDb();
  const storefront = (await db.collection("storefront").findOne({ key: "main" })) || {};
  const slides = Array.isArray((storefront as Record<string, unknown>).slides)
    ? [...((storefront as Record<string, unknown>).slides as Record<string, unknown>[])]
    : [];

  const newSlide = {
    id: `slide-${crypto.randomBytes(4).toString("hex")}`,
    eyebrow: String(body.eyebrow || "CINEMATIC TOPUP"),
    title: String(body.title || "Storefront Banner").trim(),
    subtitle: String(body.subtitle || "").trim(),
    ctaLabel: String(body.ctaLabel || "Top Up Now"),
    gameSlug: String(body.gameSlug || "").trim(),
    imageUrl: String(body.imageUrl || "").trim(),
    accent: String(body.accent || "gold"),
    active: body.active !== false,
    sortOrder: slides.length + 1,
  };
  slides.push(newSlide);
  await db.collection("storefront").updateOne({ key: "main" }, { $set: { slides } });
  invalidateCache("storefront:");
  return NextResponse.json(newSlide);
}
