---
id: GET /content/{typeKey}/{slug}
auth: public
feature: "—"
test: test/endpoint/public/content-read.test.ts
dependsOn:
  - GET /content/{typeKey}
settings: []
i18n: per-locale
notes: "🔴 The no-fallback rule (M28 T28.5) lives here, and it is the one most easily broken by being helpful."
---

# GET /content/{typeKey}/{slug} — scenarios

- **Auth:** public
- **Depends on:** `GET /content/{typeKey}`
- **Test:** `test/endpoint/public/content-read.test.ts`

## 🔴 A missing translation is a refusal, not a fallback

Asked for a locale the entry has no translation in, this endpoint returns **404**, never the default
locale's content. That is M28 T28.5, and it is the rule most easily broken, because breaking it looks
like kindness: a fallback keeps the page rendering, and every test written against a fully translated
fixture goes on passing. What ships is a Persian storefront full of English.

So the assertions here are about the refusal and what it carries, not about the happy translation.

The 404 is **usable**, which is what separates it from merely being correct:

- `Content-Language` is the requested locale, and the message is translated into it;
- `details.availableLocales` lists every locale the entry does exist in, each with **its own slug**
  and text direction, so a client can redirect rather than show an error.

That last part is why S8 exists. Asking for `/content/landing/one?locale=fa` when the Persian
sibling lives at `yek` is still a 404 — `one` is the English address — but the response hands back
`fa:yek`. A test that only asserted "404" would pass against a refusal that told the client nothing,
and the client would have no way to reach a page that exists.

## An unknown locale is not a translation request

`?locale=klingon` degrades to the default and serves, with `Content-Language: en`. The distinction
is deliberate: "I want Persian and you have none" is a real answer a client can act on; "that is not
a language" is a malformed hint, and refusing it would take a working page away over a typo in a
query string.

## 🔴 A reference to an unpublished entry is null, and the assertion is over the whole body

A published page may point at a draft — an editor unpublishes a target and the link survives. It
resolves to `null`; it is never a 500, and the draft's title never appears.

S6 asserts the absence over the **entire serialised body** rather than over the field. A leaked title
arrives inside a resolved summary object, and a check on the field's shape would miss a title carried
beside it. The fixture titles the draft _UNANNOUNCED COLLABORATION_ for the same reason a leak test
uses a distinctive string: a generic one can be present by accident.

## 🔒 A field naming a `readPermission` is withheld (F-053)

The public entry payload carries the public field view only: a field bound to a read permission is
absent from `data`, the same rule the list applies. Proved in
`test/endpoint/public/content-read.test.ts`.

| #   | Given / When                                                 | Then                                                                                                  | Class    |
| --- | ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------- | -------- |
| S4  | a published entry                                            | 200 with fields, blocks and SEO falling back to the title                                             | happy    |
| S4a | a published entry, then written again at a later instant     | `updatedAt` is the row's own last write, on the page and on the type's list, and moves with the write | happy    |
| S5  | a draft, an unknown slug, an unknown type                    | 404 for each                                                                                          | notfound |
| S6  | 🔴 a published entry referencing a draft                     | the reference is `null`, never a 500, and the draft's title is nowhere in the body — AC 4             | pii      |
| S7  | 🔴 `?locale=fa` with no Persian translation                  | 404, `Content-Language: fa`, translated, listing `en` — AC 1                                          | locale   |
| S8  | 🔴 the same, with a Persian sibling at another slug          | the refusal lists `fa:yek` so the client can go there — AC 1                                          | locale   |
| S9  | 🔴 the Persian entry at its own slug                         | 200, `Content-Language: fa`, Persian field values — AC 1                                              | happy    |
| S10 | 🔴 `Accept-Language: fa`, then an unknown locale             | the header negotiates; the unknown locale degrades to a 200 in `en` — AC 1                            | locale   |
| S11 | 🔒 an entry carrying a field with a `readPermission` (F-053) | 200; the field is absent from `data`                                                                  | pii      |
| S12 | 🔒 sisters in early access and behind an entitlement (#336)  | `availableLocales`, on the page and in the 404, names only those the reader may open                  | pii      |

**Not applicable:** `validation` (a type key and a slug; an unmatched one is a 404 rather than a
malformed input), `round-trip` (read-only), `unauth` and `forbidden` (public — an entitlement gate
exists and is asserted in `test/endpoint/admin/entry-visibility.test.ts`, where the fixture that sets
one up lives), `conflict`, `ownership`, `list`, `feature-gate`, `ratelimit` (app default).
