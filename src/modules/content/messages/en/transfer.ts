/** English catalogue: the exporters' and importers' names, descriptions and columns, as the catalogues show them (#20 D14). A file keeps the English header. */
export const enContentTransfer: Readonly<Record<string, string>> = {
  "content_transfer.export.content_entries.description":
    "Entries of ONE content type, with that type's own fields as columns. The content type is required — an entry's columns are its type's, so the union of every type would be a file whose header changes when an unrelated type gains a field. Group, gallery, album, image and video fields are deliberately absent: a spreadsheet cannot carry them and an asset id means nothing in another instance. Taxonomy, reference and multi-select fields are written as slugs and values joined by “; ”.",
  "content_transfer.export.content_entries.label": "Content entries",
  "content_transfer.export.seo_redirects.description":
    "Every redirect rule, with the target kind and the hit count as read-only context. Re-import the file to bulk-edit them: the source path is the key, and a row that would close a redirect loop is refused with the chain named.",
  "content_transfer.export.seo_redirects.label": "Redirects",
  "content_transfer.field.content_type": "Content type",
  "content_transfer.field.enabled": "Enabled",
  "content_transfer.field.hits": "Hits",
  "content_transfer.field.locale": "Locale",
  "content_transfer.field.match_kind": "Match kind",
  "content_transfer.field.note": "Note",
  "content_transfer.field.order": "Order",
  "content_transfer.field.parent_slug": "Parent slug",
  "content_transfer.field.provenance": "Provenance",
  "content_transfer.field.published_at": "Published at",
  "content_transfer.field.slug": "Slug",
  "content_transfer.field.sort_order": "Sort order",
  "content_transfer.field.source_path": "Source path",
  "content_transfer.field.status": "Status",
  "content_transfer.field.status_code": "Status code",
  "content_transfer.field.target": "Target",
  "content_transfer.field.target_kind": "Target kind",
  "content_transfer.field.title": "Title",
  "content_transfer.field.url_key": "URL key",
  "content_transfer.import.content_entries.description":
    "Entries of ONE content type, matched on type, locale and slug. The identity tuple and the public URL key are read-only, and so are the status and the publish date (publish in the panel); the type's own fields are writable, with taxonomy and reference cells carrying slugs rather than ids. It never creates a content type, a term or a field, and it cannot reach specs, prices, blocks or assets — the paired export emits no column for any of them.",
  "content_transfer.import.content_entries.label": "Content entries",
  "content_transfer.import.seo_redirects.description":
    "Bulk-create and bulk-edit redirect rules from a file. The source path is the key. A row that would close a redirect loop is refused with the target that closes it, and a redirect somebody typed by hand is never silently pointed somewhere else.",
  "content_transfer.import.seo_redirects.label": "Redirects",

  // --- the filters (backlog 1474) ---
  "content_transfer.filter.content_type.label": "Content type",
  "content_transfer.filter.enabled.label": "Enabled",
  "content_transfer.filter.language.label": "Language",
  "content_transfer.filter.match_kind.label": "Match kind",
  "content_transfer.filter.origin.description":
    "Whether a person made the redirect or the system did.",
  "content_transfer.filter.origin.label": "Origin",
  "content_transfer.filter.status.label": "Status",
  "content_transfer.filter.updated_from.label": "Changed from",
  "content_transfer.filter.updated_to.label": "Changed until",
  "content_transfer.filter.status.option.draft": "Draft",
  "content_transfer.filter.status.option.published": "Published",
  "content_transfer.filter.status.option.archived": "Archived",
  "content_transfer.filter.origin.option.manual": "Made by a person",
  "content_transfer.filter.origin.option.automatic": "Made by the system",
  "content_transfer.filter.match_kind.option.exact": "One exact address",
  "content_transfer.filter.match_kind.option.pattern": "A pattern of addresses",
  "content_transfer.filter.match_kind.option.address": "A changed address pattern of a type",
};
