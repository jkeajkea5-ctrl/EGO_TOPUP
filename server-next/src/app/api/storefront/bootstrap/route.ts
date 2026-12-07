import { NextResponse } from "next/server";
import { getCached, setCached } from "@/lib/cache";
import { getDb, serializeDoc } from "@/lib/db";

export async function GET() {
  const cached = getCached<Record<string, unknown>>("storefront:bootstrap");
  if (cached) {
    return NextResponse.json(cached);
  }

  const db = await getDb();
  const games = (await db.collection("games").find({ active: true }).sort({ sortOrder: 1 }).limit(100).toArray()).map(
    (g) => serializeDoc(g as Record<string, unknown>)
  );
  const storefrontRaw = (await db.collection("storefront").findOne({ key: "main" })) || {};
  const storefront = serializeDoc(storefrontRaw as Record<string, unknown>);

  const payload = {
    games,
    storefront: {
      brandName: storefront.brandName || "EGO TOPUP",
      tagline: storefront.tagline || "Cinematic Game Top-Up Cambodia",
      currency: storefront.currency || "USD",
      maintenanceMode: Boolean(storefront.maintenanceMode),
      announcement: storefront.announcement || "",
      telegramUrl: storefront.telegramUrl || "https://t.me/egotopup_support",
      slides: storefront.slides || [],
      paymentMethods: storefront.paymentMethods || [],
    },
  };
  setCached("storefront:bootstrap", payload, 60_000);
  return NextResponse.json(payload);
}
