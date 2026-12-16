---
id: POST /admin/assist/suggestions/discard
auth: admin
feature: "—"
test: test/endpoint/admin/assist-discard.test.ts
dependsOn:
  - POST /admin/assist/actions/{action}/run
i18n: n/a
notes: "A verdict, not a write: the operator's explicit no, recorded on the ledger row that paid for the answer. Silence records nothing — an unacted suggestion is reported as unknown, never inferred."
---

# POST /admin/assist/suggestions/discard — scenarios

- **Auth:** admin · **Permission:** the capability of the action that produced the answer (#1105) · **Feature:** none
- **Depends on:** `POST /admin/assist/actions/{action}/run`
- **Test:** `test/endpoint/admin/assist-discard.test.ts`

## An endpoint that exists so silence stays silent

The other three endpoints do something to an entry. This one changes nothing an editor can see: it
writes a **verdict** on the `ModelUsage` row that paid for a suggestion, so "cost per kept
suggestion" stays derivable.

The alternative is the tempting one and it is wrong. A system that inferred a discard from the
absence of an accept would report a number that is mostly an artefact of how long people leave tabs
open. So an unacted suggestion is reported as **unknown**, and this endpoint is the only thing that
turns unknown into discarded. Last verdict wins, because an editor may discard, reconsider and
accept.

## The refusal is an ownership refusal wearing a 404

A ledger row belongs to the operator whose call created it. Another operator's row and a made-up id
answer **identically** — 404, same code — so the endpoint is not an oracle for whether a colleague
ran an action against something. The existing test asserts the two codes are equal rather than
asserting each separately, which is the assertion that would catch a future divergence.

## The gate is the action's, and it runs after the body is read

🔴 Until #1105 this route carried a blanket `content.*.edit` hook, the one #1001 removed from run and
accept. It stayed because the body names a ledger row rather than an action, so there seemed to be
no per-action capability to ask — and the cost was that a media operator could run and accept
`describe_image` and could not record a "no" on it.

The row does know its action. The handler resolves `usageId` among the caller's **own** rows to the
action that produced it and refuses a capability that action declares, with the same refusal run
gives. That makes the order body → row → capability: there is nothing to gate on until the body has
named a row, and the schema is in the public contract, so validating first tells nobody anything.
Because the row is resolved among the caller's own rows before the capability is asked, a 403 can
only ever describe the caller's own call.

## Scenarios

Owned by `test/endpoint/admin/assist-discard.test.ts`, written for M61 T61.4 and extended here with
the `unauth` class it lacked. The verdict mechanics — accepted versus edited, the similarity measure,
the digest check that proves the "original" came from that call — are
`test/integration/suggestion-quality.test.ts` and are not restated.

| #   | Given / When                                                                      | Then                                                                            | Class        |
| --- | --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | ------------ |
| 1   | 🔴 The caller's own ledger row                                                    | 200 `{ verdict: "discarded" }`, and the row carries it with `outcome` untouched | `round-trip` |
| 2   | 🔴 Another operator's row, then a made-up id                                      | 404 both times, **the same error code**, and the owner's row untouched          | `ownership`  |
| 3   | Any admin, with no body at all                                                    | 400 — the gate needs the row the body names (was 403 before #1105)              | `validation` |
| 4   | A body with no `usageId`, then one carrying a `verdict`                           | 400 both times — the verdict is derived server-side                             | `validation` |
| 5   | No cookie, then a garbage token                                                   | 401 both times                                                                  | `unauth`     |
| 6   | 🔴 A media operator's own `describe_image` / `propose_alt_text` row               | 200 — refused by the blanket hook before #1105                                  | `happy`      |
| 7   | 🔴 An operator whose row's action declares a right they lack, both directions     | 403, the run door's refusal word for word, the row untouched                    | `forbidden`  |
| 8   | A made-up id, another's row, the caller's translation row, a retired action's row | 404, one refusal for all four                                                   | `notfound`   |
| 9   | The route source                                                                  | no `requirePermission` and no `onRequest` on any assist route                   | `structural` |

**Not applicable.** `happy` beyond scenarios 1 and 6 — there is one input and one outcome; another "happy"
here would be the same call with a different id. `conflict` — discarding twice is idempotent by design, and re-accepting afterwards is the
documented last-verdict-wins. `list`, `locale`, `pii` — the response is one enum value.
`feature-gate` — recording a verdict reaches no vendor and must keep working after the kill switch
goes off, or the month's refusals would be unrecordable. `ratelimit` — the ordinary admin write tier;
this call spends nothing.
