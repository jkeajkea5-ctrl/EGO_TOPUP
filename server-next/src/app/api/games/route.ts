import { NextRequest, NextResponse } from "next/server";
import { getDb, serializeDoc } from "@/lib/db";

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const category = searchParams.get("category");
  const q = searchParams.get("q");

  const filter: Record<string, unknown> = { active: true };
  if (category && category.toLowerCase() !== "all") {
    filter.category = category;
  }
  if (q) {
    filter.$or = [
      { name: { $regex: q, $options: "i" } },
      { category: { $regex: q, $options: "i" } },
      { slug: { $regex: q, $options: "i" } },
    ];
  }

  const db = await getDb();
  const games = (await db.collection("games").find(filter).sort({ sortOrder: 1 }).limit(100).toArray()).map((g) =>
    serializeDoc(g as Record<string, unknown>)
  );
  return NextResponse.json(games);
}
