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
  } catch {
    return NextResponse.json(
      {
        status: "error",
        service: "ego-topup-nextjs-api",
        detail: "DB connection failed",
      },
      { status: 500 }
    );
  }
}
