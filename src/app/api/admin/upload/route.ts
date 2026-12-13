import { NextResponse, type NextRequest } from "next/server";
import { getAuthContext } from "@/lib/auth/guards";
import { getEnv } from "@/lib/db/client";

/*
 * Admin image upload: the browser sends one already-compressed image per
 * request; it is streamed into the R2 bucket and its public URL returned.
 * Only signed-in, non-suspended admins may upload, and only from this site.
 */

const MAX_BYTES = 8 * 1024 * 1024;
const EXT_BY_TYPE: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/avif": "avif",
};

export async function POST(request: NextRequest) {
  // Cross-site requests never carry our SameSite=Lax cookie on POST, but
  // check the origin too (defence in depth).
  const origin = request.headers.get("origin");
  if (origin && new URL(origin).host !== request.headers.get("host")) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  const { isAdmin } = await getAuthContext();
  if (!isAdmin) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const length = Number(request.headers.get("content-length") ?? 0);
  if (length > MAX_BYTES + 64 * 1024) {
    return NextResponse.json({ error: "Image must be 8 MB or smaller." }, { status: 413 });
  }

  let file: File | null = null;
  try {
    const form = await request.formData();
    const value = form.get("file");
    file = value instanceof File ? value : null;
  } catch {
    file = null;
  }
  if (!file) return NextResponse.json({ error: "No image received." }, { status: 400 });

  const ext = EXT_BY_TYPE[file.type];
  if (!ext) return NextResponse.json({ error: "Use a JPG, PNG, WebP, or AVIF image." }, { status: 415 });
  if (file.size > MAX_BYTES) {
    return NextResponse.json({ error: "Image must be 8 MB or smaller." }, { status: 413 });
  }

  const env = getEnv();
  const prefix = env.UPLOAD_PREFIX || "covers/";
  const key = `${prefix}${Date.now()}-${crypto.randomUUID().slice(0, 8)}.${ext}`;
  await env.COVERS.put(key, await file.arrayBuffer(), {
    // Keys are unique and never overwritten, so they may be cached for a year.
    httpMetadata: { contentType: file.type, cacheControl: "public, max-age=31536000, immutable" },
  });

  const base = (env.IMAGES_BASE_URL || "https://images.al-tomoh.com").replace(/\/$/, "");
  return NextResponse.json({ url: `${base}/${key}` });
}
