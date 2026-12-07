import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { getUserFromRequest } from "@/lib/auth";
import { invalidateCache } from "@/lib/cache";
import { getDb } from "@/lib/db";
import { parseJsonBody, gameSlugSchema } from "@/lib/request-validation";
import { z } from "zod";

const slideSchema = z.object({
  eyebrow: z.string().trim().max(80).optional(),
  title: z.string().trim().min(1).max(120).optional(),
  subtitle: z.string().trim().max(300).optional(),
  ctaLabel: z.string().trim().max(60).optional(),
  gameSlug: gameSlugSchema.or(z.literal("")).optional(),
  imageUrl: z.string().trim().max(2048).refine((value) => value === "" || value.startsWith("/uploads/") || /^https:\/\//i.test(value)).optional(),
  accent: z.string().trim().max(30).optional(),
  active: z.boolean().optional(),
}).strict();

export async function POST(req: NextRequest) {
  const user = await getUserFromRequest(req);
  if (!user || user.role !== "admin") {
    return NextResponse.json({ detail: "Admin privileges required" }, { status: user ? 403 : 401 });
  }
  const parsed = await parseJsonBody(req, slideSchema);
  if ("response" in parsed) return parsed.response;
  const body = parsed.data;
  const db = await getDb();
  const storefront = (await db.collection("storefront").findOne({ key: "main" })) || {};
  const slides = Array.isArray((storefront as Record<string, unknown>).slides)
    ? [...((storefront as Record<string, unknown>).slides as Record<string, unknown>[])]
    : [];

  const newSlide = {
    id: `slide-${crypto.randomBytes(4).toString("hex")}`,
    eyebrow: body.eyebrow || "CINEMATIC TOPUP",
    title: body.title || "Storefront Banner",
    subtitle: body.subtitle || "",
    ctaLabel: body.ctaLabel || "Top Up Now",
    gameSlug: body.gameSlug || "",
    imageUrl: body.imageUrl || "",
    accent: body.accent || "gold",
    active: body.active !== false,
    sortOrder: slides.length + 1,
  };
  slides.push(newSlide);
  await db.collection("storefront").updateOne({ key: "main" }, { $set: { slides } });
  invalidateCache("storefront:");
  return NextResponse.json(newSlide);
}
