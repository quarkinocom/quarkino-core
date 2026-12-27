/**
 * The indexes on `entries` a filter may name (M44 T44.6c).
 *
 * ## Why a code-owned list rather than a read of the schema
 *
 * The check has to run at BOOT, and boot happens from `dist/` where
 * `prisma/schema/` and the migration SQL are not guaranteed to be
 * present. A guard that silently skipped itself in production would be a guard
 * that only ever protects the developer.
 *
 * So the list is here, and `test/unit/filter-indexes.test.ts` reads BOTH the
 * schema and every migration and fails when this list and the database disagree
 * in either direction. The boot guard is fast and always runs; the test is
 * thorough and keeps the boot guard honest. That is the same division
 * `scoped-tables.ts` uses.
 *
 * Expression indexes are included and matter most: the catalogue's price,
 * brand and availability indexes are `((data ->> 'x'))` forms that Prisma
 * cannot introspect and that live only in raw migration SQL — exactly the kind
 * a filter would claim and nobody would check.
 */
export const KNOWN_ENTRY_INDEXES: ReadonlySet<string> = new Set([
  // Declared on the model.
  "entries_content_type_id_locale_slug_key",
  "entries_content_type_id_locale_url_encode_key",
  "entries_translation_group_id_idx",
  "entries_content_type_id_status_sort_order_idx",
  "entries_status_scheduled_publish_at_idx",
  "entries_status_scheduled_unpublish_at_idx",
  "entries_organization_id_idx",
  "entries_duplicated_from_entry_id_idx",
  "entries_data_gin_idx",
  "entries_search_vector_gin_idx",
  "entries_visible_to_role_ids_gin_idx",
  // M44.
  "entries_content_type_id_status_pinned_order_sort_order_idx",
  "entries_pinned_until_idx",
  "entries_path_prefix_idx",
  "entries_parent_id_idx",
  // Raw expression indexes from `20260806090000_catalog_indexes`. Prisma cannot
  // introspect these, which is precisely why they are the ones worth patrolling.
  "entries_price_cents_idx",
  "entries_compare_at_cents_idx",
  "entries_brand_idx",
  "entries_availability_idx",
  // The catalogue's stored search text, a trigram index on a column Prisma does
  // not declare (`20270221090100_entries_search_text_stored_index`). The two on expressions
  // it replaces stay a release longer, for the one before to go back to; no
  // filter here may name them.
  "entries_search_text_stored_trgm_idx",
]);
