import { createHash } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { getClientIp } from "@/lib/admin-access";
import { getDb } from "@/lib/db";

export async function POST(req: NextRequest) {
  const raw = await req.text();
  if (raw.length > 32 * 1024) return NextResponse.json({ detail: "Request body too large" }, { status: 413 });
  let body: { token?: string };
  try { body = JSON.parse(raw); } catch { return NextResponse.json({ detail: "Invalid invite" }, { status: 400 }); }
  const token = String(body.token || "");
  const ip = getClientIp(req);
  if (!/^[A-Za-z0-9_-]{43}$/.test(token) || !ip) return NextResponse.json({ detail: "Invalid or expired invite" }, { status: 400 });
  const tokenHash = createHash("sha256").update(token).digest("hex");
  const db = await getDb();
  const invites = db.collection<{ _id: string; email?: string; expiresAt?: number; purgeAt?: Date; approvedIp?: string }>("admin_ip_invites");
  const invite = await invites.findOne({ _id: tokenHash, expiresAt: { $gt: Math.floor(Date.now() / 1000) } });
  if (!invite || invite.approvedIp) return NextResponse.json({ detail: "Invalid or expired invite" }, { status: 400 });
  if (!await db.collection("users").findOne({ email: invite.email, role: "admin" })) return NextResponse.json({ detail: "Admin account no longer exists" }, { status: 404 });
  const result = await invites.updateOne({ _id: tokenHash, expiresAt: { $gt: Math.floor(Date.now() / 1000) }, approvedIp: { $exists: false } }, {
    $set: { approvedIp: ip, claimedAt: new Date(), purgeAt: new Date("9999-12-31T23:59:59.999Z") },
    $unset: { expiresAt: "" },
  });
  if (result.modifiedCount !== 1) return NextResponse.json({ detail: "Invite was already used" }, { status: 409 });
  return new NextResponse(null, { status: 204, headers: { "Cache-Control": "no-store" } });
}
