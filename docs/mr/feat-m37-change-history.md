## Summary

**M37 — Change History & Annotations**, complete: all twelve sub-tasks (T37.5a, T37.1a–d, T37.2a–b,
T37.3a–b, T37.4a–b, T37.5b) across nine commits.

The milestone replaces three partial answers with a general one. `AuditLog` recorded admin _actions_
as ids and deliberately carried no values; `EntryVersion` snapshotted content; `OrderEvent` tracked
orders. Outside content and orders a value change was unrecoverable, and **a customer changing their
own address left no trace at all** — "who changed my delivery address" had no answer, not even a
wrong one.

| Sub-task | What landed                                                                          |
| -------- | ------------------------------------------------------------------------------------ |
| T37.5a   | `docs/retention.md` + a classification of all 107 models, sequenced first            |
| T37.1a–d | `ChangeRecord`/`ChangeField`, declared tracking + capture, the read surface, restore |
| T37.2a–b | `TimelineNode`, adapters over the order/case tables, confirmable nodes               |
| T37.3a–b | `Remark`, and the sweep that keeps it out of every customer payload                  |
| T37.4a–b | `Label`/`LabelAssignment`, applicable owner types, bulk apply/remove                 |
| T37.5b   | The purge registry and its boot guard                                                |

## The decisions that cost real thought

### The capture point was decided on evidence, not taste

A Prisma client extension was the obvious design — it captures automatically, so a new endpoint
cannot forget. It was tried and rejected: inside a `query` extension,
`Prisma.getExtensionContext(this)` returns the model delegate, with **no `changeRecord` and no
`$transaction`**. There is no way to reach the client the operation is running on, so an extension
can only write the history row through the outer client, outside the caller's transaction.

For an evidence table that is the wrong failure. A mutation that succeeds and is then rolled back
would leave a row describing a change that never happened, and **a history containing changes that
did not occur is worse than one missing an entry** — nothing in the data can falsify it.

So the capture takes the caller's client, and "cannot forget" is bought by
`test/endpoint/_meta/history-writes.test.ts` instead, on the `role-writes.test.ts` precedent: every
module writing a tracked model either captures, or is listed with the untracked columns it touches
and why. Verified by removing one entry and watching it name three lines in `order.repository.ts`.

### The rule that keeps `erase: "retain"` honest

`personal-data.ts` classifies `ChangeRecord` as retained on erasure, for the audit log's reason. That
is only defensible while the history holds nothing an erasure was supposed to remove — so **a column
an erasure scrubs may be recorded as CHANGED and never with its values**, cross-referenced between
the two maps by a test. Widening `user.passwordHash` to `values` fails three separate assertions.

### D37.2 — an operator's remark about a customer is that customer's data

`Remark` is `export: "summary"`: the body and the date are exported, the author's identity is not.
**Nowak (C-434/16, CJEU, 20 December 2017)** holds that an assessor's comments about a person are
that person's data and that blanket exemptions for "internal notes" do not exist; **Article 15(4)**
and **Recital 63** are why the operator, a third party, stays out. The export is addressed by target
rather than by author — a note this person wrote about somebody _else_ is that other person's data —
and a test with two customers proves one never appears in the other's bundle.

⚖️ A defensible default, **not legal advice**. This is the one decision in M37 worth confirming with
counsel, and the reasoning is on the record precisely enough to ask in one sentence.

### The order workflow is adapted, never migrated (D37.4)

`order_events` and `order_transitions` keep their tables, writers and tests — **the order suites are
unmodified**. The timeline reads them through an adapter. The merge stays exact under pagination:
each source is asked for its newest `skip + take`, so the true top of the union is inside the union
of those windows, and `total` sums both counts. A total covering only the declared nodes would make
a client paging by it stop early.

### An internal remark cannot reach a customer

The requirement is explicit that this must be a scan, not reviewer diligence, because a
hand-maintained list of customer-facing endpoints rots. The corpus is the OpenAPI document the
application produces: every operation outside `/admin`, response schemas walked at any depth,
including through `allOf`/`anyOf`/`oneOf`. Scanning the **schema** is the stronger check —
`fast-json-stringify` serialises against it, so a key that is not in the schema cannot reach the
wire.

Verified by putting `remarks` into the public order schema and watching the sweep name all six
customer-facing operations that carry it, at the exact nested path, guest order lookup included.

### Restorable is a per-model decision, and the default is no

One model is restorable at launch (`Setting`). Each refusal says why, and two are load-bearing: role
grants are not restorable because re-granting must pass the four guards on the grant path — a generic
"put it back" would make restore the easiest privilege escalation in the system; orders are not,
because rewinding a total does not rewind the payment taken against it. Content keeps using
`EntryVersion`. And a restore is **captured as a new change**, never an erasure of the one it undid.

## Verification

Every new guard was verified against deliberately broken code, not merely seen green:

| Guard                      | Broken how                                 | Result                                           |
| -------------------------- | ------------------------------------------ | ------------------------------------------------ |
| Retention classification   | removed `Coupon` from the map              | fails naming `Coupon`                            |
| `actor_id` NOT NULL        | dropped the constraint                     | raw insert of a null actor succeeds → test fails |
| History query plan         | dropped the composite index                | plan falls back to a scan → test fails           |
| Excluded fields            | moved `passwordHash` into the tracked map  | three separate assertions fail                   |
| Per-target-type gate       | disabled the capability check              | the 403 test fails                               |
| Restore is append-only     | removed the capture from restore           | the AC2 test fails                               |
| Declared node kinds        | disabled the declaration check             | the AC1 test fails                               |
| Remark leak sweep          | added `remarks` to the public order schema | names six operations                             |
| Stray tracked-model writer | removed a file from `CAPTURING`            | names file and line                              |
| Purge boot guard           | four negative cases                        | each throws, and the real jobs still pass        |

**Gate: green.** `typecheck`, `lint --max-warnings=0`, `format:check`, `gen:inventory:check`,
`gen:bundles:check` all clean. Suite **3713 passed / 442 files**, up from a 3591 / 430 baseline —
**+122 tests**.

## 🔴 Pinned counts changed — please reconcile at merge

| Pinned value            | Where                                                | Old → New     |
| ----------------------- | ---------------------------------------------------- | ------------- |
| Notification events     | `src/services/notifications/events/registry.test.ts` | **57 → 58**   |
| Endpoints               | generated artefacts                                  | 456 → 471     |
| Bundles                 | generated artefacts                                  | 65 → 70       |
| Under-floor bundle list | `test/endpoint/_meta/bundle-map.test.ts`             | 3 → 6 entries |

**The notification-event count is the one that matters.** M41 touches the same registry, and adding
one `+1` to another's is how the number stops meaning anything. The coordinator's pre-flight baseline
listed only `field-registry.test.ts` as carrying hardcoded counts — this one was missed, and M36 may
be in the same position.

## Side-effect sweep

- 🔒 **Security** — the milestone deliberately reverses the audit log's "ids, never values" rule, so
  the sensitivity classification is the control that keeps it safe: default closed, secrets excluded
  by name with a negative test each, and no value recorded for a column an erasure scrubs. Reads are
  gated on the **target's** capability, never on a `history:read` that would route around every other
  gate. Confirmation is gated on a separate permission and is audited like a grant.
- 🗄️ **Data** — 6 new models, 4 migrations, all classified in `retention.ts`, `personal-data.ts` and
  `scoped-tables.ts`; all added to the suite's truncate list. Index strategy is on the migration, and
  partitioning is deliberately deferred with the reason.
- 🌐 **API** — 15 new endpoints, all in the envelope, all with declared response schemas; two new
  bundles under the floor with the justification, and two `_meta` exemptions (list filters, list
  pagination) recorded with reasons rather than silenced.
- 🌍 **i18n** — one new domain file per locale (`history.ts`), 66 keys, full en/fa parity. Field
  labels resolve through the catalog; nothing user-facing is hardcoded.
- 🧪 **QA** — three `_meta` scope exemptions added with reasons, each because a diff now reads the row
  it is about to write.
- ⚙️ **DevOps** — the retention worker is generalised to run every registered job; its existing tests
  pass unmodified.

## Deviations, stated

1. **Field labels do not come from M35's metadata contract.** That contract describes authored field
   _definitions_ on five surfaces; it does not model table columns, and minting definitions for
   `stateKey` and `totalCents` purely to borrow labels would create the second label source the rule
   exists to prevent. Labels resolve through the message catalog under a deterministic key.
2. **One history route, not six.** `/admin/history/:targetType/:targetId` rather than six
   `/<resource>/:id/history`. The capability is still per target type, resolved from the registry —
   six copies of one handler would make that rule six things to keep in step.
3. **T37.3a AC4's 404.** The capability gate runs before the record lookup, so a caller lacking the
   target's capability gets 403 — which discloses nothing about any record. The case the AC is
   actually about, another organisation's record reached by a caller who _does_ hold the capability,
   answers 404 and has a test.
4. **T37.2a AC3's "one indexed query"** holds for `timeline_nodes`; an adapter contributes its own
   already-indexed read, and the two are merged. A SQL UNION would be one query but would make the
   adapters a shape the database knows about.

## Deliberately not done

- **IDEA-37.6 (retention dry-run)** and **IDEA-37.2 (per-operator label visibility)** — both out of
  scope by the breakdown, not started.
- **Timeline confirmation notifies order subjects only.** An entry has an author rather than a
  subject, and telling an author their own content was reviewed is a different feature with a
  different audience; folding it in silently would have been the wrong call.
- **Not every writer of a tracked model captures.** Seven modules are exempt, each listed with the
  untracked columns it touches and why — the 2FA counters, the workflow transition path (already
  recorded by `OrderEvent`), the sisterhood token, and so on. The exemptions are enforced as a list a
  test patrols, not as an absence.

Closes #58
Closes #53
Closes #54
Closes #55
Closes #56
Closes #57
Closes #214
Closes #215
Closes #216
Closes #217
Closes #218
Closes #219
Closes #220
Closes #221
Closes #222
Closes #223
Closes #224
Closes #225
