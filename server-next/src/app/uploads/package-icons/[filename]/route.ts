import { NextRequest } from "next/server";
import { serveUploadedImage } from "@/lib/image-upload";

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ filename: string }> }
) {
  const { filename } = await context.params;
  return serveUploadedImage("package-icons", "pkg", filename, "Package icon not found");
}
