import "server-only";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import type { Category, Profile } from "@/lib/types";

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
  const supabase = await createClient();

  const [customersRes, booksRes, categoriesRes, stockRes, recentRes] =
    await Promise.all([
      supabase.from("profiles").select("id", { count: "exact", head: true }).eq("role", "customer"),
      supabase.from("books").select("id", { count: "exact", head: true }).eq("is_deleted", false),
      supabase.from("categories").select("id", { count: "exact", head: true }),
      supabase
        .from("books")
        .select("id, title, author, stock, slug, created_at")
        .eq("is_deleted", false)
        .lte("stock", 3)
        .order("stock", { ascending: true })
        .limit(8),
      supabase
        .from("books")
        .select("id, title, author, stock, slug, created_at")
        .eq("is_deleted", false)
        .order("created_at", { ascending: false })
        .limit(6),
    ]);

  const lowStockBooks = (stockRes.data as DashboardBook[]) ?? [];

  return {
    customerCount: customersRes.count ?? 0,
    bookCount: booksRes.count ?? 0,
    categoryCount: categoriesRes.count ?? 0,
    lowStockCount: lowStockBooks.length,
    lowStockBooks,
    recentBooks: (recentRes.data as DashboardBook[]) ?? [],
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
  const supabase = await createClient();
  const from = (Math.max(1, page) - 1) * ADMIN_BOOKS_PAGE_SIZE;
  let query = supabase
    .from("books")
    .select(
      "id, title, title_en, author, author_en, publisher, price_usd, price_try, stock, is_visible, is_deleted, category:categories(id, name, name_en)",
      { count: "exact" }
    )
    .order("created_at", { ascending: false })
    .range(from, from + ADMIN_BOOKS_PAGE_SIZE - 1);

  if (tab === "deleted") query = query.eq("is_deleted", true);
  else query = query.eq("is_deleted", false).eq("is_visible", tab === "active");

  const term = q.trim().replace(/[%_,()*\\]/g, " ").trim();
  if (term) {
    query = query.or(
      `title.ilike.%${term}%,title_en.ilike.%${term}%,author.ilike.%${term}%,author_en.ilike.%${term}%,publisher.ilike.%${term}%`
    );
  }

  const { data, count } = await query;
  const total = count ?? 0;
  return {
    books: (data as unknown as AdminBookRow[]) ?? [],
    total,
    page: Math.max(1, page),
    pages: Math.max(1, Math.ceil(total / ADMIN_BOOKS_PAGE_SIZE)),
  };
}

export async function getAllCategories(): Promise<Category[]> {
  const supabase = await createClient();
  const { data } = await supabase
    .from("categories")
    .select("*")
    .order("sort_order", { ascending: true });
  return (data as Category[]) ?? [];
}

export async function getAllCustomers(): Promise<
  (Profile & { order_count: number; email: string | null })[]
> {
  const supabase = await createClient();
  const { data: profiles } = await supabase
    .from("profiles")
    .select("*")
    .order("created_at", { ascending: false });
  const { data: orders } = await supabase.from("orders").select("user_id");

  const counts = new Map<string, number>();
  for (const o of orders ?? []) {
    counts.set(o.user_id, (counts.get(o.user_id) ?? 0) + 1);
  }

  // Emails live in auth.users, not profiles — read them with the service-role
  // client. Degrades to null when the key isn't configured.
  const emailById = new Map<string, string>();
  const admin = createAdminClient();
  if (admin) {
    try {
      const { data } = await admin.auth.admin.listUsers({ page: 1, perPage: 1000 });
      for (const u of data?.users ?? []) {
        if (u.email) emailById.set(u.id, u.email);
      }
    } catch {
      // ignore — the table still renders without emails
    }
  }

  return ((profiles as Profile[]) ?? []).map((p) => ({
    ...p,
    order_count: counts.get(p.id) ?? 0,
    email: emailById.get(p.id) ?? null,
  }));
}
