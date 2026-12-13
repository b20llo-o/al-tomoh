import { beforeEach, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { middleware } from "@/middleware";
import { SESSION_COOKIE } from "@/lib/auth/session-cookie";
import { randomToken, sha256Hex } from "@/lib/auth/crypto";
import { createUser, setupTestEnv } from "./helpers/env";

let t: ReturnType<typeof setupTestEnv>;

async function sessionFor(userId: string, expiresInMs = 86_400_000) {
  const token = randomToken(32);
  t.db.prepare("INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, ?)").run(
    await sha256Hex(token),
    userId,
    new Date(Date.now() + expiresInMs).toISOString()
  );
  return token;
}

function req(path: string, token?: string) {
  const headers = new Headers();
  if (token) headers.set("cookie", `${SESSION_COOKIE}=${token}`);
  return new NextRequest(new URL(path, "https://al-tomoh.com"), { headers });
}

const isRewriteTo404 = (res: Response) =>
  res.status === 404 && (res.headers.get("x-middleware-rewrite") ?? "").endsWith("/404");
const isNext = (res: Response) => res.headers.get("x-middleware-next") === "1";

beforeEach(() => {
  t = setupTestEnv();
});

describe("middleware — host console", () => {
  it("hides the console (real 404) from visitors without a session", async () => {
    expect(isRewriteTo404(await middleware(req("/host-console")))).toBe(true);
  });

  it("hides the console from a signed-in customer", async () => {
    const id = await createUser(t.db, { email: "c@example.com" });
    const res = await middleware(req("/host-console/books", await sessionFor(id)));
    expect(isRewriteTo404(res)).toBe(true);
  });

  it("hides the console from a suspended admin and from expired / forged sessions", async () => {
    const suspended = await createUser(t.db, { email: "s@example.com", role: "admin", suspended: true });
    expect(isRewriteTo404(await middleware(req("/host-console", await sessionFor(suspended))))).toBe(true);
    const admin = await createUser(t.db, { email: "a@example.com", role: "admin" });
    expect(isRewriteTo404(await middleware(req("/host-console", await sessionFor(admin, -1000))))).toBe(true);
    expect(isRewriteTo404(await middleware(req("/host-console", "forged-token")))).toBe(true);
  });

  it("lets an admin through", async () => {
    const admin = await createUser(t.db, { email: "a@example.com", role: "admin" });
    expect(isNext(await middleware(req("/host-console/books", await sessionFor(admin))))).toBe(true);
  });
});

describe("middleware — account", () => {
  it("sends visitors without a session to the login page", async () => {
    const res = await middleware(req("/account/orders"));
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe("https://al-tomoh.com/login?next=%2Faccount%2Forders");
  });

  it("lets a session cookie through (the layout verifies it)", async () => {
    expect(isNext(await middleware(req("/account", "anything")))).toBe(true);
  });
});
