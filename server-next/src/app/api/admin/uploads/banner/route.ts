import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { NextRequest, NextResponse } from "next/server";
import { getUserFromRequest } from "@/lib/auth";

const ALLOWED: Record<string, string> = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
};
const MAX_BYTES = 5 * 1024 * 1024;

export async function POST(req: NextRequest) {
  const user = await getUserFromRequest(req);
  if (!user || user.role !== "admin") {
    return NextResponse.json({ detail: "Admin privileges required" }, { status: user ? 403 : 401 });
  }

  const formData = await req.formData();
  const file = formData.get("file");
  if (!(file instanceof File)) {
    return NextResponse.json({ detail: "Missing file upload" }, { status: 400 });
  }

  const ext = ALLOWED[file.type];
  if (!ext) {
    return NextResponse.json({ detail: "Only JPG, PNG, or WebP images are allowed" }, { status: 400 });
  }

  const buf = Buffer.from(await file.arrayBuffer());
  if (buf.length > MAX_BYTES) {
    return NextResponse.json({ detail: "Image must be under 5 MB" }, { status: 400 });
  }

  const uploadDir = path.join(process.cwd(), "uploads", "banners");
  await fs.mkdir(uploadDir, { recursive: true });
  const filename = `banner-${crypto.randomBytes(5).toString("hex")}${ext}`;
  await fs.writeFile(path.join(uploadDir, filename), buf);

  return NextResponse.json({ url: `/uploads/banners/${filename}`, filename });
}
