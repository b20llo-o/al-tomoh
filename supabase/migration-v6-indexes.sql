-- ============================================================================
-- Al-Tomoh — migration v6: listing indexes (additive, safe to re-run)
-- Every catalogue and admin list orders by created_at; there was no index.
-- ============================================================================
create index if not exists books_created_at_idx on public.books (created_at desc);
create index if not exists books_listing_idx on public.books (is_deleted, is_visible, created_at desc);
