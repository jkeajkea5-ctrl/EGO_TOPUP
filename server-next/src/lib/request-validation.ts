import { NextRequest, NextResponse } from "next/server";
import { z, type ZodType } from "zod";

export const safeJsonValue: z.ZodType<unknown> = z.lazy(() => z.union([
  z.string().max(32_768), z.number().finite(), z.boolean(), z.null(),
  z.array(safeJsonValue).max(500),
  z.record(z.string().min(1).max(128).refine((key) => !key.startsWith("$") && !key.includes(".")), safeJsonValue)
    .refine((value) => Object.keys(value).length <= 200),
]));

export async function parseJsonBody<T>(req: NextRequest, schema: ZodType<T>) {
  const contentLength = Number(req.headers.get("content-length") || 0);
  if (Number.isFinite(contentLength) && contentLength > 32 * 1024) {
    return { response: NextResponse.json({ detail: "Request body too large" }, { status: 413 }) } as const;
  }
  let body: unknown;
  try {
    const raw = Buffer.from(await req.arrayBuffer());
    if (raw.byteLength > 32 * 1024) {
      return { response: NextResponse.json({ detail: "Request body too large" }, { status: 413 }) } as const;
    }
    body = JSON.parse(raw.toString("utf8"));
  } catch {
    return { response: NextResponse.json({ detail: "Invalid JSON body" }, { status: 400 }) } as const;
  }
  const safe = safeJsonValue.safeParse(body);
  if (!safe.success) {
    return { response: NextResponse.json({ detail: "Invalid request body" }, { status: 422 }) } as const;
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return { response: NextResponse.json({ detail: "Invalid request body", issues: parsed.error.issues.map(({ path, message }) => ({ path, message })) }, { status: 422 }) } as const;
  }
  return { data: parsed.data } as const;
}

export const requiredId = z.string().trim().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/);
export const gameSlugSchema = z.string().trim().min(1).max(80).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
