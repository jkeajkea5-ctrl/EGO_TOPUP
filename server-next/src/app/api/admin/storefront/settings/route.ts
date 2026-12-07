import { NextRequest, NextResponse } from "next/server";
import { getUserFromRequest } from "@/lib/auth";
import { invalidateCache } from "@/lib/cache";
import { getDb } from "@/lib/db";
import { parseJsonBody } from "@/lib/request-validation";
import { z } from "zod";

const storefrontSettingsSchema = z.object({
  khqrEnabled: z.boolean().optional(),
  maintenanceMode: z.boolean().optional(),
  telegramUrl: z.string().trim().url().max(2048).refine((value) => /^https:\/\/t\.me\/[A-Za-z0-9_]{5,32}\/?$/.test(value)).optional(),
}).strict().refine((value) => Object.keys(value).length > 0);

export async function PATCH(req: NextRequest) {
  if ((await getUserFromRequest(req))?.role !== "admin") {
    return NextResponse.json({ detail: "Admin privileges required" }, { status: 403 });
  }
  const parsed = await parseJsonBody(req, storefrontSettingsSchema);
  if ("response" in parsed) return parsed.response;
  const body = parsed.data;
  const updates: { khqrEnabled?: boolean; maintenanceMode?: boolean; telegramUrl?: string } = {};
  for (const field of ["khqrEnabled", "maintenanceMode"] as const) {
    if (body?.[field] === undefined) continue;
    updates[field] = body[field];
  }
  if (body?.telegramUrl !== undefined) {
    updates.telegramUrl = body.telegramUrl.replace(/\/$/, "");
  }
  if (!Object.keys(updates).length) return NextResponse.json({ detail: "No settings to save" }, { status: 422 });
  const db = await getDb();
  await db.collection("storefront").updateOne({ key: "main" }, { $set: updates }, { upsert: true });
  invalidateCache("storefront:");
  invalidateCache("game:");
  return NextResponse.json(updates);
}
