import { NextRequest, NextResponse } from "next/server";
import { getUserFromRequest } from "@/lib/auth";
import { syncStorefrontCatalog } from "@/lib/catalog-sync";

export async function POST(req: NextRequest) {
  const user = await getUserFromRequest(req);
  if (!user || user.role !== "admin") {
    return NextResponse.json({ detail: "Admin privileges required" }, { status: user ? 403 : 401 });
  }
  try {
    const result = await syncStorefrontCatalog("webbuilder");
    return result ? NextResponse.json(result) : NextResponse.json({ detail: "WebBuilder sync is already running" }, { status: 409 });
  } catch {
    return NextResponse.json({ detail: "WebBuilder catalog sync could not complete" }, { status: 503 });
  }
}
