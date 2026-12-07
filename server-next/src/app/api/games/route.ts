import { NextRequest, NextResponse } from "next/server";
import { getDb, serializeDoc } from "@/lib/db";
import { z } from "zod";

const gamesQuerySchema = z.object({
  category: z.string().trim().max(80).nullable(),
  q: z.string().trim().max(100).nullable(),
}).strict();

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  if ([...searchParams.keys()].some((key) => !["category", "q"].includes(key)) ||
      searchParams.getAll("category").length > 1 || searchParams.getAll("q").length > 1) {
    return NextResponse.json({ detail: "Invalid game filters" }, { status: 400 });
  }
  const parsed = gamesQuerySchema.safeParse({ category: searchParams.get("category"), q: searchParams.get("q") });
  if (!parsed.success) return NextResponse.json({ detail: "Invalid game filters" }, { status: 400 });
  const { category, q } = parsed.data;

  const filter: Record<string, unknown> = { active: true };
  if (category && category.toLowerCase() !== "all") {
    filter.category = category;
  }
  if (q) {
    const safeQuery = q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    filter.$or = [
      { name: { $regex: safeQuery, $options: "i" } },
      { category: { $regex: safeQuery, $options: "i" } },
      { slug: { $regex: safeQuery, $options: "i" } },
    ];
  }

  const db = await getDb();
  const games = (await db.collection("games").find(filter).sort({ sortOrder: 1 }).limit(100).toArray()).map((g) =>
    serializeDoc(g as Record<string, unknown>)
  );
  return NextResponse.json(games);
}
