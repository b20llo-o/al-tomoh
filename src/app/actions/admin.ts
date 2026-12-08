"use server";

import { revalidatePath, revalidateTag } from "next/cache";
import { redirect } from "next/navigation";
import { after } from "next/server";
import { getAuthContext, type AuthContext } from "@/lib/auth-context";
import { createTimer } from "@/lib/timing";
import { getTryPerUsd } from "@/lib/data";
import { ADMIN_PATH } from "@/lib/defaults";
import { slugify } from "@/lib/utils";
import type {
  SiteContentKey,
  StoreSettingsKey,
} from "@/lib/types";

export interface AdminResult {
  success: boolean;
  message: string;
}

/** Verifies the caller is a non-suspended admin. Every mutation goes through this. */
async function requireAdmin() {
  const ctx = await getAuthContext();
  return { ...ctx, user: ctx.userId ? { id: ctx.userId } : null };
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
  const { error } = await ctx.supabase.from("activity_logs").insert({
    admin_id: ctx.userId,
    action,
    entity,
    entity_id: entityId,
    details: details ?? null,
  });
  if (error) console.error("activity_log insert failed", error.message);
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
  supabase: AuthContext["supabase"],
  table: "books" | "categories",
  base: string,
  currentId: string | null
): Promise<string> {
  const root = base || "item";
  // One round trip: fetch every slug that starts with the root, then pick the
  // first free variant locally (this used to be one query per attempt).
  let query = supabase
    .from(table)
    .select("slug")
    .like("slug", `${root.replace(/[%_\\]/g, (c) => `\\${c}`)}%`)
    .limit(1000);
  if (currentId) query = query.neq("id", currentId);
  const { data, error } = await query;
  if (error) return root; // let the database be the final arbiter
  const taken = new Set((data ?? []).map((r) => r.slug as string));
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
  const { supabase } = ctx;

  const payload = parseBookForm(formData, sypPerUsd);
  if (!payload.title || !payload.author || !payload.slug) {
    return { success: false, message: "Title, author, and slug are required." };
  }
  if (payload.price_usd <= 0) {
    return { success: false, message: "Please enter a valid USD price." };
  }
  payload.slug = await uniqueSlug(supabase, "books", payload.slug, id || null);
  timer.mark("slug");

  let bookId: string | null = id || null;
  if (id) {
    const { error } = await supabase
      .from("books")
      .update({ ...payload, updated_at: new Date().toISOString() })
      .eq("id", id);
    if (error) return { success: false, message: humanizeError(error.message) };
  } else {
    const { data, error } = await supabase
      .from("books")
      .insert(payload)
      .select("id")
      .single();
    if (error) return { success: false, message: humanizeError(error.message) };
    bookId = data?.id ?? null;
  }
  timer.mark("write");

  after(() => logActivity(ctx, id ? "update" : "create", "book", bookId, { title: payload.title }));
  revalidateTag("books");
  timer.done({ op: id ? "update" : "create", images: payload.gallery.length + (payload.cover_url ? 1 : 0) });

  // Redirecting from the server renders the list in this same response; the
  // client used to push + refresh, which loaded the whole catalogue twice.
  redirect(`${ADMIN_PATH}/books`);
}

export async function setBookVisibility(formData: FormData): Promise<void> {
  const ctx = await requireAdmin();
  const { supabase, isAdmin } = ctx;
  if (!isAdmin) return;
  const id = String(formData.get("id") ?? "").trim();
  const visible = formData.get("visible") === "true";
  if (!id) return;
  await supabase.from("books").update({ is_visible: visible }).eq("id", id);
  after(() => logActivity(ctx, visible ? "show" : "hide", "book", id));
  revalidateTag("books");
  revalidatePath(`${ADMIN_PATH}/books`);
}

export async function softDeleteBook(formData: FormData): Promise<void> {
  const ctx = await requireAdmin();
  const { supabase, isAdmin } = ctx;
  if (!isAdmin) return;
  const id = String(formData.get("id") ?? "").trim();
  const restore = formData.get("restore") === "true";
  if (!id) return;
  await supabase
    .from("books")
    .update({ is_deleted: !restore, is_visible: restore })
    .eq("id", id);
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
  const { supabase, isAdmin } = ctx;
  if (!isAdmin) return DENIED;

  const id = String(formData.get("id") ?? "").trim();
  const name = String(formData.get("name") ?? "").trim();
  if (!name) return { success: false, message: "Category name is required." };

  const payload = {
    name,
    name_en: String(formData.get("name_en") ?? "").trim() || null,
    slug: await uniqueSlug(supabase, "categories", slugify(name), id || null),
    description: String(formData.get("description") ?? "").trim() || null,
    description_en: String(formData.get("description_en") ?? "").trim() || null,
    sort_order: Number(formData.get("sort_order")) || 0,
    is_active: formData.get("is_active") === "on",
  };

  const { error } = id
    ? await supabase.from("categories").update(payload).eq("id", id)
    : await supabase.from("categories").insert(payload);
  if (error) return { success: false, message: humanizeError(error.message) };

  after(() => logActivity(ctx, id ? "update" : "create", "category", id || null, { name }));
  revalidateTag("categories");
  revalidateTag("books");
  revalidatePath(`${ADMIN_PATH}/categories`);
  return { success: true, message: "Category saved." };
}

export async function deleteCategory(formData: FormData): Promise<void> {
  const ctx = await requireAdmin();
  const { supabase, isAdmin } = ctx;
  if (!isAdmin) return;
  const id = String(formData.get("id") ?? "").trim();
  if (!id) return;
  await supabase.from("categories").delete().eq("id", id);
  after(() => logActivity(ctx, "delete", "category", id));
  revalidateTag("categories");
  revalidateTag("books");
  revalidatePath(`${ADMIN_PATH}/categories`);
}

// ── Customers ──────────────────────────────────────────────────────────

export async function setUserSuspended(formData: FormData): Promise<void> {
  const ctx = await requireAdmin();
  const { supabase, user, isAdmin } = ctx;
  if (!isAdmin) return;
  const id = String(formData.get("id") ?? "").trim();
  const suspend = formData.get("suspend") === "true";
  if (!id || id === user?.id) return; // never suspend yourself
  await supabase.from("profiles").update({ is_suspended: suspend }).eq("id", id);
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
  const { supabase, isAdmin } = ctx;
  if (!isAdmin) return DENIED;

  const { error } = await supabase
    .from("site_content")
    .upsert({ key: rowKey, value, updated_at: new Date().toISOString() }, { onConflict: "key" });
  if (error) return { success: false, message: humanizeError(error.message) };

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
  const { supabase, isAdmin } = ctx;
  if (!isAdmin) return DENIED;

  const { error } = await supabase
    .from("store_settings")
    .upsert({ key, value, updated_at: new Date().toISOString() }, { onConflict: "key" });
  if (error) return { success: false, message: humanizeError(error.message) };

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
  const { supabase, isAdmin } = ctx;
  if (!isAdmin) return;

  const id = String(formData.get("id") ?? "").trim();
  const payload = {
    name: String(formData.get("name") ?? "").trim(),
    role: String(formData.get("role") ?? "").trim() || null,
    message: String(formData.get("message") ?? "").trim(),
    is_visible: formData.get("is_visible") === "on",
    sort_order: Number(formData.get("sort_order")) || 0,
  };
  if (!payload.name || !payload.message) return;

  if (id) {
    await supabase.from("testimonials").update(payload).eq("id", id);
  } else {
    await supabase.from("testimonials").insert(payload);
  }

  after(() => logActivity(ctx, id ? "update" : "create", "testimonial", id || null));
  revalidateTag("content");
  revalidatePath(`${ADMIN_PATH}/content`);
}

export async function deleteTestimonial(formData: FormData): Promise<void> {
  const ctx = await requireAdmin();
  const { supabase, isAdmin } = ctx;
  if (!isAdmin) return;
  const id = String(formData.get("id") ?? "").trim();
  if (!id) return;
  await supabase.from("testimonials").delete().eq("id", id);
  after(() => logActivity(ctx, "delete", "testimonial", id));
  revalidateTag("content");
  revalidatePath(`${ADMIN_PATH}/content`);
}

function humanizeError(message: string): string {
  if (/duplicate key/i.test(message) && /slug/i.test(message)) {
    return "That slug is already in use. Please choose another.";
  }
  if (/duplicate key/i.test(message)) {
    return "A record with these details already exists.";
  }
  return message;
}
