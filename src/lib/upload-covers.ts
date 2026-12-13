"use client";

import { compressImage } from "@/lib/compress-image";

const MAX_BYTES = 8 * 1024 * 1024;
const CONCURRENCY = 4;

const ALLOWED_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/avif"]);

export interface UploadOutcome {
  urls: string[];
  errors: string[];
}

/**
 * Compresses each picture in the browser (WebP, max 1200px) and uploads it to
 * the site's image storage (Cloudflare R2), up to 4 at a time. The upload
 * endpoint only accepts signed-in admins.
 */
export async function uploadCovers(
  files: File[],
  onProgress?: (done: number, total: number) => void
): Promise<UploadOutcome> {
  const urls: (string | null)[] = new Array(files.length).fill(null);
  const errors: string[] = [];
  let done = 0;
  let next = 0;

  async function worker() {
    while (next < files.length) {
      const index = next++;
      try {
        const file = await compressImage(files[index]);
        if (!ALLOWED_TYPES.has(file.type)) throw new Error("Use a JPG, PNG, WebP, or AVIF image.");
        if (file.size > MAX_BYTES) throw new Error("Image must be 8 MB or smaller.");

        const body = new FormData();
        body.append("file", file);
        const res = await fetch("/api/admin/upload", { method: "POST", body });
        const data = (await res.json().catch(() => ({}))) as { url?: string; error?: string };
        if (!res.ok || !data.url) throw new Error(`Upload failed: ${data.error ?? res.status}`);
        urls[index] = data.url;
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
