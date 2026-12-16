---
id: PATCH /admin/shipping/methods/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/shipping-carriers-and-methods.test.ts
dependsOn: [POST /admin/shipping/methods]
settings: []
i18n: error messages only
notes: "Disabling a method removes it from `GET /shipping/offers` and leaves placed orders alone (AC3). `rules` is replaced wholesale, never merged. `taxClassKey` is validated here as on the create (#904), and so are `formId` and `mediaAssetId` (#911)."
---

# PATCH /admin/shipping/methods/{id} — retiring an option without rewriting history

- **Tier:** 4 · **Auth:** admin (`shipping.edit` ← `shipping:manage`)
- **Test:** `test/endpoint/admin/shipping-carriers-and-methods.test.ts`

## Disabling is the acceptance criterion, and it has two halves

AC3 of the bundle asks that disabling a method takes it out of the offers immediately **without
affecting orders already placed with it**. Both halves are asserted, and the second is the one worth
writing down: an order does not reference its method at all in the way that would make it fragile. It
snapshots `shippingMethodTitle` and `shippingCourier` as plain strings at checkout, and
`Order.shippingMethodId` is a bare column used only to let a _draft_ re-quote the same option.

So a placed order is immune by construction rather than by a guard someone has to remember. S8
asserts it anyway, because "immune by construction" is a property of today's model and this is exactly
the kind of thing a later `include` would quietly break.

## rules is a replace, not a merge

Sending `rules` replaces the whole array; sending nothing leaves it alone. There is no per-rule
addressing, which is the right call for an ordered list but does mean a client that reads, edits and
writes back is the only safe way to change one rule. S3 asserts both — a replace lands whole, an
omission preserves — and that validation still runs on the way in.

## Null clears, absent preserves

Six columns are nullable and their write schema is `["string", "null"]`, so `null` is an explicit
clear and omission is "leave it". S2 asserts the distinction on `formId`, `taxClassKey`, `maxOffers`,
`courier` and `description` in one write, since it is a single JSON-patch convention and the risk is
that one of the six is wired differently from the others.

## The references are checked here too (#911)

Whatever `POST` refuses, `PATCH` refuses — that symmetry is the point, and S6 covers the case that only
exists on update: pointing a _working_ method at a form that does not exist, which is how a live
shipping option silently stopped asking its questions.

**The `formResolved` flag is about the ROW, not the request** (§6.9). An edit that does not mention
`formId` leaves a dangling stored one exactly where it was, and S6b asserts the 200 still reports
`false` — a method whose form was deleted has to stay editable, because repointing it is the fix.

| #   | Given / When                                                                                         | Then                                                                                  | Class                 |
| --- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | --------------------- |
| S1  | `{ title: "Renamed" }` on a fully specified method                                                   | 200; the title changes and every other stored field is untouched                      | happy + round-trip    |
| S2  | `{ formId: null, taxClassKey: null, maxOffers: null, courier: null }` (the form is REAL, since #911) | 200; all four clear to null while the fields not mentioned keep their values          | happy + round-trip    |
| S3  | a two-rule array replaced by a one-rule array; then an update omitting it                            | the array is replaced wholesale; then preserved untouched                             | round-trip            |
| S4  | `rules: [{ type: "no_such_rule" }]`                                                                  | 422 `VALIDATION_FAILED` naming `rules`; the stored rules unchanged                    | validation            |
| S5  | rename to a free key; then to another method's key                                                   | 200 and the key changes; then 409 `CONFLICT` and it does not                          | conflict              |
| S1b | 🔴 point a live method at `taxClassKey: "no-such-class"`                                             | 422 naming `taxClassKey`; the stored class is untouched — **#904**                    | validation            |
| S1c | then a known key, then `null`                                                                        | 200 both — clearing a class is how an operator returns to the order's default         | validation            |
| S6  | 🔴 point a live method at `formId: "no-such-form"`                                                   | **422** naming `formId`; the stored form reference is untouched — **#911**            | validation            |
| S6b | a method whose form was DELETED, renamed without mentioning the form                                 | 200, and the answer still reads `formResolved: false`                                 | round-trip            |
| S7  | a fabricated id with a valid body; then with a schema-invalid body                                   | 404; then **400** — Fastify judges the body before the handler looks the id up        | notfound + validation |
| S8  | 🔴 `enabled: false` on a method with a live rate, and an order already placed                        | it vanishes from `GET /shipping/offers`; the placed order keeps its title and courier | round-trip            |
| S9  | any successful update; then no cookie / no capability / a customer                                   | one `shipping.update` audit row; then 401, 403, 403 with the row unchanged            | round-trip + unauth   |

**Not applicable:** `list`, `ownership` (instance-wide by ruling), `feature-gate`, `locale`, `pii`,
`ratelimit`.
