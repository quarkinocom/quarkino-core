# T30.74 — A record's change history (#643)

Three endpoints, and an unusual bundle: the coverage was already there. Branched from `35ce5f16`.
This branch does not touch `docs/endpoints/INVENTORY.md`.

Closes #643.

## No defect, and a small bundle honestly reported as small

`history-read.test.ts`, `history-restore.test.ts` and `history-search.test.ts` are 888 lines between
them and already meet ten of the eleven acceptance criteria — including the three sharpest:

- **AC 6** — the reverse read needs both `history:search` **and** the target type's own capability,
  asserted in each direction: search-only 403, target-only 403, both 200, with the third building an
  operator who genuinely holds them rather than asserting a string is in a catalogue.
- **AC 7** — an all-invisible search answers exactly as a search that matched nothing, **compared
  between two actual responses**, with a comment saying why: "two expectations that happen to agree
  today would both have to be remembered tomorrow; a comparison fails the moment somebody adds a
  reason to one of them."
- **AC 8** — a field recorded without values, an excluded field and an unknown field are refused
  identically, so the endpoint cannot map the columns of a table the caller may not read.

Nothing here is repeated. Writing a second test of a rule that already has one is how two tests of one
rule come to disagree the day the rule changes.

## 🔴 What was actually missing: AC 5's second clause, and 20 of 64 fields rely on it

AC 5 has two halves. Field labels are localised for the negotiated locale — asserted. **And "a column
with no entry renders as its own name rather than blank" — asserted by nothing.**

That is not hypothetical. Expanding the registry against the English catalogue:

```
order            handedOverAt, handedOverByUserId, handedOverTo
entry            pinnedAt, pinnedBy, pinnedOrder, pinnedUntil
claim_item       outcome, acceptedQty, damaged, condition, inspectedReason, rejectedReason
subscription     status, startsAt, endsAt, paidAt, graceEndsAt, cancelledAt, planId

tracked fields: 64   without a catalogue entry: 20
```

**Nearly a third of every tracked field takes the fallback path in production**, and the fallback is
one argument — `resolveMessage(key, locale, { fallback: field })`. A regression there would empty the
label on every order handover, every entry pin, every claim item and every subscription column, in a
panel, without failing a test.

Sabotage: setting the fallback to `""` reddens the new scenario alone.

## 🔴 And AC 2 was asserted on one of each pair

The existing scenario takes a user's phone number, asserts `valuesRecorded: false`, asserts `oldValue`
is null, and asserts the **new** number's string is absent from the payload. That is one field of two
and one string of two.

The new scenario closes the other diagonal on a column whose own schema comment calls it "a PERSON'S
NAME, free text, and frequently a THIRD PARTY":

```
updateOrder(id, { handedOverTo: "Frau Schmidt" });
updateOrder(id, { handedOverTo: "Herr Weber" });
→ valuesRecorded false, oldValue null, newValue null,
  and neither "Schmidt" nor "Weber" anywhere in the serialised body
```

Two successive updates, so the old value is a real string rather than never-set — otherwise "absent"
would mean "never written" and the scenario would pass against a system that withholds nothing.

Sabotage: flipping `handedOverTo` from `changed` to `values` in the registry reddens it alone.

## On the inventory rows, and a correction I have carried back to !242

The three rows were blank, and **not** because of describe titles — those three files are titled
`describe("GET /admin/history/:targetType/:targetId")`, and `slugFor` strips braces and collapses every
non-alphanumeric run, so `:targetType` and `{targetType}` produce the **same slug**. They mapped.

A row is blank when no scenario document exists: `scripts/endpoint-inventory/lib.ts` fills `test` from
`record.test` and `scenarios` from `doc.scenarioCount`, both read out of the document's front-matter.
I had written the describe-title explanation into the T30.72 and T30.73 reports; !242 is corrected and
this is the corrected version.

## The gate has no static permission, and the documents say so

All three routes show an empty permission column in the inventory, and that is right rather than
missing. The read and the restore resolve **the target type's own capability** from the registry per
request — one handler, eight target types — and the search adds `requireCapability("history:search")`,
which is a capability rather than a permission. I had drafted `history.view`, `history.restore` and
`history.search` into the front-matter before checking; none of the three exists. They are `"—"` now,
with a note on each document explaining what does the gating.

## Scenarios

`docs/endpoints/scenarios/admin-history/` — three documents, **42 scenarios**, all passing, none
skipped. The tables are generated from the test titles, so the counts are the files' own.

| endpoint                                              | scenarios                                |
| ----------------------------------------------------- | ---------------------------------------- |
| `GET /admin/history/{targetType}/{targetId}`          | 13 — including the two this bundle added |
| `POST /admin/history/{targetType}/{targetId}/restore` | 9                                        |
| `POST /admin/history/search`                          | 20                                       |

## Checks

Measured on this branch, based on `35ce5f16`.

- `npm run typecheck` — exit 0.
- `npx vitest run test/endpoint/admin/history-read.test.ts` — **13 passed** (11 before this branch).
- `npx vitest run test/endpoint/admin` — **114 files, 3228 passed, 123 skipped**, 0 failed,
  `vitest exit:0` read through `PIPESTATUS` rather than the pipeline's.
- `npx vitest run test/endpoint/_meta/` — **21 files, 146 passed**.

### A number this report does not quote, and why

An earlier verification reported **223 failures across 20 files**. It was not a regression and it is
not in the counts above. I had rebased mid-run, judged the in-flight run stale, and started a second
one **without stopping the first** — two vitest runs against this worktree's single database, each
calling `resetDatabase()` per file, truncating the other's fixtures for six minutes.

Two things caught it. The concurrent run reported a **different** count — 116 across 29 files — and a
real regression does not change its count between runs. And the totals agree exactly:
`3005 + 223 + 123 = 3351`, the same 3351 as the clean run, so the same tests ran and 223 of them
failed spuriously.

It also reported `exited with code 0`, because the pipeline ended in `grep` and a pipeline reports its
last command's status. That is the same defect as a `| tail`, through a different filter — worth
stating as _any pipe_, since every lane filters vitest output through something.

- `npm run lint` and `npx prettier --check .` — repository-wide, **after** the rebase.
- `npm run gen:inventory` — exit 0, three rows complete, counts 13 + 9 + 20 = 42. The generated
  artefacts are **not** committed.

`perf: pending` on all three.
