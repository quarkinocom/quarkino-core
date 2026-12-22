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
notes: "reading a timeline and attesting to it are separate rights for every target: the `:author` capabilities read but cannot confirm (#1048), and an entry node is confirmable by whoever holds `content.*.publish` (#1047)"
---

# POST /admin/timeline/nodes/{nodeId}/confirm — scenarios

- **Auth:** admin; the read gate is the target's capability and the write gate is its
  `confirmPermission` · **Test:** `test/endpoint/admin/timeline-endpoints.test.ts`

## Scenarios

| #   | class         | actor            | expectation                                                                    |
| --- | ------------- | ---------------- | ------------------------------------------------------------------------------ |
| S1  | unauth        | guest            | 401                                                                            |
| S2  | notfound      | `orders:manage`  | 404 for a node id that does not exist                                          |
| S3  | 🔴 round-trip | `orders:manage`  | the attestation is readable on the next read, naming who made it               |
| S4  | ordering      | `content:manage` | 403 for a real node, 404 for an invented one — asserted as-is (#1050)          |
| S5  | 🔴 round-trip | `orders:author`  | 200 on the read, 403 on the confirm, and nothing stored (#1048)                |
| S6  | 🔴 round-trip | `super_admin`    | an entry review node is confirmed, `confirmedById` the admin (#1047)           |
| S7  | 🔴 registry   | —                | every target's `confirmPermission` is declared, and some reader cannot confirm |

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

## 🔴 S5 — AC 5's first clause: reading is not attesting (#1048, repaired)

T30.75 AC 5 asks that _"confirming is gated on the target's confirm PERMISSION rather than
its read capability"_. The registry declares that separation deliberately: `readCapabilities`
lists who may READ a target's timeline and `confirmPermission` is the permission needed to
CONFIRM one of its nodes — "a claim of responsibility, not a side effect of being able to look".

It used to be only a declaration: `orders:manage` expands to `orders.process`, so every reader
of an order or case timeline could also confirm, and the set of actors the scenario needed was
empty. The `:author` capabilities (`MANAGE_NOT_PROCESS`, the `stocktake:manage` /
`stocktake_review:manage` shape) fixed that, and the registry now names them beside the manage
capabilities:

| target | read capabilities                  | confirm permission  | a reader that cannot confirm |
| ------ | ---------------------------------- | ------------------- | ---------------------------- |
| order  | `orders:manage`, `orders:author`   | `orders.process`    | `orders:author`              |
| case   | `cases:manage`, `cases:author`     | `cases.process`     | `cases:author`               |
| entry  | `content:manage`, `content:author` | `content.*.publish` | `content:author`             |

S5 drives it: an `orders:author` admin reads the order's timeline (200) and is refused the confirm
(403 `FORBIDDEN`), and the node stays unconfirmed. The existing test `timeline.test.ts:271`
(_"refuses a caller without the target's rights"_) is a different thing: its actor has no order
rights and is refused by the **read** gate.

## 🔴 S6 and S7 — a gate that refused everyone (#1047, repaired)

`entry` used to declare `confirmPermission: "content_types.publish"`, a permission the catalog does
not declare, so even `super_admin` read the node as `confirmable: true` and was refused 403
confirming it. It is now `content.*.publish`, which a content operator holds, and S6 confirms an
entry review node and reads `confirmedById` back.

S7 is the guard that stops it returning: every target's `confirmPermission` must be declared by the
catalog (`isDeclaredPermission`), someone must be able to be granted it, and at least one declared
reader capability must lack it. `_meta/stored-authz-strings` makes the first check over every
registry that holds a permission string.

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
