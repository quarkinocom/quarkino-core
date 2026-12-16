---
id: GET /admin/users/{id}/sessions
auth: admin
feature: "—"
test: test/endpoint/admin/admin-users.test.ts
dependsOn:
  - GET /admin/users/{id}
settings: []
i18n: n/a
notes: "A session is a refresh-token CHAIN, so a rotation stays one row in the listing. The read is audited."
---

# GET /admin/users/{id}/sessions — scenarios

- **Tier:** 4 · **Auth:** admin (`users.view` ← `users:manage`) · **p95:** 69 ms
- **Test:** `test/endpoint/admin/admin-users.test.ts`

## The listing's substance lives next door

`test/endpoint/admin/user-sessions.test.ts` owns it, and its cases are the ones worth reading: a
rotated chain counted as **one** session rather than a row per rotation, a support visit visible to
both the customer and the operator, the visit disappearing the moment it is stopped, `kind` present on
an ordinary session too so absence never means "no", and the audited read.

That last one is the precedent #814 measures the export against: knowing where somebody is signed in
leaves a trace, and downloading every customer's name and email does not.

## 🔴 The one response in this bundle that is ABOUT credentials

A row carries enough to recognise a device and end it. The token that would let the reader **be** that
device is what must not be there — and, as with every other body in this bundle, the thing that keeps
it out is the response schema rather than the mapper (#815).

## A "session" is a chain, not a row

Worth stating because it decides what the next document's path parameter means: the id in
`DELETE /admin/users/{id}/sessions/{sessionId}` is a `RefreshToken` id, and revoking it follows the
chain forward. There is no session table.

| #   | Given / When                                      | Then                                                               | Class              |
| --- | ------------------------------------------------- | ------------------------------------------------------------------ | ------------------ |
| S1  | 🔴 a customer with one signed-in device           | 200; one row, `kind: "device"`, and no credential key at any depth | happy              |
| S2  | an unknown account, a weak admin, then no session | 404, 403, 401                                                      | unauth + forbidden |

**Not applicable:** `validation`, `round-trip`, `conflict` (read-only), `ownership`, `list`
(pagination is exercised where the feed has rows, next door), `locale`, `feature-gate`, `ratelimit`.
