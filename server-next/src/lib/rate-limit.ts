import { Ratelimit } from "@upstash/ratelimit";
import { Redis } from "@upstash/redis";
import { NextRequest, NextResponse } from "next/server";
import { getClientIp } from "./admin-access";

type LimitRule = { requests: number; window: "1 m" };
const globalRateLimits = globalThis as typeof globalThis & {
  __egoRateLimiters?: Map<string, Ratelimit>;
  __egoLocalRateHits?: Map<string, number[]>;
};

function getLimiter(name: string, rule: LimitRule) {
  const url = process.env.UPSTASH_REDIS_REST_URL?.trim();
  const token = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();
  if (!url || !token) return null;
  globalRateLimits.__egoRateLimiters ??= new Map();
  const existing = globalRateLimits.__egoRateLimiters.get(name);
  if (existing) return existing;
  const limiter = new Ratelimit({
    redis: new Redis({ url, token }),
    limiter: Ratelimit.slidingWindow(rule.requests, rule.window),
    prefix: `ego:${name}`,
    analytics: false,
  });
  globalRateLimits.__egoRateLimiters.set(name, limiter);
  return limiter;
}

function localLimit(name: string, key: string, limit: number) {
  globalRateLimits.__egoLocalRateHits ??= new Map();
  const map = globalRateLimits.__egoLocalRateHits;
  const id = `${name}:${key}`;
  const now = Date.now();
  const hits = (map.get(id) || []).filter((time) => time > now - 60_000);
  hits.push(now);
  map.set(id, hits);
  if (map.size > 5000) {
    for (const [entry, times] of map) {
      if (!times.some((time) => time > now - 60_000)) map.delete(entry);
    }
  }
  return { success: hits.length <= limit, remaining: Math.max(0, limit - hits.length), reset: now + 60_000 };
}

export async function enforceRateLimit(req: NextRequest, name: string, rule: LimitRule) {
  const ip = getClientIp(req) || (process.env.NODE_ENV !== "production" ? "127.0.0.1" : null);
  if (!ip) {
    return NextResponse.json({ detail: "Unable to identify the request source" }, { status: 503 });
  }

  let result: { success: boolean; remaining: number; reset: number };
  const limiter = getLimiter(name, rule);
  if (limiter) {
    try {
      result = await limiter.limit(ip);
    } catch {
      return NextResponse.json({ detail: "Request protection is temporarily unavailable" }, { status: 503 });
    }
  } else if (process.env.NODE_ENV !== "production") {
    result = localLimit(name, ip, rule.requests);
  } else {
    return NextResponse.json({ detail: "Request protection is not configured" }, { status: 503 });
  }

  if (!result.success) {
    const retryAfter = Math.max(1, Math.ceil((result.reset - Date.now()) / 1000));
    return NextResponse.json({ detail: "Too many requests. Try again shortly." }, {
      status: 429,
      headers: { "Retry-After": String(retryAfter), "X-RateLimit-Remaining": "0" },
    });
  }
  return null;
}
