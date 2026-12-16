# Content engine design — fields + features (composable), i18n, query

Synthesis after the user shared a 37-"Feature" catalog from an older CMS (a
behavior-composition model) + confirmed unifying form/content fields, JSON rich
text, product-as-two-parts, and entry-per-locale i18n. Grounded against Strapi /
Sanity / Payload / Directus patterns (2026).

## The model: ContentType = FieldDefinitions (atoms) + Features (behaviors)

Two composable layers:

1. **FieldDefinitions** — the shared typed-field layer (unify with M9 forms): TEXT/TEXTAREA/RICHTEXT(JSON)/EMAIL/PHONE/NUMBER/BOOLEAN/DATE/SELECT/MULTISELECT/RADIO/CHECKBOX/SLUG/URL/JSON/IMAGE/VIDEO/GALLERY/FILE/RELATION/GROUP/REPEATER. Each field declares validation + **filterable/sortable/searchable** flags (drives the query layer).
2. **Features (behaviors)** — opt-in capabilities a content type enables; each contributes fields + behavior + query + admin-UI hints. Maps the user's old-project catalog:
   - Base: Core, Text, SecondTitle, Synopsis, ContentTypeDescription/Image.
   - Custom fields: CustomFieldFeature → our FieldDefinition layer.
   - Routing: Slug, ShortLink.
   - Publishing/workflow: Draft, CustomPublishedAt, Visibility.
   - i18n: Locales, AutoTranslation.
   - Structure/taxonomy: Organizability, Division, Nested (tree), Order (manual), (Category/Tag).
   - Media: Image, HeaderImage, Albums (galleries), Files.
   - Geo: Map.
   - Relations: RelationPosts (related content).
   - Engagement/analytics: Like, Favorite, Rate, Statistic, Pin.
   - Discovery/SEO: Searchable, SiteMap (+ SEO fields).
   - Specialized: Event (date/place), PropertySpecifications (key/value specs), SubscriptionPackage (paywall).
   - Admin/presentation: ListView, SingleView, Panel, Widgets.

We already partially own: Slug, Draft/publish, taxonomy, media (coming), ordering, SEO, search — from M9 + planned. Product/Article/Page = content types that enable the relevant features.

## Power vs clutter → UX is critical (user's emphasis)

Answer: **features are opt-in per content type**, with **presets/templates** (a "Blog" preset enables Core+Slug+Draft+Taxonomy+SEO+HeaderImage+Related; a "Landing" preset enables Sections+SEO; a "Product" preset enables commerce). Admin field editor groups fields by feature into **tabs/collapsible sections** (like Payload). We shape the API so the admin UI (built in AI Studio) can render a clean, progressive builder. Backend's job = enable it; UI = frontend's.

## Pages = dynamic sections (industry-standard "dynamic zone / blocks / StreamField")

A page/landing = a content entry whose `sections` field is a **REPEATER of heterogeneous block types** (Strapi "Dynamic Zone", Payload "Blocks", Sanity portable-text objects, Wagtail StreamField). The 17 storefront blocks become seeded section content-types. This is exactly "make a landing content type and arrange/fill its fields."

## Rich text = structured JSON (portable-text-like) — CONFIRMED

Give the frontend structured JSON so it renders however it wants, with **inline media** and safe (no raw HTML injection). Matches Sanity Portable Text.

## i18n = entry-per-locale, linked (the user's "sisterhood") — VALIDATED

Two industry schools: **field-level** (Payload/Strapi v5: one entry, each field multi-locale) vs **document/entry-level** (Sanity: one entry per language, linked by a translation reference). **Decision: entry-per-locale**, because:

- The user described exactly this: e.g. "About Us" = two rows, **same slug**, different locale, linked by a `translationGroupId` (sisterhood) so siblings are findable.
- **Sanity explicitly recommends document-level (entry-per-locale) for rich-text/Portable-Text** content — field-level localization of portable text explodes attribute counts. Since our content is JSON-rich-text-heavy, entry-per-locale is the correct fit.
- Model: `ContentEntry { locale, translationGroupId, slug }`; `@@unique([siteId, locale, contentTypeId, slug])`; siblings share `translationGroupId`. AutoTranslation feature can seed a sibling.

## Query layer (user: "very important") — filter / sort / range / search / paginate

- Fields flagged `filterable/sortable/searchable` are indexed. Storage: **hybrid** — frequently-queried fields promoted to real columns (or Postgres **generated columns** over JSONB) + **GIN index** on the JSONB values bag; long-tail stays in JSONB.
- **Search:** Postgres FTS (tsvector) first (SearchableFeature builds the index); Meilisearch/Typesense later if needed.
- A generic query API: `?filter[field][op]=val&sort=-publishedAt&range[price]=100..500&page=&pageSize=&locale=&q=`. Directus-style. Server-side always (never client-side dumps like the current Shopify collection page).

## Product = two parts (user's exact words) — CONFIRMED hybrid

1. **Presentation** (marketing): list + single pages → **a content type** using the full engine (gallery, specs, description, SEO, related, media).
2. **Commerce core** (order/cart logic): first-class relational **Product → Variant → Inventory → Price(EUR)**; "variety within one product" = variants (a bag in 2 colors). Cart/Order reference variants with immutable snapshots.
   The content entry and the commerce product are linked (one owns/refs the other). Content engine for browsing; relational core for money/stock integrity.

## CMS research (grounding) — sources

Strapi (dynamic zones + components, UI builder, i18n now core, plugin ecosystem), Payload (schema-as-code, field-level i18n, blocks, customizable admin), Sanity (schema-as-code, Portable Text, GROQ, document-level i18n for rich text), Directus (data-platform, strong querying, DB-first). We borrow: blocks/dynamic-zones for pages, components/groups for reusable field sets, entry-per-locale i18n for JSON rich text, a Directus-style filter/sort query API, Payload-style grouped admin field editor.
