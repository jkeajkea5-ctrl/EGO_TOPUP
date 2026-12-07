import { NextRequest, NextResponse } from "next/server";
import { getUserFromRequest } from "@/lib/auth";
import { invalidateCache } from "@/lib/cache";
import { getDb } from "@/lib/db";

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ slideId: string }> }
) {
  const user = await getUserFromRequest(req);
  if (!user || user.role !== "admin") {
    return NextResponse.json({ detail: "Admin privileges required" }, { status: user ? 403 : 401 });
  }
  const { slideId } = await context.params;
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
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
  const db = await getDb();
  const storefront = (await db.collection("storefront").findOne({ key: "main" })) || {};
  const slides = Array.isArray((storefront as Record<string, unknown>).slides)
    ? ((storefront as Record<string, unknown>).slides as Record<string, unknown>[]).filter((s) => s.id !== slideId)
    : [];

  await db.collection("storefront").updateOne({ key: "main" }, { $set: { slides } });
  invalidateCache("storefront:");
  return NextResponse.json({ deleted: true, id: slideId });
}
