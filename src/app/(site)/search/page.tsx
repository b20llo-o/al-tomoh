import { BookGrid } from "@/components/store/book-grid";
import { SearchFilters } from "@/components/store/search-filters";
import { unstable_cache } from "next/cache";
import { all, likeContains } from "@/lib/db/client";
import { BOOK_FROM, BOOK_LIST_COLUMNS, toBook } from "@/lib/db/rows";
import {
  getActiveCategories,
  getBookLanguages,
  getTryPerUsd,
} from "@/lib/data";
import { getLocaleT } from "@/lib/locale-server";
import type { Book } from "@/lib/types";

export const dynamic = "force-dynamic";

interface SearchParams {
  q?: string;
  category?: string;
  min?: string;
  max?: string;
  language?: string;
  availability?: string;
  sort?: string;
}

/**
 * Catalogue search. Results are cached per filter combination for a few
 * minutes (admin edits revalidate the "books" tag), so repeated searches
 * don't re-scan the catalogue in D1.
 */
const cachedSearch = unstable_cache(
  async (paramsJson: string, sypPerUsd: number): Promise<Book[]> => {
    const params = JSON.parse(paramsJson) as SearchParams;
    try {
      const where = ["b.is_visible = 1", "b.is_deleted = 0"];
      const binds: (string | number)[] = [];

      const q = params.q?.trim().slice(0, 100);
      if (q) {
        binds.push(likeContains(q));
        const n = binds.length;
        where.push(
          `(b.title LIKE ?${n} ESCAPE '\\' OR b.title_en LIKE ?${n} ESCAPE '\\'
            OR b.author LIKE ?${n} ESCAPE '\\' OR b.author_en LIKE ?${n} ESCAPE '\\'
            OR b.publisher LIKE ?${n} ESCAPE '\\')`
        );
      }
      if (params.category) {
        binds.push(params.category);
        where.push(`b.id IN (SELECT book_id FROM book_categories WHERE category_id = ?${binds.length})`);
      }
      if (params.language) {
        binds.push(params.language);
        where.push(`b.language = ?${binds.length} COLLATE NOCASE`);
      }
      if (params.availability === "in-stock") where.push("b.stock > 0");

      // The range is entered in Syrian Pounds but books are priced in USD, so
      // convert the bounds with the current rate and filter on the USD column.
      const rate = sypPerUsd > 0 ? sypPerUsd : 1;
      const min = Number(params.min);
      const max = Number(params.max);
      if (Number.isFinite(min) && min > 0) {
        binds.push(min / rate);
        where.push(`b.price_usd >= ?${binds.length}`);
      }
      if (Number.isFinite(max) && max > 0) {
        binds.push(max / rate);
        where.push(`b.price_usd <= ?${binds.length}`);
      }

      const order =
        params.sort === "price-asc"
          ? "b.price_usd IS NULL, b.price_usd ASC"
          : params.sort === "price-desc"
            ? "b.price_usd IS NULL, b.price_usd DESC"
            : params.sort === "title"
              ? "b.title ASC"
              : params.sort === "bestselling"
                ? "b.is_bestseller DESC, b.created_at DESC"
                : "b.created_at DESC";

      const rows = await all(
        `SELECT ${BOOK_LIST_COLUMNS} FROM ${BOOK_FROM}
          WHERE ${where.join(" AND ")} ORDER BY ${order} LIMIT 1000`,
        ...binds
      );
      return rows.map(toBook);
    } catch (err) {
      console.error("search failed", err);
      return [];
    }
  },
  ["search-books"],
  { revalidate: 300, tags: ["books"] }
);

function searchBooks(params: SearchParams, sypPerUsd: number): Promise<Book[]> {
  // Only the known filters form the cache key (ignore stray query params);
  // a repeated parameter (?q=a&q=b) arrives as an array — use the first.
  const one = (v: unknown) => {
    const s = Array.isArray(v) ? v[0] : v;
    return typeof s === "string" && s.trim() ? s.trim().slice(0, 100) : undefined;
  };
  const key: SearchParams = {
    q: one(params.q),
    category: one(params.category),
    min: one(params.min),
    max: one(params.max),
    language: one(params.language),
    availability: one(params.availability),
    sort: one(params.sort),
  };
  return cachedSearch(JSON.stringify(key), sypPerUsd);
}

export default async function SearchPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const params = await searchParams;
  const { t } = await getLocaleT();
  const sypPerUsd = await getTryPerUsd();
  const [books, categories, languages] = await Promise.all([
    searchBooks(params, sypPerUsd),
    getActiveCategories(),
    getBookLanguages(),
  ]);

  return (
    <div className="container-page py-14 sm:py-16">
      <div className="mb-8 max-w-2xl animate-fade-up">
        <span className="section-eyebrow">{t("search.eyebrow")}</span>
        <h1 className="heading-display text-3xl sm:text-4xl">
          {params.q ? `${t("search.resultsFor")} “${params.q}”` : t("search.titleAll")}
        </h1>
        <p className="mt-3 text-sm text-muted">
          {books.length === 1
            ? t("search.foundOne")
            : `${books.length} ${t("search.found")}`}
        </p>
      </div>

      <div className="grid items-start gap-8 lg:grid-cols-[260px_1fr]">
        <SearchFilters categories={categories} languages={languages} />
        <BookGrid books={books} emptyMessage={t("search.empty")} />
      </div>
    </div>
  );
}
