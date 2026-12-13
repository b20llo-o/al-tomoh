#!/usr/bin/env node
// Copies every row from Supabase (Postgres) into a D1 database.
//
// Idempotent: every row is written with INSERT … ON CONFLICT DO UPDATE, so the
// script can be re-run at any time (e.g. once for staging, again right before
// the production cutover to pick up the latest changes). With --prune, rows
// that no longer exist in Supabase are removed from D1 as well.
//
// Afterwards it re-reads every table from D1 and compares row counts and a
// SHA-256 checksum of the content with what was read from Supabase.
//
// Usage:
//   SUPABASE_ACCESS_TOKEN=… SUPABASE_PROJECT_REF=… CLOUDFLARE_API_TOKEN=… CLOUDFLARE_ACCOUNT_ID=… \
//   node scripts/migration/migrate-data.mjs --db al-tomoh-db-staging --env staging \
//        --images-base https://images.al-tomoh.com [--prune] [--verify-only]
//
// The generated SQL contains password hashes: it is only ever written to a
// temporary directory and deleted straight after it is executed.
import { createHash } from "node:crypto";
import { d1ExecFile, d1Query, isoTs, lit, parseArgs, requireEnv, supabaseQuery } from "./lib.mjs";

const args = parseArgs();
const DB = args.db;
const ENV = typeof args.env === "string" ? args.env : undefined;
const IMAGES_BASE = String(args["images-base"] ?? "https://images.al-tomoh.com").replace(/\/$/, "");
if (!DB) {
  console.error("--db <d1 database name> is required");
  process.exit(1);
}
const REF = requireEnv("SUPABASE_PROJECT_REF");
const STORAGE_PREFIX = `https://${REF}.supabase.co/storage/v1/object/public/book-covers/`;

const rewriteUrl = (u) =>
  typeof u === "string" && u.startsWith(STORAGE_PREFIX) ? `${IMAGES_BASE}/${u.slice(STORAGE_PREFIX.length)}` : u;
const bool = (v) => (v ? 1 : 0);
const num = (v) => (v === null || v === undefined ? null : Number(v));
const json = (v) => (v === null || v === undefined ? null : JSON.stringify(v));

/** Tables in foreign-key order. `rows` maps a Supabase row to D1 columns. */
const TABLES = [
  {
    name: "users",
    pk: ["id"],
    source:
      "select id, email, encrypted_password, email_confirmed_at, last_sign_in_at, created_at, updated_at " +
      "from auth.users where deleted_at is null and coalesce(is_anonymous, false) = false order by id",
    map: (r) => ({
      id: r.id,
      email: String(r.email).trim().toLowerCase(),
      password_hash: r.encrypted_password || null,
      email_verified_at: isoTs(r.email_confirmed_at),
      last_sign_in_at: isoTs(r.last_sign_in_at),
      created_at: isoTs(r.created_at),
      updated_at: isoTs(r.updated_at ?? r.created_at),
    }),
    // Never replace a hash the new system has already upgraded.
    conflictOverrides: {
      password_hash:
        "CASE WHEN users.password_hash LIKE 'pbkdf2-%' THEN users.password_hash ELSE excluded.password_hash END",
    },
  },
  {
    name: "profiles",
    pk: ["id"],
    source: "select * from public.profiles order by id",
    map: (r) => ({
      id: r.id,
      full_name: r.full_name,
      phone: r.phone,
      role: r.role,
      is_suspended: bool(r.is_suspended),
      created_at: isoTs(r.created_at),
    }),
  },
  {
    name: "categories",
    pk: ["id"],
    source: "select * from public.categories order by id",
    map: (r) => ({
      id: r.id,
      name: r.name,
      name_en: r.name_en,
      slug: r.slug,
      description: r.description,
      description_en: r.description_en,
      sort_order: num(r.sort_order) ?? 0,
      is_active: bool(r.is_active),
      created_at: isoTs(r.created_at),
    }),
  },
  {
    name: "books",
    pk: ["id"],
    source: "select * from public.books order by id",
    map: (r) => ({
      id: r.id,
      title: r.title,
      title_en: r.title_en,
      slug: r.slug,
      author: r.author,
      author_en: r.author_en,
      publisher: r.publisher,
      publisher_en: r.publisher_en,
      isbn: r.isbn,
      description: r.description,
      description_en: r.description_en,
      category_id: r.category_id,
      price_try: num(r.price_try) ?? 0,
      price_usd: num(r.price_usd),
      discount_percent: num(r.discount_percent) ?? 0,
      pages: num(r.pages),
      language: r.language,
      publication_year: num(r.publication_year),
      stock: num(r.stock) ?? 0,
      is_featured: bool(r.is_featured),
      is_bestseller: bool(r.is_bestseller),
      is_new_arrival: bool(r.is_new_arrival),
      is_visible: bool(r.is_visible),
      is_deleted: bool(r.is_deleted),
      cover_url: rewriteUrl(r.cover_url),
      gallery: JSON.stringify((r.gallery ?? []).map(rewriteUrl)),
      created_at: isoTs(r.created_at),
      updated_at: isoTs(r.updated_at ?? r.created_at),
    }),
  },
  {
    // Derived from books.category_id + books.category_ids (primary first).
    name: "book_categories",
    pk: ["book_id", "category_id"],
    source: "select id, category_id, category_ids from public.books order by id",
    expand: (r) => {
      const ids = [];
      for (const c of [r.category_id, ...(r.category_ids ?? [])]) if (c && !ids.includes(c)) ids.push(c);
      return ids.map((category_id, position) => ({ book_id: r.id, category_id, position }));
    },
  },
  {
    name: "addresses",
    pk: ["id"],
    source: "select * from public.addresses order by id",
    map: (r) => ({
      id: r.id,
      user_id: r.user_id,
      label: r.label,
      full_name: r.full_name,
      phone: r.phone,
      country: r.country,
      city: r.city,
      district: r.district,
      postal_code: r.postal_code,
      address_line: r.address_line,
      is_default: bool(r.is_default),
      created_at: isoTs(r.created_at),
    }),
  },
  {
    name: "orders",
    pk: ["id"],
    source: "select * from public.orders order by id",
    map: (r) => ({
      id: r.id,
      order_number: r.order_number,
      user_id: r.user_id,
      status: r.status,
      payment_status: r.payment_status,
      payment_provider: r.payment_provider,
      payment_reference: r.payment_reference,
      currency: r.currency,
      exchange_rate: num(r.exchange_rate) ?? 1,
      subtotal: num(r.subtotal) ?? 0,
      shipping_cost: num(r.shipping_cost) ?? 0,
      tax_amount: num(r.tax_amount) ?? 0,
      total: num(r.total) ?? 0,
      shipping_full_name: r.shipping_full_name,
      shipping_phone: r.shipping_phone,
      shipping_country: r.shipping_country,
      shipping_city: r.shipping_city,
      shipping_district: r.shipping_district,
      shipping_postal_code: r.shipping_postal_code,
      shipping_address_line: r.shipping_address_line,
      tracking_number: r.tracking_number,
      notes: r.notes,
      created_at: isoTs(r.created_at),
      updated_at: isoTs(r.updated_at ?? r.created_at),
    }),
  },
  {
    name: "order_items",
    pk: ["id"],
    source: "select * from public.order_items order by id",
    map: (r) => ({
      id: r.id,
      order_id: r.order_id,
      book_id: r.book_id,
      title: r.title,
      author: r.author,
      unit_price: num(r.unit_price),
      quantity: num(r.quantity),
    }),
  },
  {
    name: "wishlists",
    pk: ["id"],
    source: "select * from public.wishlists order by id",
    map: (r) => ({ id: r.id, user_id: r.user_id, book_id: r.book_id, created_at: isoTs(r.created_at) }),
  },
  {
    name: "testimonials",
    pk: ["id"],
    source: "select * from public.testimonials order by id",
    map: (r) => ({
      id: r.id,
      name: r.name,
      role: r.role,
      message: r.message,
      is_visible: bool(r.is_visible),
      sort_order: num(r.sort_order) ?? 0,
    }),
  },
  {
    name: "contact_messages",
    pk: ["id"],
    source: "select * from public.contact_messages order by id",
    map: (r) => ({
      id: r.id,
      name: r.name,
      email: r.email,
      subject: r.subject,
      message: r.message,
      is_read: bool(r.is_read),
      created_at: isoTs(r.created_at),
    }),
  },
  {
    name: "newsletter_subscribers",
    pk: ["id"],
    source: "select * from public.newsletter_subscribers order by id",
    map: (r) => ({ id: r.id, email: String(r.email).trim().toLowerCase(), created_at: isoTs(r.created_at) }),
  },
  {
    name: "site_content",
    pk: ["key"],
    source: "select * from public.site_content order by key",
    map: (r) => ({
      key: r.key,
      value: JSON.stringify(r.value).split(STORAGE_PREFIX).join(`${IMAGES_BASE}/`),
      updated_at: isoTs(r.updated_at),
    }),
  },
  {
    name: "store_settings",
    pk: ["key"],
    source: "select * from public.store_settings order by key",
    map: (r) => ({ key: r.key, value: JSON.stringify(r.value), updated_at: isoTs(r.updated_at) }),
  },
  {
    name: "activity_logs",
    pk: ["id"],
    source: "select * from public.activity_logs order by id",
    map: (r) => ({
      id: r.id,
      admin_id: r.admin_id,
      action: r.action,
      entity: r.entity,
      entity_id: r.entity_id,
      details: json(r.details),
      created_at: isoTs(r.created_at),
    }),
  },
];

function upsertSql(table, row) {
  const cols = Object.keys(row);
  const updates = cols
    .filter((c) => !table.pk.includes(c))
    .map((c) => `${c} = ${table.conflictOverrides?.[c] ?? `excluded.${c}`}`);
  const conflict = updates.length
    ? `ON CONFLICT(${table.pk.join(", ")}) DO UPDATE SET ${updates.join(", ")}`
    : `ON CONFLICT(${table.pk.join(", ")}) DO NOTHING`;
  return `INSERT INTO ${table.name} (${cols.join(", ")}) VALUES (${cols.map((c) => lit(row[c])).join(", ")}) ${conflict};`;
}

const keyOf = (table, row) => table.pk.map((k) => row[k]).join("\u0000");

function checksum(table, rows) {
  const cols = rows.length ? Object.keys(rows[0]).sort() : [];
  const sorted = [...rows].sort((a, b) => (keyOf(table, a) < keyOf(table, b) ? -1 : 1));
  const h = createHash("sha256");
  for (const r of sorted) h.update(JSON.stringify(cols.map((c) => r[c] ?? null)) + "\n");
  return h.digest("hex");
}

async function loadSource() {
  const out = {};
  for (const table of TABLES) {
    const rows = await supabaseQuery(table.source);
    out[table.name] = table.expand ? rows.flatMap(table.expand) : rows.map(table.map);
    console.log(`read   ${table.name.padEnd(24)} ${String(out[table.name].length).padStart(5)} rows`);
  }
  return out;
}

function write(source) {
  const CHUNK = 400_000; // bytes of SQL per wrangler call
  for (const table of TABLES) {
    const rows = source[table.name];
    const statements = [];
    if (table.name === "book_categories") {
      // Replace each book's set so removed categories disappear too.
      const books = [...new Set(rows.map((r) => r.book_id))];
      for (const id of books) statements.push(`DELETE FROM book_categories WHERE book_id = ${lit(id)};`);
    }
    for (const row of rows) statements.push(upsertSql(table, row));
    let buf = "";
    let sent = 0;
    for (const s of statements) {
      if (buf.length + s.length > CHUNK && buf) {
        d1ExecFile(DB, buf, { env: ENV });
        buf = "";
      }
      buf += s + "\n";
      sent++;
    }
    if (buf) d1ExecFile(DB, buf, { env: ENV });
    console.log(`wrote  ${table.name.padEnd(24)} ${String(rows.length).padStart(5)} rows`);
  }
}

function prune(source) {
  // Children first so nothing is orphaned mid-way (FKs cascade anyway).
  for (const table of [...TABLES].reverse()) {
    if (table.name === "book_categories") continue; // handled per book above
    const keys = source[table.name].map((r) => r[table.pk[0]]);
    const sql = keys.length
      ? `DELETE FROM ${table.name} WHERE ${table.pk[0]} NOT IN (${keys.map(lit).join(", ")});`
      : `DELETE FROM ${table.name};`;
    d1ExecFile(DB, sql, { env: ENV });
  }
  // Categories of books that no longer exist go with the book (cascade).
  console.log("pruned rows that no longer exist in Supabase");
}

function verify(source) {
  let ok = true;
  console.log("\ntable                    source     d1   checksum");
  for (const table of TABLES) {
    const cols = source[table.name].length ? Object.keys(source[table.name][0]) : null;
    const d1Rows = d1Query(DB, `SELECT ${cols ? cols.join(", ") : "*"} FROM ${table.name}`, { env: ENV });
    const a = checksum(table, source[table.name]);
    const b = checksum(table, d1Rows);
    const same = source[table.name].length === d1Rows.length && a === b;
    ok &&= same;
    console.log(
      `${table.name.padEnd(24)} ${String(source[table.name].length).padStart(6)} ${String(d1Rows.length).padStart(6)}   ${same ? "match" : "MISMATCH"}`
    );
  }
  return ok;
}

const started = Date.now();
const source = await loadSource();
if (!args["verify-only"]) {
  write(source);
  if (args.prune) prune(source);
}
const ok = verify(source);
console.log(`\n${ok ? "OK" : "FAILED"} in ${((Date.now() - started) / 1000).toFixed(1)}s`);
process.exit(ok ? 0 : 1);
