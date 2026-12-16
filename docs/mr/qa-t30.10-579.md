# T30.10 — Public content reads: list, detail, page and URL resolution

Closes #579

Nine endpoints, thirty scenarios, nine scenario documents. The CMS read contract the storefront
renders from, and the first endpoint-level test file for any of it.

**No defects filed.** The i18n rules the bundle calls "the ones most easily broken" hold, and the
sabotage run says so rather than the code comments.

## What is here

| File                                        |                                        |
| ------------------------------------------- | -------------------------------------- |
| `test/endpoint/public/content-read.test.ts` | 30 scenarios across the nine endpoints |
| `docs/endpoints/scenarios/content/`         | nine scenario documents                |

## 🔴 The no-fallback rule, and what makes the refusal usable

M28 T28.5: a locale with no translation returns the documented not-available response, never the
default locale's content. Breaking it looks like kindness — a fallback keeps the page rendering, and
every test written against a fully translated fixture goes on passing. What ships is a Persian
storefront full of English.

So the scenarios are about the refusal, not the happy translation. The 404 carries
`Content-Language` set to the _requested_ locale, a message translated into it, and
`details.availableLocales` listing every locale the entry does exist in with **its own slug** and
text direction.

That last part is why one scenario asks for the English slug in Persian when a Persian sibling exists
at a different slug. It is still a 404 — `one` is the English address — but the response hands back
`fa:yek`. A test asserting only "404" would pass against a refusal that told the client nothing, and
the client would have no way to reach a page that exists.

**And it is enforced twice, independently.** Sabotaging the detail route's lookup to fall back to
English reddens three detail scenarios and leaves the composed page's scenario green: the page
refuses through its own code path. Which means a fallback introduced there would undo the detail
route's refusal without any test on that route noticing — the argument for asserting it on both.

## 🔴 A url-key is scoped to a locale, and one cell of that reads as a defect

`urlEncode` is unique per **(type, locale)** and the lookup filters on the negotiated locale:

| the request                     | the answer                                   |
| ------------------------------- | -------------------------------------------- |
| English key, no locale hint     | 200, the English entry                       |
| Persian key, `?locale=fa`       | 200, the Persian entry                       |
| Persian key, **no locale hint** | 404 not-available, carrying the alternatives |
| English key, `?locale=fa`       | 404 not-available, carrying the alternatives |

The third row, found on its own, looks like a defect worth filing — the key names exactly one entry,
so why must the caller also say which language it is in? Because the key is only unique _within_ a
locale, and a lookup ignoring locale would have to pick between two entries that may share one.

It is not a trap in practice: `Accept-Language: fa` alone resolves the Persian key, so a Persian
browser following a bare link reaches the Persian page. Only a caller sending no language hint at all
gets the refusal, and the refusal hands back the alternatives.

The whole matrix is asserted in one scenario rather than as separate cases, because the shape is only
visible together — and because that row, tested alone, is exactly the sort of thing I would have
filed.

## What the preview scenarios add

The service-level suite already covers a missing, garbage and mismatched token. Two things were
missing and both are here:

- **An expired token.** Minted with a negative time-to-live. It is the case that matters most in
  practice, because a preview link pasted into a chat outlives the review it was made for.
- **A tampered signature that still parses.** One byte of the HMAC is flipped, so the payload decodes
  and only the comparison disagrees. A garbage token is refused by the shape check before the
  signature is ever examined, and proves nothing about the comparison — a real forgery is well-formed.

All four failures return the identical 401. Which one went wrong is not a visitor's business, and
"your token is expired" says the slug is a real draft.

## Sabotage runs

Four, each at an anchor asserted unique and restored with `git checkout -- <path>`.

| #   | The break                                                   | Went red                                            |
| --- | ----------------------------------------------------------- | --------------------------------------------------- |
| L1  | a missing translation falls back to English                 | S7, S8, S10 — and **not** S20, which is the finding |
| L2  | a preview token never expires                               | S28                                                 |
| L3  | the url-key lookup stops being locale-scoped                | S13                                                 |
| L4  | a reference resolves whether or not its target is published | S6                                                  |

L4 is the one to keep in mind when reading criterion 4: the leak assertion is written over the
**whole serialised body**, not over the field, because a leaked draft title arrives inside a resolved
summary object and a check on the field's shape would miss a title carried beside it.

## The acceptance criteria

| AC                                                                                              | Where       |                                                                      |
| ----------------------------------------------------------------------------------------------- | ----------- | -------------------------------------------------------------------- |
| 1 — `?locale=fa` returns fa with the header; no translation is refused, never a silent fallback | S7–S10, S20 | ✅ on the detail route and, independently, on the composed page      |
| 2 — by-url resolves the same entry as its slug route for every locale; unknown key 404s         | S11–S13     | ✅ the whole matrix                                                  |
| 3 — preview requires a valid, unexpired HMAC token                                              | S27–S30     | ✅ including the expired and tampered cases the service suite lacked |
| 4 — an unpublished reference is nulled, never a 500, never a leaked title                       | S6          | ✅ asserted over the raw body                                        |

## The check

```
npm run typecheck                        4 tsconfigs, clean
npx vitest run test/endpoint/public       2 files, 45 tests passed
npx vitest run test/endpoint/_meta/       21 files, 146 tests passed
```

`perf` is omitted from all nine documents' front-matter.
