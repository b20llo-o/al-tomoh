import { NextResponse, type NextRequest } from "next/server";

/**
 * Old confirmation / recovery links (sent by the previous auth system) point
 * here. They can no longer be exchanged, so send the visitor to sign in,
 * where an unconfirmed account receives a fresh code.
 */
export function GET(request: NextRequest) {
  return NextResponse.redirect(new URL("/login", request.url));
}
