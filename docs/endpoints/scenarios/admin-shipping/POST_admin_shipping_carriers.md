---
id: POST /admin/shipping/carriers
auth: admin
feature: "—"
test: test/endpoint/admin/shipping-carriers-and-methods.test.ts
dependsOn: []
settings: []
i18n: error messages only
notes: "Credentials are encrypted with secret-box on write and never readable again. An unknown `providerKey` is 422; a duplicate `key` is 409. ✅ `settings` is still plaintext by design, but a credential-shaped key in it is refused 422 (#906, wave 8)."
---

# POST /admin/shipping/carriers — installing a courier account

- **Tier:** 4 · **Auth:** admin (`shipping.create` ← `shipping:manage`)
- **Test:** `test/endpoint/admin/shipping-carriers-and-methods.test.ts`

## The credential is written once and never read back

`mergeCredentials` encrypts each supplied value with `encryptSecret` before it reaches the repository,
so what lands in the `credentials` JSON column is a `v1:` secret-box blob. Nothing in the admin API
decrypts it — only `resolveCarrier` does, at quote time, and its result never leaves the service.

The encryption at rest is already proved by `test/integration/shipping-carriers.test.ts` under
_AC7 — credentials are encrypted at rest and never returned_, which asserts the stored `v1:` blob and
that `resolveCarrier` decrypts it back. S2 defers to it rather than asserting the same rule twice;
what the scenarios here add is the layer that test cannot reach.

That layer is worth naming. Between the mapper and the client sits a Fastify **response schema**, and
a response schema silently strips fields it does not declare — which is how a mapper returning a
`passwordHash` once left a PII check green elsewhere in this programme. `carrierSchema` declares no
`credentials` property, so if the mapper ever stopped masking, the schema would hide the regression
from any assertion made on the response body alone. The scenarios that watch the HTTP boundary here
and on the two read endpoints are therefore not a duplicate of AC7; they are the half of the question
AC7 does not ask.

## Two validation layers, two statuses

The JSON schema decides shapes — `key` must match `^[a-z0-9][a-z0-9_-]*$`, `name` is 1–120 characters,
no unknown properties — and refuses with **400** `REQUEST_VALIDATION` before the handler runs. The
service decides meaning and refuses with **422**: `assertProviderRegistered` rejects a `providerKey`
that no plugin claims, naming the field. S4 asserts the 422 and its `details.fields.providerKey`,
because the panel renders that key inline and "it 422s" would not be enough to prove the form is
usable.

`providerKey` is optional and the column defaults to `"manual"`, which is registered — so the optional
field is not a hole. S3 asserts the default explicitly, since a default that drifted to an
unregistered value would make every carrier created without one permanently unusable, silently.

## What the sabotage proved: the response schema is the guard, not the mapper

The masking looks like it lives in `toCarrierDTO`, which maps `credentials` to `credentialFields`.
It does not. Three runs, on the create, get and list scenarios together:

| broken                                                                   | result                                                    |
| ------------------------------------------------------------------------ | --------------------------------------------------------- |
| the mapper alone — `toCarrierDTO` also returns the raw `credentials` bag | **green**                                                 |
| the schema alone — `carrierSchema` declares a `credentials` property     | **green**                                                 |
| both                                                                     | **red**, on the `v1:` assertion, in the list and the read |

A Fastify response schema strips fields it does not declare, so the leaking mapper never reached the
wire. `carrierSchema` omitting `credentials` is what keeps the secret in, and the mapper is a
convenience on top of it. That is worth knowing in both directions: adding a `credentials` property to
that schema removes the protection even though nothing about the mapper changed, and the scenarios
here catch the pair rather than either half.

This is the shape the lane contract records from an earlier bundle, where a mapper returning a
`passwordHash` left a PII check green until the schema was broken too. It reproduces exactly here.

## Duplicate keys are checked twice, and only one of the two is load-bearing

`createCarrierAdmin` does a `findCarrierByKey` first and _also_ catches P2002. The pre-check gives the
common case a clean 409; the catch covers the race where two requests pass the check together. S5
asserts the 409 and that exactly one row exists afterwards — the count is the part that matters, since
a 409 returned while a second row was written would be worse than a 500.

Removing the pre-check leaves every scenario green: the P2002 catch answers 409 by itself. So S5
proves _that a duplicate is refused_, not that the pre-check exists — the two layers are genuinely
redundant, which is the right design and also the reason no scenario here can distinguish them. Stated
rather than papered over, because a green suite after deleting a guard is the thing worth knowing.

## ✅ settings is plaintext beside credentials — #906, fixed in wave 8

The same write accepts two configuration bags and treats them oppositely: `credentials` is encrypted
and masked, `settings` is stored raw and returned on every read. Both are right about themselves.
What was missing is anything saying **which of the two a new key belongs in** — so the next
integration puts an API key in the readable one and every operator who can open the page gets it.

A key whose NAME reads as a credential (`key`, `secret`, `token`, `password`, any case, at any depth)
is now refused **422** with every offender named at once. The matcher is on the name and not the
value: a value-shaped heuristic cannot tell a token from an opaque account number, and being wrong
in that direction refuses legitimate configuration for a reason the operator cannot act on.

🔴 **Not the same as "settings cannot hold a secret".** An operator who puts one in a field named
`region` is not stopped, and nothing on this side of the wire can stop them. What the rule buys is
that the mistake people actually make — because a vendor's docs call it `apiKey` — is refused with
an answer saying where it belongs.

The shape is shared: `PaymentMethod` and `AutomationProvider` hold the same pair of columns, were
found by the schema derivation in `test/endpoint/_meta/plaintext-config-blobs.test.ts`, and are fixed
in the same commit. S7 is the positive here, S7b the refusal; the PATCH document carries its own (S4b), because a create guard says nothing about the update.

| #   | Given / When                                                         | Then                                                                                               | Class              |
| --- | -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | ------------------ |
| S1  | `{ key, name, providerKey: "manual", credentials: { token } }`       | 201; the DTO carries `credentialFields: ["token"]` and no value; the row exists                    | happy + round-trip |
| S2  | 🔴 the row from S1, read from the database                           | `credentials.token` is a `v1:` blob — **covered by `shipping-carriers.test.ts` AC7**, not repeated | pii + round-trip   |
| S3  | `{ key, name }` and nothing else                                     | 201; `providerKey` defaults to `"manual"` — which is registered — `enabled` true, `sortOrder` 0    | happy + round-trip |
| S4  | `providerKey: "dhl-express"`                                         | 422 `VALIDATION_FAILED` naming `providerKey`; no row written                                       | validation         |
| S5  | the same `key` twice                                                 | 409 `CONFLICT`; exactly one row afterwards                                                         | conflict           |
| S6  | no `key`; `key: "Bad Key"`; a 121-character `name`; a stray property | 400 `REQUEST_VALIDATION` each, naming the offending field                                          | validation         |
| S7  | `settings: { region: "eu" }`                                         | 201; stored and returned in plaintext, which is the point of that half                             | happy + round-trip |
| S7b | ✅ `settings: { apiKey, region, auth: { token } }`                   | 422 naming `settings.apiKey` **and** `settings.auth.token`; no row written — **#906**              | pii + validation   |
| S8  | any successful create                                                | one audit row: `shipping.create`, `targetType: "shipping"`, `metadata.resource: "carrier"`         | round-trip         |
| S9  | no cookie; an admin without `shipping:manage`; a customer            | 401, 403, 403 — and no row written by any of them                                                  | unauth + forbidden |

**Not applicable:** `notfound` (no id in the request), `list`, `ownership` (instance-wide by ruling),
`feature-gate`, `locale`, `ratelimit` (admin default tier).
