---
id: POST /admin/tax/vat-id/validate
auth: admin
feature: "—"
test: test/endpoint/admin/customer-tax.test.ts
dependsOn: []
settings: []
i18n: error messages only
notes: "Guarded by `users.create`, not by anything tax- or order-shaped. Format-checks offline; with no registry provider configured — the default — every well-formed id comes back `valid: true, unverified: true, confirmed: false`, which grants nothing."
perf:
  notBenchable: "pure computation with no provider configured; with one it measures the registry"
---

# POST /admin/tax/vat-id/validate — scenarios

- **Auth:** admin · **Permission:** `users.create`
- **Test:** `test/endpoint/admin/customer-tax.test.ts`

## Three words that are not synonyms

The response carries `valid`, `unverified` and `confirmed`, and the whole fail-closed design lives
in the gap between them:

- `valid` — the id is well formed and its checksum works. Offline. Says nothing about existence.
- `unverified` — no registry answered. Recorded, never trusted.
- `confirmed` — `valid && !unverified && source !== "format"`. **Only this one grants a reverse charge.**

With no provider installed, which is the default and what the test suite runs, a perfectly
well-formed id returns `valid: true, unverified: true, confirmed: false`. An implementation that
collapsed `valid` into `confirmed` would zero-rate cross-border B2B sales on an id nobody checked,
and the seller — not the buyer — carries that tax. Scenario 3 is the one that reddens.

## Existing coverage

`test/integration/tax-place-of-supply.test.ts` covers the happy format check (with whitespace and
punctuation normalised away) and the bad-checksum refusal. Those are referenced, not repeated. What
is added here is the `valid`/`confirmed` separation as an explicit assertion, the unicode and
length edges, and the permission boundary below.

## 🔴 The guard is `users.create`

Both this file's own docblock and the controller's say this surface sits behind `orders:manage`.
It does not. See `POST /admin/tax/customers/{userId}/vat-id/confirm` for the full statement of the
mismatch and what it costs; the scenarios here assert the guard that exists.

## Scenarios

| #   | Class  | Scenario                                          | Expect                                                                  |
| --- | ------ | ------------------------------------------------- | ----------------------------------------------------------------------- |
| 1   | 200    | a well-formed Italian id, spaced and punctuated   | normalised, `valid: true`, `checksumVerified: true`                     |
| 2   | 200    | a bad checksum                                    | `valid: false`, `reason: "bad_checksum"`                                |
| 3   | 200 🔴 | a well-formed id with no registry configured      | `valid: true` **and** `confirmed: false` — validity is not confirmation |
| 4   | 200    | an id whose country prefix is not a VAT country   | `valid: false` with a reason                                            |
| 5   | 400    | `vatId` absent                                    | 400 `REQUEST_VALIDATION` — the schema refuses it before the service     |
| 6   | 400    | `vatId` longer than the schema's bound            | 400 `REQUEST_VALIDATION`                                                |
| 7   | 200    | an id of RTL digits / unicode punctuation         | refused as malformed, not accepted and not a 500                        |
| 8   | 403 🔴 | an admin holding `orders:manage` and nothing else | **403** — the capability the docblocks name does not open this route    |
| 9   | 401    | no cookie                                         | 401                                                                     |
| 10  | 200 🔴 | valid, `force: true`, and a bad checksum in turn  | every table as it was — a question, not a write (#1067)                 |

## 🔴 Scenario 10 — "no row", not "no effect"

This endpoint is not effect-free the way a preview is. `validateVatId` memoises a confirmation in a
process-local `Map` and may call a registry, and `force` skips the memo. What must hold is that none of
that becomes a ROW: an audit entry or a stored confirmation written by "check this number" would be a
write nobody asked for. The test snapshots every table (`test/helpers/db-snapshot.ts`, counts and
`xmin` fingerprints, so an upsert over an existing row is seen too) across three calls, one of them
forced.
