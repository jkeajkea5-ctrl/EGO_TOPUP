import { NextRequest, NextResponse } from "next/server";
import { getUserFromRequest } from "@/lib/auth";

export async function POST(req: NextRequest) {
  const admin = await getUserFromRequest(req);
  if (!admin || admin.role !== "admin") {
    return NextResponse.json({ detail: "Admin privileges required" }, { status: admin ? 403 : 401 });
  }
  return NextResponse.json(
    { detail: "Manual payment confirmation is disabled. Payment must be confirmed by the gateway webhook or server-side status check." },
    { status: 409 },
  );
}
