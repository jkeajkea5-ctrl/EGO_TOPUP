import { NextRequest, NextResponse } from "next/server";
import { getUserFromRequest } from "@/lib/auth";
import { adminInviteCollectionName, getMainAdminEmail } from "@/lib/admin-access";
import { getDb } from "@/lib/db";

export async function GET(req: NextRequest) {
  const user = await getUserFromRequest(req);
  const ownerEmail = getMainAdminEmail();
  if (!user || user.role !== "admin") return NextResponse.json({ detail: "Admin privileges required" }, { status: 401 });
  if (!ownerEmail || user.email !== ownerEmail) return NextResponse.json({ detail: "Main admin privileges required" }, { status: 403 });

  const db = await getDb();
  const [admins, grants] = await Promise.all([
    db.collection("users").find({ role: "admin" }, { projection: { email: 1, name: 1 } }).toArray(),
    db.collection(adminInviteCollectionName()).find({ approvedIp: { $exists: true } }, { projection: { email: 1, approvedIp: 1 } }).toArray(),
  ]);
  return NextResponse.json({ admins: admins.map((admin) => ({
    email: String(admin.email || ""),
    name: String(admin.name || ""),
    owner: String(admin.email || "").toLowerCase() === ownerEmail,
    allowedIps: grants.filter((grant) => String(grant.email || "").toLowerCase() === String(admin.email || "").toLowerCase()).map((grant) => String(grant.approvedIp)),
  })) }, { headers: { "Cache-Control": "no-store" } });
}
