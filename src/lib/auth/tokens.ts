import "server-only";
import { first, nowIso, run } from "@/lib/db/client";
import { randomDigits, randomToken, sha256Hex } from "./crypto";

/*
 * One-time secrets, stored hashed, one live secret per user and purpose
 * (issuing a new one replaces the old):
 *   verify_email   — 6-digit code, 60 minutes, at most 5 wrong guesses
 *   reset_password — 256-bit link token, 60 minutes, single use
 */

const VERIFY_TTL_MS = 60 * 60_000;
const RESET_TTL_MS = 60 * 60_000;
export const MAX_CODE_ATTEMPTS = 5;

async function store(userId: string, purpose: string, secretHash: string, ttlMs: number) {
  await run(
    `INSERT INTO auth_tokens (user_id, purpose, token_hash, attempts, expires_at, created_at)
     VALUES (?, ?, ?, 0, ?, ?)
     ON CONFLICT(user_id, purpose) DO UPDATE SET
       token_hash = excluded.token_hash, attempts = 0,
       expires_at = excluded.expires_at, created_at = excluded.created_at`,
    userId,
    purpose,
    secretHash,
    new Date(Date.now() + ttlMs).toISOString(),
    nowIso()
  );
}

export async function issueVerificationCode(userId: string): Promise<string> {
  const code = randomDigits(6);
  await store(userId, "verify_email", await sha256Hex(`${userId}:${code}`), VERIFY_TTL_MS);
  return code;
}

export type CodeCheck = "ok" | "invalid" | "expired" | "locked";

export async function checkVerificationCode(userId: string, code: string): Promise<CodeCheck> {
  const row = await first<{ token_hash: string; attempts: number; expires_at: string }>(
    "SELECT token_hash, attempts, expires_at FROM auth_tokens WHERE user_id = ? AND purpose = 'verify_email'",
    userId
  );
  if (!row) return "expired";
  if (row.expires_at <= nowIso()) return "expired";
  if (row.attempts >= MAX_CODE_ATTEMPTS) return "locked";
  const hash = await sha256Hex(`${userId}:${code}`);
  if (hash !== row.token_hash) {
    await run(
      "UPDATE auth_tokens SET attempts = attempts + 1 WHERE user_id = ? AND purpose = 'verify_email'",
      userId
    );
    return row.attempts + 1 >= MAX_CODE_ATTEMPTS ? "locked" : "invalid";
  }
  await run("DELETE FROM auth_tokens WHERE user_id = ? AND purpose = 'verify_email'", userId);
  return "ok";
}

export async function issueResetToken(userId: string): Promise<string> {
  const token = randomToken(32);
  await store(userId, "reset_password", await sha256Hex(token), RESET_TTL_MS);
  return token;
}

/** Returns the user id for a valid reset token without consuming it. */
export async function peekResetToken(token: string): Promise<string | null> {
  if (!token || token.length > 100) return null;
  const row = await first<{ user_id: string }>(
    "SELECT user_id FROM auth_tokens WHERE token_hash = ? AND purpose = 'reset_password' AND expires_at > ?",
    await sha256Hex(token),
    nowIso()
  );
  return row?.user_id ?? null;
}

/** Validates and deletes a reset token, returning its user id. */
export async function consumeResetToken(token: string): Promise<string | null> {
  if (!token || token.length > 100) return null;
  const row = await first<{ user_id: string }>(
    `DELETE FROM auth_tokens
      WHERE token_hash = ? AND purpose = 'reset_password' AND expires_at > ?
      RETURNING user_id`,
    await sha256Hex(token),
    nowIso()
  );
  return row?.user_id ?? null;
}
