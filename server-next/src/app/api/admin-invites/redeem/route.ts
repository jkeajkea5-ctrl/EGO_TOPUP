import { createHash } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { adminInviteCollectionName, getClientIp } from "@/lib/admin-access";
import { getDb } from "@/lib/db";
import { enforceRateLimit } from "@/lib/rate-limit";
import { parseJsonBody } from "@/lib/request-validation";
import { z } from "zod";

const redeemSchema = z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{43}$/) }).strict();

export async function POST(req: NextRequest) {
  const limited = await enforceRateLimit(req, "admin-invite-redeem", { requests: 5, window: "1 m" });
  if (limited) return limited;
  const parsed = await parseJsonBody(req, redeemSchema);
  if ("response" in parsed) return parsed.response;
  const token = parsed.data.token;
  const ip = getClientIp(req);
  if (!ip) return NextResponse.json({ detail: "Invalid or expired invite" }, { status: 400 });
  const tokenHash = createHash("sha256").update(token).digest("hex");
  const db = await getDb();
  const invites = db.collection<{ _id: string; email?: string; expiresAt?: number; purgeAt?: Date; approvedIp?: string }>(adminInviteCollectionName());
  const invite = await invites.findOne({ _id: tokenHash, expiresAt: { $gt: Math.floor(Date.now() / 1000) } });
  if (!invite || invite.approvedIp) return NextResponse.json({ detail: "Invalid or expired invite" }, { status: 400 });
  if (!await db.collection("users").findOne({ email: invite.email, role: "admin" })) return NextResponse.json({ detail: "Admin account no longer exists" }, { status: 404 });
  const result = await invites.updateOne({ _id: tokenHash, expiresAt: { $gt: Math.floor(Date.now() / 1000) }, approvedIp: { $exists: false } }, {
    $set: { approvedIp: ip, claimedAt: new Date() },
    $unset: { expiresAt: "", purgeAt: "" },
  });
  if (result.modifiedCount !== 1) return NextResponse.json({ detail: "Invite was already used" }, { status: 409 });
  return new NextResponse(null, { status: 204, headers: { "Cache-Control": "no-store" } });
}
