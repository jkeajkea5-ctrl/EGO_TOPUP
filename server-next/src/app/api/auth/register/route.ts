import { NextRequest, NextResponse } from "next/server";
import { createAccessToken, hashPassword } from "@/lib/auth";
import { getDb, serializeDoc } from "@/lib/db";
import { enforceRateLimit } from "@/lib/rate-limit";
import { parseJsonBody } from "@/lib/request-validation";
import { z } from "zod";

const registerSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  email: z.string().trim().email().max(254),
  password: z.string().min(8).max(72).refine((value) => Buffer.byteLength(value, "utf8") <= 72),
  phone: z.string().trim().max(32).optional(),
}).strict();

export async function POST(req: NextRequest) {
  const limited = await enforceRateLimit(req, "auth-register", { requests: 5, window: "1 m" });
  if (limited) return limited;
  const parsed = await parseJsonBody(req, registerSchema);
  if ("response" in parsed) return parsed.response;
  const body = parsed.data;
  const email = body.email.toLowerCase();

  const db = await getDb();
  const existing = await db.collection("users").findOne({ email });
  if (existing) {
    return NextResponse.json({ detail: "An account with this email already exists" }, { status: 409 });
  }

  const userDoc: Record<string, unknown> = {
    email,
    name: body.name || email.split("@")[0],
    phone: body.phone || "",
    passwordHash: await hashPassword(body.password),
    role: "customer",
    walletBalance: 0.0,
    createdAt: new Date().toISOString(),
  };
  await db.collection("users").insertOne(userDoc);

  const token = await createAccessToken({ sub: email, role: "customer" });
  const clean = serializeDoc(userDoc);
  delete clean.passwordHash;
  return NextResponse.json({ accessToken: token, user: clean }, { headers: { "Cache-Control": "no-store" } });
}
