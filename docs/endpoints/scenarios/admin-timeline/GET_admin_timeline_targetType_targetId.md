---
id: GET /admin/timeline/{targetType}/{targetId}
auth: admin
feature: "—"
permission: "—"
test: test/endpoint/admin/timeline-endpoints.test.ts
dependsOn: []
settings: []
i18n: node labels and error messages
notes: "🔴 No permission is declared on the route: the gate is the TARGET's own capability, resolved from the timeline registry inside the service, so the column is empty by design rather than by omission. #1049 repaired in W7.12: `actorKind` reaches the client and the system sentinel no longer hydrates as an erased account."
---

# GET /admin/timeline/{targetType}/{targetId} — scenarios

- **Auth:** admin; the capability is the target's own (`orders:manage`, `cases:manage`,
  `content:manage`) · **Test:** `test/endpoint/admin/timeline-endpoints.test.ts`

## Scenarios

| #   | class        | actor              | expectation                                                                                                   |
| --- | ------------ | ------------------ | ------------------------------------------------------------------------------------------------------------- |
| S1  | unauth       | guest              | 401 — the admin hook runs before anything else                                                                |
| S2  | forbidden    | signed-in customer | 403 — authenticated is not the same as admin                                                                  |
| S3  | 🔴 forbidden | `content:manage`   | 403 for a real id AND an invented one, with the same status                                                   |
| S4  | notfound     | `orders:manage`    | 404 for a record that does not exist                                                                          |
| S5  | validation   | `orders:manage`    | 400 on five query shapes: both page bounds, both size bounds, an undeclared key                               |
| S6  | list         | `orders:manage`    | pages a merged timeline: union whole, intersection empty, `total` = 3                                         |
| S7  | 🔴 locale    | `orders:manage`    | the same row reads `Packed` and `بسته‌بندی شد`, and the two differ                                            |
| S8  | 🔴 pii       | `orders:manage`    | the actor object carries exactly four keys and no address                                                     |
| S9  | 🔴           | `orders:manage`    | a system node is distinguishable from an erased account (#1049)                                               |
| S10 | 🔴 locale    | `orders:manage`    | an order event's payload carries its message in fa and the operator's note (#312; `order-event-text.test.ts`) |

## 🔴 S3 — the refusal comes before the lookup

`readTimeline` runs `assertMayRead` and only then `assertTargetVisible`, so an operator
without the target's capability gets the same 403 whether or not the record exists. Without
that ordering the endpoint answers a question the caller is not allowed to ask: _is this a
real order id?_

The scenario asserts both halves and then asserts the two statuses are **equal**, which is
the part that carries the meaning — two independently correct 403s would satisfy the first
two assertions even if the endpoint had started leaking on some third path.

Sabotage: swapping the two calls in `readTimeline` —

```
AssertionError: expected 403 but got 404: {"error":{"code":"NOT_FOUND","message":"That record does not exist."}}
```

Note that the sibling write endpoint does **not** inherit this ordering; it cannot, because
the node is what says which capability applies. Measured, filed as #1050, and asserted as it
behaves in the confirm document rather than left to be discovered.

## 🔴 S7 — a label is resolved, not stored

Node labels come from the message catalogue at read time, keyed from the registry
(`timeline.order.fulfilment.packed`), so one row reads differently for two operators. The
scenario asserts **both** directions and that they differ. A test that only asserted the
Farsi string would pass unchanged if the endpoint ignored the parameter and the catalogue
happened to resolve Farsi by default — the failure mode is not hypothetical, it is what the
sabotage produces.

Sabotage: pinning the locale to `"en"` at the label call —

```
AssertionError: expected [ 'Packed' ] to deeply equal [ 'بسته‌بندی شد' ]
```

## 🔴 S8 — the key set, not a substring, and which layer holds it

`displayName` is deliberately allowed to be the email's **local part** for an account with
no name — `actor.ts` documents this as the back-office fallback and argues for it. So the
assertion has to be about the shape of the object. Asserting "the address does not appear"
would pass on a body carrying `jsmith` out of `jsmith@example.com`.

Which layer actually prevents a leak was measured in two stages, because the guard is not
where it looks:

| sabotage                                        | result     | what it shows                   |
| ----------------------------------------------- | ---------- | ------------------------------- |
| the mapper emits `email: user.email`            | **passes** | the mapper is NOT the guard     |
| the mapper emits it AND `actorSchema` allows it | **fails**  | the schema's strip IS the guard |

`actorSchema` declares `additionalProperties: false`, so Fastify removes undeclared fields
on the way out and a service-layer leak never reaches the wire. That is worth writing down:
a reviewer reading only the mapper would conclude this response is guarded by code that
does not guard it, and a future schema loosened for an unrelated reason would open the
leak silently.

## AC 3 and #1049 — the sentinel now survives the read too

The service stores `actorKind: "SYSTEM"` for a node written with no request in scope, which
is what AC 3 asks for. `TimelineNodeDTO` and `timelineResponseSchema` had no `actorKind`
field, so it never left the server — and the `system` id has no `User` row, so actor
hydration fell through to `tombstone()`:

```json
"actor": { "id": "system", "displayName": "Deleted account", "avatarUrl": null, "deleted": true }
```

A client could not tell an automated step from an operator whose account was erased, and
`deleted` is the flag clients are documented to localise their wording from. The change
history — which this endpoint's routes describe as using "the same addressing, for the same
reason" — has exposed `actorKind` since M37, with a comment saying it is what a client
renders from.

**W7.12 repaired both halves.** `actorKind` is declared and reaches the client, and
`resolveAdminActors` no longer tombstones the sentinel at all: it is not an account, so
there is no actor to describe and the field is `null`. The change history's own comment —
"the system sentinel is not an account, so it resolves to nothing" — was describing a
resolver that did not behave that way, so this fixed a second surface that had the same
defect with better documentation.

`actorKind` is `null` on a BORROWED node whose source table records an actor id and not a
kind: a `CaseEvent`'s actor is an officer on one path and the applicant on another, and
inventing `ADMIN` there would be #1049 pointing the other way.

S9 asserts the endpoint-level behaviour AC 3 is really about. The existing assertion in
`timeline.test.ts` reads the row through Prisma, which is why the gap was invisible.

## Existing coverage, referenced rather than repeated

`timeline.test.ts` (M37 T37.2) owns the feature's own criteria and is not duplicated here:
the undeclared `(kind, type)` refusal, the 404 for a target type that keeps no timeline, the
`order_events` adapter, the merge order, `total` covering both sources, the system sentinel
and the acting operator at the row level, the read gate, and the entry target served with no
timeline-specific code.

## Org scoping — checked, and correct

`assertTargetVisible` narrows with `whereForOrg("own_org", reader.organizationId)` and
answers 404, so a record belonging to another organisation is indistinguishable from one
that does not exist. The `"own_org"` is hard-coded rather than resolved from the caller's
grant scope, which means an `all_orgs` grant does not widen it. That matches the change
history exactly (`history.service.ts:64`) and is the fail-closed direction, so it is
recorded here rather than filed.
