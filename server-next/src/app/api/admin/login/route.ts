import { NextRequest, NextResponse } from "next/server";
import { createAccessToken, verifyPassword } from "@/lib/auth";
import { getClientIp, isAdminIpAllowed } from "@/lib/admin-access";
import { getDb, serializeDoc } from "@/lib/db";

export async function POST(req: NextRequest) {
  try {
    if (!await isAdminIpAllowed(getClientIp(req))) {
      return NextResponse.json({ detail: "Admin access is restricted" }, { status: 403, headers: { "Cache-Control": "no-store" } });
    }
  } catch {
    return NextResponse.json({ detail: "Admin access is temporarily unavailable" }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
  const raw = await req.text();
  if (raw.length > 32 * 1024) return NextResponse.json({ detail: "Request body too large" }, { status: 413 });
  const body = (await Promise.resolve().then(() => JSON.parse(raw)).catch(() => ({}))) as { email?: string; password?: string };
  const email = (body.email || "").toLowerCase().trim();
  const db = await getDb();
  const user = await db.collection("users").findOne({ email, role: "admin" });
  if (!user || !(await verifyPassword(body.password || "", String(user.passwordHash || "")))) {
    return NextResponse.json({ detail: "Invalid admin credentials" }, { status: 401 });
  }

  const token = await createAccessToken({ sub: email, role: "admin" });
  const clean = serializeDoc(user as Record<string, unknown>);
  delete clean.passwordHash;
  return NextResponse.json({ accessToken: token, user: clean });
}
