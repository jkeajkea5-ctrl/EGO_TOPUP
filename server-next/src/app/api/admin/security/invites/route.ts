import { createHash, randomBytes } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { getUserFromRequest } from "@/lib/auth";
import { getMainAdminEmail } from "@/lib/admin-access";
import { getDb } from "@/lib/db";

export async function POST(req: NextRequest) {
  const user = await getUserFromRequest(req);
  const ownerEmail = getMainAdminEmail();
  if (!user || user.role !== "admin") return NextResponse.json({ detail: "Admin privileges required" }, { status: 401 });
  if (!ownerEmail || user.email !== ownerEmail) return NextResponse.json({ detail: "Main admin privileges required" }, { status: 403 });
  const raw = await req.text();
  if (raw.length > 32 * 1024) return NextResponse.json({ detail: "Request body too large" }, { status: 413 });
  let body: { email?: string };
  try { body = JSON.parse(raw); } catch { return NextResponse.json({ detail: "Invalid JSON" }, { status: 400 }); }
  const email = String(body.email || "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return NextResponse.json({ detail: "A valid admin email is required" }, { status: 400 });
  const db = await getDb();
  if (!await db.collection("users").findOne({ email, role: "admin" })) return NextResponse.json({ detail: "Admin account not found" }, { status: 404 });
  const token = randomBytes(32).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const tokenHash = createHash("sha256").update(token).digest("hex");
  const collection = db.collection<{ _id: string; email?: string; expiresAt?: number; purgeAt?: Date; approvedIp?: string }>("admin_ip_invites");
  await collection.createIndex({ purgeAt: 1 }, { expireAfterSeconds: 0 });
  await collection.insertOne({ _id: tokenHash, email, expiresAt: now + 900, purgeAt: new Date((now + 900) * 1000) });
  return NextResponse.json({ token, expiresInMinutes: 15 }, { headers: { "Cache-Control": "no-store" } });
}
