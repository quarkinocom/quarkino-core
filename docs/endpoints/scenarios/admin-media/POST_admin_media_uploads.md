---
id: POST /admin/media/uploads
auth: admin
feature: "—"
test: test/endpoint/admin/media-upload-grant.test.ts
dependsOn:
  - POST /admin/media/uploads/{id}/confirm
settings:
  - upload_grant_daily_limit_per_actor
i18n: n/a
notes: "Mints a short-lived capability to write ONE object whose bytes never touch this server. The client never chooses the key, and the conditions are enforced by storage rather than by us."
---

# POST /admin/media/uploads — scenarios

- **Auth:** admin · **Permission:** `media.create` · **Feature:** none
- **Depends on:** `POST /admin/media/uploads/{id}/confirm`
- **Settings:** `upload_grant_daily_limit_per_actor`
- **Test:** `test/endpoint/admin/media-upload-grant.test.ts`

## This endpoint's output is a capability, and the file never arrives here

Every other endpoint in the media area carries bytes through this server and returns a resource.
This one returns a **signed POST** — a URL, a set of fields, and an expiry — and the file goes
straight from the browser to the bucket. Nothing this server does afterwards can un-write an object
somebody was given the right to write.

So the scenario class is **authority**: who may mint, for which policy, and under what conditions.
Two consequences shape every scenario below.

**The conditions are enforced by storage, not by us.** The grant carries the policy's byte range and
its content-type prefix as _conditions of the signature_, so an over-sized or wrong-typed post is
refused by the provider before a byte is accepted. That is the design's whole point, and it is also
why a suite of refusals alone would be worthless: **a broken signing URL refuses everything**. The
acceptance has to be asserted beside the refusals, which is why the live provider case
(`test/endpoint/media/local-upload.test.ts` against the local driver, and the Contabo suite against
a real one) asserts a compliant post _succeeds_ in the same file as the refusals.

**The client never chooses the key.** Not "the key is validated" — there is **no request property
through which a key could be suggested**, and the scenario asserts that about the schema rather than
about a rejection. A validated key is a check somebody can weaken; an absent field is not.

## Two refusals that must look identical

An unknown policy key and a caller who may not use a real one both answer **404**. A distinct answer
would make this endpoint an oracle for which upload policies an instance has configured, which is a
map of what it stores and where.

The issuance quota refuses with **its own** error code rather than the rate limiter's, because
"you have minted too many grants today" and "you are calling too fast" are different facts with
different remedies, and an operator who cannot tell them apart retries the one that will never work.

## What the response may carry, and the sabotage that proved where the guard is

The grant DTO is `{ id, url, fields, expiresAt }` and nothing else. `fields` legitimately carries the
key — it is a condition of the signature and the browser must send it back — and **no other property
may**.

That claim is asserted twice, at two layers, and the reason is written into the test: a sabotage
adding `storageKey` to the DTO **passed** the wire-level assertion, because `fast-json-stringify`
strips any property the response schema does not model. The wire was clean while the object behind it
was not. So the claim is also asserted over the object the service returns — the layer that makes it
— because the schema's protection holds only while nobody widens the schema, and the widening and
the leak would be in different commits by different people.

That is the same two-layer shape this round has found on the assist catalogue and elsewhere, and it
is the reason to record **which layer does the work** rather than only that the test is green.

## Scenarios

Owned by `test/endpoint/admin/media-upload-grant.test.ts`, which is scenario-first and labels its
groups G1–G9.

| #   | Given / When                                                      | Then                                                                          | Class                  |
| --- | ----------------------------------------------------------------- | ----------------------------------------------------------------------------- | ---------------------- |
| 1   | A compliant request                                               | 201 with `{id, url, fields, expiresAt}`                                       | `happy`                |
| 2   | A second request                                                  | a second, distinct key — no key is ever reused                                | `happy`                |
| 3   | 🔴 The key in the grant                                           | derived server-side under the policy's prefix                                 | `round-trip`           |
| 4   | 🔴 The request schema itself                                      | has no property through which a caller could name a key                       | `validation`           |
| 5   | 🔴 The conditions handed to storage                               | the policy's own byte range and the declared type, per kind                   | `round-trip`           |
| 6   | A declared size above the policy's cap                            | 422 **before** anything is minted, with the message key the real upload gives | `validation`           |
| 7   | A type the policy does not allow                                  | refused before the mint                                                       | `validation`           |
| 8   | 🔴 An unknown policy key, and a caller without the right          | the same 404 — neither learns whether the other's case applies                | `notfound`             |
| 9   | 🔴 Past the actor's daily allowance                               | 429 `UPLOAD_QUOTA_EXCEEDED` — its own code, not the limiter's                 | `ratelimit`            |
| 10  | A grant older than the window                                     | does not count against the allowance                                          | `ratelimit`            |
| 11  | A guest, then a customer, then an operator without `media.create` | 401, 403, 403 — and nothing is minted                                         | `unauth` · `forbidden` |
| 12  | 🔴 The response body, then the DTO behind it                      | neither carries the storage key outside `fields`                              | `pii`                  |

**Not applicable.** `conflict` — two mints are two capabilities by design, which is scenario 2.
`list` — not a collection. `ownership` — a grant is owned at **confirm**; minting writes a row in the
acting organisation and there is nothing of anybody else's to reach. `locale` — no translatable
content. `feature-gate` — the direct-upload **mode** gates the sibling local-upload route
(`test/endpoint/media/local-upload.test.ts` LU1 asserts the 404 on an instance running direct), not
this one.
