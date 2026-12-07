import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { getUserFromRequest } from "@/lib/auth";
import { getDb, serializeDoc } from "@/lib/db";

export async function POST(req: NextRequest) {
  const user = await getUserFromRequest(req);
  if (!user) {
    return NextResponse.json({ detail: "Authentication required" }, { status: 401 });
  }
  const body = (await req.json().catch(() => ({}))) as { amountUsd?: number; method?: string };
  const amount = Number(body.amountUsd || 0);
  if (amount < 1 || amount > 5000) {
    return NextResponse.json({ detail: "Deposit amount must be between $1.00 and $5,000.00" }, { status: 400 });
  }

  const db = await getDb();
  const txId = `DEP-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
  const method = body.method || "aba_khqr_v2";
  await db.collection("users").updateOne({ email: user.email }, { $inc: { walletBalance: Number(amount.toFixed(2)) } });

  const txDoc: Record<string, unknown> = {
    txId,
    userEmail: user.email,
    type: "deposit",
    amountUsd: Number(amount.toFixed(2)),
    method,
    reference: txId,
    description: `Wallet top-up via ${method.toUpperCase()}`,
    createdAt: new Date().toISOString(),
  };
  await db.collection("wallet_transactions").insertOne(txDoc);
  const updatedUser = await db.collection("users").findOne({ email: user.email });
  const cleanUser = serializeDoc((updatedUser || user) as Record<string, unknown>);
  delete cleanUser.passwordHash;
  return NextResponse.json({ transaction: serializeDoc(txDoc), user: cleanUser });
}
