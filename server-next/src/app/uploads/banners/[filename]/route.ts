import fs from "node:fs/promises";
import path from "node:path";
import { NextRequest, NextResponse } from "next/server";

const MIME: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
};

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ filename: string }> }
) {
  const { filename } = await context.params;
  if (!/^banner-[a-f0-9]{10}\.(?:jpg|png|webp)$/i.test(filename)) {
    return NextResponse.json({ detail: "Banner not found" }, { status: 404 });
  }
  const safeName = path.basename(filename);
  const filePath = path.join(process.cwd(), "uploads", "banners", safeName);
  try {
    const data = await fs.readFile(filePath);
    const ext = path.extname(safeName).toLowerCase();
    return new NextResponse(data, {
      status: 200,
      headers: {
        "Content-Type": MIME[ext],
        "Cache-Control": "public, max-age=86400",
      },
    });
  } catch {
    return NextResponse.json({ detail: "Banner not found" }, { status: 404 });
  }
}
