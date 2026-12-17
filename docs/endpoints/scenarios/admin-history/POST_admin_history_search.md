---
id: POST /admin/history/search
auth: admin
feature: "—"
permission: "—"
test: test/endpoint/admin/history-search.test.ts
dependsOn: []
settings: []
i18n: per-locale
notes: "🔴 Needs BOTH `history:search` and the target type's own capability. One capability would make this endpoint a way around every gate the forward read preserves."
---

# POST /admin/history/search — scenarios

- **Auth:** admin · **Test:** `test/endpoint/admin/history-search.test.ts`

The same table asked the opposite question: not what changed on this record, but where was this value set.

> **On the gate.** `history:search` is a CAPABILITY, not a permission — `requireCapability`, not `requirePermission` — and it is required ON TOP of the target type's own. The inventory's permission column is empty because nothing static gates this route.

## Scenarios

| #   | class        | expectation                                                                                                                     |
| --- | ------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| S1  | happy        | finds the change that set the field to the value, with its actor and time                                                       |
| S2  | happy        | finds nothing for a value nobody set                                                                                            |
| S3  | happy        | carries the field's human label and the truncation semantics of the forward read                                                |
| S4  | unauth       | refuses an anonymous caller                                                                                                     |
| S5  | unauth       | refuses a customer session                                                                                                      |
| S6  | 🔴 forbidden | refuses a caller holding the TARGET capability but not `history:search`                                                         |
| S7  | 🔴 forbidden | refuses a caller holding `history:search` but not the TARGET capability                                                         |
| S8  | 🔴 happy     | serves a caller holding BOTH, and an operator can genuinely be given them                                                       |
| S9  | 🔴 happy     | answers an all-invisible search EXACTLY as it answers a search that matched nothing                                             |
| S10 | 🔴 happy     | counts only what the caller can see — a total over invisible rows is the leak                                                   |
| S11 | 🔴 forbidden | refuses a field recorded WITHOUT its values                                                                                     |
| S12 | 🔴 forbidden | refuses an excluded field and an unknown field IDENTICALLY                                                                      |
| S13 | notfound     | answers 404 for a target type that keeps no history                                                                             |
| S14 | 🔴 pii       | audits the search by FIELD and never by value                                                                                   |
| S15 | happy        | records the search even when it found nothing                                                                                   |
| S16 | happy        | does NOT audit a refused search                                                                                                 |
| S17 | 🔴 happy     | takes the value in a BODY — there is no GET form of this route                                                                  |
| S18 | list         | pages on the standard contract, newest first                                                                                    |
| S19 | validation   | rejects a body missing the value, and an unknown property                                                                       |
| S20 | ratelimit    | is never cached by a shared cache                                                                                               |
| S21 | 🔴 list      | F-037: another organisation's memberships answer as a search that matched nothing (`test/endpoint/admin/history-reach.test.ts`) |

## 🔴 Two capabilities, asserted in each direction (AC 6)

Search-only is 403. Target-only is 403. Both is 200. All three are asserted, and the third builds an
operator who genuinely holds them rather than asserting a string appears in a catalogue — a capability
no role can hold answers 403 to everybody, and every forbidden scenario passes for the wrong reason
(#691).

## 🔴 An all-invisible search answers exactly as a search that matched nothing (AC 7)

Compared **between two actual responses** — status, body and pagination — rather than asserted twice
against a literal. Two expectations that happen to agree today both have to be remembered tomorrow; a
comparison fails the moment somebody adds a reason to one of them. The existing scenario says so in
its own comment, and it is the model this lane has been copying.

## 🔴 Three different refusals must be one refusal (AC 8)

A field recorded without its values, an excluded field, and a field the registry does not list are
refused **identically**. Distinguishable refusals would let a caller map the columns of a table they
may not read.

## 🔴 The value travels in a body, and the audit never holds it (AC 9, AC 10)

There is no GET form of this route: a search value can be personal data, and a query string reaches
the access log, the `Referer` header, browser history and every proxy in between. Every search is
audited by caller, target type and field — and never by value, because an audit log holding a forensic
tool's search terms is a second copy of what is being investigated.
