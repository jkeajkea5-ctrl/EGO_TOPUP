import crypto from "node:crypto";
import { getCached, setCached } from "./cache";
import { getDb } from "./db";
import { appendTransactionLog, auditHash } from "./transaction-log";

const MAX_BODY_BYTES = 32 * 1024;
const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9._:-]{8,100}$/;
const INTERMEDIATE_STATUSES = new Set(["queued", "submitting", "pending"]);

export class WebBuilderError extends Error {
  statusCode?: number;
  retryable: boolean;
  detail: string;

  constructor(message: string, statusCode?: number, retryable = false, detail?: string) {
    super(message);
    this.statusCode = statusCode;
    this.retryable = retryable;
    this.detail = detail || message;
  }
}

function redactSecret(text: string, secret: string): string {
  if (!secret) return text;
  return text.split(secret).join("[REDACTED]");
}

export function makeIdempotencyKey(localOrderId: string): string {
  const cleaned = localOrderId.trim().replace(/[^A-Za-z0-9._:-]/g, "-");
  let key = `ego:${cleaned}`;
  if (key.length < 8) key = key.padEnd(8, "0");
  return key.slice(0, 100);
}

export function canonicalRequestHash(payload: Record<string, unknown>): string {
  const sorted = Object.keys(payload)
    .sort()
    .reduce<Record<string, unknown>>((acc, k) => {
      acc[k] = payload[k];
      return acc;
    }, {});
  return crypto.createHash("sha256").update(JSON.stringify(sorted)).digest("hex");
}

export function mapSupplierStatusToLocal(supplierStatus: string): string {
  const s = (supplierStatus || "").toLowerCase().trim();
  if (s === "succeeded") return "completed";
  if (INTERMEDIATE_STATUSES.has(s)) return "processing";
  if (s === "failed") return "failed";
  if (s === "manual_review") return "manual_review";
  return "processing";
}

export function verifyWebhookSignature(
  signingSecret: string,
  timestampHeader: string,
  signatureHeader: string,
  rawBody: Buffer,
  maxAgeSeconds = 300
): { ok: boolean; reason: string } {
  if (!signingSecret) return { ok: false, reason: "Webhook signing secret not configured" };
  if (!timestampHeader || !signatureHeader) return { ok: false, reason: "Missing signature or timestamp header" };

  const ts = Number.parseInt(timestampHeader.trim(), 10);
  if (!Number.isFinite(ts)) return { ok: false, reason: "Invalid timestamp header" };

  const now = Math.floor(Date.now() / 1000);
  if (Math.abs(now - ts) > maxAgeSeconds) return { ok: false, reason: "Stale webhook timestamp" };

  let sig = signatureHeader.trim();
  if (sig.startsWith("sha256=")) sig = sig.slice(7);

  const signedPayload = Buffer.concat([Buffer.from(`${ts}.`, "utf8"), rawBody]);
  const expectedHex = crypto.createHmac("sha256", signingSecret).update(signedPayload).digest("hex");

  const expectedBuf = Buffer.from(expectedHex.toLowerCase(), "utf8");
  const actualBuf = Buffer.from(sig.toLowerCase(), "utf8");
  if (expectedBuf.length !== actualBuf.length || !crypto.timingSafeEqual(expectedBuf, actualBuf)) {
    return { ok: false, reason: "Invalid webhook signature" };
  }
  return { ok: true, reason: "ok" };
}

async function wbRequest(
  method: string,
  path: string,
  bodyObj?: Record<string, unknown>,
  extraHeaders?: Record<string, string>,
  maxAttempts = 3
): Promise<{ status: number; data: unknown }> {
  const baseUrl = (process.env.WEBBUILDER_BASE_URL || "https://webbuilderservice.dev/v1").replace(/\/+$/, "");
  const apiKey = (process.env.WEBBUILDER_API_KEY || "").trim();
  if (!apiKey) throw new WebBuilderError("WebBuilder API key is not configured", undefined, false);

  const timeoutMs = Number(process.env.WEBBUILDER_REQUEST_TIMEOUT_MS || 20000);
  const rawBody = bodyObj ? JSON.stringify(bodyObj) : undefined;
  if (rawBody && Buffer.byteLength(rawBody, "utf8") > MAX_BODY_BYTES) {
    throw new WebBuilderError("Request body exceeds 32 KiB limit", 400, false);
  }

  let lastErr: WebBuilderError | null = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const startedAt = Date.now();
    const requestHash = auditHash(`${method}\n${path}\n${rawBody || ""}`);
    try {
      const resp = await fetch(`${baseUrl}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${apiKey}`,
          Accept: "application/json",
          "Content-Type": "application/json",
          ...(extraHeaders || {}),
        },
        body: rawBody,
        signal: controller.signal,
      });
      clearTimeout(timer);

      const text = await resp.text();
      await appendTransactionLog({ kind: "supplier_api", provider: "webbuilder", action: `${method} ${path}`,
        outcome: resp.ok ? "response" : "http_error", httpStatus: resp.status, requestHash,
        responseHash: auditHash(text), metadata: { attempt, durationMs: Date.now() - startedAt } });
      let parsed: unknown = {};
      try {
        parsed = text ? JSON.parse(text) : {};
      } catch {
        parsed = { detail: text.slice(0, 300) };
      }

      if (resp.status === 200 || resp.status === 201 || resp.status === 202) {
        return { status: resp.status, data: parsed };
      }

      const rawDetail =
        typeof parsed === "object" && parsed !== null
          ? String((parsed as Record<string, unknown>).detail || (parsed as Record<string, unknown>).message || JSON.stringify(parsed))
          : String(parsed);
      const detail = redactSecret(rawDetail, apiKey);

      const retryable = resp.status === 429 || resp.status >= 500;
      const err = new WebBuilderError(`WebBuilder HTTP ${resp.status}: ${detail}`, resp.status, retryable, detail);
      if (!retryable || attempt >= maxAttempts) throw err;

      const retryAfter = Number.parseInt(resp.headers.get("retry-after") || "", 10);
      const delayMs = Number.isFinite(retryAfter) ? retryAfter * 1000 : 500 * 2 ** (attempt - 1) + Math.random() * 250;
      await new Promise((r) => setTimeout(r, delayMs));
      lastErr = err;
    } catch (e) {
      clearTimeout(timer);
      if (e instanceof WebBuilderError) throw e;
      await appendTransactionLog({ kind: "supplier_api", provider: "webbuilder", action: `${method} ${path}`,
        outcome: "network_error", requestHash, metadata: { attempt, durationMs: Date.now() - startedAt } }).catch(() => undefined);
      const msg = redactSecret(e instanceof Error ? e.message : String(e), apiKey);
      const err = new WebBuilderError(`Network/timeout error: ${msg}`, undefined, true, msg);
      if (attempt >= maxAttempts) throw err;
      await new Promise((r) => setTimeout(r, 500 * 2 ** (attempt - 1) + Math.random() * 250));
      lastErr = err;
    }
  }
  throw lastErr || new WebBuilderError("WebBuilder request failed", undefined, false);
}

export async function getSupplierBalance(force = false): Promise<Record<string, unknown>> {
  const cached = !force ? getCached<Record<string, unknown>>("wb:balance") : null;
  if (cached) return cached;

  if (!(process.env.WEBBUILDER_API_KEY || "").trim()) {
    return { connected: false, reason: "not_configured" };
  }
  try {
    const { data } = await wbRequest("GET", "/balance");
    const d = data as Record<string, number | string>;
    const availableCents = d?.available_cents;
    const reservedCents = d?.reserved_cents;
    if (typeof availableCents !== "number" || !Number.isSafeInteger(availableCents) || availableCents < 0 ||
        typeof reservedCents !== "number" || !Number.isSafeInteger(reservedCents) || reservedCents < 0) {
      return { connected: false, reason: "invalid_response" };
    }
    const result = {
      connected: true,
      provider: "WebBuilderService",
      available_cents: availableCents,
      reserved_cents: reservedCents,
      availableUsd: Number((availableCents / 100).toFixed(2)),
      reservedUsd: Number((reservedCents / 100).toFixed(2)),
      currency: String(d.currency || "USD"),
    };
    setCached("wb:balance", result, 15_000);
    return result;
  } catch (err) {
    const we = err as WebBuilderError;
    const reason = we.statusCode === 401 ? "invalid_credentials" : we.statusCode === 403 ? "forbidden" :
      we.statusCode === 429 ? "rate_limited" : "unavailable";
    return { connected: false, reason };
  }
}

export async function fetchWebBuilderProducts() {
  const { data } = await wbRequest("GET", "/products");
  const envelope = data as Record<string, unknown>;
  const products = Array.isArray(data)
    ? data as Record<string, unknown>[]
    : Array.isArray(envelope.data)
      ? envelope.data as Record<string, unknown>[]
      : Array.isArray(envelope.products)
        ? envelope.products as Record<string, unknown>[]
        : [];
  if (!products.length || products.some((p) => !p ||
      !(typeof p.id === "string" && p.id.trim() || typeof p.id === "number" && Number.isSafeInteger(p.id)) ||
      typeof p.name !== "string" || !p.name.trim() || typeof p.currency !== "string" ||
      typeof p.price_cents !== "number" || !Number.isSafeInteger(p.price_cents) || p.price_cents < 0 ||
      typeof (p.orderable ?? p.is_orderable) !== "boolean") ||
      new Set(products.map((p) => p.id)).size !== products.length) {
    throw new WebBuilderError("Invalid or empty WebBuilder catalog");
  }
  return products;
}

export async function syncSupplierProducts(force = false, snapshot?: Record<string, unknown>[]): Promise<Record<string, unknown>> {
  const db = await getDb();
  const meta = await db.collection("supplier_meta").findOne({ key: "products_sync" });
  const nowTs = Math.floor(Date.now() / 1000);
  if (!force && meta && nowTs - Number(meta.syncedAtTs || 0) < 3600) {
    return { synced: false, cached: true, count: meta.count, syncedAtTs: meta.syncedAtTs };
  }
  const products = snapshot ?? await fetchWebBuilderProducts();
  const nowIso = new Date().toISOString();

  for (const p of products) {
    await db.collection("supplier_products").updateOne(
      { id: p.id },
      { $set: { ...p, orderable: p.orderable ?? p.is_orderable, syncedAt: nowIso, syncedAtTs: nowTs } },
      { upsert: true }
    );
  }
  await db.collection("supplier_products").updateMany(
    { id: { $nin: products.map((p) => p.id) }, syncedAt: { $lt: nowIso } },
    { $set: { orderable: false } },
  );
  await db.collection("supplier_meta").updateOne(
    { key: "products_sync" },
    { $set: { key: "products_sync", syncedAt: nowIso, syncedAtTs: nowTs, count: products.length } },
    { upsert: true }
  );
  return { synced: true, cached: false, count: products.length, syncedAtTs: nowTs };
}

export async function getSupplierOrderStatus(id: string): Promise<string> {
  const { data } = await wbRequest("GET", "/orders/" + encodeURIComponent(id));
  const status = (data as Record<string, unknown>).status;
  if (typeof status !== "string") throw new WebBuilderError("Invalid order status");
  return status;
}

export async function dispatchOrderToSupplier(
  order: Record<string, unknown>,
  productId?: string | null
): Promise<Record<string, unknown>> {
  if (!(process.env.WEBBUILDER_API_KEY || "").trim()) {
    return { dispatched: false, reason: "not_configured" };
  }
  if (!productId) {
    return { dispatched: false, reason: "no_supplier_product_mapping" };
  }

  const orderId = String(order.orderId);
  const idemKey = String(order.idempotencyKey || makeIdempotencyKey(orderId));
  if (!IDEMPOTENCY_KEY_RE.test(idemKey)) {
    return { dispatched: false, error: "Invalid Idempotency-Key" };
  }

  const payload: Record<string, unknown> = {
    product_id: productId,
    player_id: String(order.userId),
    reference: orderId,
  };
  if (order.zoneId) payload.zone_id = String(order.zoneId);
  const reqHash = canonicalRequestHash(payload);

  try {
    const { status, data } = await wbRequest("POST", "/orders", payload, {
      "Idempotency-Key": idemKey,
    });
    const d = data as Record<string, unknown>;
    return {
      dispatched: true,
      idempotencyKey: idemKey,
      requestHash: reqHash,
      webbuilderOrderId: String(d.id || d.order_id || ""),
      supplierStatus: String(d.status || "queued"),
      priceSnapshotCents: d.price_cents ?? null,
      created: status === 201,
    };
  } catch (err) {
    const we = err as WebBuilderError;
    return {
      dispatched: false,
      idempotencyKey: idemKey,
      requestHash: reqHash,
      statusCode: we.statusCode,
      error: we.detail,
    };
  }
}
