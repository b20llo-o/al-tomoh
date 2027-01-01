"use server";

import { revalidatePath, revalidateTag } from "next/cache";
import { redirect } from "next/navigation";
import { after } from "next/server";
import { getAuthContext, type AuthContext } from "@/lib/auth/guards";
import { all, batch, isUniqueViolation, newId, nowIso, run, stmt } from "@/lib/db/client";
import { createTimer } from "@/lib/timing";
import { getTryPerUsd } from "@/lib/data";
import { ADMIN_PATH } from "@/lib/defaults";
import { booksListReturn } from "@/lib/admin-return";
import { slugify } from "@/lib/utils";
import type {
  SiteContentKey,
  StoreSettingsKey,
} from "@/lib/types";

export interface AdminResult {
  success: boolean;
  message: string;
}

/** The caller's verified context. Every mutation checks `isAdmin` on it first. */
async function requireAdmin(): Promise<AuthContext> {
  return getAuthContext();
}

/**
 * Records an admin action. Reuses the caller's already-verified context (it
 * used to re-run the whole auth check, two more round trips) and is meant to
 * be scheduled with `after()` so it never delays the response.
 */
async function logActivity(
  ctx: AuthContext,
  action: string,
  entity: string,
  entityId: string | null,
  details?: Record<string, unknown>
) {
  if (!ctx.isAdmin || !ctx.userId) return;
  try {
    await run(
      "INSERT INTO activity_logs (id, admin_id, action, entity, entity_id, details, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      newId(),
      ctx.userId,
      action,
      entity,
      entityId,
      details ? JSON.stringify(details) : null,
      nowIso()
    );
  } catch (err) {
    console.error("activity_log insert failed", err);
  }
}

const DENIED: AdminResult = {
  success: false,
  message: "You are not authorized to perform this action.",
};

/**
 * Slugs are generated from the title/name, so two records can easily want the
 * same one. Find a free variant ("title", "title-2", "title-3", …) instead of
 * failing the save with a duplicate-key error. `currentId` is excluded so a
 * record keeps its own slug when edited.
 */
async function uniqueSlug(
  table: "books" | "categories",
  base: string,
  currentId: string | null
): Promise<string> {
  const root = base || "item";
  // One round trip: fetch the root and every "root-N" variant, then pick the
  // first free one locally. Not LIKE: D1 rejects LIKE patterns over 50 bytes
  // ("LIKE or GLOB pattern too complex"), and an Arabic title passes that at
  // about 25 letters, which made such books impossible to save.
  const rows = await all<{ slug: string }>(
    table === "books"
      ? "SELECT slug FROM books WHERE (slug = ?1 OR substr(slug, 1, length(?1) + 1) = ?1 || '-') AND id <> ?2 LIMIT 1000"
      : "SELECT slug FROM categories WHERE (slug = ?1 OR substr(slug, 1, length(?1) + 1) = ?1 || '-') AND id <> ?2 LIMIT 1000",
    root,
    currentId ?? ""
  );
  const taken = new Set(rows.map((r) => r.slug));
  if (!taken.has(root)) return root;
  for (let n = 2; n < 1000; n++) {
    const candidate = `${root}-${n}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `${root}-${Date.now()}`;
}

// ── Books ──────────────────────────────────────────────────────────────

/**
 * Books are priced in USD. The Syrian Pound amount is derived from the
 * exchange rate set in the host console; we also store it in `price_try` as a
 * snapshot so search can filter and sort by price at the database level.
 */
function parseBookForm(formData: FormData, sypPerUsd: number) {
  const title = String(formData.get("title") ?? "").trim();
  const priceUsd = Number(formData.get("price_usd"));
  const galleryRaw = String(formData.get("gallery") ?? "").trim();

  // Multi-category: all checked category ids; the first is the primary.
  const categoryIds = formData
    .getAll("category_ids")
    .map((v) => String(v).trim())
    .filter(Boolean);
  const primaryCategory =
    String(formData.get("category_id") ?? "").trim() || categoryIds[0] || null;

  return {
    title,
    title_en: String(formData.get("title_en") ?? "").trim() || null,
    slug: slugify(title),
    author: String(formData.get("author") ?? "").trim(),
    author_en: String(formData.get("author_en") ?? "").trim() || null,
    publisher: String(formData.get("publisher") ?? "").trim() || null,
    publisher_en: String(formData.get("publisher_en") ?? "").trim() || null,
    description: String(formData.get("description") ?? "").trim() || null,
    description_en: String(formData.get("description_en") ?? "").trim() || null,
    category_id: primaryCategory,
    category_ids: categoryIds,
    price_usd: Number.isFinite(priceUsd) && priceUsd > 0 ? priceUsd : 0,
    // SYP snapshot derived from the configured rate (kept for search/sorting).
    price_try:
      Number.isFinite(priceUsd) && priceUsd > 0 ? Math.round(priceUsd * sypPerUsd) : 0,
    discount_percent: Math.min(95, Math.max(0, Math.round(Number(formData.get("discount_percent")) || 0))),
    pages: formData.get("pages") ? Number(formData.get("pages")) : null,
    language: String(formData.get("language") ?? "").trim() || null,
    publication_year: formData.get("publication_year")
      ? Number(formData.get("publication_year"))
      : null,
    stock: Number(formData.get("stock")) || 0,
    is_featured: formData.get("is_featured") === "on",
    is_bestseller: formData.get("is_bestseller") === "on",
    is_new_arrival: formData.get("is_new_arrival") === "on",
    is_visible: formData.get("is_visible") === "on",
    cover_url: String(formData.get("cover_url") ?? "").trim() || null,
    gallery: galleryRaw
      ? galleryRaw.split(/[\n,]/).map((s) => s.trim()).filter(Boolean)
      : [],
  };
}

export async function saveBook(
  _prev: AdminResult | null,
  formData: FormData
): Promise<AdminResult> {
  const timer = createTimer("saveBook");
  const id = String(formData.get("id") ?? "").trim();

  // Auth and the exchange rate are independent: fetch them together.
  const [ctx, sypPerUsd] = await Promise.all([requireAdmin(), getTryPerUsd()]);
  timer.mark("auth+rate");
  if (!ctx.isAdmin) return DENIED;

  const payload = parseBookForm(formData, sypPerUsd);
  if (!payload.title || !payload.author || !payload.slug) {
    return { success: false, message: "Title, author, and slug are required." };
  }
  if (payload.price_usd <= 0) {
    return { success: false, message: "Please enter a valid USD price." };
  }
  payload.slug = await uniqueSlug("books", payload.slug, id || null);
  timer.mark("slug");

  const bookId = id || newId();
  const { category_ids: categoryIds, gallery, ...columns } = payload;
  const values: Record<string, string | number | null> = {
    ...Object.fromEntries(
      Object.entries(columns).map(([k, v]) => [k, typeof v === "boolean" ? (v ? 1 : 0) : v])
    ),
    gallery: JSON.stringify(gallery),
    updated_at: nowIso(),
  };
  const names = Object.keys(values);
  const write = id
    ? stmt(
        `UPDATE books SET ${names.map((n) => `${n} = ?`).join(", ")} WHERE id = ?`,
        ...names.map((n) => values[n]),
        id
      )
    : stmt(
        `INSERT INTO books (id, ${names.join(", ")}, created_at) VALUES (?, ${names.map(() => "?").join(", ")}, ?)`,
        bookId,
        ...names.map((n) => values[n]),
        values.updated_at
      );

  // The primary category is always part of the book's category set.
  const allCategories = [...new Set([payload.category_id, ...categoryIds].filter(Boolean))] as string[];
  try {
    // One transaction: the book row and its category links.
    await batch([
      write,
      stmt("DELETE FROM book_categories WHERE book_id = ?", bookId),
      ...allCategories.map((categoryId, position) =>
        stmt(
          "INSERT INTO book_categories (book_id, category_id, position) VALUES (?, ?, ?)",
          bookId,
          categoryId,
          position
        )
      ),
    ]);
  } catch (err) {
    return { success: false, message: humanizeError(err) };
  }
  timer.mark("write");

  after(() => logActivity(ctx, id ? "update" : "create", "book", bookId, { title: payload.title }));
  revalidateTag("books");
  timer.done({ op: id ? "update" : "create", images: payload.gallery.length + (payload.cover_url ? 1 : 0) });

  // Redirecting from the server renders the list in this same response; the
  // client used to push + refresh, which loaded the whole catalogue twice.
  // Go back to the list page the admin came from, not page 1.
  redirect(booksListReturn(formData.get("return_to")));
}

export async function setBookVisibility(formData: FormData): Promise<void> {
  const ctx = await requireAdmin();
  if (!ctx.isAdmin) return;
  const id = String(formData.get("id") ?? "").trim();
  const visible = formData.get("visible") === "true";
  if (!id) return;
  await run("UPDATE books SET is_visible = ?, updated_at = ? WHERE id = ?", visible ? 1 : 0, nowIso(), id);
  after(() => logActivity(ctx, visible ? "show" : "hide", "book", id));
  revalidateTag("books");
  revalidatePath(`${ADMIN_PATH}/books`);
}

export async function softDeleteBook(formData: FormData): Promise<void> {
  const ctx = await requireAdmin();
  if (!ctx.isAdmin) return;
  const id = String(formData.get("id") ?? "").trim();
  const restore = formData.get("restore") === "true";
  if (!id) return;
  await run(
    "UPDATE books SET is_deleted = ?, is_visible = ?, updated_at = ? WHERE id = ?",
    restore ? 0 : 1,
    restore ? 1 : 0,
    nowIso(),
    id
  );
  after(() => logActivity(ctx, restore ? "restore" : "delete", "book", id));
  revalidateTag("books");
  revalidatePath(`${ADMIN_PATH}/books`);
}

// ── Categories ─────────────────────────────────────────────────────────

export async function saveCategory(
  _prev: AdminResult | null,
  formData: FormData
): Promise<AdminResult> {
  const ctx = await requireAdmin();
  if (!ctx.isAdmin) return DENIED;

  const id = String(formData.get("id") ?? "").trim();
  const name = String(formData.get("name") ?? "").trim();
  if (!name) return { success: false, message: "Category name is required." };

  const payload = {
    name,
    name_en: String(formData.get("name_en") ?? "").trim() || null,
    slug: await uniqueSlug("categories", slugify(name), id || null),
    description: String(formData.get("description") ?? "").trim() || null,
    description_en: String(formData.get("description_en") ?? "").trim() || null,
    sort_order: Number(formData.get("sort_order")) || 0,
    is_active: formData.get("is_active") === "on" ? 1 : 0,
  };

  const names = Object.keys(payload) as (keyof typeof payload)[];
  try {
    if (id) {
      await run(
        `UPDATE categories SET ${names.map((n) => `${n} = ?`).join(", ")} WHERE id = ?`,
        ...names.map((n) => payload[n]),
        id
      );
    } else {
      await run(
        `INSERT INTO categories (id, ${names.join(", ")}, created_at) VALUES (?, ${names.map(() => "?").join(", ")}, ?)`,
        newId(),
        ...names.map((n) => payload[n]),
        nowIso()
      );
    }
  } catch (err) {
    return { success: false, message: humanizeError(err) };
  }

  after(() => logActivity(ctx, id ? "update" : "create", "category", id || null, { name }));
  revalidateTag("categories");
  revalidateTag("books");
  revalidatePath(`${ADMIN_PATH}/categories`);
  return { success: true, message: "Category saved." };
}

export async function deleteCategory(formData: FormData): Promise<void> {
  const ctx = await requireAdmin();
  if (!ctx.isAdmin) return;
  const id = String(formData.get("id") ?? "").trim();
  if (!id) return;
  // books.category_id is set to NULL and the category links are removed (FKs).
  await run("DELETE FROM categories WHERE id = ?", id);
  after(() => logActivity(ctx, "delete", "category", id));
  revalidateTag("categories");
  revalidateTag("books");
  revalidatePath(`${ADMIN_PATH}/categories`);
}

// ── Customers ──────────────────────────────────────────────────────────

export async function setUserSuspended(formData: FormData): Promise<void> {
  const ctx = await requireAdmin();
  if (!ctx.isAdmin) return;
  const id = String(formData.get("id") ?? "").trim();
  const suspend = formData.get("suspend") === "true";
  if (!id || id === ctx.userId) return; // never suspend yourself
  await run("UPDATE profiles SET is_suspended = ? WHERE id = ?", suspend ? 1 : 0, id);
  after(() => logActivity(ctx, suspend ? "suspend" : "reinstate", "user", id));
  revalidatePath(`${ADMIN_PATH}/customers`);
}

// ── Content & settings ─────────────────────────────────────────────────

/**
 * Save a content block. `rowKey` is the storage key: the block key for Arabic
 * (e.g. "about_page") or the block key + "__en" for English (e.g.
 * "about_page__en"). This lets each page block hold both languages.
 */
export async function saveSiteContent(
  rowKey: string,
  value: unknown
): Promise<AdminResult> {
  const ctx = await requireAdmin();
  if (!ctx.isAdmin) return DENIED;
  if (!/^[a-z_]{1,40}(__en)?$/.test(rowKey)) return { success: false, message: "Unknown content block." };

  try {
    await run(
      `INSERT INTO site_content (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      rowKey,
      JSON.stringify(value ?? {}),
      nowIso()
    );
  } catch (err) {
    return { success: false, message: humanizeError(err) };
  }

  after(() => logActivity(ctx, "update", "site_content", rowKey));
  revalidateTag("content");
  revalidatePath("/", "layout");
  return { success: true, message: "Content saved." };
}

export async function saveStoreSetting(
  key: StoreSettingsKey,
  value: unknown
): Promise<AdminResult> {
  const ctx = await requireAdmin();
  if (!ctx.isAdmin) return DENIED;
  if (!/^[a-z_]{1,40}$/.test(key)) return { success: false, message: "Unknown setting." };

  try {
    await run(
      `INSERT INTO store_settings (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      key,
      JSON.stringify(value ?? {}),
      nowIso()
    );
  } catch (err) {
    return { success: false, message: humanizeError(err) };
  }

  // Prices shown in the store are always derived from USD × the current rate,
  // so changing the rate re-prices the catalogue with no per-book writes.
  if (key === "currency") revalidateTag("books");

  after(() => logActivity(ctx, "update", "store_settings", key));
  revalidateTag("settings");
  revalidatePath("/", "layout");
  return { success: true, message: "Settings saved." };
}

// ── Testimonials ───────────────────────────────────────────────────────

export async function saveTestimonial(formData: FormData): Promise<void> {
  const ctx = await requireAdmin();
  if (!ctx.isAdmin) return;

  const id = String(formData.get("id") ?? "").trim();
  const payload = {
    name: String(formData.get("name") ?? "").trim(),
    role: String(formData.get("role") ?? "").trim() || null,
    message: String(formData.get("message") ?? "").trim(),
    is_visible: formData.get("is_visible") === "on" ? 1 : 0,
    sort_order: Number(formData.get("sort_order")) || 0,
  };
  if (!payload.name || !payload.message) return;

  if (id) {
    await run(
      "UPDATE testimonials SET name = ?, role = ?, message = ?, is_visible = ?, sort_order = ? WHERE id = ?",
      payload.name,
      payload.role,
      payload.message,
      payload.is_visible,
      payload.sort_order,
      id
    );
  } else {
    await run(
      "INSERT INTO testimonials (id, name, role, message, is_visible, sort_order) VALUES (?, ?, ?, ?, ?, ?)",
      newId(),
      payload.name,
      payload.role,
      payload.message,
      payload.is_visible,
      payload.sort_order
    );
  }

  after(() => logActivity(ctx, id ? "update" : "create", "testimonial", id || null));
  revalidateTag("content");
  revalidatePath(`${ADMIN_PATH}/content`);
}

export async function deleteTestimonial(formData: FormData): Promise<void> {
  const ctx = await requireAdmin();
  if (!ctx.isAdmin) return;
  const id = String(formData.get("id") ?? "").trim();
  if (!id) return;
  await run("DELETE FROM testimonials WHERE id = ?", id);
  after(() => logActivity(ctx, "delete", "testimonial", id));
  revalidateTag("content");
  revalidatePath(`${ADMIN_PATH}/content`);
}

function humanizeError(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  if (isUniqueViolation(err) && /slug/i.test(message)) {
    return "That slug is already in use. Please choose another.";
  }
  if (isUniqueViolation(err)) return "A record with these details already exists.";
  if (/FOREIGN KEY/i.test(message)) return "A selected category no longer exists. Reload the page.";
  console.error("admin write failed", message);
  return "Could not save. Please try again.";
}
