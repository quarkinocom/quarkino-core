---
id: GET /media/{assetId}/{variant}/{name}
auth: public
feature: "—"
test: test/endpoint/public/media-proxy.test.ts
dependsOn:
  - GET /media/{assetId}/{variant}
settings: []
i18n: n/a
notes: "The address every answer gives a size: a name for people, and `v`, which names the bytes and lets a cache keep them for a year."
---

# GET /media/{assetId}/{variant}/{name} — scenarios

- **Auth:** public · **Test:** `test/endpoint/public/media-proxy.test.ts`

The handler is `GET /media/{assetId}/{variant}`'s, refusals included, and its document holds for this route
too. What is added is the address.

- **`v` is a claim about the bytes, and it is checked.** Only the version of the cut as it is now earns the
  immutable year. An older one, which a cached page may still hold, gets today's cut and is told to ask
  again; so a moved focal point never leaves an old crop kept under a current address.
- **`name` is never read.** It is the picture's title, else its file's name, so it can change; an address
  with last year's name must not break.
- The answer varies by no language and no storefront key and sets no cookie, or a shared cache would keep a
  copy for each. A refusal is a sentence and does vary.

## Not applicable

`validation`, `round-trip`, `conflict`, `unauth`/`forbidden`/`ownership`, `list`, `feature-gate`, `locale`:
the same reasons as the route without a name.

| #   | Given / When                                             | Then                                                                                         | Class    |
| --- | -------------------------------------------------------- | -------------------------------------------------------------------------------------------- | -------- |
| S1  | 🔴 the `url` an upload answers for `card`                | 200, the bytes the plain address gives, `immutable`; a `304` with its tag is `immutable` too | happy    |
| S2  | another name, or none, with the same `v`                 | the same                                                                                     | happy    |
| S3  | 🔴 the focal point moves                                 | a new `url`, `immutable`; the old one is 200 with today's cut and `must-revalidate`          | happy    |
| S4  | `Accept-Language` and an unknown storefront key are sent | 200 with neither in `Vary`, no `Content-Language`, no cookie                                 | happy    |
| S5  | an unknown size                                          | 404 `media.media_variant_not_found`, never immutable, and varies by language                 | notfound |
