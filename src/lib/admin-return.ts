import { ADMIN_PATH } from "@/lib/defaults";

const BOOKS_LIST = `${ADMIN_PATH}/books`;

/**
 * The books-list URL to go back to after editing a book, rebuilt from
 * untrusted input (a query parameter, then a form field). Only the list path
 * and its own `tab`, `q` and `page` parameters survive, so it can never send
 * the admin somewhere else. Returns the plain list for anything unexpected.
 *
 * Without this the admin landed on page 1 after every save and clicked back
 * through the pages each time; at page 16 that was 16 list queries per book,
 * which is what used up D1's daily read limit on 2026-12-31.
 */
export function booksListReturn(value: unknown): string {
  if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//")) {
    return BOOKS_LIST;
  }
  let url: URL;
  try {
    url = new URL(value, "http://local");
  } catch {
    return BOOKS_LIST;
  }
  if (url.origin !== "http://local" || url.pathname !== BOOKS_LIST) return BOOKS_LIST;

  const params = new URLSearchParams();
  const tab = url.searchParams.get("tab");
  if (tab === "hidden" || tab === "deleted") params.set("tab", tab);
  const q = url.searchParams.get("q")?.slice(0, 100);
  if (q) params.set("q", q);
  const page = Number.parseInt(url.searchParams.get("page") ?? "", 10);
  if (Number.isInteger(page) && page > 1 && page < 10_000) params.set("page", String(page));
  const qs = params.toString();
  return qs ? `${BOOKS_LIST}?${qs}` : BOOKS_LIST;
}
