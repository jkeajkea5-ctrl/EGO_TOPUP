import { NextRequest, NextResponse } from "next/server";
import { attachSessionCookie, createAccessToken, verifyPassword } from "@/lib/auth";
import { getClientIp, isAdminIpAllowed } from "@/lib/admin-access";
import { getDb, serializeDoc } from "@/lib/db";
import { enforceRateLimit } from "@/lib/rate-limit";
import { parseJsonBody } from "@/lib/request-validation";
import { recordFailedLoginAndAlert } from "@/lib/telegram-notifications";
import { z } from "zod";

const adminLoginSchema = z.object({
  email: z.string().trim().email().max(254),
  password: z.string().min(1).max(72).refine((value) => Buffer.byteLength(value, "utf8") <= 72),
}).strict();

export async function POST(req: NextRequest) {
  const limited = await enforceRateLimit(req, "admin-login", { requests: 5, window: "1 m" });
  if (limited) return limited;
  try {
    if (!await isAdminIpAllowed(getClientIp(req))) {
      return NextResponse.json({ detail: "Admin access is restricted" }, { status: 403, headers: { "Cache-Control": "no-store" } });
    }
  } catch {
    return NextResponse.json({ detail: "Admin access is temporarily unavailable" }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
  const parsed = await parseJsonBody(req, adminLoginSchema);
  if ("response" in parsed) return parsed.response;
  const email = parsed.data.email.toLowerCase();
  if (!await isAdminIpAllowed(getClientIp(req), email)) {
    return NextResponse.json({ detail: "Admin access is restricted" }, { status: 403 });
  }
  const db = await getDb();
  const user = await db.collection("users").findOne({ email, role: "admin" });
  if (!user || !(await verifyPassword(parsed.data.password, String(user.passwordHash || "")))) {
    await recordFailedLoginAndAlert({ scope: "admin", email, ip: getClientIp(req) });
    return NextResponse.json({ detail: "Invalid admin credentials" }, { status: 401 });
  }

  const token = await createAccessToken({ sub: email, role: "admin" });
  const clean = serializeDoc(user as Record<string, unknown>);
  delete clean.passwordHash;
  return attachSessionCookie(
    NextResponse.json({ accessToken: token, user: clean }, { headers: { "Cache-Control": "no-store" } }),
    token,
  );
}
