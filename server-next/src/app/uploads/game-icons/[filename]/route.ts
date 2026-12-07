import { NextRequest } from "next/server";
import { serveUploadedImage } from "@/lib/image-upload";

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ filename: string }> }
) {
  const { filename } = await context.params;
  return serveUploadedImage("game-icons", "game", filename, "Game icon not found");
}
