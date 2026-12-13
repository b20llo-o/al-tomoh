"use server";

import { headers } from "next/headers";
import { batch, first, newId, nowIso, run, stmt } from "@/lib/db/client";
import { requireUser } from "@/lib/auth/guards";
import {
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  hashPassword,
  verifyPassword,
} from "@/lib/auth/password";
import { clientIp, rateLimit } from "@/lib/auth/rate-limit";
import { createSession, destroyAllSessions, destroySession } from "@/lib/auth/session";
import {
  checkVerificationCode,
  consumeResetToken,
  issueResetToken,
  issueVerificationCode,
} from "@/lib/auth/tokens";
import { resetPasswordEmail, sendEmail, verificationEmail } from "@/lib/auth/email";
import type { MessageKey } from "@/lib/i18n";

/*
 * Authentication Server Actions. Next.js checks the Origin header of every
 * Server Action against the host, so these cannot be triggered cross-site.
 * Responses never reveal whether an e-mail is registered, except on sign-up
 * (where the old Supabase flow also said so).
 */

export type AuthResult =
  | { ok: true }
  | { ok: false; error: MessageKey; needsVerification?: boolean };

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MINUTE = 60_000;

const fail = (error: MessageKey, extra: { needsVerification?: boolean } = {}): AuthResult => ({
  ok: false,
  error,
  ...extra,
});

function normalizeEmail(raw: unknown): string | null {
  const email = String(raw ?? "").trim().toLowerCase();
  return email.length <= 254 && EMAIL_RE.test(email) ? email : null;
}

function passwordProblem(password: string): MessageKey | null {
  if (password.length < PASSWORD_MIN_LENGTH) return "auth.passwordShort";
  if (password.length > PASSWORD_MAX_LENGTH) return "auth.passwordLong";
  return null;
}

/** Origin of this request (staging links stay on staging). */
async function siteOrigin(): Promise<string> {
  const h = await headers();
  const host = h.get("host");
  if (!host) return process.env.NEXT_PUBLIC_SITE_URL ?? "https://al-tomoh.com";
  const proto = host.startsWith("localhost") || host.startsWith("127.") ? "http" : "https";
  return `${proto}://${host}`;
}

async function sendVerificationCode(userId: string, email: string): Promise<boolean> {
  // At most 5 codes per address per hour, however they are requested.
  if (!(await rateLimit(`code:${email}`, 5, 60 * MINUTE))) return true;
  const code = await issueVerificationCode(userId);
  return sendEmail(verificationEmail(email, code, await siteOrigin()));
}

interface UserRow {
  id: string;
  password_hash: string | null;
  email_verified_at: string | null;
}

const findUser = (email: string) =>
  first<UserRow>("SELECT id, password_hash, email_verified_at FROM users WHERE email = ?", email);

// ── Sign in ────────────────────────────────────────────────────────────

export async function signIn(input: {
  email: string;
  password: string;
  remember?: boolean;
}): Promise<AuthResult> {
  const email = normalizeEmail(input.email);
  const password = String(input.password ?? "");
  if (!email || !password) return fail("auth.badCredentials");

  const ip = await clientIp();
  const [ipOk, emailOk] = await Promise.all([
    rateLimit(`login:ip:${ip}`, 20, 15 * MINUTE),
    rateLimit(`login:email:${email}`, 8, 15 * MINUTE),
  ]);
  if (!ipOk || !emailOk) return fail("auth.rateLimited");

  const user = await findUser(email);
  const check = await verifyPassword(password, user?.password_hash ?? null);
  if (!user || !check.ok) return fail("auth.badCredentials");

  if (check.needsRehash) {
    // Upgrade a migrated bcrypt hash (or old parameters) to the current scheme.
    await run(
      "UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?",
      await hashPassword(password),
      nowIso(),
      user.id
    );
  }

  if (!user.email_verified_at) {
    const sent = await sendVerificationCode(user.id, email);
    return fail(sent ? "auth.needVerification" : "auth.emailFailed", { needsVerification: true });
  }

  await run("UPDATE users SET last_sign_in_at = ? WHERE id = ?", nowIso(), user.id);
  await createSession(user.id, input.remember !== false);
  return { ok: true };
}

// ── Sign up ────────────────────────────────────────────────────────────

export async function signUp(input: {
  fullName: string;
  email: string;
  password: string;
}): Promise<AuthResult> {
  const fullName = String(input.fullName ?? "").trim().slice(0, 100);
  const email = normalizeEmail(input.email);
  const password = String(input.password ?? "");
  if (!fullName) return fail("auth.nameRequired");
  if (!email) return fail("auth.invalidEmail");
  const problem = passwordProblem(password);
  if (problem) return fail(problem);

  if (!(await rateLimit(`signup:ip:${await clientIp()}`, 10, 60 * MINUTE))) {
    return fail("auth.rateLimited");
  }

  const existing = await findUser(email);
  if (existing?.email_verified_at) return fail("auth.alreadyRegistered");

  const hash = await hashPassword(password);
  const now = nowIso();
  let userId: string;
  if (existing) {
    // Unconfirmed account: the address owner may sign up again; the account
    // still only activates with the code sent to that address.
    userId = existing.id;
    await batch([
      stmt("UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?", hash, now, userId),
      stmt("UPDATE profiles SET full_name = ? WHERE id = ?", fullName, userId),
    ]);
  } else {
    userId = newId();
    try {
      await batch([
        stmt(
          "INSERT INTO users (id, email, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
          userId,
          email,
          hash,
          now,
          now
        ),
        stmt(
          "INSERT INTO profiles (id, full_name, role, created_at) VALUES (?, ?, 'customer', ?)",
          userId,
          fullName,
          now
        ),
      ]);
    } catch {
      // Lost a race with a concurrent sign-up for the same address.
      return fail("auth.alreadyRegistered");
    }
  }

  const sent = await sendVerificationCode(userId, email);
  if (!sent) return fail("auth.emailFailed", { needsVerification: true });
  return { ok: true };
}

// ── E-mail confirmation ────────────────────────────────────────────────

export async function verifyEmail(input: { email: string; code: string }): Promise<AuthResult> {
  const email = normalizeEmail(input.email);
  const code = String(input.code ?? "").replace(/\D/g, "");
  if (!email || code.length !== 6) return fail("auth.badCode");
  if (!(await rateLimit(`verify:ip:${await clientIp()}`, 30, 15 * MINUTE))) {
    return fail("auth.rateLimited");
  }

  const user = await findUser(email);
  if (!user || user.email_verified_at) return fail("auth.badCode");

  const result = await checkVerificationCode(user.id, code);
  if (result !== "ok") return fail("auth.badCode");

  const now = nowIso();
  await run(
    "UPDATE users SET email_verified_at = ?, last_sign_in_at = ?, updated_at = ? WHERE id = ?",
    now,
    now,
    now,
    user.id
  );
  await createSession(user.id, true);
  return { ok: true };
}

export async function resendVerificationCode(input: { email: string }): Promise<AuthResult> {
  const email = normalizeEmail(input.email);
  if (!email) return fail("auth.invalidEmail");
  if (!(await rateLimit(`resend:ip:${await clientIp()}`, 10, 15 * MINUTE))) {
    return fail("auth.rateLimited");
  }
  const user = await findUser(email);
  if (user && !user.email_verified_at) {
    const sent = await sendVerificationCode(user.id, email);
    if (!sent) return fail("auth.emailFailed");
  }
  return { ok: true };
}

// ── Password reset ─────────────────────────────────────────────────────

export async function requestPasswordReset(input: { email: string }): Promise<AuthResult> {
  const email = normalizeEmail(input.email);
  if (!email) return fail("auth.invalidEmail");
  const [ipOk, emailOk] = await Promise.all([
    rateLimit(`reset:ip:${await clientIp()}`, 10, 60 * MINUTE),
    rateLimit(`reset:email:${email}`, 3, 60 * MINUTE),
  ]);
  if (!ipOk || !emailOk) return fail("auth.rateLimited");

  const user = await findUser(email);
  if (user) {
    const token = await issueResetToken(user.id);
    const origin = await siteOrigin();
    const sent = await sendEmail(
      resetPasswordEmail(email, `${origin}/reset-password?token=${encodeURIComponent(token)}`, origin)
    );
    if (!sent) return fail("auth.emailFailed");
  }
  // Same answer whether or not the address is registered.
  return { ok: true };
}

/** Sets a new password from an e-mailed reset link and signs the user in. */
export async function resetPassword(input: { token: string; password: string }): Promise<AuthResult> {
  const password = String(input.password ?? "");
  const problem = passwordProblem(password);
  if (problem) return fail(problem);
  if (!(await rateLimit(`reset-use:ip:${await clientIp()}`, 20, 15 * MINUTE))) {
    return fail("auth.rateLimited");
  }

  const userId = await consumeResetToken(String(input.token ?? ""));
  if (!userId) return fail("auth.resetLinkInvalid");

  const now = nowIso();
  // Opening the e-mailed link also proves the address belongs to the user.
  await run(
    `UPDATE users SET password_hash = ?, email_verified_at = COALESCE(email_verified_at, ?),
            last_sign_in_at = ?, updated_at = ? WHERE id = ?`,
    await hashPassword(password),
    now,
    now,
    now,
    userId
  );
  await destroyAllSessions(userId);
  await createSession(userId, true);
  return { ok: true };
}

/** Changes the password of the signed-in user. */
export async function changePassword(input: { password: string }): Promise<AuthResult> {
  const password = String(input.password ?? "");
  const problem = passwordProblem(password);
  if (problem) return fail(problem);
  let userId: string;
  try {
    ({ userId } = await requireUser());
  } catch {
    return fail("auth.resetLinkInvalid");
  }
  await run(
    "UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?",
    await hashPassword(password),
    nowIso(),
    userId
  );
  return { ok: true };
}

// ── Sign out ───────────────────────────────────────────────────────────

export async function signOut(): Promise<void> {
  await destroySession();
}
