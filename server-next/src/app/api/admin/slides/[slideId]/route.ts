import { NextRequest, NextResponse } from "next/server";
import { getUserFromRequest } from "@/lib/auth";
import { invalidateCache } from "@/lib/cache";
import { getDb } from "@/lib/db";
import { parseJsonBody } from "@/lib/request-validation";
import { z } from "zod";

const updateSlideSchema = z.object({
  active: z.boolean().optional(),
  title: z.string().trim().min(1).max(120).optional(),
  imageUrl: z.string().trim().max(2048).refine((value) => value === "" || value.startsWith("/uploads/") || /^https:\/\//i.test(value)).optional(),
  gameSlug: z.string().trim().max(80).regex(/^(?:[a-z0-9]+(?:-[a-z0-9]+)*)?$/).optional(),
}).strict().refine((value) => Object.keys(value).length > 0);

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ slideId: string }> }
) {
  const user = await getUserFromRequest(req);
  if (!user || user.role !== "admin") {
    return NextResponse.json({ detail: "Admin privileges required" }, { status: user ? 403 : 401 });
  }
  const { slideId } = await context.params;
  if (!/^slide-[a-f0-9]{8}$/i.test(slideId)) return NextResponse.json({ detail: "Invalid slide ID" }, { status: 400 });
  const parsed = await parseJsonBody(req, updateSlideSchema);
  if ("response" in parsed) return parsed.response;
  const body = parsed.data;
  const db = await getDb();
  const storefront = (await db.collection("storefront").findOne({ key: "main" })) || {};
  const slides = Array.isArray((storefront as Record<string, unknown>).slides)
    ? [...((storefront as Record<string, unknown>).slides as Record<string, unknown>[])]
    : [];

  let found: Record<string, unknown> | null = null;
  for (const s of slides) {
    if (s.id === slideId) {
      if (body.active !== undefined) s.active = body.active;
      if (body.title !== undefined) s.title = body.title;
      if (body.imageUrl !== undefined) s.imageUrl = body.imageUrl;
      if (body.gameSlug !== undefined) s.gameSlug = body.gameSlug;
      found = s;
      break;
    }
  }
  if (!found) return NextResponse.json({ detail: "Slide not found" }, { status: 404 });

  await db.collection("storefront").updateOne({ key: "main" }, { $set: { slides } });
  invalidateCache("storefront:");
  return NextResponse.json(found);
}

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ slideId: string }> }
) {
  const user = await getUserFromRequest(req);
  if (!user || user.role !== "admin") {
    return NextResponse.json({ detail: "Admin privileges required" }, { status: user ? 403 : 401 });
  }
  const { slideId } = await context.params;
  if (!/^slide-[a-f0-9]{8}$/i.test(slideId)) return NextResponse.json({ detail: "Invalid slide ID" }, { status: 400 });
  const db = await getDb();
  const storefront = (await db.collection("storefront").findOne({ key: "main" })) || {};
  const slides = Array.isArray((storefront as Record<string, unknown>).slides)
    ? ((storefront as Record<string, unknown>).slides as Record<string, unknown>[]).filter((s) => s.id !== slideId)
    : [];

  await db.collection("storefront").updateOne({ key: "main" }, { $set: { slides } });
  invalidateCache("storefront:");
  return NextResponse.json({ deleted: true, id: slideId });
}
