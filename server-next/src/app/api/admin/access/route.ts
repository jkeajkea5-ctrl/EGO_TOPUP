import { NextRequest, NextResponse } from "next/server";
import { getClientIp, isAdminIpAllowed } from "@/lib/admin-access";
import { enforceRateLimit } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const limited = await enforceRateLimit(req, "admin-access-check", { requests: 20, window: "1 m" });
  if (limited) return limited;
  try {
    if (await isAdminIpAllowed(getClientIp(req))) {
      return new NextResponse(null, { status: 204, headers: { "Cache-Control": "no-store" } });
    }
  } catch {
    // Fail closed if the allowlist store is unavailable.
  }
  return NextResponse.json({ detail: "Admin access is restricted" }, {
    status: 403,
    headers: { "Cache-Control": "no-store" },
  });
}
