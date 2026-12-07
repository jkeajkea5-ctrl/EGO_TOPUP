import { NextRequest, NextResponse } from "next/server";
import { createAccessToken, hashPassword } from "@/lib/auth";
import { getDb, serializeDoc } from "@/lib/db";

export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => ({}))) as {
    name?: string;
    email?: string;
    password?: string;
    phone?: string;
  };
  const email = (body.email || "").toLowerCase().trim();
  if (!email || !body.password) {
    return NextResponse.json({ detail: "Email and password are required" }, { status: 400 });
  }

  const db = await getDb();
  const existing = await db.collection("users").findOne({ email });
  if (existing) {
    return NextResponse.json({ detail: "An account with this email already exists" }, { status: 409 });
  }

  const userDoc: Record<string, unknown> = {
    email,
    name: (body.name || "").trim() || email.split("@")[0],
    phone: (body.phone || "").trim(),
    passwordHash: await hashPassword(body.password),
    role: "customer",
    walletBalance: 0.0,
    createdAt: new Date().toISOString(),
  };
  await db.collection("users").insertOne(userDoc);

  const token = await createAccessToken({ sub: email, role: "customer" });
  const clean = serializeDoc(userDoc);
  delete clean.passwordHash;
  return NextResponse.json({ accessToken: token, user: clean });
}
