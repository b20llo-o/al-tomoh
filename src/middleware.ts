import { NextResponse, type NextRequest } from "next/server";
import { getEnv } from "@/lib/db/env";
import { ADMIN_PATH } from "@/lib/defaults";
import { SESSION_COOKIE } from "@/lib/auth/session-cookie";
import { sha256Hex } from "@/lib/auth/crypto";

/**
 * Runs ONLY on protected paths (see the matcher).
 *
 * - Customer areas: only checks that a session cookie is present; the account
 *   layout and every data function verify the session in D1.
 * - Host console: verifies, before anything renders, that the session belongs
 *   to a non-suspended admin (one indexed D1 lookup). Anyone else gets a real
 *   404 status, so the console never reveals that it exists. The layout,
 *   every admin data function and every Server Action check again.
 */
async function isAdminSession(token: string | undefined): Promise<boolean> {
  if (!token || token.length > 100) return false;
  try {
    const row = await getEnv().DB.prepare(
      `SELECT 1 AS ok
         FROM sessions s
         JOIN profiles p ON p.id = s.user_id
        WHERE s.id = ? AND s.expires_at > ? AND p.role = 'admin' AND p.is_suspended = 0`
    )
      .bind(await sha256Hex(token), new Date().toISOString())
      .first<{ ok: number }>();
    return Boolean(row);
  } catch {
    return false;
  }
}

export async function middleware(request: NextRequest) {
  const token = request.cookies.get(SESSION_COOKIE)?.value;
  const pathname = request.nextUrl.pathname;

  if (pathname.startsWith(ADMIN_PATH)) {
    return (await isAdminSession(token))
      ? NextResponse.next()
      : NextResponse.rewrite(new URL("/404", request.url), { status: 404 });
  }

  // Customer-only areas.
  if (!token) {
    const redirect = new URL("/login", request.url);
    redirect.searchParams.set("next", pathname);
    return NextResponse.redirect(redirect);
  }
  return NextResponse.next();
}

export const config = {
  matcher: ["/account/:path*", "/host-console/:path*"],
};
