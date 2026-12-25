---
id: GET /admin/shipping/carriers
auth: admin
feature: "—"
test: test/endpoint/admin/shipping-carriers-and-methods.test.ts
dependsOn: [POST /admin/shipping/carriers]
settings: []
i18n: error messages only
notes: "Returns `providers` beside `carriers` — the installed plugins, bounded by the build and never paginated. Credential VALUES never appear; `settings` does, in plaintext — and a credential-shaped key can no longer be written into it (#906, wave 8)."
---

# GET /admin/shipping/carriers — who can actually ship, and what is installed

- **Tier:** 4 · **Auth:** admin (`shipping.list` ← `shipping:manage`)
- **Test:** `test/endpoint/admin/shipping-carriers-and-methods.test.ts`
- **Whose:** the instance's. An operator acting for one organisation is 403 `organization.instance_only` (#222), covered by `test/endpoint/_meta/instance-writes.test.ts`.

## Two lists in one response, with different rules

The envelope is `{ carriers, providers, total, page, pageSize }`. Only `carriers` is paginated.
`providers` is the registry of installed provider plugins — `listShippingProviderKeys()`, which today
returns exactly `["manual"]` — and it is deliberately unpaginated because it is bounded by the build,
not by the data. S2 asserts it is present and correct **on an empty shop**, because that is the case
the panel needs it for: the create form's provider picker has to be populated before the first carrier
exists.

That also makes `providers` the reason an unknown `providerKey` is a 422 and not a free-text field.
The write endpoints reject anything not in this list; see `POST /admin/shipping/carriers`.

## What a carrier reveals

`toCarrierDTO` maps `credentials` to `credentialFields` — `Object.keys(creds)`, the names only. The
values are `v1:` secret-box blobs at rest and never leave the service. S3 asserts the negative on the
whole serialised body rather than field by field, because a leak would most likely arrive as a new
field somebody added to the DTO, not as a change to the one being watched.

`settings` is the exception, and it is returned verbatim on purpose: the admin form has to render
it. That is what makes the write-side rule necessary rather than optional — a credential stored there
would come back to every operator who can open this page, on every read. Since wave 8 the write
refuses a credential-shaped key (#906, on the POST and PATCH documents), so S4 pins the read, which
is unchanged and must stay so.

| #   | Given / When                                                 | Then                                                                                    | Class              |
| --- | ------------------------------------------------------------ | --------------------------------------------------------------------------------------- | ------------------ |
| S1  | two carriers with different `sortOrder`                      | 200; both listed, ordered by `sortOrder` then `name`; `total`/`page`/`pageSize` correct | happy + list       |
| S2  | no carriers at all                                           | 200; `carriers: []`, `total: 0`, and `providers` still `["manual"]`                     | list               |
| S3  | 🔴 a carrier created with `credentials: { token: "s3cret" }` | the token appears nowhere in the body; `credentialFields: ["token"]` does               | pii                |
| S4  | ✅ the same carrier with `settings: { region: "eu" }`        | `settings` comes back in plaintext — by design, and the write is what bounds it (#906)  | pii                |
| S5  | `sort=-name`, then `sort=createdAt`; then `sort=credentials` | the two sort as asked; the third 400s naming `sort` — the allow-list is an enum         | validation + list  |
| S6  | `pageSize=1&page=2`; then `pageSize=0`; then `pageSize=101`  | one row and `total: 2`; then 400; then 400 — the cap is 100                             | validation + list  |
| S7  | no cookie; an admin without `shipping:manage`; a customer    | 401, 403, 403                                                                           | unauth + forbidden |

**Not applicable:** `round-trip` (read-only), `conflict`, `notfound` (no id), `ownership`
(instance-wide by ruling), `feature-gate`, `locale` (error messages only), `ratelimit` (admin tier).
