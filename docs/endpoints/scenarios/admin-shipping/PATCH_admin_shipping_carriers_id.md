---
id: PATCH /admin/shipping/carriers/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/shipping-carriers-and-methods.test.ts
dependsOn: [POST /admin/shipping/carriers]
settings: []
i18n: error messages only
notes: "#905 closed: `null` removes a credential field, ciphertext and all, and the removal gets its own audit action. An empty string still means 'keep' — the masking convention — and the two spellings differ by one character, so each is documented. ✅ #906: a credential-shaped key in the plaintext `settings` is refused here too (S4b)."
---

# PATCH /admin/shipping/carriers/{id} — rotating a key without ever seeing it

- **Tier:** 4 · **Auth:** admin (`shipping.edit` ← `shipping:manage`)
- **Test:** `test/endpoint/admin/shipping-carriers-and-methods.test.ts`

## The credential merge is the whole endpoint

Because the panel can never read a credential back, it cannot round-trip one either: it renders a
masked box, and submitting the form unchanged sends an empty string. `mergeCredentials` encodes that
convention directly.

```ts
for (const [field, value] of Object.entries(input ?? {})) {
  if (value === null) {
    delete merged[field];
    continue;
  } // #905 — withdraw it
  if (value === "") continue; //                             leave as-is (masking)
  merged[field] = encryptSecret(value);
}
```

S2 asserts the three keeping/replacing arms in one write — replaced, left alone by omission, left
alone by empty string — because they are branches of one loop and testing them apart would not prove
they compose.

## 🔒 `null` withdraws a credential (#905)

The loop used to start from `{ ...existing }` and only ever assign. No value an operator could send
deleted a field: a real string replaced it, an empty string kept it, omission kept it, and `null` was
refused by the schema. A carrier that once held a `token` held one for the life of the row — and at
revocation time the operator could disable the carrier or delete it, but could not take the secret
out of a row that still looked configured. They could not even read the field to correct it, because
a credential is write-only; the only signal is the NAME.

`null` is the spelling (§6.8): it is what every other nullable column in this API uses, the
empty-string convention is already documented beside it, and a sub-route for one field is a surface
nobody finds. The schema is widened to `{ type: ["string", "null"] }`.

**Three spellings, one character apart, each saying what it does** — that is the reason the
empty-string arm did not simply change meaning. The panel renders a set credential as an empty box
and posts it back untouched, so `""` meaning "clear" would have every unedited form clear every
secret it displayed.

**The removal is audited on its own** — `shipping.credential_remove`, beside the update's row, naming
the carrier and the FIELD. Never the value, which is gone by then anyway. It is its own action rather
than a shape of `shipping.update` because "which credentials did this instance stop holding, and who
said so" is asked on its own, and a filter that has to read metadata to answer it is a filter nobody
writes.

**Removing a field that was never set is not an error** (S3c). A panel that posts its whole form
sends `null` for every box the operator never filled in; a 404 would make the ordinary save fail on
the absence it is asking for. Nothing is audited, because nothing was withdrawn.

**The removal path is not a read path** (AC4, S3): the answer still carries `credentialFields` and no
values, and the assertion is on the stored ROW — the DTO derives those names from the column's keys,
so a response that looked right would look exactly as right with the ciphertext still in place.

## ✅ A credential does not belong in the plaintext half (#906)

`settings` is stored and returned verbatim — the admin form has to render it — and `credentials` is
encrypted and masked. Both are right about themselves; nothing said which of the two a new key
belongs in. Since wave 8 a key whose NAME reads as a credential is refused **422**, every offender at
once, at any depth. S4b is the update's own case: the create having a guard says nothing about this
one, which is #954's lesson one model over. The rule and its bound are on the POST document.

## Rename is a 409, and the pre-check does not cover it

`updateCarrierAdmin` has no `findCarrierByKey` pre-check — only the P2002 catch. So renaming onto a
taken key is a clean 409 by the database's constraint rather than by an application read. S5 asserts
both directions: a free key succeeds and the row's key really changes, a taken one is refused and the
row is unchanged.

## 404 before the body, except when the schema speaks first

`updateCarrierAdmin` loads the row before it validates anything of its own, so a well-formed body
against a missing id is 404. But Fastify validates the body schema **before** the handler runs, so a
schema-invalid body against a missing id is **400** — the id is never looked up. S7 asserts that
ordering explicitly, because "404 wins" is the natural assumption and it is only true of the service's
own checks.

| #   | Given / When                                                                   | Then                                                                               | Class              |
| --- | ------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------- | ------------------ |
| S1  | `{ name: "Renamed" }` on a carrier with credentials, settings and a provider   | 200; the name changes and every other stored field is untouched                    | happy + round-trip |
| S2  | 🔴 `{ credentials: { token: "new", other: "" } }` on a carrier holding both    | `token` re-encrypted to a different blob, `other` byte-identical, both still named | happy + round-trip |
| S3  | 🔒 `{ credentials: { token: null } }` on a carrier holding `token` and `other` | `token` gone from the ROW and from `credentialFields`; `other` untouched           | round-trip         |
| S3b | 🔒 the same, with `other: ""` in the same write                                | one `shipping.credential_remove` row naming `token`, not `other`, and no value     | audit              |
| S3c | `{ credentials: { neverSet: null } }`                                          | 200, nothing changes, and **nothing** is recorded as withdrawn                     | round-trip         |
| S3d | 🔒 a CREATE carrying `{ token: "real", blank: null }`                          | the row holds `token` only — `null` never stores a field                           | round-trip         |
| S4  | `providerKey: "dhl-express"`                                                   | 422 `VALIDATION_FAILED` naming `providerKey`; the stored provider unchanged        | validation         |
| S4b | ✅ `settings: { region, clientSecret }`                                        | 422 naming `settings.clientSecret`; the stored blob is untouched — **#906**        | pii + validation   |
| S5  | rename to a free key; then to another carrier's key                            | 200 and the row's key changes; then 409 `CONFLICT` and it does not                 | conflict           |
| S6  | a fabricated id with a valid body                                              | 404 `NOT_FOUND`                                                                    | notfound           |
| S7  | a fabricated id with a **schema-invalid** body (`name: 123`)                   | **400**, not 404 — Fastify judges the body before the handler looks the id up      | validation         |
| S8  | any successful update                                                          | one audit row: `shipping.update`, `targetType: "shipping"`, `resource: "carrier"`  | round-trip         |
| S9  | no cookie; an admin without `shipping:manage`; a customer                      | 401, 403, 403 — and the row unchanged after all three                              | unauth + forbidden |

**Not applicable:** `list`, `ownership` (instance-wide by ruling), `feature-gate`, `locale`,
`ratelimit`.
