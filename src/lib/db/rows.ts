import type {
  ActivityLog,
  Address,
  Book,
  Category,
  ContactMessage,
  Order,
  OrderItem,
  Profile,
  Testimonial,
} from "@/lib/types";

/*
 * D1 returns SQLite values: booleans are 0/1 and JSON columns are text.
 * These mappers turn rows back into the shapes the UI already uses.
 */

type Row = Record<string, unknown>;

const bool = (v: unknown) => v === 1 || v === true || v === "1";
const str = (v: unknown) => (v === null || v === undefined ? null : String(v));
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));

function parseJson<T>(v: unknown, fallback: T): T {
  if (typeof v !== "string" || !v) return fallback;
  try {
    return JSON.parse(v) as T;
  } catch {
    return fallback;
  }
}

export function toCategory(r: Row): Category {
  return {
    id: String(r.id),
    name: String(r.name),
    name_en: str(r.name_en),
    slug: String(r.slug),
    description: str(r.description),
    description_en: str(r.description_en),
    sort_order: Number(r.sort_order ?? 0),
    is_active: bool(r.is_active),
    created_at: String(r.created_at),
  };
}

/**
 * Columns for a book plus its primary category (as JSON) and, optionally,
 * every category id it belongs to. Use with `FROM books b LEFT JOIN
 * categories c ON c.id = b.category_id`.
 */
export const BOOK_FROM = "books b LEFT JOIN categories c ON c.id = b.category_id";
export const BOOK_COLUMNS = `b.*,
  CASE WHEN c.id IS NULL THEN NULL ELSE json_object(
    'id', c.id, 'name', c.name, 'name_en', c.name_en, 'slug', c.slug,
    'description', c.description, 'description_en', c.description_en,
    'sort_order', c.sort_order, 'is_active', c.is_active, 'created_at', c.created_at
  ) END AS category_json`;
/**
 * Same as BOOK_COLUMNS minus the long descriptions, for lists and cards
 * (keeps cached lists small and cheap to parse).
 */
export const BOOK_LIST_COLUMNS = BOOK_COLUMNS.replace(
  "b.*",
  `b.id, b.title, b.title_en, b.slug, b.author, b.author_en, b.publisher, b.publisher_en,
   b.isbn, NULL AS description, NULL AS description_en, b.category_id, b.price_try, b.price_usd,
   b.discount_percent, b.pages, b.language, b.publication_year, b.stock, b.is_featured,
   b.is_bestseller, b.is_new_arrival, b.is_visible, b.is_deleted, b.cover_url, b.gallery,
   b.created_at, b.updated_at`
);
export const BOOK_COLUMNS_WITH_CATEGORY_IDS = `${BOOK_COLUMNS},
  (SELECT json_group_array(bc.category_id ORDER BY bc.position)
     FROM book_categories bc WHERE bc.book_id = b.id) AS category_ids_json`;

export function toBook(r: Row): Book {
  const category = parseJson<Row | null>(r.category_json, null);
  return {
    id: String(r.id),
    title: String(r.title),
    title_en: str(r.title_en),
    slug: String(r.slug),
    author: String(r.author),
    author_en: str(r.author_en),
    publisher: str(r.publisher),
    publisher_en: str(r.publisher_en),
    isbn: str(r.isbn),
    description: str(r.description),
    description_en: str(r.description_en),
    category_id: str(r.category_id),
    category_ids: parseJson<string[]>(r.category_ids_json, r.category_id ? [String(r.category_id)] : []),
    price_try: Number(r.price_try ?? 0),
    price_usd: num(r.price_usd),
    discount_percent: Number(r.discount_percent ?? 0),
    pages: num(r.pages),
    language: str(r.language),
    publication_year: num(r.publication_year),
    stock: Number(r.stock ?? 0),
    is_featured: bool(r.is_featured),
    is_bestseller: bool(r.is_bestseller),
    is_new_arrival: bool(r.is_new_arrival),
    is_visible: bool(r.is_visible),
    is_deleted: bool(r.is_deleted),
    cover_url: str(r.cover_url),
    gallery: parseJson<string[]>(r.gallery, []),
    created_at: String(r.created_at),
    updated_at: String(r.updated_at),
    category: category ? toCategory(category) : null,
  };
}

export function toProfile(r: Row): Profile {
  return {
    id: String(r.id),
    full_name: str(r.full_name),
    phone: str(r.phone),
    role: r.role === "admin" ? "admin" : "customer",
    is_suspended: bool(r.is_suspended),
    created_at: String(r.created_at),
  };
}

export function toAddress(r: Row): Address {
  return {
    id: String(r.id),
    user_id: String(r.user_id),
    label: String(r.label),
    full_name: String(r.full_name),
    phone: String(r.phone),
    country: String(r.country),
    city: String(r.city),
    district: str(r.district),
    postal_code: str(r.postal_code),
    address_line: String(r.address_line),
    is_default: bool(r.is_default),
    created_at: String(r.created_at),
  };
}

export function toOrderItem(r: Row): OrderItem {
  return {
    id: String(r.id),
    order_id: String(r.order_id),
    book_id: str(r.book_id),
    title: String(r.title),
    author: str(r.author),
    unit_price: Number(r.unit_price),
    quantity: Number(r.quantity),
  };
}

export function toOrder(r: Row): Order {
  return {
    id: String(r.id),
    order_number: String(r.order_number),
    user_id: String(r.user_id),
    status: r.status as Order["status"],
    payment_status: r.payment_status as Order["payment_status"],
    payment_provider: str(r.payment_provider),
    payment_reference: str(r.payment_reference),
    currency: r.currency as Order["currency"],
    exchange_rate: Number(r.exchange_rate),
    subtotal: Number(r.subtotal),
    shipping_cost: Number(r.shipping_cost),
    tax_amount: Number(r.tax_amount),
    total: Number(r.total),
    shipping_full_name: String(r.shipping_full_name),
    shipping_phone: String(r.shipping_phone),
    shipping_country: String(r.shipping_country),
    shipping_city: String(r.shipping_city),
    shipping_district: str(r.shipping_district),
    shipping_postal_code: str(r.shipping_postal_code),
    shipping_address_line: String(r.shipping_address_line),
    tracking_number: str(r.tracking_number),
    notes: str(r.notes),
    created_at: String(r.created_at),
    updated_at: String(r.updated_at),
  };
}

export function toTestimonial(r: Row): Testimonial {
  return {
    id: String(r.id),
    name: String(r.name),
    role: str(r.role),
    message: String(r.message),
    is_visible: bool(r.is_visible),
    sort_order: Number(r.sort_order ?? 0),
  };
}

export function toContactMessage(r: Row): ContactMessage {
  return {
    id: String(r.id),
    name: String(r.name),
    email: String(r.email),
    subject: str(r.subject),
    message: String(r.message),
    is_read: bool(r.is_read),
    created_at: String(r.created_at),
  };
}

export function toActivityLog(r: Row): ActivityLog {
  return {
    id: String(r.id),
    admin_id: str(r.admin_id),
    action: String(r.action),
    entity: String(r.entity),
    entity_id: str(r.entity_id),
    details: parseJson<Record<string, unknown> | null>(r.details, null),
    created_at: String(r.created_at),
  };
}
