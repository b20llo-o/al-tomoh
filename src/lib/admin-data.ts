import "server-only";
import { unstable_cache } from "next/cache";
import { all, containsAny, first } from "@/lib/db/client";
import {
  BOOK_COLUMNS_WITH_CATEGORY_IDS,
  BOOK_FROM,
  toActivityLog,
  toBook,
  toCategory,
  toProfile,
  toTestimonial,
} from "@/lib/db/rows";
import { requireAdmin } from "@/lib/auth/guards";
import type { ActivityLog, Book, Category, Profile, Testimonial } from "@/lib/types";

/*
 * Admin-only reads. Each function checks `requireAdmin()` itself, so the data
 * stays protected even if a page forgets to (the layout also checks).
 */

interface DashboardBook {
  id: string;
  title: string;
  author: string | null;
  stock: number;
  slug: string;
  created_at: string;
}

export interface DashboardStats {
  customerCount: number;
  bookCount: number;
  categoryCount: number;
  lowStockCount: number;
  lowStockBooks: DashboardBook[];
  recentBooks: DashboardBook[];
}

/**
 * Ordering happens over WhatsApp, so the dashboard is catalogue-focused: it
 * surfaces what the bookseller actually manages here — stock to replenish and
 * recently added titles — rather than order/revenue figures.
 */
export async function getDashboardStats(): Promise<DashboardStats> {
  await requireAdmin();
  const cols = "id, title, author, stock, slug, created_at";
  const [counts, lowStock, recent] = await Promise.all([
    first<{ customers: number; books: number; categories: number }>(
      `SELECT
         (SELECT COUNT(*) FROM profiles WHERE role = 'customer') AS customers,
         (SELECT COUNT(*) FROM books WHERE is_deleted = 0) AS books,
         (SELECT COUNT(*) FROM categories) AS categories`
    ),
    all<DashboardBook>(
      `SELECT ${cols} FROM books WHERE is_deleted = 0 AND stock <= 3 ORDER BY stock ASC LIMIT 8`
    ),
    all<DashboardBook>(
      `SELECT ${cols} FROM books WHERE is_deleted = 0 ORDER BY created_at DESC LIMIT 6`
    ),
  ]);

  return {
    customerCount: counts?.customers ?? 0,
    bookCount: counts?.books ?? 0,
    categoryCount: counts?.categories ?? 0,
    lowStockCount: lowStock.length,
    lowStockBooks: lowStock,
    recentBooks: recent,
  };
}

export const ADMIN_BOOKS_PAGE_SIZE = 50;

export type AdminBookTab = "active" | "hidden" | "deleted";

export interface AdminBookRow {
  id: string;
  title: string;
  title_en: string | null;
  author: string;
  author_en: string | null;
  publisher: string | null;
  price_usd: number | null;
  price_try: number;
  stock: number;
  is_visible: boolean;
  is_deleted: boolean;
  category: Pick<Category, "id" | "name" | "name_en"> | null;
}

export interface AdminBooksPage {
  books: AdminBookRow[];
  total: number;
  page: number;
  pages: number;
}

/**
 * Book count for a tab without a search, cached under the "books" tag that
 * every book save, hide and delete revalidates. Counting reads every matching
 * index entry (~900 rows), and it ran on each visit to the list.
 */
const countAdminBooks = unstable_cache(
  async (tab: AdminBookTab): Promise<number> => {
    const where =
      tab === "deleted" ? "is_deleted = 1" : `is_deleted = 0 AND is_visible = ${tab === "active" ? 1 : 0}`;
    const row = await first<{ n: number }>(`SELECT COUNT(*) AS n FROM books WHERE ${where}`);
    return row?.n ?? 0;
  },
  ["admin-book-count"],
  { tags: ["books"], revalidate: 3600 }
);

/**
 * One page of the admin catalogue, filtered and searched in the database.
 * The list used to fetch every column of every book (1.5MB+ and growing by
 * ~1.9KB per book) on each visit, which is why each save felt slower than the
 * last. This returns at most 50 slim rows, so its cost no longer grows.
 */
export async function getAdminBooks({
  tab = "active",
  q = "",
  page = 1,
}: {
  tab?: AdminBookTab;
  q?: string;
  page?: number;
}): Promise<AdminBooksPage> {
  await requireAdmin();
  const current = Math.max(1, Math.floor(page) || 1);
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (tab === "deleted") where.push("b.is_deleted = 1");
  else where.push("b.is_deleted = 0", `b.is_visible = ${tab === "active" ? 1 : 0}`);

  const term = q.trim().slice(0, 100);
  if (term) {
    where.push(
      containsAny(["b.title", "b.title_en", "b.author", "b.author_en", "b.publisher"], 1)
    );
    params.push(term);
  }
  const whereSql = where.join(" AND ");

  const [total, rows] = await Promise.all([
    term
      ? first<{ n: number }>(`SELECT COUNT(*) AS n FROM books b WHERE ${whereSql}`, ...params).then(
          (r) => r?.n ?? 0
        )
      : countAdminBooks(tab),
    all<Record<string, unknown>>(
      `SELECT b.id, b.title, b.title_en, b.author, b.author_en, b.publisher, b.price_usd,
              b.price_try, b.stock, b.is_visible, b.is_deleted,
              c.id AS c_id, c.name AS c_name, c.name_en AS c_name_en
         FROM books b LEFT JOIN categories c ON c.id = b.category_id
        WHERE ${whereSql}
        ORDER BY b.created_at DESC
        LIMIT ${ADMIN_BOOKS_PAGE_SIZE} OFFSET ${(current - 1) * ADMIN_BOOKS_PAGE_SIZE}`,
      ...params
    ),
  ]);

  return {
    books: rows.map((r) => ({
      id: String(r.id),
      title: String(r.title),
      title_en: (r.title_en as string | null) ?? null,
      author: String(r.author),
      author_en: (r.author_en as string | null) ?? null,
      publisher: (r.publisher as string | null) ?? null,
      price_usd: r.price_usd === null ? null : Number(r.price_usd),
      price_try: Number(r.price_try ?? 0),
      stock: Number(r.stock ?? 0),
      is_visible: r.is_visible === 1,
      is_deleted: r.is_deleted === 1,
      category: r.c_id
        ? { id: String(r.c_id), name: String(r.c_name), name_en: (r.c_name_en as string | null) ?? null }
        : null,
    })),
    total,
    page: current,
    pages: Math.max(1, Math.ceil(total / ADMIN_BOOKS_PAGE_SIZE)),
  };
}

export async function getAllCategories(): Promise<Category[]> {
  await requireAdmin();
  return (await all("SELECT * FROM categories ORDER BY sort_order ASC, name ASC")).map(toCategory);
}

/** One book for the edit form (any state, including hidden or deleted). */
export async function getAdminBook(id: string): Promise<Book | null> {
  await requireAdmin();
  const row = await first(`SELECT ${BOOK_COLUMNS_WITH_CATEGORY_IDS} FROM ${BOOK_FROM} WHERE b.id = ?`, id);
  return row ? toBook(row) : null;
}

export async function getAllCustomers(): Promise<
  (Profile & { order_count: number; email: string | null })[]
> {
  await requireAdmin();
  const rows = await all<Record<string, unknown>>(
    `SELECT p.*, u.email,
            (SELECT COUNT(*) FROM orders o WHERE o.user_id = p.id) AS order_count
       FROM profiles p JOIN users u ON u.id = p.id
      ORDER BY p.created_at DESC`
  );
  return rows.map((r) => ({
    ...toProfile(r),
    order_count: Number(r.order_count ?? 0),
    email: (r.email as string | null) ?? null,
  }));
}

export async function getAllTestimonials(): Promise<Testimonial[]> {
  await requireAdmin();
  return (await all("SELECT * FROM testimonials ORDER BY sort_order ASC")).map(toTestimonial);
}

export async function getActivityLogs(
  limit = 200
): Promise<(ActivityLog & { admin: Partial<Profile> | null })[]> {
  await requireAdmin();
  const rows = await all<Record<string, unknown>>(
    `SELECT l.*, p.full_name AS admin_full_name
       FROM activity_logs l LEFT JOIN profiles p ON p.id = l.admin_id
      ORDER BY l.created_at DESC LIMIT ?`,
    limit
  );
  return rows.map((r) => ({
    ...toActivityLog(r),
    admin: r.admin_id ? { full_name: (r.admin_full_name as string | null) ?? null } : null,
  })) as (ActivityLog & { admin: Partial<Profile> | null })[];
}
