import { getCloudflareContext } from "@opennextjs/cloudflare";

/*
 * Access to the Worker bindings. Kept free of "server-only" so the middleware
 * can use it too.
 */

let envOverride: Partial<CloudflareEnv> | null = null;

/** Tests swap in an in-memory database and fake bindings. */
export function __setEnvForTests(env: Partial<CloudflareEnv> | null) {
  envOverride = env;
}

export function getEnv(): CloudflareEnv {
  if (envOverride) return envOverride as CloudflareEnv;
  return getCloudflareContext().env;
}
