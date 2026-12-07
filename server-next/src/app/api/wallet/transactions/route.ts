import { NextRequest, NextResponse } from "next/server";
import { getUserFromRequest } from "@/lib/auth";
import { getDb, serializeDoc } from "@/lib/db";

export async function GET(req: NextRequest) {
  const user = await getUserFromRequest(req);
  if (!user) {
    return NextResponse.json({ detail: "Authentication required" }, { status: 401 });
  }
  const db = await getDb();
  const txs = await db
    .collection("wallet_transactions")
    .find({ userEmail: user.email })
    .sort({ createdAt: -1 })
    .limit(50)
    .toArray();
  return NextResponse.json(txs.map((t) => serializeDoc(t as Record<string, unknown>)), { headers: { "Cache-Control": "private, no-store" } });
}
