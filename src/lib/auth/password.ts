import bcrypt from "bcryptjs";
import { fromBase64, timingSafeEqual, toBase64 } from "./crypto";

/*
 * New passwords: PBKDF2-HMAC-SHA256 through Web Crypto (native code, so it
 * costs far less Worker CPU than a JavaScript scrypt/bcrypt). 100,000
 * iterations is the most the Workers runtime accepts.
 *
 * Accounts migrated from Supabase keep their bcrypt hash ("$2a$…") until the
 * first successful sign-in, when the hash is upgraded to PBKDF2.
 */

const ITERATIONS = 100_000;
const SALT_BYTES = 16;
const KEY_BYTES = 32;
const PREFIX = "pbkdf2-sha256";

export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 128;

async function derive(password: string, salt: Uint8Array<ArrayBuffer>, iterations: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password.normalize("NFKC")),
    "PBKDF2",
    false,
    ["deriveBits"]
  );
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations },
    key,
    KEY_BYTES * 8
  );
  return new Uint8Array(bits);
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES));
  const hash = await derive(password, salt, ITERATIONS);
  return `${PREFIX}$${ITERATIONS}$${toBase64(salt)}$${toBase64(hash)}`;
}

export interface VerifyResult {
  ok: boolean;
  /** True when the stored hash should be replaced with a fresh PBKDF2 hash. */
  needsRehash: boolean;
}

export async function verifyPassword(password: string, stored: string | null): Promise<VerifyResult> {
  if (!stored || !password || password.length > PASSWORD_MAX_LENGTH) {
    return { ok: false, needsRehash: false };
  }
  if (stored.startsWith(`${PREFIX}$`)) {
    const [, iter, saltB64, hashB64] = stored.split("$");
    const iterations = Number(iter);
    if (!Number.isInteger(iterations) || iterations < 1 || !saltB64 || !hashB64) {
      return { ok: false, needsRehash: false };
    }
    const expected = fromBase64(hashB64);
    const actual = await derive(password, fromBase64(saltB64), iterations);
    const ok = timingSafeEqual(actual, expected);
    return { ok, needsRehash: ok && iterations !== ITERATIONS };
  }
  if (/^\$2[aby]\$\d\d\$/.test(stored)) {
    // bcrypt only looks at the first 72 bytes — same as Supabase (GoTrue).
    const ok = await bcrypt.compare(password, stored);
    return { ok, needsRehash: ok };
  }
  return { ok: false, needsRehash: false };
}
