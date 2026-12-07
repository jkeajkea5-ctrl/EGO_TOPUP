import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";

export async function GET() {
  try {
    const db = await getDb();
    await db.command({ ping: 1 });
    return NextResponse.json({
      status: "ok",
      service: "ego-topup-nextjs-api",
      databaseMode: "mongodb_atlas",
    });
  } catch (err) {
    return NextResponse.json(
      {
        status: "error",
        service: "ego-topup-nextjs-api",
        detail: err instanceof Error ? err.message : "DB connection failed",
      },
      { status: 500 }
    );
  }
}
