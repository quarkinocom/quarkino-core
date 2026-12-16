---
id: PUT /admin/media/{id}/focal-point
auth: admin
feature: "—"
test: test/endpoint/admin/media-library.test.ts
dependsOn:
  - POST /admin/media/
settings: []
i18n: n/a
notes: "A hotspot as FRACTIONS, not pixels. Null is not the centre. Which renditions are rebuilt is owned by test/integration/media-focal-point.test.ts and referenced rather than repeated."
---

# PUT /admin/media/{id}/focal-point — scenarios

- **Auth:** admin · **Permission:** `media.edit`
- **Depends on:** `POST /admin/media/`
- **Test:** `test/endpoint/admin/media-library.test.ts`

## Fractions, because a pixel stops meaning anything the first time an image is resized

The column is `Decimal(9, 8)` in 0..1, and the schema's reasoning is worth carrying here: a rendition is
regenerated at whatever size the policy asks for, so a pixel coordinate is wrong as soon as it is
useful, while a fraction survives every resize the pipeline will ever do.

It is also a **hotspot, not a crop rectangle** — the point that must survive any further crop a front
end applies on its own, which is why it is in the public shape rather than kept as an editing aid.

## Both axes together, and null is not the middle

`focalPointBodySchema` requires `x` and `y` together: half a hotspot is not a hotspot, and allowing one
would make "is it set?" a question with three answers. `{"focalPoint": null}` is how it is **cleared**,
and cleared is distinguishable from `{x: 0.5, y: 0.5}` for ever — one is nobody having looked, the other
is a person saying the middle is right. The pipeline treats them identically today; the record does not,
and S3 asserts the two are still told apart on the way back out.

## The refusal names the axis, not the object

`details.fields` comes back keyed `focalPoint.x` or `focalPoint.y` rather than `focalPoint`, and the
missing half of an incomplete pair is the half that is named:

```
{"focalPoint":{"x":1.5,"y":0.5}}  → details.fields: { "focalPoint.x": … }
{"focalPoint":{"x":0.5}}          → details.fields: { "focalPoint.y": … }
```

Worth a line because it is better than the obvious implementation and a test written against the
obvious one fails: "focalPoint is wrong" would not tell an editor which handle they dragged out of the
frame. The first draft of S4 asserted the object-level name and was corrected by the run.

## What this document does not re-test

`test/integration/media-focal-point.test.ts` owns the consequences: that only the renditions which
**crop** are rebuilt (a hotspot is spent by `fit: "cover"`, which happens only where a spec names a
height, so a width-only rendition cannot change by a pixel and re-encoding it would rewrite objects for
nothing); that the original is never touched, because it is the canonical bytes and the dedupe key; that
every rendition stays in the row after a partial rebuild; and that a non-image is refused rather than
recorded with a hotspot nothing can use.

Those are rendition-pipeline rules with an owner. What this file asserts is the endpoint: the value
round-trips, the envelope of each refusal, and the guard set.

## Not applicable

- **conflict** — an idempotent write of one value.
- **ownership**, **feature-gate**, **ratelimit**, **list**, **locale** — no per-actor scoping, no flag,
  no limiter, not a collection, nothing translatable.

## Scenarios

| #   | Given / When                                                          | Then                                                                                                             | Class                  |
| --- | --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ---------------------- |
| S1  | `{x: 0.25, y: 0.75}` on an image                                      | 200; the row stores both, and `GET /admin/media/{id}` returns them                                               | `happy` · `round-trip` |
| S2  | The same value written twice                                          | 200 both; the second changes nothing                                                                             | `happy`                |
| S3  | 🔴 `{"focalPoint": null}` after a value                               | 200; the read gives `null` — **not** `{x: 0.5, y: 0.5}`                                                          | `round-trip`           |
| S4  | `x: 1.5`; then `y: -0.1`; then `x` alone; then an undeclared property | 400 `REQUEST_VALIDATION` each, naming the **axis** (`focalPoint.x` / `focalPoint.y`); the stored value unchanged | `validation`           |
| S5  | An SVG asset                                                          | refused rather than recorded — a hotspot on something with no renditions is unusable                             | `validation`           |
| S6  | An id that names nothing                                              | 404 in the envelope, not 500                                                                                     | `notfound`             |
| S7  | The 200 body                                                          | the asset shape, with no `storageKey`, bucket URL or credential                                                  | `pii`                  |
| S8  | No cookie, then a garbage token                                       | 401 both; the stored value unchanged                                                                             | `unauth`               |
| S9  | An admin holding `content:manage` only                                | 403; the stored value unchanged                                                                                  | `forbidden`            |
