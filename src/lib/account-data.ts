import "server-only";
import { all, first } from "@/lib/db/client";
import { BOOK_LIST_COLUMNS, toAddress, toBook, toOrder, toOrderItem } from "@/lib/db/rows";
import { getAuthContext, requireUser } from "@/lib/auth/guards";
import type { Address, Book, Order, OrderItem } from "@/lib/types";

/*
 * Reads of the signed-in customer's own data. The user id always comes from
 * the session (requireUser), so one customer can never read another's rows.
 */

export async function getMyProfile(): Promise<{ full_name: string | null; phone: string | null } | null> {
  const { userId } = await requireUser();
  return first<{ full_name: string | null; phone: string | null }>(
    "SELECT full_name, phone FROM profiles WHERE id = ?",
    userId
  );
}

export async function getMyAddresses(): Promise<Address[]> {
  const { userId } = await requireUser();
  return (
    await all("SELECT * FROM addresses WHERE user_id = ? ORDER BY is_default DESC, created_at DESC", userId)
  ).map(toAddress);
}

export async function getMyOrders(): Promise<(Order & { order_items: OrderItem[] })[]> {
  const { userId } = await requireUser();
  const orders = (
    await all("SELECT * FROM orders WHERE user_id = ? ORDER BY created_at DESC", userId)
  ).map(toOrder);
  if (orders.length === 0) return [];
  const items = (
    await all(
      `SELECT oi.* FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE o.user_id = ?`,
      userId
    )
  ).map(toOrderItem);
  return orders.map((o) => ({ ...o, order_items: items.filter((i) => i.order_id === o.id) }));
}

export async function getMyOrder(id: string): Promise<(Order & { order_items: OrderItem[] }) | null> {
  const { userId } = await requireUser();
  const row = await first("SELECT * FROM orders WHERE id = ? AND user_id = ?", id, userId);
  if (!row) return null;
  const items = (await all("SELECT * FROM order_items WHERE order_id = ?", id)).map(toOrderItem);
  return { ...toOrder(row), order_items: items };
}

export async function getMyWishlistBooks(): Promise<Book[]> {
  const { userId } = await requireUser();
  return (
    await all(
      `SELECT ${BOOK_LIST_COLUMNS} FROM wishlists w
         JOIN books b ON b.id = w.book_id
         LEFT JOIN categories c ON c.id = b.category_id
        WHERE w.user_id = ? AND b.is_visible = 1 AND b.is_deleted = 0
        ORDER BY w.created_at DESC`,
      userId
    )
  ).map(toBook);
}

/** Whether the visitor has this book on their wishlist (false when signed out). */
export async function isBookWishlisted(bookId: string): Promise<boolean> {
  const { userId } = await getAuthContext();
  if (!userId) return false;
  const row = await first("SELECT 1 AS x FROM wishlists WHERE user_id = ? AND book_id = ?", userId, bookId);
  return Boolean(row);
}
