// Shared helpers for the Supabase → Cloudflare migration scripts.
// Credentials come from the environment only (never from this repository):
//   SUPABASE_ACCESS_TOKEN  personal access token for the Supabase Management API
//   SUPABASE_PROJECT_REF   e.g. "abcd1234..."
//   CLOUDFLARE_API_TOKEN / CLOUDFLARE_ACCOUNT_ID  as used by wrangler
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export function requireEnv(name) {
  const value = process.env[name];
  if (!value) throw new Error(`Missing environment variable ${name}`);
  return value;
}

export function parseArgs(argv = process.argv.slice(2)) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) continue;
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) args[key] = true;
    else {
      args[key] = next;
      i++;
    }
  }
  return args;
}

/** Runs read-only SQL against the Supabase project through the Management API. */
export async function supabaseQuery(sql) {
  const ref = requireEnv("SUPABASE_PROJECT_REF");
  const token = requireEnv("SUPABASE_ACCESS_TOKEN");
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(`https://api.supabase.com/v1/projects/${ref}/database/query`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ query: sql }),
    });
    if (res.ok) return res.json();
    if (attempt >= 4 || res.status < 500) {
      throw new Error(`Supabase query failed (${res.status}): ${(await res.text()).slice(0, 300)}`);
    }
    await new Promise((r) => setTimeout(r, 1000 * attempt));
  }
}

/** Cloudflare REST API call (account scoped). */
export async function cf(path, init = {}) {
  const account = requireEnv("CLOUDFLARE_ACCOUNT_ID");
  const token = requireEnv("CLOUDFLARE_API_TOKEN");
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${token}`, ...(init.headers ?? {}) },
    });
    if (res.ok || attempt >= 4 || (res.status < 500 && res.status !== 429)) return res;
    await new Promise((r) => setTimeout(r, 1000 * attempt));
  }
}

function wranglerArgs(db, env) {
  const args = ["wrangler", "d1", "execute", db, "--remote", "-y"];
  if (env) args.push("--env", env);
  return args;
}

/** Executes a SQL file on a remote D1 database with wrangler. */
export function d1ExecFile(db, sqlText, { env } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "d1-"));
  const file = join(dir, "batch.sql");
  writeFileSync(file, sqlText);
  try {
    const r = spawnSync("npx", [...wranglerArgs(db, env), "--file", file], {
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    });
    if (r.status !== 0) throw new Error(`wrangler failed:\n${r.stdout}\n${r.stderr}`.slice(0, 4000));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Runs one query on a remote D1 database and returns its rows. */
export function d1Query(db, sql, { env } = {}) {
  const r = spawnSync("npx", [...wranglerArgs(db, env), "--json", "--command", sql], {
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
  if (r.status !== 0) throw new Error(`wrangler failed:\n${r.stdout}\n${r.stderr}`.slice(0, 4000));
  // wrangler may print warnings first; the JSON array starts on its own line.
  const start = r.stdout.search(/^\[/m);
  const parsed = JSON.parse(r.stdout.slice(start));
  return parsed[0]?.results ?? [];
}

/** Postgres timestamp (any common text form) → "YYYY-MM-DDTHH:MM:SS.sssZ". */
export function isoTs(value) {
  if (value === null || value === undefined || value === "") return null;
  let s = String(value).trim().replace(" ", "T");
  s = s.replace(/([+-]\d\d)$/, "$1:00"); // "+00" → "+00:00"
  s = s.replace(/(\.\d{3})\d+/, "$1"); // microseconds → milliseconds
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) throw new Error(`Bad timestamp: ${value}`);
  return d.toISOString();
}

/** SQL literal for SQLite. */
export function lit(v) {
  if (v === null || v === undefined) return "NULL";
  if (typeof v === "boolean") return v ? "1" : "0";
  if (typeof v === "number") {
    if (!Number.isFinite(v)) throw new Error(`Bad number ${v}`);
    return String(v);
  }
  return `'${String(v).replace(/'/g, "''")}'`;
}

export function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}
