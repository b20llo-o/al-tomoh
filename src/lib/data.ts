import "server-only";
import { unstable_cache } from "next/cache";
import { all, first } from "./db/client";
import {
  BOOK_COLUMNS_WITH_CATEGORY_IDS,
  BOOK_LIST_COLUMNS,
  BOOK_FROM,
  toBook,
  toCategory,
  toTestimonial,
} from "./db/rows";
import type {
  Book,
  Category,
  SiteContentKey,
  SiteContentMap,
  StoreSettingsKey,
  StoreSettingsMap,
  Testimonial,
} from "./types";
import { DEFAULT_SITE_CONTENT, DEFAULT_STORE_SETTINGS } from "./defaults";
import { DEFAULT_LOCALE, type Locale } from "./i18n";

/*
 * All public reads are wrapped in `unstable_cache` with short revalidation
 * windows and tags. Admin mutations call `revalidateTag`, so edits publish
 * immediately while ordinary navigation is served from the cache — this is
 * what keeps page-to-page transitions fast.
 */

export const CACHE_TAGS = {
  books: "books",
  categories: "categories",
  content: "content",
  settings: "settings",
} as const;

interface BookQueryOptions {
  featured?: boolean;
  bestseller?: boolean;
  newArrival?: boolean;
  discounted?: boolean;
  categoryId?: string;
  limit?: number;
}

const cachedVisibleBooks = unstable_cache(
  async (optionsJson: string): Promise<Book[]> => {
    const options = JSON.parse(optionsJson) as BookQueryOptions;
    try {
      const where = ["b.is_visible = 1", "b.is_deleted = 0"];
      const params: (string | number)[] = [];
      if (options.featured) where.push("b.is_featured = 1");
      if (options.bestseller) where.push("b.is_bestseller = 1");
      if (options.newArrival) where.push("b.is_new_arrival = 1");
      if (options.discounted) where.push("b.discount_percent > 0");
      if (options.categoryId) {
        // book_categories lists every category of a book, primary included.
        where.push("b.id IN (SELECT book_id FROM book_categories WHERE category_id = ?)");
        params.push(options.categoryId);
      }
      let sql = `SELECT ${BOOK_LIST_COLUMNS} FROM ${BOOK_FROM} WHERE ${where.join(" AND ")} ORDER BY b.created_at DESC`;
      if (options.limit) {
        sql += " LIMIT ?";
        params.push(Math.max(1, Math.floor(options.limit)));
      }
      return (await all(sql, ...params)).map(toBook);
    } catch (err) {
      console.error("getVisibleBooks failed", err);
      return [];
    }
  },
  ["visible-books"],
  { revalidate: 300, tags: [CACHE_TAGS.books] }
);

export async function getVisibleBooks(options: BookQueryOptions = {}): Promise<Book[]> {
  return cachedVisibleBooks(JSON.stringify(options));
}

const cachedBookBySlug = unstable_cache(
  async (slug: string): Promise<Book | null> => {
    try {
      const row = await first(
        `SELECT ${BOOK_COLUMNS_WITH_CATEGORY_IDS} FROM ${BOOK_FROM}
          WHERE b.slug = ? AND b.is_visible = 1 AND b.is_deleted = 0`,
        slug
      );
      return row ? toBook(row) : null;
    } catch (err) {
      console.error("getBookBySlug failed", err);
      return null;
    }
  },
  ["book-by-slug"],
  { revalidate: 300, tags: [CACHE_TAGS.books] }
);

export async function getBookBySlug(slug: string): Promise<Book | null> {
  const book = await cachedBookBySlug(slug);
  if (!book) return null;
  // Attach the extra categories (multi-category) from the id array.
  if (book.category_ids && book.category_ids.length > 0) {
    const categories = await getActiveCategories();
    book.categories = categories.filter(
      (c) => book.category_ids.includes(c.id) && c.id !== book.category_id
    );
  }
  return book;
}

const cachedActiveCategories = unstable_cache(
  async (): Promise<Category[]> => {
    try {
      return (
        await all("SELECT * FROM categories WHERE is_active = 1 ORDER BY sort_order ASC, name ASC")
      ).map(toCategory);
    } catch (err) {
      console.error("getActiveCategories failed", err);
      return [];
    }
  },
  ["active-categories"],
  { revalidate: 600, tags: [CACHE_TAGS.categories] }
);

export async function getActiveCategories(): Promise<Category[]> {
  return cachedActiveCategories();
}

export async function getCategoryBySlug(slug: string): Promise<Category | null> {
  // Categories are few and already cached as a list.
  const categories = await getActiveCategories();
  return categories.find((c) => c.slug === slug) ?? null;
}

const cachedTestimonials = unstable_cache(
  async (): Promise<Testimonial[]> => {
    try {
      return (
        await all("SELECT * FROM testimonials WHERE is_visible = 1 ORDER BY sort_order ASC")
      ).map(toTestimonial);
    } catch (err) {
      console.error("getVisibleTestimonials failed", err);
      return [];
    }
  },
  ["testimonials"],
  { revalidate: 600, tags: [CACHE_TAGS.content] }
);

export async function getVisibleTestimonials(): Promise<Testimonial[]> {
  return cachedTestimonials();
}

/** Distinct languages across the visible catalogue, for search filters. */
const cachedLanguages = unstable_cache(
  async (): Promise<string[]> => {
    try {
      const rows = await all<{ language: string }>(
        `SELECT DISTINCT language FROM books
          WHERE is_visible = 1 AND is_deleted = 0 AND language IS NOT NULL
          ORDER BY language`
      );
      return rows.map((r) => r.language);
    } catch (err) {
      console.error("getBookLanguages failed", err);
      return [];
    }
  },
  ["book-languages"],
  { revalidate: 600, tags: [CACHE_TAGS.books] }
);

export async function getBookLanguages(): Promise<string[]> {
  return cachedLanguages();
}

/** Every site_content / store_settings row in one cached read. */
const cachedKeyValueRows = unstable_cache(
  async (table: "site_content" | "store_settings"): Promise<Record<string, object>> => {
    try {
      const rows = await all<{ key: string; value: string }>(
        table === "site_content"
          ? "SELECT key, value FROM site_content"
          : "SELECT key, value FROM store_settings"
      );
      const out: Record<string, object> = {};
      for (const row of rows) {
        try {
          out[row.key] = JSON.parse(row.value) as object;
        } catch {
          // ignore a malformed row; defaults fill in
        }
      }
      return out;
    } catch (err) {
      console.error(`read ${table} failed`, err);
      return {};
    }
  },
  ["key-value-rows"],
  { revalidate: 600, tags: [CACHE_TAGS.content, CACHE_TAGS.settings] }
);

async function cachedSiteContentRow(key: string): Promise<object | null> {
  return (await cachedKeyValueRows("site_content"))[key] ?? null;
}

async function cachedStoreSettingRow(key: string): Promise<object | null> {
  return (await cachedKeyValueRows("store_settings"))[key] ?? null;
}

/** English content is stored under a `<key>__en` row; Arabic under `<key>`. */
export function contentRowKey(key: SiteContentKey, locale: Locale): string {
  return locale === "en" ? `${key}__en` : key;
}

export async function getSiteContent<K extends SiteContentKey>(
  key: K,
  locale: Locale = DEFAULT_LOCALE
): Promise<SiteContentMap[K]> {
  const stored = await cachedSiteContentRow(contentRowKey(key, locale));
  const fallback = DEFAULT_SITE_CONTENT[locale][key];
  if (!stored) return fallback;
  return { ...fallback, ...stored } as SiteContentMap[K];
}

export async function getStoreSetting<K extends StoreSettingsKey>(
  key: K
): Promise<StoreSettingsMap[K]> {
  const stored = await cachedStoreSettingRow(key);
  if (!stored) return DEFAULT_STORE_SETTINGS[key];
  return { ...DEFAULT_STORE_SETTINGS[key], ...stored } as StoreSettingsMap[K];
}

export async function getTryPerUsd(): Promise<number> {
  const currency = await getStoreSetting("currency");
  return currency.try_per_usd;
}
