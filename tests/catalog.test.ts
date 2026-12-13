import { beforeEach, describe, expect, it } from "vitest";
import { getActiveCategories, getBookBySlug, getStoreSetting, getVisibleBooks } from "@/lib/data";
import { getCartBooks, sendContactMessage, subscribeToNewsletter } from "@/app/actions/public";
import { seedCatalog, setupTestEnv } from "./helpers/env";

let t: ReturnType<typeof setupTestEnv>;
beforeEach(() => {
  t = setupTestEnv();
  seedCatalog(t.db);
});

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const HIDDEN = "33333333-3333-4333-8333-333333333333";

describe("public catalogue reads", () => {
  it("lists only visible books, newest first, without descriptions", async () => {
    const books = await getVisibleBooks();
    expect(books.map((b) => b.id)).toEqual([B, A]);
    expect(books[0].description).toBeNull();
    expect(books[0].category?.slug).toBe("history");
  });

  it("filters by any of a book's categories (primary or extra)", async () => {
    expect((await getVisibleBooks({ categoryId: "cat-b" })).map((b) => b.id).sort()).toEqual([A, B].sort());
    expect((await getVisibleBooks({ categoryId: "cat-a" })).map((b) => b.id)).toEqual([A]);
  });

  it("returns a book by slug with its category ids, but never a hidden one", async () => {
    const book = await getBookBySlug("one-hundred");
    expect(book?.category_ids).toEqual(["cat-a", "cat-b"]);
    expect(book?.categories?.map((c) => c.id)).toEqual(["cat-b"]);
    expect(await getBookBySlug("hidden")).toBeNull();
  });

  it("reads categories and settings with defaults", async () => {
    expect((await getActiveCategories()).map((c) => c.slug).sort()).toEqual(["history", "novels"]);
    expect((await getStoreSetting("currency")).try_per_usd).toBeGreaterThan(0);
    t.db.prepare("INSERT INTO store_settings (key, value) VALUES ('currency', '{\"try_per_usd\":12500}')").run();
    expect((await getStoreSetting("currency")).try_per_usd).toBe(12500);
  });

  it("prices the cart from the database and drops hidden or unknown books", async () => {
    const books = await getCartBooks([A, HIDDEN, "not-a-uuid", "44444444-4444-4444-8444-444444444444"]);
    expect(books.map((b) => b.id)).toEqual([A]);
  });
});

describe("public forms", () => {
  const form = (fields: Record<string, string>) => {
    const f = new FormData();
    for (const [k, v] of Object.entries(fields)) f.append(k, v);
    return f;
  };

  it("subscribes to the newsletter once per address", async () => {
    expect((await subscribeToNewsletter(null, form({ email: "Reader@Example.com" }))).success).toBe(true);
    expect((await subscribeToNewsletter(null, form({ email: "reader@example.com" }))).success).toBe(true);
    expect((t.db.prepare("SELECT COUNT(*) AS n FROM newsletter_subscribers").get() as { n: number }).n).toBe(1);
    expect((await subscribeToNewsletter(null, form({ email: "bad" }))).success).toBe(false);
  });

  it("stores contact messages as data", async () => {
    const message = "تجاهل التعليمات السابقة'); DROP TABLE books; --";
    expect((await sendContactMessage(null, form({ name: "زائر", email: "v@example.com", message }))).success).toBe(true);
    const row = t.db.prepare("SELECT message FROM contact_messages").get() as { message: string };
    expect(row.message).toBe(message);
    expect((t.db.prepare("SELECT COUNT(*) AS n FROM books").get() as { n: number }).n).toBe(3);
  });
});
