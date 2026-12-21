---
id: GET /admin/media/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/media-library.test.ts
dependsOn:
  - POST /admin/media/
settings: []
i18n: n/a
notes: "One asset, in the shape every media response uses. The focal point is in the schema on purpose — fast-json-stringify would strip it out silently otherwise."
---

# GET /admin/media/{id} — scenarios

**Labels (F-230).** The answer carries `labels` (`key`, `name`, `colour`, `assignedAt`) beside the record: the labels on it that this operator may use, as the label list shows them; none is `[]`.

- **Auth:** admin · **Permission:** `media.view`
- **Depends on:** `POST /admin/media/`
- **Test:** `test/endpoint/admin/media-library.test.ts`

## A serialiser that strips is a serialiser that can delete a feature

`assetSchema` carries a comment that is worth repeating, because it names the failure mode this whole
programme is about:

> ⚠️ `fast-json-stringify` strips any property the response schema does not model, so omitting this
> here would silently delete the focal point from the wire while every service-level test kept passing.

That is the layer-above problem in one line, and it cuts both ways. It is why a leak test written only
against the serialised body proves less than it looks: the schema is doing the work, and a mapper that
started returning `storageKey` would leave it green. So S5 asserts the **DTO** as well as the wire —
the same discipline `media-upload-grant.test.ts` uses for the storage key.

## What the shape says

`url` is the proxied WebP for an image and the plain proxy path otherwise; `variants` is the named
rendition set, empty for a video or an SVG; `width`/`height` are the intrinsic dimensions the pipeline
read from the bytes; `focalPoint` is null when nobody has set one, _which is not the same as the
centre_ even though the pipeline treats them identically today.

That last distinction is a decision, not an accident, and it is the one a test must not collapse: a
null focal point means nobody looked, and `{x: 0.5, y: 0.5}` means a person said the middle is right.

## Not applicable

- **round-trip**, **conflict**, **validation** — a read with one path parameter and no body.
- **ownership**, **feature-gate**, **ratelimit**, **list**, **locale** — no per-actor scoping, no flag,
  no limiter, not a collection, nothing translatable.

## Scenarios

| #   | Given / When                                     | Then                                                                             | Class       |
| --- | ------------------------------------------------ | -------------------------------------------------------------------------------- | ----------- |
| S1  | An image asset                                   | 200; kind, mime, size, dimensions and four named variants, each with a proxy url | `happy`     |
| S2  | An SVG asset                                     | 200; `variants: {}` and null dimensions — the shape does not pretend             | `happy`     |
| S3  | An asset with a focal point set, and one without | `{x, y}` and `null` — distinguishable                                            | `happy`     |
| S4  | An id that names nothing                         | 404 in the envelope, not 500                                                     | `notfound`  |
| S5  | The body, and the DTO behind it                  | no `storageKey`, no bucket URL, no checksum, no policy id                        | `pii`       |
| S6  | No cookie, then a garbage token                  | 401 both                                                                         | `unauth`    |
| S7  | An admin holding `content:manage` only           | 403                                                                              | `forbidden` |
