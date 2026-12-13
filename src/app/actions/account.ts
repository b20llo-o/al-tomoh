"use server";

import { revalidatePath } from "next/cache";
import { getAuthContext } from "@/lib/auth/guards";
import { batch, newId, nowIso, run, stmt } from "@/lib/db/client";
import { getLocaleT } from "@/lib/locale-server";

/*
 * Customer self-service. Every statement is scoped to the signed-in user's
 * id from the session (never an id sent by the browser), which is what the
 * Supabase row-level-security policies used to guarantee.
 */

export interface AccountResult {
  success: boolean;
  message: string;
}

async function currentUserId(): Promise<string | null> {
  return (await getAuthContext()).userId;
}

const clip = (v: FormDataEntryValue | null, max: number) => String(v ?? "").trim().slice(0, max);

export async function updateProfile(
  _prev: AccountResult | null,
  formData: FormData
): Promise<AccountResult> {
  const { t } = await getLocaleT();
  const userId = await currentUserId();
  if (!userId) return { success: false, message: t("common.signInFirst") };

  const fullName = clip(formData.get("full_name"), 100);
  const phone = clip(formData.get("phone"), 40);
  if (!fullName) return { success: false, message: t("acc.nameRequired") };

  try {
    await run("UPDATE profiles SET full_name = ?, phone = ? WHERE id = ?", fullName, phone || null, userId);
  } catch {
    return { success: false, message: t("common.error") };
  }
  revalidatePath("/account");
  return { success: true, message: t("acc.profileSaved") };
}

export async function saveAddress(
  _prev: AccountResult | null,
  formData: FormData
): Promise<AccountResult> {
  const { t } = await getLocaleT();
  const userId = await currentUserId();
  if (!userId) return { success: false, message: t("common.signInFirst") };

  const id = clip(formData.get("id"), 64);
  const a = {
    label: clip(formData.get("label"), 40) || "Home",
    full_name: clip(formData.get("full_name"), 100),
    phone: clip(formData.get("phone"), 40),
    country: clip(formData.get("country"), 80),
    city: clip(formData.get("city"), 80),
    district: clip(formData.get("district"), 80) || null,
    postal_code: clip(formData.get("postal_code"), 20) || null,
    address_line: clip(formData.get("address_line"), 300),
    is_default: formData.get("is_default") === "on" ? 1 : 0,
  };
  if (!a.full_name || !a.phone || !a.country || !a.city || !a.address_line) {
    return { success: false, message: t("acc.addressInvalid") };
  }

  const statements = [];
  // Only one default address per customer.
  if (a.is_default) statements.push(stmt("UPDATE addresses SET is_default = 0 WHERE user_id = ?", userId));
  statements.push(
    id
      ? stmt(
          `UPDATE addresses SET label = ?, full_name = ?, phone = ?, country = ?, city = ?, district = ?,
                  postal_code = ?, address_line = ?, is_default = ?
            WHERE id = ? AND user_id = ?`,
          a.label, a.full_name, a.phone, a.country, a.city, a.district, a.postal_code, a.address_line,
          a.is_default, id, userId
        )
      : stmt(
          `INSERT INTO addresses (id, user_id, label, full_name, phone, country, city, district,
                                  postal_code, address_line, is_default, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          newId(), userId, a.label, a.full_name, a.phone, a.country, a.city, a.district,
          a.postal_code, a.address_line, a.is_default, nowIso()
        )
  );
  try {
    await batch(statements);
  } catch {
    return { success: false, message: t("common.error") };
  }

  revalidatePath("/account/addresses");
  return { success: true, message: t("acc.addressSaved") };
}

export async function deleteAddress(formData: FormData): Promise<void> {
  const userId = await currentUserId();
  if (!userId) return;
  const id = clip(formData.get("id"), 64);
  if (!id) return;
  await run("DELETE FROM addresses WHERE id = ? AND user_id = ?", id, userId);
  revalidatePath("/account/addresses");
}

export async function removeFromWishlist(formData: FormData): Promise<void> {
  const userId = await currentUserId();
  if (!userId) return;
  const bookId = clip(formData.get("book_id"), 64);
  if (!bookId) return;
  await run("DELETE FROM wishlists WHERE user_id = ? AND book_id = ?", userId, bookId);
  revalidatePath("/account/wishlist");
}

export type WishlistToggle = { ok: true; wishlisted: boolean } | { ok: false; signIn: true };

/** Adds or removes a book from the signed-in user's wishlist. */
export async function toggleWishlist(bookId: string, add: boolean): Promise<WishlistToggle> {
  const userId = await currentUserId();
  if (!userId) return { ok: false, signIn: true };
  const id = String(bookId ?? "").slice(0, 64);
  if (add) {
    await run(
      `INSERT INTO wishlists (id, user_id, book_id, created_at)
       SELECT ?, ?, id, ? FROM books WHERE id = ? AND is_visible = 1 AND is_deleted = 0
       ON CONFLICT(user_id, book_id) DO NOTHING`,
      newId(),
      userId,
      nowIso(),
      id
    );
  } else {
    await run("DELETE FROM wishlists WHERE user_id = ? AND book_id = ?", userId, id);
  }
  revalidatePath("/account/wishlist");
  return { ok: true, wishlisted: add };
}
