import { defineCloudflareConfig } from "@opennextjs/cloudflare";
import r2IncrementalCache from "@opennextjs/cloudflare/overrides/incremental-cache/r2-incremental-cache";
import { withRegionalCache } from "@opennextjs/cloudflare/overrides/incremental-cache/regional-cache";
import d1NextTagCache from "@opennextjs/cloudflare/overrides/tag-cache/d1-next-tag-cache";

/*
 * `unstable_cache` data lives in R2 (binding NEXT_INC_CACHE_R2_BUCKET), with a
 * per-colo Cache API layer in front so most reads never reach R2.
 * `revalidateTag` writes to the `revalidations` table in D1
 * (binding NEXT_TAG_CACHE_D1), which makes admin edits show up immediately.
 */
export default defineCloudflareConfig({
  incrementalCache: withRegionalCache(r2IncrementalCache, {
    mode: "long-lived",
    shouldLazilyUpdateOnCacheHit: true,
  }),
  tagCache: d1NextTagCache,
});
