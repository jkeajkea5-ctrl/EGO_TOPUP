import crypto from "node:crypto";
import { MongoServerError, type Document } from "mongodb";
import { getAuditDb } from "./db";

export type TransactionLogInput = {
  eventId?: string;
  kind: "supplier_api" | "payment" | "balance_change" | "admin_topup";
  action: string;
  provider?: string;
  orderId?: string;
  actorId?: string;
  outcome?: string;
  httpStatus?: number;
  requestHash?: string;
  responseHash?: string;
  metadata?: Record<string, string | number | boolean | null>;
};

export class TransactionLogUnavailableError extends Error {
  constructor() {
    super("Transaction log database is unavailable");
    this.name = "TransactionLogUnavailableError";
  }
}

export async function appendTransactionLog(input: TransactionLogInput): Promise<void> {
  const row: Document = {
    eventId: input.eventId ?? crypto.randomUUID(),
    kind: input.kind,
    action: input.action,
    createdAt: new Date(),
    ...(input.provider ? { provider: input.provider } : {}),
    ...(input.orderId ? { orderId: input.orderId } : {}),
    ...(input.actorId ? { actorId: input.actorId } : {}),
    ...(input.outcome ? { outcome: input.outcome } : {}),
    ...(Number.isInteger(input.httpStatus) ? { httpStatus: input.httpStatus } : {}),
    ...(input.requestHash ? { requestHash: input.requestHash } : {}),
    ...(input.responseHash ? { responseHash: input.responseHash } : {}),
    ...(input.metadata ? { metadata: input.metadata } : {}),
  };
  try {
    const db = await getAuditDb();
    await db.collection("TransactionLog").insertOne(row);
  } catch (error) {
    if (error instanceof MongoServerError && error.code === 11000 && input.eventId) return;
    throw new TransactionLogUnavailableError();
  }
}

export function auditHash(value: string | Buffer): string {
  const key = process.env.JWT_SECRET || process.env.MONGODB_AUDIT_HASH_KEY || "local-only-audit-hash";
  return crypto.createHmac("sha256", key).update(value).digest("hex");
}
