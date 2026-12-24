---
id: GET /media/{assetId}
auth: public
feature: "—"
test: test/endpoint/public/media-proxy.test.ts
dependsOn: []
settings: []
i18n: n/a
notes: "The reason the bucket can stay private — and the one place a scan verdict decides whether bytes leave on a public path."
---

# GET /media/{assetId} — scenarios

- **Auth:** public · **Test:** `test/endpoint/public/media-proxy.test.ts`

## What the proxy is for, and why it is not a convenience

Object storage hands out URLs that leak the bucket name and the key layout, cannot be revoked, and
carry whatever cache headers the bucket was configured with years ago. Serving the bytes through our
own domain means **we** own the headers, the verdict check and the 404 — and it means an asset can
stop being public without anybody rotating a URL.

So the assertions worth writing are not "the bytes came back". They are: which headers, which
refusals, and whether a refusal can be told apart from a miss.

## Three reasons to refuse, and they must be one answer

A missing id, a **private** asset and one whose scan verdict does not permit serving are all 404 and
all identical. "This file is private" tells a caller the id was right; "this file is infected" tells
them it is here. S3 compares the three bodies **to each other** rather than to a literal, so a future
message change cannot split them apart quietly, and checks that neither refusal carries the
`Content-Disposition` or the immutable cache that a success would.

## Two content classes, one `if` apart

An image rendering inline is the point of the endpoint. An uploaded PDF or Word file rendering inline
is a document executing in **our** origin, so a RAW asset is forced to download under
`default-src 'none'; sandbox`. An SVG is served inline — it is an image — but under its own locked
policy, because a direct navigation to the asset URL is a navigation to a document that can carry
script. Both are asserted rather than assumed: the branch is one condition, and a condition is one
edit away from being wrong.

## The cache is a year, and that is only safe because keys are content-addressed

`public, max-age=31536000, immutable` on every success of the ORIGINAL (a variant is rebuilt in place and answers `max-age=0, must-revalidate` with an ETag instead, F-410). The bytes behind a key never change — the key
is a hash of them — so an "edit" is a new asset with a new id. That is the fact the header depends
on, and it is why nothing here revalidates: there is nothing to revalidate against.

## Not applicable

`validation` (the only parameter is a path segment with no format to violate; an unusable id is the
404 in S3), `round-trip` (a read), `conflict`, `unauth`/`forbidden`/`ownership` (public by
definition — the access-controlled reads are the album download and the case document, each with its
own endpoint), `list`, `feature-gate`, `locale` (a byte stream has none), `ratelimit` (the
`public-unauthenticated` tier's, whose behaviour belongs to
`test/endpoint/_meta/rate-limit-policy.test.ts`).

| #   | Given / When                                           | Then                                                                                                                | Class    |
| --- | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------- | -------- |
| S1  | an uploaded PNG                                        | 200, `image/png`, the immutable cache, `nosniff`, and the stored bytes unchanged                                    | happy    |
| S2  | 🔴 an uploaded PDF                                     | 200, forced `attachment`, `default-src 'none'; sandbox` — a document cannot render inline                           | happy    |
| S3  | 🔴 an unknown id, a PRIVATE asset, and an INFECTED one | three identical 404s, no disposition, no immutable cache                                                            | notfound |
| S4  | an uploaded SVG                                        | 200 under `default-src 'none'; style-src 'unsafe-inline'; sandbox`, with `nosniff`                                  | happy    |
| S5  | a tokenless read                                       | 200 and no `Set-Cookie` — the proxy is cacheable and identifies nobody                                              | pii      |
| S6  | 🔴 a record whose file storage does not hold           | 404 `media.media_not_found` on every driver, no immutable cache, and a warning in the log that names the key (#192) | notfound |
| S7  | 🔴 an `<img>` on a page of another origin              | `Cross-Origin-Resource-Policy: cross-origin`; a JSON answer and a private file keep `same-origin` (#192)            | happy    |

S6 and S7 are in `test/endpoint/media/public-file.test.ts`.

## Sabotage

`if (!asset || !isPubliclyServable(asset))` reduced to `if (!asset)` → S3 red. Anchor asserted
unique; restored with `git checkout --` on the explicit path.
