---
id: GET /media/{assetId}/{variant}
auth: public
feature: "—"
test: test/endpoint/public/media-proxy.test.ts
dependsOn:
  - GET /media/{assetId}
settings: []
i18n: n/a
notes: "A variant is a KEY INTO A MAP, never a path fragment — and an unknown one is a 404, not a quiet fall back to the original."
---

# GET /media/{assetId}/{variant} — scenarios

- **Auth:** public · **Test:** `test/endpoint/public/media-proxy.test.ts`

## The whole endpoint is one lookup

```ts
const variants = (asset.variants ?? {}) as Record<string, ImageVariant>;
const match = variants[variant];
if (!match) throw new NotFoundError({ messageKey: "media.media_variant_not_found" });
```

The variant name never becomes part of a storage key — it selects one that the pipeline wrote. That
is what makes S4's traversal attempts uninteresting to the storage layer, and it is worth an
assertion precisely because it would stop being true the moment somebody "optimised" the map away.

## AC 1's first half is a claim about what did NOT come back

A handler that fell back to the original on an unknown variant would answer 200 with plausible bytes
and look entirely reasonable in a browser. So S2 does not assert a status code alone: it fetches the
original first and asserts the refusal's payload is **not** those bytes, and that it does not carry
the year-long cache a real rendition would.

Four names are tried, and each is a different way to be wrong: a name that was never a variant, one
that looks like a variant plus a digit, the correct name in the wrong case, and a plausible synonym.

## AC 1's third half, and the layer that actually decides

`original` is not a rendition; it is the raw file, handled by the same route. Two URLs for one thing
are two chances to disagree about the content type, and a proxy that answered `image/webp` for a PDF
would corrupt every download of it.

🔴 Worth recording: **the content type computed from the asset row is only a fallback.**

```ts
const resolvedType = object.contentType ?? contentType;
```

The stored object's own type wins. An earlier version of S3 asserted only that the two routes
**agree**, and sabotaging the resolved type to a constant left it green — the two routes agreed on
being wrong together, which is exactly the failure a single shared code path makes likely. The
scenario now carries an ABSOLUTE assertion as well (a PNG is `image/png`, a PDF is
`application/pdf`), and that version does fail.

## Not applicable

`validation` (the variant is a free path segment; every unusable value is the 404 in S2/S4),
`round-trip`, `conflict`, `unauth`/`forbidden`/`ownership`, `list`, `feature-gate`, `locale`,
`ratelimit` — same reasons as the un-variant route one file over.

| #   | Given / When                                                  | Then                                                                                                                                           | Class    |
| --- | ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| S1  | `thumb` and `full` of one image                               | 200 each, `image/webp`, `max-age=0, must-revalidate` with an ETag (a variant is rebuilt in place, F-410), and not the same bytes as each other | happy    |
| S2  | 🔴 `ghost`, `webp2`, `ORIGINAL`, `thumbnail`                  | 404 each, and the body is NOT the original's bytes — no quiet fall back                                                                        | notfound |
| S3  | 🔴 `original`, against the un-variant route and against a PDF | the raw file, the asset's own content type, and the same answer from both URLs                                                                 | happy    |
| S4  | 🔴 `..`, `../original`, an encoded traversal                  | refused, and never the immutable cache — the name is a map key, not a path                                                                     | notfound |
| S5  | a RAW document asked for `thumb`                              | 404 (its variant map is empty), while the same asset without a variant still streams                                                           | notfound |
| S6  | an unknown asset id with a REAL variant name                  | 404 — the asset is resolved first, so a valid rendition name buys nothing                                                                      | notfound |
| S7  | 🔴 every rendition of an asset marked INFECTED                | 404 for all of them and for the original — the verdict is on the ASSET, not per object                                                         | notfound |
| S8  | 🔴 a rendition storage does not hold                          | 404 `media.media_not_found`, and no immutable cache (#192)                                                                                     | notfound |
| S9  | 🔴 a rendition shown by a page of another origin              | `Cross-Origin-Resource-Policy: cross-origin` on the 200 **and on the 304**, whose headers replace the stored ones (#192)                       | happy    |

S8 and S9 are in `test/endpoint/media/public-file.test.ts`.

## Sabotage

Each anchor asserted unique, each restored with `git checkout --` on the explicit path:

- the unknown-variant throw replaced with a fall back to the original → S2 red;
- `resolvedType` replaced with a constant → S3 red (and green against the agreement-only version it
  replaced, which is why that version was strengthened).
