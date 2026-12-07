import { NextRequest, NextResponse } from "next/server";
import { getClientIp, isAdminIpAllowed } from "@/lib/admin-access";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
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
