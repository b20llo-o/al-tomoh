"use server";

import { all, newId, nowIso, run, isUniqueViolation } from "@/lib/db/client";
import { BOOK_FROM, BOOK_LIST_COLUMNS, toBook } from "@/lib/db/rows";
import { clientIp, rateLimit } from "@/lib/auth/rate-limit";
import { getLocaleT } from "@/lib/locale-server";
import type { Book } from "@/lib/types";

export interface ActionResult {
  success: boolean;
  message: string;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function subscribeToNewsletter(
  _prev: ActionResult | null,
  formData: FormData
): Promise<ActionResult> {
  const { t } = await getLocaleT();
  const email = String(formData.get("email") ?? "").trim().toLowerCase();
  if (email.length > 254 || !EMAIL_RE.test(email)) {
    return { success: false, message: t("news.invalid") };
  }
  try {
    if (!(await rateLimit(`newsletter:ip:${await clientIp()}`, 10, 3_600_000))) {
      return { success: false, message: t("common.error") };
    }
    await run(
      "INSERT INTO newsletter_subscribers (id, email, created_at) VALUES (?, ?, ?)",
      newId(),
      email,
      nowIso()
    );
    return { success: true, message: t("news.success") };
  } catch (err) {
    if (isUniqueViolation(err)) return { success: true, message: t("news.already") };
    return { success: false, message: t("common.error") };
  }
}

export async function sendContactMessage(
  _prev: ActionResult | null,
  formData: FormData
): Promise<ActionResult> {
  const { t } = await getLocaleT();
  const name = String(formData.get("name") ?? "").trim().slice(0, 120);
  const email = String(formData.get("email") ?? "").trim().toLowerCase();
  const subject = String(formData.get("subject") ?? "").trim().slice(0, 200);
  const message = String(formData.get("message") ?? "").trim();

  if (!name || !message || email.length > 254 || !EMAIL_RE.test(email)) {
    return { success: false, message: t("contact.invalid") };
  }
  if (message.length > 5000) {
    return { success: false, message: t("contact.tooLong") };
  }

  try {
    if (!(await rateLimit(`contact:ip:${await clientIp()}`, 5, 3_600_000))) {
      return { success: false, message: t("common.error") };
    }
    await run(
      "INSERT INTO contact_messages (id, name, email, subject, message, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      newId(),
      name,
      email,
      subject || null,
      message,
      nowIso()
    );
    return { success: true, message: t("contact.success") };
  } catch {
    return { success: false, message: t("common.error") };
  }
}

/**
 * Current, purchasable version of each book in the cart. Hidden, deleted or
 * removed books fall out — prices are never trusted from the browser.
 */
export async function getCartBooks(bookIds: string[]): Promise<Book[]> {
  const ids = [...new Set((Array.isArray(bookIds) ? bookIds : []).map(String))]
    .filter((id) => /^[0-9a-f-]{36}$/i.test(id))
    .slice(0, 90); // D1 allows 100 bound parameters per statement
  if (ids.length === 0) return [];
  try {
    const rows = await all(
      `SELECT ${BOOK_LIST_COLUMNS} FROM ${BOOK_FROM}
        WHERE b.id IN (${ids.map(() => "?").join(", ")}) AND b.is_visible = 1 AND b.is_deleted = 0`,
      ...ids
    );
    return rows.map(toBook);
  } catch {
    return [];
  }
}
