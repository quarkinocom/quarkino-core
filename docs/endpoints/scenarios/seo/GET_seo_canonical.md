---
id: GET /seo/canonical
auth: public
feature: "—"
test: test/endpoint/public/seo-and-sitemap.test.ts
dependsOn:
  - GET /content/{typeKey}/{slug}
settings: []
i18n: per-locale
notes: "The only SEO read whose answer depends on WHO is asking — and the only one that is never shared-cached, guest response included."
---

# GET /seo/canonical — scenarios

- **Auth:** public, with optional recognition · **Test:** `test/endpoint/public/seo-and-sitemap.test.ts`, `test/endpoint/public/seo-two-shops.test.ts`

## The odd one out in this bundle

Its neighbours describe the site: same answer for everybody, `public, max-age=3600`. This one
describes a PAGE, and a page can be restricted — so a members-only entry is a 404 for one reader and
an answer for another, and the alternates list only the locales that reader may see.

That is why `authenticateOptional` runs **before** the lookup rather than after it, and why the whole
response is `private, no-store`.

## 🔴 The guest response is `no-store` too, and that is the difference from #928

The public content router marks only the AUTHENTICATED response `no-store` and leaves the guest copy
`public, max-age=60`. Nothing in `Vary` names the credential, so a shared cache holding the guest copy
may answer a signed-in caller from it — #928, which W7.22 closed by naming the credential in `Vary` on both branches of those routers. This one needs no `Vary` at all, because it stores nothing to match against.

This route does not have that problem, and not by accident: **every** response is `no-store`, so
there is no stored entry for a cache to match against the wrong caller. S4 asserts both callers'
headers together, because asserting only the authenticated one would leave exactly the gap #928 is
about.

## A refusal must be indistinguishable from an absence

A 403 here would confirm that a page exists, which is the disclosure the gate exists to prevent. S2
compares three bodies — a restricted entry, a draft, and a path that names nothing — and requires all
three to be identical, rather than comparing each to a literal, so a future message change cannot
split them apart quietly.

## Two ways of naming one page must produce one canonical

`?path=` and `?typeKey=&slug=` are different questions with the same answer, and S1 asserts the two
`canonical` objects are deeply equal. A canonical that varied by how it was asked for is a canonical
that does not do its job — the entire purpose of the field is that every address for a page agrees on
which one is the real one.

## A type's path pattern is its entries' address

An entry of a type with `config.pathPattern` (`/collections/{slug}`) is canonical at the patterned
address, and `?path=/collections/spring` finds it there; with no pattern it stays `/{slug}`. The
pattern is read through the same composed address the sitemap lists, so the two cannot disagree.
`test/integration/type-path-pattern.test.ts` owns it.

## Coverage referenced rather than repeated

`test/integration/seo-canonical.test.ts` owns the deeper canonical rules: a declared `canonicalPath`
winning over the slug, the url-key address agreeing with the slug address, redirect-following to the
DESTINATION's canonical, the sisters-as-alternates rule and its members-only exclusions, the absence
of a canonical for a short link, and the parity between the SQL and the TypeScript implementations
over a corpus.

## Not applicable

`round-trip` (a read), `conflict`, `forbidden` (a refusal is deliberately a 404 — see above),
`ownership` (an entry has no owner in this sense; the equivalent assertion is S2's restricted case),
`list`, `feature-gate`, `ratelimit` (the public tier's).

| #   | Given / When                                                                  | Then                                                                                   | Class      |
| --- | ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | ---------- |
| S1  | the same page asked for by path and by type + slug                            | 200 twice, with deeply equal `canonical` objects                                       | happy      |
| S2  | 🔴 a restricted entry, a draft, and a path that names nothing                 | three identical 404s                                                                   | notfound   |
| S3  | no arguments; an unknown query field; a one-character locale                  | 422 naming what to ask; 400 naming the field; 400 naming `locale`                      | validation |
| S4  | 🔴 the same path as a guest and as a signed-in reader                         | `private, no-store` for BOTH — no stored entry for a cache to mismatch (contrast #928) | pii        |
| S6  | 🔴 another shop's page asked with a storefront's key; the same page with none | the 404 of a page that does not exist; 200                                             | ownership  |
| S5  | both callers' payloads, scanned whole                                         | no credential material                                                                 | pii        |
