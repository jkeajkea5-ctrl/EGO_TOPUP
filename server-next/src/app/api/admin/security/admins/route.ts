import { NextRequest, NextResponse } from "next/server";
import { getUserFromRequest, hashPassword } from "@/lib/auth";
import { getMainAdminEmail } from "@/lib/admin-access";
import { getDb } from "@/lib/db";
import { parseJsonBody } from "@/lib/request-validation";
import { z } from "zod";

const adminCreateSchema = z.object({
  name: z.string().trim().min(1).max(120),
  email: z.string().trim().email().max(254),
  password: z.string().min(14).max(72).refine((value) => Buffer.byteLength(value, "utf8") <= 72),
}).strict();

export async function POST(req: NextRequest) {
  const user = await getUserFromRequest(req);
  const ownerEmail = getMainAdminEmail();
  if (!user || user.role !== "admin") return NextResponse.json({ detail: "Admin privileges required" }, { status: 401 });
  if (!ownerEmail || user.email !== ownerEmail) return NextResponse.json({ detail: "Main admin privileges required" }, { status: 403 });
  const parsed = await parseJsonBody(req, adminCreateSchema);
  if ("response" in parsed) return parsed.response;
  const { name, password } = parsed.data;
  const email = parsed.data.email.toLowerCase();
  const db = await getDb();
  if (await db.collection("users").findOne({ email })) return NextResponse.json({ detail: "An account with this email already exists" }, { status: 409 });
  await db.collection("users").insertOne({ email, name, role: "admin", passwordHash: await hashPassword(password), createdAt: new Date().toISOString() });
  return NextResponse.json({ email }, { status: 201 });
}
