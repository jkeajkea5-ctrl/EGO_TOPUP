import { isIP } from "node:net";
import type { NextRequest } from "next/server";
import { getDb } from "./db";

type IpValue = { bits: number; value: bigint };

function parseIp(raw: string): IpValue | null {
  let ip = raw.trim().toLowerCase();
  if (ip.startsWith("[") && ip.endsWith("]")) ip = ip.slice(1, -1);
  const version = isIP(ip);
  if (version === 4) {
    const value = ip.split(".").reduce((n, part) => (n << 8n) | BigInt(Number(part)), 0n);
    return { bits: 32, value };
  }
  if (version !== 6) return null;
  if (ip.includes(".")) {
    const lastColon = ip.lastIndexOf(":");
    const v4 = ip.slice(lastColon + 1).split(".");
    if (v4.length !== 4 || v4.some((part) => !/^\d{1,3}$/.test(part) || Number(part) > 255)) return null;
    const first = ((Number(v4[0]) << 8) | Number(v4[1])).toString(16);
    const second = ((Number(v4[2]) << 8) | Number(v4[3])).toString(16);
    ip = `${ip.slice(0, lastColon + 1)}${first}:${second}`;
  }
  const halves = ip.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves[1] ? halves[1].split(":") : [];
  const groups = halves.length === 1 ? left : [...left, ...Array(8 - left.length - right.length).fill("0"), ...right];
  if (groups.length !== 8) return null;
  const value = groups.reduce((n, group) => (n << 16n) | BigInt(parseInt(group || "0", 16)), 0n);
  return { bits: 128, value };
}

function ipMatchesRule(ipText: string, ruleText: string): boolean {
  const [ruleIp, prefixText] = ruleText.trim().split("/");
  const ip = parseIp(ipText);
  const rule = parseIp(ruleIp);
  if (!ip || !rule || ip.bits !== rule.bits) return false;
  const prefix = prefixText === undefined ? rule.bits : Number(prefixText);
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > rule.bits) return false;
  const shift = BigInt(rule.bits - prefix);
  return (ip.value >> shift) === (rule.value >> shift);
}

export function getClientIp(req: NextRequest): string | null {
  // Production proxy must strip incoming forwarding headers and set a single client IP.
  const forwarded = req.headers.get(process.env.VERCEL === "1" ? "x-vercel-forwarded-for" : "x-forwarded-for");
  if (forwarded !== null) {
    if (forwarded.includes(",")) return null;
    const candidate = forwarded.trim().replace(/^::ffff:(?=\d+\.)/i, "");
    return parseIp(candidate) ? candidate : null;
  }
  return null;
}

export function isEnvironmentAllowed(ip: string): boolean {
  const rules = (process.env.ADMIN_ALLOWED_IPS || "").split(",").map((v) => v.trim()).filter(Boolean);
  if (process.env.NODE_ENV !== "production" && ["127.0.0.1", "::1"].includes(ip)) return true;
  return rules.some((rule) => ipMatchesRule(ip, rule));
}

export function adminInviteCollectionName() {
  return process.env.NODE_ENV === "development" ? "admin_ip_invites_local" : "admin_ip_invites";
}

export async function isAdminIpAllowed(ip: string | null, email?: string): Promise<boolean> {
  if (!ip) return false;
  if (isEnvironmentAllowed(ip)) return true;
  const db = await getDb();
  return Boolean(await db.collection(adminInviteCollectionName()).findOne({
    approvedIp: ip, ...(email ? { email } : {}),
  }));
}

export function getMainAdminEmail(): string {
  return (process.env.ADMIN_OWNER_EMAIL || process.env.ADMIN_EMAIL || "").trim().toLowerCase();
}
