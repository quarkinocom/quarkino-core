---
id: DELETE /me/push-devices/{id}
auth: user
feature: "—"
test: test/endpoint/account/push-devices.test.ts
dependsOn:
  - POST /me/push-devices
settings: []
i18n: n/a
notes: "Another account's device id is 404, and the ownership check runs before the delete."
perf:
  notBenchable: "deleting is not idempotent — after the first request every other one measures the 404"
---

# DELETE /me/push-devices/{id} — scenarios

- **Tier:** 2 · **Auth:** user
- **Depends on:** `POST /me/push-devices`
- **Test:** `test/endpoint/account/push-devices.test.ts`

## The order of the two operations is the whole safety property

`removePushDevice` lists **this person's** devices and refuses with 404 unless the id is among them —
and only then deletes. Written the other way round, a delete-by-id with an ownership check after it
would already have removed somebody else's device by the time it decided to complain.

That is why S3 asserts the victim's row is **still there** rather than merely asserting the status
code: a 404 with the device gone is the failure this ordering exists to prevent, and the status alone
cannot tell the two apart.

## Not idempotent, and that is the right way round

The second delete is a 404, because the id is no longer among the caller's devices. Unlike a
double-tapped "mark read", a repeated device delete is far more likely to be the wrong id than an
impatient click, so the refusal is worth more than the idempotence.

## What it does not do

It removes the registration, not the browser's own subscription — the browser will keep believing it
is subscribed until it next tries. That is a property of Web Push rather than of this endpoint, and
it is why `lastSuccessAt` exists on the read side.

| #   | Given / When                          | Then                                                                    | Class              |
| --- | ------------------------------------- | ----------------------------------------------------------------------- | ------------------ |
| S1  | one of the caller's own devices       | 204; the row is gone and the list no longer shows it                    | happy + round-trip |
| S2  | the same id again                     | 404 — not a second 204                                                  | notfound           |
| S3  | 🔴 user B's device id, sent by user A | 404, **and B's device still exists** — the check runs before the delete | ownership          |
| S4  | an id that never existed              | the same 404 as S3                                                      | notfound           |
| S5  | a sibling device of the caller's      | untouched by the delete                                                 | happy              |
| S6  | no cookie, then a garbage token       | 401 both times, and the device survives                                 | unauth             |

**Not applicable:** `validation` (no body; a bounded path param), `forbidden`, `conflict`, `list`,
`locale`, `feature-gate`, `pii`, `ratelimit` (app default).
