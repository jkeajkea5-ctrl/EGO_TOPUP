import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";

export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => ({}))) as {
    name?: string;
    contact?: string;
    topic?: string;
    orderId?: string;
    message?: string;
  };
  const ticketId = `TKT-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
  const db = await getDb();
  await db.collection("tickets").insertOne({
    ticketId,
    name: (body.name || "").trim(),
    contact: (body.contact || "").trim(),
    topic: (body.topic || "Order Support").trim(),
    orderId: (body.orderId || "").trim(),
    message: (body.message || "").trim(),
    status: "open",
    createdAt: new Date().toISOString(),
  });
  return NextResponse.json({
    ticketId,
    status: "open",
    message: "Support ticket received. We will reply shortly.",
  });
}
