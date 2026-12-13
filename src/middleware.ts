import { NextResponse, type NextRequest } from "next/server";
import { ADMIN_PATH } from "@/lib/defaults";
import { SESSION_COOKIE } from "@/lib/auth/session-cookie";

/**
 * Runs ONLY on protected paths (see the matcher) and only checks that a
 * session cookie is present — no database call. The real checks happen on
 * the server: the account/admin layouts verify the session in D1, and every
 * Server Action and data function re-checks the user or admin itself.
 */
export function middleware(request: NextRequest) {
  const hasSession = Boolean(request.cookies.get(SESSION_COOKIE)?.value);
  const pathname = request.nextUrl.pathname;

  // Hidden host console: visitors without a session never learn it exists.
  if (pathname.startsWith(ADMIN_PATH)) {
    return hasSession ? NextResponse.next() : NextResponse.rewrite(new URL("/404", request.url));
  }

  // Customer-only areas.
  if (!hasSession) {
    const redirect = new URL("/login", request.url);
    redirect.searchParams.set("next", pathname);
    return NextResponse.redirect(redirect);
  }
  return NextResponse.next();
}

export const config = {
  matcher: ["/account/:path*", "/host-console/:path*"],
};
