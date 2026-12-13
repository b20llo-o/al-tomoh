#!/usr/bin/env node
// Copies the Supabase Storage bucket "book-covers" into an R2 bucket, keeping
// every object key, so "<supabase>/book-covers/<key>" becomes
// "<IMAGES_BASE_URL>/<key>".
//
// Idempotent: objects already in R2 with the same size are skipped. Files are
// read from a local backup directory when available (no Supabase egress),
// otherwise downloaded from the public Storage URL.
//
// Usage:
//   SUPABASE_ACCESS_TOKEN=… SUPABASE_PROJECT_REF=… CLOUDFLARE_API_TOKEN=… CLOUDFLARE_ACCOUNT_ID=… \
//   node scripts/migration/copy-images.mjs --bucket al-tomoh-images [--from-dir backup/storage/files/book-covers]
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { cf, parseArgs, requireEnv, supabaseQuery } from "./lib.mjs";

const args = parseArgs();
const BUCKET = args.bucket;
const FROM_DIR = typeof args["from-dir"] === "string" ? args["from-dir"] : null;
const CONCURRENCY = Number(args.concurrency ?? 8);
if (!BUCKET) {
  console.error("--bucket <r2 bucket> is required");
  process.exit(1);
}
const REF = requireEnv("SUPABASE_PROJECT_REF");
const PUBLIC = `https://${REF}.supabase.co/storage/v1/object/public/book-covers/`;
const CACHE_CONTROL = "public, max-age=31536000, immutable";

async function listR2() {
  const out = new Map();
  let cursor = "";
  for (;;) {
    const qs = new URLSearchParams({ per_page: "1000" });
    if (cursor) qs.set("cursor", cursor);
    const res = await cf(`/r2/buckets/${BUCKET}/objects?${qs}`);
    const body = await res.json();
    if (!body.success) throw new Error(`R2 list failed: ${JSON.stringify(body.errors)}`);
    for (const o of body.result) out.set(o.key, Number(o.size));
    cursor = body.result_info?.cursor;
    if (!body.result_info?.is_truncated || !cursor) break;
  }
  return out;
}

async function bytesFor(obj) {
  if (FROM_DIR) {
    const p = join(FROM_DIR, obj.name);
    if (existsSync(p) && statSync(p).size === obj.size) return readFileSync(p);
  }
  const url = PUBLIC + obj.name.split("/").map(encodeURIComponent).join("/");
  const res = await fetch(url);
  if (!res.ok) throw new Error(`download ${obj.name}: ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

const objects = (
  await supabaseQuery(
    "select name, metadata->>'mimetype' as type, (metadata->>'size')::bigint as size " +
      "from storage.objects where bucket_id = 'book-covers' order by name"
  )
).map((o) => ({ name: o.name, type: o.type || "application/octet-stream", size: Number(o.size) }));
console.log(`Supabase objects: ${objects.length}`);

const existing = await listR2();
const todo = objects.filter((o) => existing.get(o.name) !== o.size);
console.log(`Already in R2: ${objects.length - todo.length}, to copy: ${todo.length}`);

let done = 0;
let failed = 0;
let next = 0;
async function worker() {
  while (next < todo.length) {
    const obj = todo[next++];
    try {
      const body = await bytesFor(obj);
      const key = obj.name.split("/").map(encodeURIComponent).join("/");
      const res = await cf(`/r2/buckets/${BUCKET}/objects/${key}`, {
        method: "PUT",
        headers: { "Content-Type": obj.type, "Cache-Control": CACHE_CONTROL },
        body,
      });
      if (!res.ok) throw new Error(`${res.status} ${(await res.text()).slice(0, 200)}`);
    } catch (e) {
      failed++;
      console.error(`FAILED ${obj.name}: ${e.message}`);
    }
    if (++done % 100 === 0) console.log(`  ${done}/${todo.length}`);
  }
}
await Promise.all(Array.from({ length: CONCURRENCY }, worker));

// Verify: every Supabase object is in R2 with the same size.
const after = await listR2();
const missing = objects.filter((o) => after.get(o.name) !== o.size);
console.log(`\nR2 objects: ${after.size}; missing or size mismatch: ${missing.length}; failed this run: ${failed}`);
for (const m of missing.slice(0, 20)) console.log(`  missing: ${m.name}`);
process.exit(missing.length ? 1 : 0);
