import "server-only";
import { cache } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";

export interface AuthProfile {
  full_name: string | null;
  role: string;
  is_suspended: boolean;
}

export interface AuthContext {
  supabase: SupabaseClient;
  userId: string | null;
  email: string | null;
  profile: AuthProfile | null;
  isAdmin: boolean;
}

/**
 * Resolves the signed-in user and their profile in two steps:
 *
 * 1. `getClaims()` verifies the session JWT locally against the project's
 *    ES256 JWKS (fetched once and cached), instead of calling the Auth server
 *    with `getUser()` on every request. The database lives in Tokyo, so that
 *    call alone was measured at 0.6–2.4s from the Worker.
 * 2. One query for the profile row (role / suspension).
 *
 * Wrapped in React `cache` so a layout and the page it renders share one
 * lookup per request.
 */
export const getAuthContext = cache(async (): Promise<AuthContext> => {
  const supabase = await createClient();
  const { data } = await supabase.auth.getClaims();
  const claims = data?.claims;
  const userId = typeof claims?.sub === "string" ? claims.sub : null;
  const email = typeof claims?.email === "string" ? claims.email : null;
  if (!userId) {
    return { supabase, userId: null, email: null, profile: null, isAdmin: false };
  }

  const { data: profile } = await supabase
    .from("profiles")
    .select("full_name, role, is_suspended")
    .eq("id", userId)
    .maybeSingle<AuthProfile>();

  return {
    supabase,
    userId,
    email,
    profile: profile ?? null,
    isAdmin: profile?.role === "admin" && !profile.is_suspended,
  };
});
