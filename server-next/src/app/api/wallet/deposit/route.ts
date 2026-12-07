import { NextRequest, NextResponse } from "next/server";
import { getUserFromRequest } from "@/lib/auth";
import { enforceRateLimit } from "@/lib/rate-limit";

export async function POST(req: NextRequest) {
  const limited = await enforceRateLimit(req, "wallet-deposit", { requests: 5, window: "1 m" });
  if (limited) return limited;
  const user = await getUserFromRequest(req);
  if (!user) {
    return NextResponse.json({ detail: "Authentication required" }, { status: 401 });
  }
  return NextResponse.json(
    { detail: "Wallet deposits are unavailable until a gateway-verified payment flow is configured." },
    { status: 503 },
  );
}
