/**
 * The grammar of a content type's key: what a type may be called, and so what
 * `/content/{typeKey}` admits (#1144).
 *
 * A lowercase letter, then lowercase letters, digits, `-` and `_`.
 *
 * ## Why both separators
 *
 * The write took `-` only, since content types could first be created
 * (2026-08-05). Every seed wrote `_`: nineteen types, nine of them blocks
 * (`case_program`, `demo_article`, `journal_hero`…). Nothing public checked
 * until W7.21 (#961) gave `GET /content/{typeKey}` and `/filters` "the content
 * type key's own pattern" to bound what the filters route echoes back. From
 * then on, `GET /content/demo_program` answered 400 on every seeded instance,
 * a routable type listing nothing while `/content/demo_program/{slug}` still
 * answered 200.
 *
 * Renaming nineteen keys would move every reference to them: block keys in
 * compositions and templates, saved searches, relation definitions, and a
 * migration on every instance that ever ran the seed. The grammar was the
 * outlier, and it is the grammar that moves. Both separators is also what the
 * wider practice admits for a type identifier. Contentful's content type ids
 * are `/^[a-zA-Z0-9-_.]{1,64}$/`
 * (https://www.contentful.com/developers/docs/references/content-management-api/content-types/),
 * and Directus 8 made a collection's name by lowercasing it and turning its
 * spaces into `_` (https://v8.docs.directus.io/guides/collections.html). `_`
 * is an unreserved character in a URL path (RFC 3986 §2.3), and field keys here
 * have always been `snake_case`.
 *
 * What #961 wanted bounded stays bounded: no capitals, no dots, no slashes, no
 * spaces, nothing that is not a key.
 *
 * ## Where it applies, and where it deliberately does not
 *
 * The write, and the three public routes whose key is the whole address:
 * `/content/{typeKey}`, `/filters` and `/specs/compare`. The routes under an
 * entry (`/content/{typeKey}/{slug}…`) keep `minLength: 1`. They resolve the
 * type before anything else and 404 a key that names none, so nothing
 * unresolved is echoed back. Adding the pattern there would only tighten a
 * request bound (`spec:diff`: breaking) to refuse keys that cannot exist.
 */
export const TYPE_KEY_PATTERN = "^[a-z][a-z0-9_-]*$";
