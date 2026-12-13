import { beforeEach, describe, expect, it } from "vitest";
import {
  deleteCategory,
  saveBook,
  saveCategory,
  saveSiteContent,
  saveStoreSetting,
  setBookVisibility,
  setUserSuspended,
  softDeleteBook,
} from "@/app/actions/admin";
import { deleteAddress, removeFromWishlist, saveAddress, toggleWishlist, updateProfile } from "@/app/actions/account";
import { getAdminBooks, getAllCustomers, getDashboardStats, getActivityLogs } from "@/lib/admin-data";
import { getMyAddresses, getMyOrder, getMyWishlistBooks } from "@/lib/account-data";
import { POST as upload } from "@/app/api/admin/upload/route";
import { createUser, seedCatalog, setupTestEnv, signInAs, signOutLocally } from "./helpers/env";
import { NextRequest } from "next/server";

let t: ReturnType<typeof setupTestEnv>;
let adminId: string;
let aliceId: string;
let bobId: string;

beforeEach(async () => {
  t = setupTestEnv();
  seedCatalog(t.db);
  adminId = await createUser(t.db, { email: "admin@example.com", role: "admin" });
  aliceId = await createUser(t.db, { email: "alice@example.com" });
  bobId = await createUser(t.db, { email: "bob@example.com" });
});

const BOOK = "11111111-1111-4111-8111-111111111111";
const form = (fields: Record<string, string | string[]>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) for (const one of [v].flat()) f.append(k, one);
  return f;
};
const count = (sql: string, ...p: string[]) => (t.db.prepare(sql).get(...p) as { n: number }).n;
const isRedirect = (e: unknown) => String((e as { digest?: string }).digest ?? "").startsWith("NEXT_REDIRECT");

describe("admin actions are refused to everyone but admins", () => {
  const attempts = async () => {
    const results = [
      await saveCategory(null, form({ name: "مخترق", is_active: "on" })),
      await saveSiteContent("homepage", { hero_title: "hacked" }),
      await saveStoreSetting("currency", { try_per_usd: 1 }),
    ];
    await setBookVisibility(form({ id: BOOK, visible: "false" }));
    await softDeleteBook(form({ id: BOOK }));
    await deleteCategory(form({ id: "cat-b" }));
    await setUserSuspended(form({ id: aliceId, suspend: "true" }));
    return results;
  };

  const assertUntouched = () => {
    expect(count("SELECT COUNT(*) AS n FROM categories")).toBe(2);
    expect(count("SELECT COUNT(*) AS n FROM site_content")).toBe(0);
    expect(count("SELECT COUNT(*) AS n FROM store_settings")).toBe(0);
    expect(count("SELECT COUNT(*) AS n FROM books WHERE id = ? AND is_visible = 1 AND is_deleted = 0", BOOK)).toBe(1);
    expect(count("SELECT COUNT(*) AS n FROM profiles WHERE id = ? AND is_suspended = 1", aliceId)).toBe(0);
  };

  it("anonymous visitors", async () => {
    for (const r of await attempts()) expect(r.success).toBe(false);
    expect((await saveBook(null, form({ title: "X", author: "Y", price_usd: "3" }))).success).toBe(false);
    assertUntouched();
  });

  it("signed-in customers", async () => {
    await signInAs(t.db, aliceId);
    for (const r of await attempts()) expect(r.success).toBe(false);
    expect((await saveBook(null, form({ title: "X", author: "Y", price_usd: "3" }))).success).toBe(false);
    assertUntouched();
  });

  it("suspended admins", async () => {
    const suspended = await createUser(t.db, { email: "old-admin@example.com", role: "admin", suspended: true });
    await signInAs(t.db, suspended);
    for (const r of await attempts()) expect(r.success).toBe(false);
    assertUntouched();
  });

  it("admin-only reads throw for customers and anonymous visitors", async () => {
    for (const read of [getDashboardStats, () => getAdminBooks({}), getAllCustomers, () => getActivityLogs()]) {
      await expect(read()).rejects.toThrow();
    }
    await signInAs(t.db, aliceId);
    for (const read of [getDashboardStats, () => getAdminBooks({}), getAllCustomers, () => getActivityLogs()]) {
      await expect(read()).rejects.toThrow(/forbidden/);
    }
  });

  it("the image upload endpoint rejects non-admins", async () => {
    const body = new FormData();
    body.append("file", new File([new Uint8Array([1, 2, 3])], "x.webp", { type: "image/webp" }));
    const req = () =>
      new NextRequest("https://al-tomoh.test/api/admin/upload", {
        method: "POST",
        body,
        headers: { origin: "https://al-tomoh.test", host: "al-tomoh.test" },
      });
    expect((await upload(req())).status).toBe(403);
    await signInAs(t.db, aliceId);
    expect((await upload(req())).status).toBe(403);
    expect(t.uploads.size).toBe(0);
  });
});

describe("admins can manage the store", () => {
  beforeEach(async () => {
    await signInAs(t.db, adminId);
  });

  it("creates and edits a book with several categories in one transaction", async () => {
    let redirected = false;
    try {
      await saveBook(
        null,
        form({
          title: "كتاب جديد",
          author: "كاتب",
          price_usd: "4.5",
          category_ids: ["cat-a", "cat-b"],
          gallery: "https://images.al-tomoh.com/covers/a.webp\nhttps://images.al-tomoh.com/covers/b.webp",
          is_visible: "on",
        })
      );
    } catch (e) {
      redirected = isRedirect(e);
    }
    expect(redirected).toBe(true);
    const book = t.db.prepare("SELECT * FROM books WHERE title = 'كتاب جديد'").get() as Record<string, unknown>;
    expect(book).toMatchObject({ category_id: "cat-a", price_usd: 4.5, is_visible: 1 });
    expect(JSON.parse(String(book.gallery))).toHaveLength(2);
    expect(count("SELECT COUNT(*) AS n FROM book_categories WHERE book_id = ?", String(book.id))).toBe(2);

    // Edit: drop a category; the slug is unique and kept.
    try {
      await saveBook(null, form({ id: String(book.id), title: "كتاب جديد", author: "كاتب", price_usd: "6", category_ids: ["cat-b"] }));
    } catch (e) {
      expect(isRedirect(e)).toBe(true);
    }
    expect(count("SELECT COUNT(*) AS n FROM book_categories WHERE book_id = ?", String(book.id))).toBe(1);
    expect((t.db.prepare("SELECT slug FROM books WHERE id = ?").get(String(book.id)) as { slug: string }).slug).toBe(String(book.slug));
  });

  it("gives duplicate titles distinct slugs", async () => {
    for (let i = 0; i < 2; i++) {
      try {
        await saveBook(null, form({ title: "Same Title", author: "A", price_usd: "2", category_ids: ["cat-a"] }));
      } catch {
        /* redirect */
      }
    }
    const slugs = (t.db.prepare("SELECT slug FROM books WHERE title = 'Same Title' ORDER BY slug").all() as { slug: string }[]).map((r) => r.slug);
    expect(slugs).toEqual(["same-title", "same-title-2"]);
  });

  it("logs admin activity", async () => {
    await setBookVisibility(form({ id: BOOK, visible: "false" }));
    await new Promise((r) => setTimeout(r, 10));
    expect(count("SELECT COUNT(*) AS n FROM activity_logs WHERE admin_id = ? AND action = 'hide'", adminId)).toBe(1);
  });

  it("never suspends itself", async () => {
    await setUserSuspended(form({ id: adminId, suspend: "true" }));
    expect(count("SELECT COUNT(*) AS n FROM profiles WHERE id = ? AND is_suspended = 1", adminId)).toBe(0);
    await setUserSuspended(form({ id: bobId, suspend: "true" }));
    expect(count("SELECT COUNT(*) AS n FROM profiles WHERE id = ? AND is_suspended = 1", bobId)).toBe(1);
  });

  it("lists customers with their e-mails", async () => {
    const customers = await getAllCustomers();
    expect(customers.map((c) => c.email).sort()).toEqual(["admin@example.com", "alice@example.com", "bob@example.com"]);
  });

  it("uploads images to R2 and returns the public URL", async () => {
    const body = new FormData();
    body.append("file", new File([new Uint8Array([1, 2, 3])], "x.webp", { type: "image/webp" }));
    const res = await upload(
      new NextRequest("https://al-tomoh.test/api/admin/upload", {
        method: "POST",
        body,
        headers: { origin: "https://al-tomoh.test", host: "al-tomoh.test" },
      })
    );
    expect(res.status).toBe(200);
    const { url } = (await res.json()) as { url: string };
    expect(url).toMatch(/^https:\/\/images\.al-tomoh\.com\/covers\/\d+-[0-9a-f]{8}\.webp$/);
    expect(t.uploads.size).toBe(1);
  });
});

describe("customers only ever see and change their own data", () => {
  beforeEach(() => {
    t.db.prepare(
      `INSERT INTO addresses (id, user_id, full_name, phone, country, city, address_line) VALUES ('addr-bob', ?, 'Bob', '1', 'TR', 'Istanbul', 'Street 1')`
    ).run(bobId);
    t.db.prepare(
      `INSERT INTO orders (id, order_number, user_id, shipping_full_name, shipping_phone, shipping_country, shipping_city, shipping_address_line)
       VALUES ('order-bob', 'A-1', ?, 'Bob', '1', 'TR', 'Istanbul', 'Street 1')`
    ).run(bobId);
    t.db.prepare("INSERT INTO wishlists (id, user_id, book_id) VALUES ('w-bob', ?, ?)").run(bobId, BOOK);
  });

  it("cannot read another customer's address, order or wishlist", async () => {
    await signInAs(t.db, aliceId);
    expect(await getMyAddresses()).toEqual([]);
    expect(await getMyOrder("order-bob")).toBeNull();
    expect(await getMyWishlistBooks()).toEqual([]);
  });

  it("cannot edit or delete another customer's address", async () => {
    await signInAs(t.db, aliceId);
    await deleteAddress(form({ id: "addr-bob" }));
    await saveAddress(
      null,
      form({ id: "addr-bob", full_name: "Hacked", phone: "2", country: "X", city: "Y", address_line: "Z" })
    );
    const row = t.db.prepare("SELECT full_name, user_id FROM addresses WHERE id = 'addr-bob'").get() as Record<string, string>;
    expect(row).toEqual({ full_name: "Bob", user_id: bobId });
  });

  it("cannot remove another customer's wishlist entry", async () => {
    await signInAs(t.db, aliceId);
    await removeFromWishlist(form({ book_id: BOOK }));
    expect(count("SELECT COUNT(*) AS n FROM wishlists WHERE user_id = ?", bobId)).toBe(1);
  });

  it("updates only its own profile", async () => {
    await signInAs(t.db, aliceId);
    expect((await updateProfile(null, form({ full_name: "Alice A.", phone: "5" }))).success).toBe(true);
    expect((t.db.prepare("SELECT full_name FROM profiles WHERE id = ?").get(bobId) as { full_name: string }).full_name).toBe("Test User");
  });

  it("manages its own wishlist and addresses", async () => {
    await signInAs(t.db, aliceId);
    expect(await toggleWishlist(BOOK, true)).toEqual({ ok: true, wishlisted: true });
    expect((await getMyWishlistBooks()).map((b) => b.id)).toEqual([BOOK]);
    // Hidden books cannot be wishlisted.
    await toggleWishlist("33333333-3333-4333-8333-333333333333", true);
    expect(count("SELECT COUNT(*) AS n FROM wishlists WHERE user_id = ?", aliceId)).toBe(1);

    await saveAddress(null, form({ full_name: "Alice", phone: "1", country: "TR", city: "Bursa", address_line: "Home 1", is_default: "on" }));
    await saveAddress(null, form({ full_name: "Alice", phone: "1", country: "TR", city: "Izmir", address_line: "Work 1", is_default: "on" }));
    const mine = await getMyAddresses();
    expect(mine).toHaveLength(2);
    expect(mine.filter((a) => a.is_default)).toHaveLength(1);
  });

  it("asks anonymous visitors to sign in for the wishlist", async () => {
    signOutLocally();
    expect(await toggleWishlist(BOOK, true)).toEqual({ ok: false, signIn: true });
    await expect(getMyAddresses()).rejects.toThrow();
  });
});
