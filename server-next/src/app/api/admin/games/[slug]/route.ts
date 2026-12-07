import { NextRequest, NextResponse } from "next/server";
import { getUserFromRequest } from "@/lib/auth";
import { invalidateCache } from "@/lib/cache";
import { getDb, serializeDoc } from "@/lib/db";
import { parseJsonBody, gameSlugSchema } from "@/lib/request-validation";
import { z } from "zod";

const updateGameSchema = z.object({
  active: z.boolean().optional(),
  featured: z.boolean().optional(),
  popular: z.boolean().optional(),
  badge: z.string().trim().max(40).optional(),
  imageUrl: z.string().trim().max(500).refine(
    (v) => !v || v.startsWith("/uploads/") || /^https?:\/\//i.test(v),
    "Invalid image URL"
  ).optional(),
}).strict().refine((value) => Object.keys(value).length > 0);

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ slug: string }> }
) {
  const user = await getUserFromRequest(req);
  if (!user || user.role !== "admin") {
    return NextResponse.json({ detail: "Admin privileges required" }, { status: user ? 403 : 401 });
  }
  const { slug } = await context.params;
  if (!gameSlugSchema.safeParse(slug).success) return NextResponse.json({ detail: "Invalid game slug" }, { status: 400 });
  const parsed = await parseJsonBody(req, updateGameSchema);
  if ("response" in parsed) return parsed.response;
  const updates: Record<string, unknown> = parsed.data;
  const db = await getDb();
  await db.collection("games").updateOne({ slug }, { $set: updates });
  const game = await db.collection("games").findOne({ slug });
  if (!game) return NextResponse.json({ detail: "Game not found" }, { status: 404 });
  invalidateCache();
  return NextResponse.json(serializeDoc(game as Record<string, unknown>));
}
