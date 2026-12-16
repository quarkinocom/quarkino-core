---
id: POST /admin/upload-policies/{id}/simulate
auth: admin
feature: "—"
permission: media.view
test: test/endpoint/admin/upload-policy-endpoints.test.ts
dependsOn:
  - "POST /admin/upload-policies/"
settings: []
i18n: error messages only
notes: "🔴 Hosts the AC 6 parity table. #1026 closed — the refusal names the exact ceiling in a unit chosen from the value, so a 1.5 MB policy says 1.5 MB and a 1 000-byte one says 1000 bytes rather than 0 MB."
---

# POST /admin/upload-policies/{id}/simulate — scenarios

- **Auth:** admin, `media.view` · **Test:** `test/endpoint/admin/upload-policy-endpoints.test.ts`

## Scenarios

| #   | class         | actor          | expectation                                                       |
| --- | ------------- | -------------- | ----------------------------------------------------------------- |
| S1  | 🔴 happy      | `media:manage` | 200 accepted, and it still names the rule it could not run (AC 8) |
| S2  | 🔴 happy      | `media:manage` | 200; four rules broken at once reports the FIRST one (AC 9)       |
| S3  | validation    | `media:manage` | 400 on a size, a name and a type that cannot be coerced (AC 10)   |
| S4  | notfound      | `media:manage` | 404 on an unknown policy, and not a probe for which ids exist     |
| S5  | validation    | `media:manage` | a refusal names the EXACT limit, at four policy sizes (#1026)     |
| S6  | 🔴 round-trip | —              | the AC 6 parity table, asserted once for the whole bundle         |
| S7  | 🔴 round-trip | `media:manage` | an acceptance and a refusal leave every table as it was (#1067)   |

## 🔴 S7 — the query writes nothing, which S6 cannot say

S6 proves the simulator and the real upload compose the same rules. It cannot prove the simulator
stores nothing, and the two are independent: a simulator could agree with the upload perfectly and
still record every attempt, or touch the policy row it read. S7 takes a whole-database snapshot
(`test/helpers/db-snapshot.ts`, row counts and `xmin` fingerprints over every table), runs an
accepted and a refused simulation, and asserts nothing moved. It is the whole database rather than a
count of the tables a simulator "could" write, because the stray write lands in the one nobody
counted (#1067).

## 🔴 S6 — the parity table, and why each row carries its own verdict

AC 6 asks that the simulation answer with the same functions the real upload composes, in the same
order, "with each row's own expected verdict asserted first so a table that stopped exercising a rule
fails rather than agreeing with itself on the wrong answer". That clause is load-bearing, and it was
measured rather than taken on trust.

Each row runs twice: once through `enforcePolicy` with real bytes, once through `simulateUpload` with
a description. The row's own expected verdict is asserted against the real path **first**; only then
is the simulation asserted to agree.

Sabotage: disabling the type allow-list inside the shared `enforceDescriptor` —

| table                            | result     |
| -------------------------------- | ---------- |
| with each row's expected verdict | **fails**  |
| parity only, verdicts removed    | **passes** |

Both paths still agreed, because they share the function — so a parity-only table stays green while
the type allow-list refuses nothing at all. The agreement is real and worthless on its own.

The bytes are real, too: a signature plus padding, so the sniff genuinely recognises the file. A table
built from arbitrary bytes would pass equally well if the sniff silently fell back to the declared
type, which is the substitution the simulation is allowed to make and the real path is not.

## 🔴 S2 — the order is the answer

The documented order is: the outer ceiling, then the sniff, then the type list, the extension list,
the kind list and the per-kind ceiling. A descriptor breaking the ceiling, the type list, the extension
list and the kind list at once must therefore answer `upload.too_large` — the answer the real upload
would give, not the first rule a reader happens to notice. An operator asking "why not" needs the
refusal they will actually hit.

## AC 10, and a correction to the criterion's own parenthetical

AC 10 warns that "a negative size compared against a ceiling silently answers yes". On this code it
does not. Measured with the schema bound removed:

| input            | with the schema guard gone            |
| ---------------- | ------------------------------------- |
| `sizeBytes: -1`  | `accepted: false`, `upload.too_small` |
| `sizeBytes: 1.5` | **`accepted: true`**                  |

`enforceOuterSize` compares against `minBytes` **before** the ceiling, so a negative is caught by the
lower bound — two layers. A **fractional** size is caught by nothing but the schema's `type: "integer"`
— one layer. So the dangerous input is the opposite of the one the criterion names, and AC 5's
"whole numbers of bytes at every boundary" rests on a single guard.

**Recorded rather than filed, and the reason is the finding.** One layer is enough _today_ — the
schema holds, and nothing reaches the service without passing it — so there is no defect to file. What
is worth writing down is that **the criterion's own reasoning would not have told anybody that.** A
test written faithfully to AC 10 sabotages the ceiling, watches the negative case go red, and
concludes the guard is sound; the fractional case it never mentions would stay resting on a single
schema keyword nobody had looked at.

An acceptance criterion is a premise as well as a target, and this one is wrong about which input is
dangerous. A wrong premise does not produce a failing test — it produces a test that looks rigorous
and is aimed one case to the left.

## Existing coverage, referenced rather than repeated

`upload-policy-simulation.test.ts` owns the gate (guest, signed-in customer, operator without
`media:manage`), the refusal carrying the real key and parameters, the extension rule, the negotiated
locale, and "stores nothing — asking a question is not an upload".
