import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { enforceRateLimit } from "@/lib/rate-limit";
import { parseJsonBody } from "@/lib/request-validation";
import { z } from "zod";

const contactSchema = z.object({
  name: z.string().trim().min(1).max(100),
  contact: z.string().trim().min(3).max(120),
  topic: z.string().trim().min(1).max(80).optional(),
  orderId: z.string().trim().max(80).optional(),
  message: z.string().trim().min(1).max(4000),
}).strict();

export async function POST(req: NextRequest) {
  const limited = await enforceRateLimit(req, "contact", { requests: 5, window: "1 m" });
  if (limited) return limited;
  const parsed = await parseJsonBody(req, contactSchema);
  if ("response" in parsed) return parsed.response;
  const body = parsed.data;
  const ticketId = `TKT-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
  const db = await getDb();
  await db.collection("tickets").insertOne({
    ticketId,
    name: body.name,
    contact: body.contact,
    topic: body.topic || "Order Support",
    orderId: body.orderId || "",
    message: body.message,
    status: "open",
    createdAt: new Date().toISOString(),
  });
  return NextResponse.json({
    ticketId,
    status: "open",
    message: "Support ticket received. We will reply shortly.",
  });
}
