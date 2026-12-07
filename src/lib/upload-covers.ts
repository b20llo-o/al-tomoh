"use client";

import { createClient } from "@/lib/supabase/client";
import { compressImage } from "@/lib/compress-image";

const BUCKET = "book-covers";
const MAX_BYTES = 8 * 1024 * 1024;
const CONCURRENCY = 4;

/** Storage keys must be plain ASCII, so the extension comes from the MIME type. */
const EXT_BY_TYPE: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/avif": "avif",
};

export interface UploadOutcome {
  urls: string[];
  errors: string[];
}

/**
 * Compresses each picture in the browser (WebP, max 1200px) and uploads it
 * straight to Storage, up to 4 at a time.
 *
 * This replaces a Server Action that streamed every file through the Worker
 * (London) to Storage (Tokyo), one file after another. The browser now talks
 * to Storage directly; access is still enforced there by the
 * `covers_admin_write` policy, which only admits non-suspended admins.
 */
export async function uploadCovers(
  files: File[],
  onProgress?: (done: number, total: number) => void
): Promise<UploadOutcome> {
  const supabase = createClient();
  const urls: (string | null)[] = new Array(files.length).fill(null);
  const errors: string[] = [];
  let done = 0;
  let next = 0;

  async function worker() {
    while (next < files.length) {
      const index = next++;
      try {
        const file = await compressImage(files[index]);
        const ext = EXT_BY_TYPE[file.type];
        if (!ext) throw new Error("Use a JPG, PNG, WebP, or AVIF image.");
        if (file.size > MAX_BYTES) throw new Error("Image must be 8 MB or smaller.");

        const unique = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
        const path = `covers/${unique}.${ext}`;
        const { error } = await supabase.storage.from(BUCKET).upload(path, file, {
          // Keys are unique and never overwritten, so browsers and the CDN
          // may keep them for a year.
          cacheControl: "31536000",
          upsert: false,
          contentType: file.type,
        });
        if (error) throw new Error(`Upload failed: ${error.message}`);
        urls[index] = supabase.storage.from(BUCKET).getPublicUrl(path).data.publicUrl;
      } catch (err) {
        errors.push(err instanceof Error ? err.message : "Upload failed.");
      } finally {
        done++;
        onProgress?.(done, files.length);
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, files.length) }, worker));
  return { urls: urls.filter((u): u is string => Boolean(u)), errors };
}
