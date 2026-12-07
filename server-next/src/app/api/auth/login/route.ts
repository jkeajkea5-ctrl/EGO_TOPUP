import { NextRequest, NextResponse } from "next/server";
import { createAccessToken, verifyPassword } from "@/lib/auth";
import { getDb, serializeDoc } from "@/lib/db";

export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => ({}))) as { email?: string; password?: string };
  const email = (body.email || "").toLowerCase().trim();
  const db = await getDb();
  const user = await db.collection("users").findOne({ email });
  if (!user || !(await verifyPassword(body.password || "", String(user.passwordHash || "")))) {
    return NextResponse.json({ detail: "Invalid email or password" }, { status: 401 });
  }

  const token = await createAccessToken({ sub: email, role: String(user.role || "customer") });
  const clean = serializeDoc(user as Record<string, unknown>);
  delete clean.passwordHash;
  return NextResponse.json({ accessToken: token, user: clean });
}
