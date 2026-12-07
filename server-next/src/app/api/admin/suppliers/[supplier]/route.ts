import { NextRequest, NextResponse } from "next/server";
import { getUserFromRequest } from "@/lib/auth";
import { getG2BulkBalance } from "@/lib/g2bulk";
import { getSupplierBalance } from "@/lib/webbuilder";

export async function GET(req: NextRequest, context: { params: Promise<{ supplier: string }> }) {
  const user = await getUserFromRequest(req);
  if (user?.role !== "admin") {
    return NextResponse.json({ detail: "Admin privileges required" }, { status: user ? 403 : 401 });
  }
  const { supplier } = await context.params;
  if (!/^[a-z0-9-]{1,32}$/.test(supplier)) return NextResponse.json({ detail: "Unknown supplier" }, { status: 404 });
  if (supplier !== "webbuilder" && supplier !== "g2bulk") {
    return NextResponse.json({ detail: "Unknown supplier" }, { status: 404 });
  }
  const status = supplier === "webbuilder" ? await getSupplierBalance() : await getG2BulkBalance();
  return NextResponse.json(status, { headers: { "Cache-Control": "no-store" } });
}
