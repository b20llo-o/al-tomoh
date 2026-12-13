import { readFileSync } from "node:fs";

/**
 * NEXT_PUBLIC_* values are compiled into the browser bundle at build time, so
 * every build must see them — including Cloudflare's automatic branch Preview
 * builds, which do not get the dashboard's build variables. These values are
 * public (e.g. the site URL) and already live in wrangler.jsonc, so read
 * them from there. A value set in the build environment still wins.
 */
function publicVarsFromWrangler() {
  const text = readFileSync(new URL("./wrangler.jsonc", import.meta.url), "utf8");
  // Strip // and /* */ comments outside of strings (URLs contain "//").
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j;
    } else if (c === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      out += "\n";
    } else if (c === "/" && text[i + 1] === "*") {
      i = text.indexOf("*/", i + 2) + 1;
    } else {
      out += c;
    }
  }
  const vars = JSON.parse(out.replace(/,(\s*[}\]])/g, "$1")).vars ?? {};
  return Object.fromEntries(
    Object.entries(vars)
      .filter(([key]) => key.startsWith("NEXT_PUBLIC_"))
      .map(([key, value]) => [key, process.env[key] || String(value)])
  );
}

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  env: publicVarsFromWrangler(),
  compress: true,
  experimental: {
    // Tree-shake large icon/util barrels so dev compiles and prod bundles stay small.
    optimizePackageImports: ["lucide-react"],
    serverActions: {
      // Images no longer travel through Server Actions (they go to
      // /api/admin/upload); this only leaves room for long book descriptions.
      bodySizeLimit: "2mb",
    },
  },
  images: {
    // Covers are resized and compressed in the browser before upload (see
    // src/lib/compress-image.ts) and served straight from R2 behind
    // Cloudflare's CDN (images.al-tomoh.com), so no image optimizer is needed.
    unoptimized: true,
    remotePatterns: [{ protocol: "https", hostname: "images.al-tomoh.com" }],
  },
};

export default nextConfig;
