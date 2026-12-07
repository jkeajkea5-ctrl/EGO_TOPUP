import { NextRequest, NextResponse } from "next/server";
import { attachSessionCookie, createAccessToken, verifyPassword } from "@/lib/auth";
import { getClientIp } from "@/lib/admin-access";
import { getDb, serializeDoc } from "@/lib/db";
import { enforceRateLimit } from "@/lib/rate-limit";
import { parseJsonBody } from "@/lib/request-validation";
import { recordFailedLoginAndAlert } from "@/lib/telegram-notifications";
import { z } from "zod";

const loginSchema = z.object({
  email: z.string().trim().email().max(254),
  password: z.string().min(1).max(72).refine((value) => Buffer.byteLength(value, "utf8") <= 72),
}).strict();

export async function POST(req: NextRequest) {
  const limited = await enforceRateLimit(req, "auth-login", { requests: 10, window: "1 m" });
  if (limited) return limited;
  const parsed = await parseJsonBody(req, loginSchema);
  if ("response" in parsed) return parsed.response;
  const email = parsed.data.email.toLowerCase();
  const db = await getDb();
  const user = await db.collection("users").findOne({ email });
  if (!user || user.role === "admin" || !(await verifyPassword(parsed.data.password, String(user.passwordHash || "")))) {
    await recordFailedLoginAndAlert({ scope: "user", email, ip: getClientIp(req) });
    return NextResponse.json({ detail: "Invalid email or password" }, { status: 401 });
  }

  const token = await createAccessToken({ sub: email, role: String(user.role || "customer") });
  const clean = serializeDoc(user as Record<string, unknown>);
  delete clean.passwordHash;
  return attachSessionCookie(
    NextResponse.json({ accessToken: token, user: clean }, { headers: { "Cache-Control": "no-store" } }),
    token,
  );
}
