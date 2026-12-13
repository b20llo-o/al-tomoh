import "server-only";
import { getCloudflareContext } from "@opennextjs/cloudflare";

/*
 * Thin helpers over the D1 binding. Every query uses bound parameters
 * (never string concatenation), so user input can't change a statement.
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

export function getDB(): D1Database {
  return getEnv().DB;
}

type Param = string | number | null | undefined | boolean;

function clean(params: Param[]) {
  return params.map((p) => (p === undefined ? null : typeof p === "boolean" ? (p ? 1 : 0) : p));
}

export function stmt(sql: string, ...params: Param[]): D1PreparedStatement {
  const prepared = getDB().prepare(sql);
  return params.length ? prepared.bind(...clean(params)) : prepared;
}

export async function all<T = Record<string, unknown>>(sql: string, ...params: Param[]): Promise<T[]> {
  const { results } = await stmt(sql, ...params).all<T>();
  return results ?? [];
}

export async function first<T = Record<string, unknown>>(sql: string, ...params: Param[]): Promise<T | null> {
  return (await stmt(sql, ...params).first<T>()) ?? null;
}

export async function run(sql: string, ...params: Param[]): Promise<D1Result> {
  return stmt(sql, ...params).run();
}

/** Runs statements atomically (D1 batches are a single transaction). */
export async function batch(statements: D1PreparedStatement[]): Promise<D1Result[]> {
  if (statements.length === 0) return [];
  return getDB().batch(statements);
}

export const nowIso = () => new Date().toISOString();
export const newId = () => crypto.randomUUID();

/** Escapes LIKE wildcards; use with `LIKE ? ESCAPE '\'`. */
export function likeContains(term: string): string {
  return `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

export function isUniqueViolation(err: unknown): boolean {
  return /UNIQUE constraint failed/i.test(err instanceof Error ? err.message : String(err));
}
