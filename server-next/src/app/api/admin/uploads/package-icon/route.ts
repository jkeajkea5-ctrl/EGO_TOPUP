import { NextRequest } from "next/server";
import { handleAdminImageUpload } from "@/lib/image-upload";

export async function POST(req: NextRequest) {
  return handleAdminImageUpload(req, {
    rateLimitKey: "admin-package-icon-upload",
    folder: "package-icons",
    prefix: "pkg",
    publicPath: "/uploads/package-icons",
  });
}
