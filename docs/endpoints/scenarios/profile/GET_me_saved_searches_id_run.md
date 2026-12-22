---
id: GET /me/saved-searches/{id}/run
auth: user
feature: "—"
test: test/endpoint/account/saved-searches.test.ts
dependsOn:
  - POST /me/saved-searches/
  - GET /content/{typeKey}
settings: []
i18n: entries are read through the ordinary public list path, in the request's negotiated language only (F-446)
notes: "No permission snapshot and no cached result set — the stored question is handed to the same public list path the storefront uses."
---

# GET /me/saved-searches/{id}/run — scenarios

- **Auth:** user · **Feature:** none
- **Test:** `test/endpoint/account/saved-searches.test.ts`

## The scenario class here is TIME

A saved search outlives the state it was saved in. That is the feature, not a hazard: somebody keeps
"boots under 100" in March and opens it in September expecting September's answer. So there is no
permission snapshot and no stored result set — the row holds the **question**, and what it may
return is decided when it runs, by whoever runs it, then.

🔴 **This is also the claim that is invisible in ordinary testing.** A test that saves and runs
within the same second has not examined it at all: the world has not moved. The scenarios move it
deliberately — S6 unpublishes between the save and the run, S7 publishes something new, S8 retires
the content type entirely.

S7 is the direction worth writing down. A cache that is rebuilt on every read is indistinguishable
from no cache **as long as things only ever disappear**; something _arriving_ is what tells them
apart. The sabotage that proves both is a per-id result cache in the controller, and it reddens S6
and S7 together.

## 🔴 A stale filter REFUSES, naming itself. It is never dropped

`resolveSavedSearch` asks the registry again on every run, and its refusals are the mechanism. A
filter that has been retired, moved to another surface, or made panel-only is a 400 naming the key —
never a silently discarded clause.

The asymmetry is the argument. **Dropping a clause is how a saved search widens**: remove the
narrowing and the query happily returns everything, which on a stored question nobody is watching is
a disclosure rather than a bug. A search that shows too little is a disappointment. So S9 does not
merely assert a 400 — it asserts that the same question _without_ the stale key returns three
entries, and that the refusal's body contains none of them. Commenting out the re-validation turns
both S9 and S10 red, and what they would otherwise have returned is the unfiltered set.

S10 uses `price_min`, a **real** registry filter that declares `surfaces: ["catalog_list"]`, so the
"no longer available here" case is exercised with a genuine key rather than an invented one.

## The run is made where the person is reading (F-445, F-446)

The run passes the storefront the request named (`x-storefront-key`, one of the few `/me` reads that
consults it) and the negotiated language: on an organisation's site it lists that organisation's
entries, in the language being read, with that site's links. Without a key it reads the whole
instance, as the public list does.

## There is no second vocabulary at the moment of running

The querystring is `page` and `pageSize` and nothing else, with `additionalProperties: false`. A
filter parameter here would be a way to modify a stored question as it runs, which is exactly what
"re-authorised at execution" must not become. S5 asserts the refusal, because a closed schema is a
decision that reads as an omission.

## 🔴 The stored filter never reaches the query — issues #933

Two defects, stacked, and the second is the dangerous one:

1. `resolveSavedSearch` compiles the filters outside `withAllowedFilterFields`, so the allow-list is
   empty and every field predicate is `Unknown filter field` — at run as well as at save. A row that
   already holds one can never be run again and can only be deleted.
2. Behind that, the controller forwards the stored filter only when it is a **string**
   (`typeof filters.fields === "string" ? filters.fields : undefined`), and `listPublishedEntries`
   takes a string. A structured tree — the form the body schema documents and the bundle's AC5
   requires — is replaced by `undefined`: the clause is **dropped** and the run returns everything.

Fixing only the first turns a refusal into a silent widening, which is the one failure this endpoint
must not have. S13 is the scenario that would catch it; it is `skip`ped with #933 linked. The second
defect cannot be reproduced end-to-end today because the first refuses the row before it can be
stored, which is why it is recorded here and on the issue rather than as a failing test.

| #   | Given / When                                                          | Then                                                                                           | Class        |
| --- | --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | ------------ |
| S1  | a search over a type with three published entries                     | 200; `total` 3, `page` 1, all three slugs; no PII at any depth                                 | happy · pii  |
| S2  | `?page=1&pageSize=2`, then `?page=2&pageSize=2`                       | 2 entries then 1, `total` 3 throughout, and the three are distinct                             | happy · list |
| S3  | `?page=99`                                                            | 200 with an empty `entries` and `total` still 3                                                | list         |
| S4  | `?page=0`, then `?pageSize=101`                                       | 400 `REQUEST_VALIDATION` naming `page` / `pageSize`                                            | validation   |
| S5  | `?filter={}` on top of the stored question                            | 400 — the narrowing lives inside the saved search and cannot be amended at run time            | validation   |
| S6  | an entry unpublished **between** the save and the run                 | 200; it is gone from the answer and `total` drops                                              | round-trip   |
| S7  | an entry published **after** the save                                 | 200; it appears and `total` rises — there is no cached result set                              | round-trip   |
| S8  | the content type deleted between the save and the run                 | 404 in the standard envelope, never a 500 — the row survives its subject                       | notfound     |
| S9  | a row holding a filter that is not in today's registry                | 400 naming it; the same question without it returns 3; the refusal carries none of the entries | validation   |
| S10 | a row holding `price_min`, a real filter belonging to another surface | 400 naming `price_min`                                                                         | validation   |
| S11 | a stranger runs another visitor's search                              | 404 with the same code as an id that never existed, and nothing of the answer in the body      | ownership    |
| S12 | no cookie, then a garbage token                                       | 401 both times                                                                                 | unauth       |
| S13 | a stored `fields` predicate                                           | 200 narrowed to the two matching entries — **skipped, blocked by #933**                        | happy        |

**Not applicable.** `forbidden` (a session is the only requirement), `conflict` (a read),
`feature-gate` (not gated), `ratelimit` (not limited today — the read is the visitor's own and
bounded by `pageSize`; worth revisiting only if a saved search ever becomes schedulable, which is
where a stored query stops being pull-only).

## Audit — what already covered this before the bundle

`test/integration/saved-searches.test.ts` covers the unpublish-between (`🔴 AC 3`), content
disappearing entirely, the run-time refusal of a retired filter (`🔴 AC 4 & 5`), and the stranger's
404 (`🔒 AC 6`). It also carries a **structural** assertion that the run never passes `admin: true`,
kept there rather than duplicated here — and its comment records why it has to be structural: every
filter in the registry is `public: true` today, so flipping the flag changes no behaviour and no
behavioural test could catch it.

Not covered before, and added above: the envelope and the paging bounds, the closed querystring,
something _arriving_ after the save, the retired content type, the widening comparison in S9, and
the 401s.
