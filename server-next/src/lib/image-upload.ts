import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { NextRequest, NextResponse } from "next/server";
import { getUserFromRequest } from "@/lib/auth";
import { enforceRateLimit } from "@/lib/rate-limit";
import { z } from "zod";

const ALLOWED: Record<string, string> = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
};

const MIME_BY_EXT: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
};

const MAX_BYTES = 5 * 1024 * 1024;

export async function handleAdminImageUpload(
  req: NextRequest,
  options: { rateLimitKey: string; folder: string; prefix: string; publicPath: string }
) {
  const limited = await enforceRateLimit(req, options.rateLimitKey, { requests: 10, window: "1 m" });
  if (limited) return limited;

  const user = await getUserFromRequest(req);
  if (!user || user.role !== "admin") {
    return NextResponse.json({ detail: "Admin privileges required" }, { status: user ? 403 : 401 });
  }

  const contentLength = Number(req.headers.get("content-length") || 0);
  if (contentLength > MAX_BYTES + 64 * 1024) {
    return NextResponse.json({ detail: "Image must be under 5 MB" }, { status: 413 });
  }

  const formData = await req.formData().catch(() => null);
  if (!formData || [...formData.keys()].some((key) => key !== "file") || formData.getAll("file").length !== 1) {
    return NextResponse.json({ detail: "Invalid file upload" }, { status: 400 });
  }

  const parsed = z.object({ file: z.instanceof(File) }).strict().safeParse({ file: formData.get("file") });
  if (!parsed.success) {
    return NextResponse.json({ detail: "Missing file upload" }, { status: 400 });
  }

  const file = parsed.data.file;
  const ext = ALLOWED[file.type];
  if (!ext) {
    return NextResponse.json({ detail: "Only JPG, PNG, or WebP images are allowed" }, { status: 400 });
  }

  const buf = Buffer.from(await file.arrayBuffer());
  if (buf.length > MAX_BYTES) {
    return NextResponse.json({ detail: "Image must be under 5 MB" }, { status: 400 });
  }

  const matchesType = file.type === "image/jpeg"
    ? buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff
    : file.type === "image/png"
      ? buf.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
      : buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP";
  if (!matchesType) {
    return NextResponse.json({ detail: "Image content does not match its file type" }, { status: 400 });
  }

  const uploadDir = path.join(process.cwd(), "uploads", options.folder);
  await fs.mkdir(uploadDir, { recursive: true });
  const filename = `${options.prefix}-${crypto.randomBytes(5).toString("hex")}${ext}`;
  await fs.writeFile(path.join(uploadDir, filename), buf);

  return NextResponse.json({ url: `${options.publicPath}/${filename}`, filename });
}

export async function serveUploadedImage(
  folder: string,
  prefix: string,
  filename: string,
  notFoundLabel: string
) {
  const pattern = new RegExp(`^${prefix}-[a-f0-9]{10}\\.(?:jpg|png|webp)$`, "i");
  if (!pattern.test(filename)) {
    return NextResponse.json({ detail: notFoundLabel }, { status: 404 });
  }
  const safeName = path.basename(filename);
  const filePath = path.join(process.cwd(), "uploads", folder, safeName);
  try {
    const data = await fs.readFile(filePath);
    const ext = path.extname(safeName).toLowerCase();
    return new NextResponse(data, {
      status: 200,
      headers: {
        "Content-Type": MIME_BY_EXT[ext] || "application/octet-stream",
        "Cache-Control": "public, max-age=86400",
      },
    });
  } catch {
    return NextResponse.json({ detail: notFoundLabel }, { status: 404 });
  }
}
