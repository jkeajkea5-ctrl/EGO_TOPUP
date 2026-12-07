import { createHash, randomBytes } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { getUserFromRequest } from "@/lib/auth";
import { adminInviteCollectionName, getMainAdminEmail } from "@/lib/admin-access";
import { getDb } from "@/lib/db";
import { parseJsonBody } from "@/lib/request-validation";
import { z } from "zod";

const inviteSchema = z.object({ email: z.string().trim().email().max(254) }).strict();

export async function POST(req: NextRequest) {
  const user = await getUserFromRequest(req);
  const ownerEmail = getMainAdminEmail();
  if (!user || user.role !== "admin") return NextResponse.json({ detail: "Admin privileges required" }, { status: 401 });
  if (!ownerEmail || user.email !== ownerEmail) return NextResponse.json({ detail: "Main admin privileges required" }, { status: 403 });
  const parsed = await parseJsonBody(req, inviteSchema);
  if ("response" in parsed) return parsed.response;
  const email = parsed.data.email.toLowerCase();
  const db = await getDb();
  if (!await db.collection("users").findOne({ email, role: "admin" })) return NextResponse.json({ detail: "Admin account not found" }, { status: 404 });
  const token = randomBytes(32).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const tokenHash = createHash("sha256").update(token).digest("hex");
  const collection = db.collection<{ _id: string; email?: string; expiresAt?: number; purgeAt?: Date; approvedIp?: string }>(adminInviteCollectionName());
  await collection.createIndex({ purgeAt: 1 }, { expireAfterSeconds: 0 });
  await collection.insertOne({ _id: tokenHash, email, expiresAt: now + 900, purgeAt: new Date((now + 900) * 1000) });
  return NextResponse.json({ token, expiresInMinutes: 15 }, { headers: { "Cache-Control": "no-store" } });
}
