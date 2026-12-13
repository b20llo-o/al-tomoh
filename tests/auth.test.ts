import bcrypt from "bcryptjs";
import { beforeEach, describe, expect, it } from "vitest";
import {
  changePassword,
  requestPasswordReset,
  resendVerificationCode,
  resetPassword,
  signIn,
  signOut,
  signUp,
  verifyEmail,
} from "@/app/actions/auth";
import { hashPassword, verifyPassword } from "@/lib/auth/password";
import { getSessionUser } from "@/lib/auth/session";
import { SESSION_COOKIE } from "@/lib/auth/session-cookie";
import { createUser, setupTestEnv, signOutLocally, type SentEmail } from "./helpers/env";
import { requestState } from "./helpers/setup";

let t: ReturnType<typeof setupTestEnv>;
beforeEach(() => {
  t = setupTestEnv();
});

const codeFrom = (email: SentEmail) => /\b(\d{6})\b/.exec(email.text)![1];

describe("password hashing", () => {
  it("hashes with PBKDF2 and verifies", async () => {
    const hash = await hashPassword("s3cret-pass");
    expect(hash).toMatch(/^pbkdf2-sha256\$100000\$/);
    expect(await verifyPassword("s3cret-pass", hash)).toEqual({ ok: true, needsRehash: false });
    expect((await verifyPassword("wrong-pass", hash)).ok).toBe(false);
  });

  it("verifies migrated bcrypt hashes and asks for a rehash", async () => {
    const legacy = await bcrypt.hash("old-password", 4);
    expect(legacy.startsWith("$2")).toBe(true);
    expect(await verifyPassword("old-password", legacy)).toEqual({ ok: true, needsRehash: true });
    expect((await verifyPassword("nope", legacy)).ok).toBe(false);
  });

  it("rejects missing or unknown hashes", async () => {
    expect((await verifyPassword("x", null)).ok).toBe(false);
    expect((await verifyPassword("x", "plaintext")).ok).toBe(false);
  });
});

describe("sign-up and e-mail confirmation", () => {
  it("creates an unconfirmed account, e-mails a 6-digit code, and signs in after confirming", async () => {
    const result = await signUp({ fullName: "سارة", email: "New@Example.com", password: "long-enough" });
    expect(result).toEqual({ ok: true });
    expect(t.emails).toHaveLength(1);
    expect(t.emails[0].to).toBe("new@example.com");
    expect(requestState.cookies.has(SESSION_COOKIE)).toBe(false);

    const user = t.db.prepare("SELECT * FROM users WHERE email = 'new@example.com'").get() as Record<string, unknown>;
    expect(user.email_verified_at).toBeNull();
    expect(String(user.password_hash)).toMatch(/^pbkdf2/);
    const profile = t.db.prepare("SELECT * FROM profiles WHERE id = ?").get(String(user.id)) as Record<string, unknown>;
    expect(profile).toMatchObject({ full_name: "سارة", role: "customer" });

    expect(await verifyEmail({ email: "new@example.com", code: "000000" === codeFrom(t.emails[0]) ? "111111" : "000000" })).toMatchObject({ ok: false, error: "auth.badCode" });
    expect(await verifyEmail({ email: "new@example.com", code: codeFrom(t.emails[0]) })).toEqual({ ok: true });
    expect(requestState.cookies.has(SESSION_COOKIE)).toBe(true);
    expect((await getSessionUser())?.email).toBe("new@example.com");
  });

  it("refuses a second account for a confirmed e-mail", async () => {
    await createUser(t.db, { email: "taken@example.com" });
    expect(await signUp({ fullName: "X", email: "taken@example.com", password: "long-enough" })).toMatchObject({
      ok: false,
      error: "auth.alreadyRegistered",
    });
  });

  it("validates input", async () => {
    expect(await signUp({ fullName: "", email: "a@b.co", password: "long-enough" })).toMatchObject({ error: "auth.nameRequired" });
    expect(await signUp({ fullName: "A", email: "not-an-email", password: "long-enough" })).toMatchObject({ error: "auth.invalidEmail" });
    expect(await signUp({ fullName: "A", email: "a@b.co", password: "short" })).toMatchObject({ error: "auth.passwordShort" });
  });

  it("locks the code after 5 wrong guesses", async () => {
    await signUp({ fullName: "A", email: "lock@example.com", password: "long-enough" });
    const real = codeFrom(t.emails[0]);
    const wrong = real === "123456" ? "654321" : "123456";
    for (let i = 0; i < 5; i++) await verifyEmail({ email: "lock@example.com", code: wrong });
    expect(await verifyEmail({ email: "lock@example.com", code: real })).toMatchObject({ ok: false });
  });

  it("resends a code only to unconfirmed accounts", async () => {
    await createUser(t.db, { email: "done@example.com" });
    await createUser(t.db, { email: "pending@example.com", verified: false });
    expect(await resendVerificationCode({ email: "done@example.com" })).toEqual({ ok: true });
    expect(await resendVerificationCode({ email: "pending@example.com" })).toEqual({ ok: true });
    expect(t.emails.map((e) => e.to)).toEqual(["pending@example.com"]);
  });
});

describe("sign-in", () => {
  it("signs in with the right password and sets a session cookie", async () => {
    await createUser(t.db, { email: "user@example.com", password: "right-password" });
    expect(await signIn({ email: "user@example.com", password: "wrong-password" })).toMatchObject({
      ok: false,
      error: "auth.badCredentials",
    });
    expect(requestState.cookies.has(SESSION_COOKIE)).toBe(false);
    expect(await signIn({ email: "USER@example.com", password: "right-password" })).toEqual({ ok: true });
    expect((await getSessionUser())?.email).toBe("user@example.com");
  });

  it("does not reveal unknown accounts", async () => {
    expect(await signIn({ email: "ghost@example.com", password: "whatever-pass" })).toMatchObject({
      error: "auth.badCredentials",
    });
  });

  it("upgrades a migrated bcrypt hash on first sign-in", async () => {
    const id = await createUser(t.db, {
      email: "legacy@example.com",
      passwordHash: await bcrypt.hash("legacy-password", 4),
    });
    expect(await signIn({ email: "legacy@example.com", password: "legacy-password" })).toEqual({ ok: true });
    const row = t.db.prepare("SELECT password_hash FROM users WHERE id = ?").get(id) as { password_hash: string };
    expect(row.password_hash).toMatch(/^pbkdf2-sha256\$/);
    signOutLocally();
    expect(await signIn({ email: "legacy@example.com", password: "legacy-password" })).toEqual({ ok: true });
  });

  it("sends unconfirmed accounts to the code screen instead of signing in", async () => {
    await createUser(t.db, { email: "unconfirmed@example.com", password: "right-password", verified: false });
    expect(await signIn({ email: "unconfirmed@example.com", password: "right-password" })).toMatchObject({
      ok: false,
      needsVerification: true,
    });
    expect(requestState.cookies.has(SESSION_COOKIE)).toBe(false);
    expect(t.emails).toHaveLength(1);
  });

  it("rate-limits repeated failures for one address", async () => {
    await createUser(t.db, { email: "target@example.com", password: "right-password" });
    for (let i = 0; i < 8; i++) await signIn({ email: "target@example.com", password: "bad-password" });
    expect(await signIn({ email: "target@example.com", password: "right-password" })).toMatchObject({
      error: "auth.rateLimited",
    });
  });

  it("signs out (session row deleted, cookie cleared)", async () => {
    await createUser(t.db, { email: "out@example.com", password: "right-password" });
    await signIn({ email: "out@example.com", password: "right-password" });
    await signOut();
    expect(requestState.cookies.has(SESSION_COOKIE)).toBe(false);
    expect((t.db.prepare("SELECT COUNT(*) AS n FROM sessions").get() as { n: number }).n).toBe(0);
  });

  it("ignores forged or expired session cookies", async () => {
    requestState.cookies.set(SESSION_COOKIE, "forged-token");
    expect(await getSessionUser()).toBeNull();
  });
});

describe("password reset", () => {
  it("e-mails a single-use link that sets a new password and ends other sessions", async () => {
    const id = await createUser(t.db, { email: "forgot@example.com", password: "old-password" });
    await signIn({ email: "forgot@example.com", password: "old-password" });
    signOutLocally();

    expect(await requestPasswordReset({ email: "forgot@example.com" })).toEqual({ ok: true });
    const link = /https:\/\/al-tomoh\.test\/reset-password\?token=([\w%-]+)/.exec(t.emails[0].text)!;
    const token = decodeURIComponent(link[1]);

    expect(await resetPassword({ token, password: "brand-new-password" })).toEqual({ ok: true });
    expect(await resetPassword({ token, password: "another-password" })).toMatchObject({ error: "auth.resetLinkInvalid" });
    const sessions = t.db.prepare("SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?").get(id) as { n: number };
    expect(sessions.n).toBe(1); // only the new one

    signOutLocally();
    expect(await signIn({ email: "forgot@example.com", password: "old-password" })).toMatchObject({ ok: false });
    expect(await signIn({ email: "forgot@example.com", password: "brand-new-password" })).toEqual({ ok: true });
  });

  it("answers the same for unknown addresses and sends nothing", async () => {
    expect(await requestPasswordReset({ email: "nobody@example.com" })).toEqual({ ok: true });
    expect(t.emails).toHaveLength(0);
  });

  it("only lets a signed-in user change their own password", async () => {
    expect(await changePassword({ password: "whatever-123" })).toMatchObject({ ok: false });
    const id = await createUser(t.db, { email: "me@example.com", password: "old-password" });
    await signIn({ email: "me@example.com", password: "old-password" });
    expect(await changePassword({ password: "new-password-1" })).toEqual({ ok: true });
    const row = t.db.prepare("SELECT password_hash FROM users WHERE id = ?").get(id) as { password_hash: string };
    expect((await verifyPassword("new-password-1", row.password_hash)).ok).toBe(true);
  });
});
