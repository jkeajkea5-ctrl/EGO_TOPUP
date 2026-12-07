import { NextRequest, NextResponse } from "next/server";
import { getUserFromRequest } from "@/lib/auth";
import { enforceRateLimit } from "@/lib/rate-limit";

export async function GET(req: NextRequest) {
  const limited = await enforceRateLimit(req, "auth-me", { requests: 60, window: "1 m" });
  if (limited) return limited;
  const user = await getUserFromRequest(req);
  if (!user) {
    return NextResponse.json({ detail: "Authentication required" }, { status: 401 });
  }
  return NextResponse.json({ user }, { headers: { "Cache-Control": "private, no-store" } });
}
