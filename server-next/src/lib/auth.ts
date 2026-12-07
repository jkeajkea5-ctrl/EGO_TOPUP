import bcrypt from "bcryptjs";
import { SignJWT, jwtVerify } from "jose";
import { NextRequest, NextResponse } from "next/server";
import { getDb, serializeDoc } from "./db";
import { getClientIp, isAdminIpAllowed } from "./admin-access";

export const SESSION_COOKIE_NAME = "ego_session";

const getSecret = () => {
  const secret = process.env.JWT_SECRET?.trim() || "";
  if (secret.length < 32) throw new Error("JWT_SECRET must be configured with at least 32 characters");
  return new TextEncoder().encode(secret);
};

export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, 10);
}

export async function verifyPassword(plain: string, hashed: string): Promise<boolean> {
  return bcrypt.compare(plain, hashed);
}

export async function createAccessToken(payload: { sub: string; role: string }): Promise<string> {
  const expireMinutes = Number(process.env.ACCESS_TOKEN_EXPIRE_MINUTES || 10080);
  return new SignJWT(payload)
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(`${expireMinutes}m`)
    .sign(getSecret());
}

export async function verifyAccessToken(token: string): Promise<{ sub: string; role: string } | null> {
  try {
    const { payload } = await jwtVerify(token, getSecret());
    if (!payload.sub) return null;
    return { sub: String(payload.sub), role: String(payload.role || "customer") };
  } catch {
    return null;
  }
}

export function attachSessionCookie(res: NextResponse, token: string): NextResponse {
  const expireMinutes = Number(process.env.ACCESS_TOKEN_EXPIRE_MINUTES || 10080);
  res.cookies.set(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: expireMinutes * 60,
  });
  return res;
}

export function clearSessionCookie(res: NextResponse): NextResponse {
  res.cookies.set(SESSION_COOKIE_NAME, "", {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: 0,
  });
  return res;
}

export async function getUserFromRequest(req: NextRequest): Promise<Record<string, unknown> | null> {
  const authHeader = req.headers.get("authorization") || "";
  const bearer = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
  const token = bearer || req.cookies.get(SESSION_COOKIE_NAME)?.value?.trim() || "";
  if (!token) return null;
  const decoded = await verifyAccessToken(token);
  if (!decoded) return null;
  const db = await getDb();
  const user = await db.collection("users").findOne({ email: decoded.sub });
  if (!user) return null;
  if (user.role === "admin" && !await isAdminIpAllowed(getClientIp(req), decoded.sub)) return null;
  const clean = serializeDoc(user as Record<string, unknown>);
  delete clean.passwordHash;
  return clean;
}
