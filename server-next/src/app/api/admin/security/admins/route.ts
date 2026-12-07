import { NextRequest, NextResponse } from "next/server";
import { getUserFromRequest, hashPassword } from "@/lib/auth";
import { getMainAdminEmail } from "@/lib/admin-access";
import { getDb } from "@/lib/db";

export async function POST(req: NextRequest) {
  const user = await getUserFromRequest(req);
  const ownerEmail = getMainAdminEmail();
  if (!user || user.role !== "admin") return NextResponse.json({ detail: "Admin privileges required" }, { status: 401 });
  if (!ownerEmail || user.email !== ownerEmail) return NextResponse.json({ detail: "Main admin privileges required" }, { status: 403 });
  const raw = await req.text();
  if (raw.length > 32 * 1024) return NextResponse.json({ detail: "Request body too large" }, { status: 413 });
  let body: { name?: string; email?: string; password?: string };
  try { body = JSON.parse(raw); } catch { return NextResponse.json({ detail: "Invalid JSON" }, { status: 400 }); }
  const name = String(body.name || "").trim();
  const email = String(body.email || "").trim().toLowerCase();
  const password = String(body.password || "");
  if (!name || name.length > 120 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || password.length < 14 || Buffer.byteLength(password, "utf8") > 72) {
    return NextResponse.json({ detail: "Provide a valid name, email, and password of 14 to 72 bytes" }, { status: 400 });
  }
  const db = await getDb();
  if (await db.collection("users").findOne({ email })) return NextResponse.json({ detail: "An account with this email already exists" }, { status: 409 });
  await db.collection("users").insertOne({ email, name, role: "admin", passwordHash: await hashPassword(password), createdAt: new Date().toISOString() });
  return NextResponse.json({ email }, { status: 201 });
}
