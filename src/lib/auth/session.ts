import "server-only";
import { cookies, headers } from "next/headers";
import { cache } from "react";
import { first, nowIso, run } from "@/lib/db/client";
import { randomToken, sha256Hex } from "./crypto";

/*
 * Sessions: the browser keeps a random 256-bit token in an HttpOnly, Secure,
 * SameSite=Lax cookie. The database stores only SHA-256(token), so a copy of
 * the database cannot be used to sign in as anyone.
 */

export { SESSION_COOKIE } from "./session-cookie";
import { SESSION_COOKIE } from "./session-cookie";
const PERSISTENT_DAYS = 60;
const BROWSER_SESSION_HOURS = 24;

export interface SessionUser {
  sessionId: string;
  userId: string;
  email: string;
  emailVerified: boolean;
  fullName: string | null;
  role: "customer" | "admin";
  isSuspended: boolean;
}

function cookieOptions(maxAgeSeconds: number | undefined) {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax" as const,
    path: "/",
    ...(maxAgeSeconds ? { maxAge: maxAgeSeconds } : {}),
  };
}

/** Creates a session and sets the cookie. Call only from Server Actions / Route Handlers. */
export async function createSession(userId: string, persistent: boolean): Promise<void> {
  const token = randomToken(32);
  const id = await sha256Hex(token);
  const lifetimeMs = persistent ? PERSISTENT_DAYS * 86_400_000 : BROWSER_SESSION_HOURS * 3_600_000;
  const expiresAt = new Date(Date.now() + lifetimeMs).toISOString();
  const userAgent = (await headers()).get("user-agent")?.slice(0, 300) ?? null;

  await run(
    "INSERT INTO sessions (id, user_id, expires_at, persistent, user_agent) VALUES (?, ?, ?, ?, ?)",
    id,
    userId,
    expiresAt,
    persistent ? 1 : 0,
    userAgent
  );
  // A non-persistent session lives until the browser closes (no Max-Age).
  (await cookies()).set(
    SESSION_COOKIE,
    token,
    cookieOptions(persistent ? PERSISTENT_DAYS * 86_400 : undefined)
  );
}

/** Ends the current session (database row and cookie). */
export async function destroySession(): Promise<void> {
  const store = await cookies();
  const token = store.get(SESSION_COOKIE)?.value;
  if (token) await run("DELETE FROM sessions WHERE id = ?", await sha256Hex(token));
  store.delete(SESSION_COOKIE);
}

/** Ends every session of a user (after a password reset). */
export async function destroyAllSessions(userId: string): Promise<void> {
  await run("DELETE FROM sessions WHERE user_id = ?", userId);
}

/**
 * The signed-in user for this request, or null. One indexed lookup, shared by
 * every caller during the request (React `cache`).
 */
export const getSessionUser = cache(async (): Promise<SessionUser | null> => {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token || token.length > 100) return null;
  const id = await sha256Hex(token);
  const row = await first<{
    user_id: string;
    email: string;
    email_verified_at: string | null;
    full_name: string | null;
    role: string | null;
    is_suspended: number | null;
  }>(
    `SELECT s.user_id, u.email, u.email_verified_at, p.full_name, p.role, p.is_suspended
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       LEFT JOIN profiles p ON p.id = s.user_id
      WHERE s.id = ? AND s.expires_at > ?`,
    id,
    nowIso()
  );
  if (!row) return null;
  return {
    sessionId: id,
    userId: row.user_id,
    email: row.email,
    emailVerified: Boolean(row.email_verified_at),
    fullName: row.full_name,
    role: row.role === "admin" ? "admin" : "customer",
    isSuspended: row.is_suspended === 1,
  };
});
