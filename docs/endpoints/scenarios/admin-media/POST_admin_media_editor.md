---
id: POST /admin/media/editor
auth: admin
feature: "—"
test: test/endpoint/admin/media-library.test.ts
dependsOn: []
settings: []
i18n: n/a
notes: "The same pipeline as the library upload with a three-field answer. 200, not 201 — it reports an embeddable URL rather than a created resource. #923 is closed on both doors, which is the point of asserting it here as well."
perf:
  notBenchable: "the library upload's pipeline — a load test measures libvips and the bucket"
---

# POST /admin/media/editor — scenarios

- **Auth:** admin · **Permission:** `media.create`
- **Test:** `test/endpoint/admin/media-library.test.ts`

## One pipeline, two answers

The bytes go through `acceptUpload` exactly as the library upload's do — same policy, same sniff, same
caps, same dedupe, same renditions. What differs is the response: `{ assetId, kind, url }`, where the
`url` is the **proxied WebP** an editor can paste straight into a document.

`policy-enforcement.meta.test.ts` is the guard that keeps that true: it fails naming any path that
writes an `Asset` without coming through `acceptUpload`. So the scenarios here do not re-test the
policy — they test that this route reaches it, and that its own answer is right. Re-asserting the
sniff and the caps on both routes would give the repository two tests of one rule.

What _is_ asserted twice, deliberately, is the refusal set — 401, 403 and the content mismatch —
because "the editor route forgot its guard" is exactly the kind of thing a second entry point gets
wrong, and it costs three lines to know.

## 200, and the reason it is not 201

The library upload answers 201 with the asset; this answers 200 with a URL. Both create a row, so the
difference is not about creation — it is about what the caller asked for. An editor is not managing a
library resource, it is asking "what do I embed?", and the answer is a link. Recorded because a test
written against the sibling's status code would fail here for a reason that is not a bug.

## The response is deliberately small, and that is the security property

Three fields. No storage key, no bucket URL, no policy, no checksum, no dimensions. The `url` is the
`/media/{id}/webp` proxy path, so an embedded image is served through our origin with our access
rules, and a document full of these links never contains a bucket address. S5 asserts the whole body
rather than key by key, because the schema strips what it does not model and the leak that matters is
a field somebody adds to the schema later.

## Not applicable

- **conflict** — identical bytes dedupe to the existing asset and answer with its URL; there is
  nothing to collide.
- **ownership**, **feature-gate**, **ratelimit**, **list**, **locale** — no per-actor scoping, no flag,
  no limiter, not a collection, nothing translatable.

## Scenarios

| #   | Given / When                                      | Then                                                                                                          | Class                  |
| --- | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | ---------------------- |
| S1  | A real PNG                                        | **200** with `{assetId, kind: "IMAGE", url}`; the row exists and the url is the `/media/{id}/webp` proxy path | `happy` · `round-trip` |
| S2  | An SVG                                            | 200 with kind `SVG` and the un-suffixed proxy path — an SVG has no WebP rendition to point at                 | `happy` · `round-trip` |
| S3  | Bytes that are not an image, declared `image/png` | `422 MEDIA_UNSUPPORTED`; no row — the editor route reaches the same policy                                    | `validation`           |
| S4  | A truncated but genuine PNG                       | 422 `media.image_undecodable` here too, and nothing in the bucket (#923 closed)                               | `validation`           |
| S5  | The 200 body                                      | three fields and no fourth: no storage key, no bucket URL, no credential                                      | `pii`                  |
| S6  | The same bytes as an existing asset               | 200 pointing at the **existing** asset id; still one row                                                      | `round-trip`           |
| S7  | No cookie, then a garbage token                   | 401 both; no row                                                                                              | `unauth`               |
| S8  | An admin holding `content:manage` only            | 403; no row                                                                                                   | `forbidden`            |
