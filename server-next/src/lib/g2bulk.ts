import crypto from "node:crypto";
import { getCached, setCached } from "./cache";

const ORIGIN = "https://api.g2bulk.com/v1";
const GAME_CODES: Record<string, string> = {
  "mobile-legends": "mlbb",
  "pubg-mobile": "pubgm",
  "honor-of-kings": "hok",
  "magic-chess-go-go": "magic_chess_gogo",
  "8-ball-pool": "8_ball_pool",
  telegram: "Telegram",
};

export type G2BulkCatalogueItem = { id: number; name: string; amount: number };
export type G2BulkGameOrder = {
  order_id: number;
  status: "PENDING" | "PROCESSING" | "COMPLETED" | "FAILED";
  player_name?: string;
  price?: number;
  message?: string;
};

export class G2BulkError extends Error {
  constructor(message: string, readonly statusCode?: number) {
    super(message);
  }
}

export function g2bulkGameCode(gameSlug: string): string | null {
  return GAME_CODES[gameSlug] || null;
}

function apiKey(): string {
  return (process.env.G2BULK_API_KEY || "").trim();
}

async function request<T>(path: string, init: RequestInit = {}, authenticated = false): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set("Accept", "application/json");
  if (init.body) headers.set("Content-Type", "application/json");
  if (authenticated) {
    const key = apiKey();
    if (!key) throw new G2BulkError("G2Bulk is not configured");
    headers.set("X-API-Key", key);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const response = await fetch(`${ORIGIN}${path}`, { ...init, headers, signal: controller.signal, cache: "no-store" });
    const raw = await response.text();
    let data: unknown = {};
    try { data = raw ? JSON.parse(raw) : {}; } catch { throw new G2BulkError("G2Bulk returned an invalid response", response.status); }
    const result = data as Record<string, unknown>;
    if (!response.ok || result.success === false) {
      const safeStatus = response.status === 401 ? 401 : response.status === 403 ? 403 : response.status === 429 ? 429 : response.status;
      throw new G2BulkError(
        safeStatus === 401 ? "G2Bulk credentials are invalid" :
          safeStatus === 403 ? "G2Bulk access is denied" :
            safeStatus === 429 ? "G2Bulk is rate limited" :
              safeStatus >= 500 ? "G2Bulk is temporarily unavailable" : "G2Bulk rejected the request",
        safeStatus,
      );
    }
    return data as T;
  } catch (error) {
    if (error instanceof G2BulkError) throw error;
    throw new G2BulkError("G2Bulk is temporarily unavailable");
  } finally {
    clearTimeout(timer);
  }
}

export async function g2bulkCatalogue(code: string, force = false): Promise<G2BulkCatalogueItem[]> {
  const key = `g2bulk:catalogue:${code}`;
  const cached = force ? null : getCached<G2BulkCatalogueItem[]>(key);
  if (cached) return cached;
  const result = await request<{ success?: boolean; catalogues?: G2BulkCatalogueItem[] }>(
    `/games/${encodeURIComponent(code)}/catalogue`,
  );
  if (!Array.isArray(result.catalogues)) throw new G2BulkError("G2Bulk catalogue is unavailable");
  setCached(key, result.catalogues, 15 * 60_000);
  return result.catalogues;
}

function normalizePackageName(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\b(diamonds?|tokens?|uc|stars?|coins?)\b/g, "")
    .replace(/[^a-z0-9]/g, "");
}

export function guessG2BulkCatalogue(
  packageName: string,
  amountLabel: string,
  catalogue: G2BulkCatalogueItem[],
): G2BulkCatalogueItem | null {
  const names = [packageName, amountLabel].map(normalizePackageName).filter(Boolean);
  const matches = new Map<number, G2BulkCatalogueItem>();
  for (const product of catalogue) {
    if (names.includes(normalizePackageName(product.name))) matches.set(product.id, product);
  }
  return matches.size === 1 ? [...matches.values()][0] : null;
}

export async function checkG2BulkPlayer(input: {
  game: string;
  userId: string;
  zoneId?: string;
}): Promise<{ valid: true; name: string; region: string }> {
  const result = await request<{
    valid?: string | boolean;
    name?: string;
    region?: string;
    success?: boolean;
    message?: string;
  }>("/games/checkPlayerId", {
    method: "POST",
    body: JSON.stringify({
      game: input.game,
      user_id: input.userId,
      ...(input.zoneId ? { server_id: input.zoneId } : {}),
    }),
  });
  const valid = result.valid === "valid" || result.valid === true;
  const name = (result.name || "").trim();
  if (!valid || !name) throw new G2BulkError("G2Bulk could not verify this player", 422);
  return { valid: true, name, region: (result.region || "").trim() };
}

export function newG2BulkIdempotencyKey(): string {
  return crypto.randomUUID();
}

export async function createG2BulkGameOrder(input: {
  code: string;
  catalogueName: string;
  userId: string;
  zoneId?: string;
  remark: string;
  idempotencyKey: string;
}): Promise<G2BulkGameOrder> {
  const result = await request<{ success?: boolean; order?: G2BulkGameOrder }>(
    `/games/${encodeURIComponent(input.code)}/order`,
    {
      method: "POST",
      headers: { "X-Idempotency-Key": input.idempotencyKey },
      body: JSON.stringify({
        catalogue_name: input.catalogueName,
        player_id: input.userId,
        ...(input.zoneId ? { server_id: input.zoneId } : {}),
        remark: input.remark,
      }),
    },
    true,
  );
  if (!result.order || !Number.isInteger(result.order.order_id)) throw new G2BulkError("G2Bulk returned an invalid order");
  return result.order;
}

export async function getG2BulkGameOrder(id: number): Promise<G2BulkGameOrder> {
  const result = await request<{ success?: boolean; order?: G2BulkGameOrder }>(
    `/games/orders/${encodeURIComponent(String(id))}`,
    {},
    true,
  );
  if (!result.order || !Number.isInteger(result.order.order_id)) throw new G2BulkError("G2Bulk returned an invalid order");
  return result.order;
}

export function localG2BulkStatus(status: string): string {
  switch (status.toUpperCase()) {
    case "COMPLETED": return "completed";
    case "FAILED": return "failed";
    case "PENDING":
    case "PROCESSING": return "processing";
    default: return "processing";
  }
}
