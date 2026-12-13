import "server-only";
import { cache } from "react";
import { getSessionUser } from "./session";

/*
 * Server-side authorization. These replace Supabase's row-level security:
 * every query that touches private data is scoped by the user id returned
 * here, and every admin read/write first passes `requireAdmin()`.
 */

export interface AuthProfile {
  full_name: string | null;
  role: string;
  is_suspended: boolean;
}

export interface AuthContext {
  userId: string | null;
  email: string | null;
  profile: AuthProfile | null;
  isAdmin: boolean;
}

export const getAuthContext = cache(async (): Promise<AuthContext> => {
  const user = await getSessionUser();
  if (!user) return { userId: null, email: null, profile: null, isAdmin: false };
  return {
    userId: user.userId,
    email: user.email,
    profile: { full_name: user.fullName, role: user.role, is_suspended: user.isSuspended },
    isAdmin: user.role === "admin" && !user.isSuspended,
  };
});

export class AuthError extends Error {
  constructor(public readonly reason: "unauthenticated" | "forbidden") {
    super(reason);
    this.name = "AuthError";
  }
}

/** The signed-in user's id; throws AuthError otherwise. */
export async function requireUser(): Promise<{ userId: string; email: string }> {
  const ctx = await getAuthContext();
  if (!ctx.userId || !ctx.email) throw new AuthError("unauthenticated");
  return { userId: ctx.userId, email: ctx.email };
}

/** The signed-in, non-suspended admin; throws AuthError otherwise. */
export async function requireAdmin(): Promise<AuthContext & { userId: string }> {
  const ctx = await getAuthContext();
  if (!ctx.userId) throw new AuthError("unauthenticated");
  if (!ctx.isAdmin) throw new AuthError("forbidden");
  return ctx as AuthContext & { userId: string };
}
