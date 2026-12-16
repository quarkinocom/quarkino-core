---
id: POST /admin/timeline/nodes/{nodeId}/confirm
auth: admin
feature: "—"
permission: "—"
test: test/endpoint/admin/timeline-endpoints.test.ts
dependsOn:
  - "GET /admin/timeline/{targetType}/{targetId}"
settings: []
i18n: error messages only
notes: "🔴 Three of seven scenarios are skipped against filed defects. AC 5's separation of reading from attesting cannot be witnessed on order or case targets — the read capability itself grants the confirm permission (#1048) — and no admin in the system can confirm an entry node at all (#1047)."
---

# POST /admin/timeline/nodes/{nodeId}/confirm — scenarios

- **Auth:** admin; the read gate is the target's capability and the write gate is its
  `confirmPermission` · **Test:** `test/endpoint/admin/timeline-endpoints.test.ts`

## Scenarios

| #   | class          | actor            | expectation                                                                     |
| --- | -------------- | ---------------- | ------------------------------------------------------------------------------- |
| S1  | unauth         | guest            | 401                                                                             |
| S2  | notfound       | `orders:manage`  | 404 for a node id that does not exist                                           |
| S3  | 🔴 round-trip  | `orders:manage`  | the attestation is readable on the next read, naming who made it                |
| S4  | ordering       | `content:manage` | 403 for a real node, 404 for an invented one — asserted as-is (#1050)           |
| S5  | 🔴 **skipped** | `orders:manage`  | an operator who may read the timeline but not attest to it (#1048)              |
| S6  | 🔴 **skipped** | `super_admin`    | a content operator attests to an entry review (#1047)                           |
| S7  | 🔴 **skipped** | —                | every target's `confirmPermission` is a permission the catalog declares (#1047) |

## 🔴 S3 — persisted is not the same as reported

`timeline.test.ts` already asserts the confirmation against the row: `confirmedById` is the
admin, `confirmedAt` is not null. This scenario asserts it against the endpoint a panel
calls next — the node comes back `confirmable: true`, `confirmedAt` set, `confirmedById` the
admin, and `confirmedBy` hydrated to a real actor rather than a tombstone.

Sabotage: dropping the hydration to `confirmedBy: null` on the read path —

| suite                         | result     |
| ----------------------------- | ---------- |
| this file                     | **fails**  |
| `timeline.test.ts` (15 tests) | **passes** |

A write that persisted correctly and never surfaced would have been green everywhere before
this scenario existed. That is the gap a database-level round-trip leaves.

## 🔴 S5 — AC 5's first clause, and why it is skipped rather than written

T30.75 AC 5 asks that _"confirming is gated on the target's confirm PERMISSION rather than
its read capability"_. The registry declares exactly that separation, deliberately:

```ts
/** The capability required to READ this target's timeline. */
readonly capability: Capability;
/** The permission required to CONFIRM one of its nodes.
 *  Deliberately a separate declaration from `capability`: confirming is a
 *  claim of responsibility, not a side effect of being able to look. … */
readonly confirmPermission: string;
```

On order and case targets it is precisely a side effect of being able to look. Measured over
all 42 capabilities:

| target | read capability  | confirm permission      | read implies confirm? | anything else grants it |
| ------ | ---------------- | ----------------------- | --------------------- | ----------------------- |
| order  | `orders:manage`  | `orders.process`        | **yes**               | no                      |
| case   | `cases:manage`   | `cases.process`         | **yes**               | no                      |
| entry  | `content:manage` | `content_types.publish` | no                    | no — see #1047          |

The read gate is `hasCapability(…, "orders:manage")`, literal set membership, and
`orders:manage` expands to include `orders.process`. So the confirm check can only ever
refuse a caller that `assertMayRead` refused eleven lines earlier: **the set of actors this
scenario needs is empty**, and no amount of test-writing produces one.

The repository already contains the fix idiom. `MANAGE_NOT_PROCESS` exists for "a resource's
`process` action [as] the supervisor's half of a two-person control", and the stocktake pair
uses it — `stocktake:manage` holds view/create/edit, `stocktake_review:manage` holds
`process`, and measurement confirms neither grants the other's. Orders and cases have no
counterpart. Filed as #1048.

**What the existing test is not.** `timeline.test.ts:271`, _"refuses a caller without the
target's rights"_, reads like this assertion. Its actor holds `content:manage` and no order
rights of any kind, so it is refused by the **read** gate. It proves _no rights → refused_,
which is true, already covered, and not AC 5.

## 🔴 S6 and S7 — a gate that refuses everyone

`entry` declares `confirmPermission: "content_types.publish"`. That string is not a
permission the catalog declares and no capability grants it, so `permissionGranted` cannot
return true for it. Measured end to end:

```
READ  super_admin      -> 200  [{"label":"Review approved","confirmable":true}]
CONFIRM super_admin    -> 403
CONFIRM content:manage -> 403
```

The read shape tells the client the node is confirmable; nobody in the system can confirm
it. `entry.review.approved` is declared `confirmable: true`, so this is a dead feature
rather than a latent typo. The only `.publish` permission the alias layer produces anywhere
is `content.*.publish`; `permissionGranted` matches segment by segment, so a three-segment
grant cannot cover a two-segment want.

S7 is the guard that would have caught it at boot. `assertDeclaredPermissions` exists for
exactly this — its docblock says _"a typo is a boot error with an address rather than a 403
nobody can explain"_ — and is called only over the permissions the **routes** declare, so
the registry is outside its reach; `confirmPermission` is typed `string`. Three
declarations, one wrong, no guard. Both filed as #1047.

## S4 — the asymmetry, asserted rather than left to be found

`confirmNode` must resolve the node before it can learn which capability governs it, so an
admin with no rights over the target can tell an existing node id from an invented one —
403 against 404 — while the read endpoint refuses first and answers identically either way.

Node ids are cuids, so there is nothing to enumerate and the practical exposure is nil. It
is asserted as it behaves, with #1050 filed, so that a change in either direction shows up
as a failing test rather than silently.

## Existing coverage, referenced rather than repeated

`timeline.test.ts` owns: the confirmation recorded against the row (AC 1), the second
confirmation refused 409, a kind that is not declared confirmable refused 409, the caller
with no rights over the target refused 403, the audit row and the customer notification, and
`confirmable`/`confirmedAt` both explicit in the read shape.

Both 409s in AC 5's second and third clauses are therefore already covered and are not
rewritten here.
