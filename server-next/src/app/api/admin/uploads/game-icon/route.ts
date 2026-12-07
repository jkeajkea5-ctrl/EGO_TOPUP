import { NextRequest } from "next/server";
import { handleAdminImageUpload } from "@/lib/image-upload";

export async function POST(req: NextRequest) {
  return handleAdminImageUpload(req, {
    rateLimitKey: "admin-game-icon-upload",
    folder: "game-icons",
    prefix: "game",
    publicPath: "/uploads/game-icons",
  });
}
