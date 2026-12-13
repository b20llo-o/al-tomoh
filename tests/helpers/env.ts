import { vi } from "vitest";
import { __setEnvForTests } from "@/lib/db/client";
import { hashPassword } from "@/lib/auth/password";
import { randomToken, sha256Hex } from "@/lib/auth/crypto";
import { SESSION_COOKIE } from "@/lib/auth/session-cookie";
import { createTestD1 } from "./d1";
import { requestState } from "./setup";

export interface SentEmail {
  to: string;
  subject: string;
  html: string;
  text: string;
}

/** Fresh database, empty cookie jar, captured outgoing e-mail. */
export function setupTestEnv() {
  const { d1, raw } = createTestD1();
  const uploads = new Map<string, { body: ArrayBuffer; contentType?: string }>();
  __setEnvForTests({
    DB: d1,
    NEXT_TAG_CACHE_D1: d1,
    BREVO_API_KEY: "test-key",
    IMAGES_BASE_URL: "https://images.al-tomoh.com",
    UPLOAD_PREFIX: "covers/",
    COVERS: {
      put: async (key: string, body: ArrayBuffer, opts?: { httpMetadata?: { contentType?: string } }) => {
        uploads.set(key, { body, contentType: opts?.httpMetadata?.contentType });
        return null;
      },
    } as unknown as R2Bucket,
  } as Partial<CloudflareEnv>);

  requestState.cookies.clear();
  requestState.headers.set("cf-connecting-ip", `203.0.113.${Math.floor(Math.random() * 250)}`);

  const emails: SentEmail[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url).startsWith("https://api.brevo.com/")) {
        const body = JSON.parse(String(init?.body));
        emails.push({ to: body.to[0].email, subject: body.subject, html: body.htmlContent, text: body.textContent });
        return new Response(JSON.stringify({ messageId: "x" }), { status: 201 });
      }
      throw new Error(`unexpected fetch ${url}`);
    })
  );

  return { db: raw, emails, uploads };
}

export async function createUser(
  db: import("node:sqlite").DatabaseSync,
  opts: { email: string; password?: string; role?: "customer" | "admin"; verified?: boolean; suspended?: boolean; passwordHash?: string }
): Promise<string> {
  const id = crypto.randomUUID();
  const hash = opts.passwordHash ?? (await hashPassword(opts.password ?? "correct horse battery"));
  db.prepare(
    "INSERT INTO users (id, email, password_hash, email_verified_at) VALUES (?, ?, ?, ?)"
  ).run(id, opts.email, hash, opts.verified === false ? null : new Date().toISOString());
  db.prepare("INSERT INTO profiles (id, full_name, role, is_suspended) VALUES (?, ?, ?, ?)").run(
    id,
    "Test User",
    opts.role ?? "customer",
    opts.suspended ? 1 : 0
  );
  return id;
}

/** Puts a valid session cookie for `userId` in the jar (as if signed in). */
export async function signInAs(db: import("node:sqlite").DatabaseSync, userId: string) {
  const token = randomToken(32);
  db.prepare("INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, ?)").run(
    await sha256Hex(token),
    userId,
    new Date(Date.now() + 86_400_000).toISOString()
  );
  requestState.cookies.set(SESSION_COOKIE, token);
}

export function signOutLocally() {
  requestState.cookies.clear();
}

export function seedCatalog(db: import("node:sqlite").DatabaseSync) {
  db.prepare("INSERT INTO categories (id, name, slug) VALUES ('cat-a', 'روايات', 'novels')").run();
  db.prepare("INSERT INTO categories (id, name, slug) VALUES ('cat-b', 'تاريخ', 'history')").run();
  const book = (id: string, title: string, slug: string, opts: Partial<Record<string, string | number>> = {}) => {
    db.prepare(
      `INSERT INTO books (id, title, slug, author, category_id, price_usd, price_try, is_visible, is_deleted, gallery, created_at)
       VALUES (?, ?, ?, 'مؤلف', ?, ?, 100, ?, ?, '[]', ?)`
    ).run(
      id,
      title,
      slug,
      (opts.category as string) ?? "cat-a",
      (opts.price as number) ?? 5,
      (opts.visible as number) ?? 1,
      (opts.deleted as number) ?? 0,
      (opts.created as string) ?? new Date().toISOString()
    );
  };
  book("11111111-1111-4111-8111-111111111111", "مئة عام من العزلة", "one-hundred", { created: "2026-01-01T00:00:00.000Z" });
  book("22222222-2222-4222-8222-222222222222", "تاريخ الشام", "sham", { category: "cat-b", created: "2026-01-02T00:00:00.000Z" });
  book("33333333-3333-4333-8333-333333333333", "كتاب مخفي", "hidden", { visible: 0 });
  db.prepare("INSERT INTO book_categories (book_id, category_id, position) VALUES (?, ?, 0)").run("11111111-1111-4111-8111-111111111111", "cat-a");
  db.prepare("INSERT INTO book_categories (book_id, category_id, position) VALUES (?, ?, 1)").run("11111111-1111-4111-8111-111111111111", "cat-b");
  db.prepare("INSERT INTO book_categories (book_id, category_id, position) VALUES (?, ?, 0)").run("22222222-2222-4222-8222-222222222222", "cat-b");
}
