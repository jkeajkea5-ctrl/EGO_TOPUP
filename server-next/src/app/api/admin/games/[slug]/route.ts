import { NextRequest, NextResponse } from "next/server";
import { getUserFromRequest } from "@/lib/auth";
import { invalidateCache } from "@/lib/cache";
import { getDb, serializeDoc } from "@/lib/db";

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ slug: string }> }
) {
  const user = await getUserFromRequest(req);
  if (!user || user.role !== "admin") {
    return NextResponse.json({ detail: "Admin privileges required" }, { status: user ? 403 : 401 });
  }
  const { slug } = await context.params;
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const updates: Record<string, unknown> = {};
  for (const k of ["active", "featured", "popular", "badge"]) {
    if (body[k] !== undefined) updates[k] = body[k];
  }
  const db = await getDb();
  await db.collection("games").updateOne({ slug }, { $set: updates });
  const game = await db.collection("games").findOne({ slug });
  if (!game) return NextResponse.json({ detail: "Game not found" }, { status: 404 });
  invalidateCache();
  return NextResponse.json(serializeDoc(game as Record<string, unknown>));
}
