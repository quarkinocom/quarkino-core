---
id: GET /admin/coupon-rulebooks/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/coupon-rulebooks.test.ts
dependsOn:
  - POST /admin/coupon-rulebooks/
settings: []
i18n: n/a
notes: "The draft beside whatever is live. A null published version is a real state, not an error."
---

# GET /admin/coupon-rulebooks/{id} — the draft, and whatever is live

The screen an operator answers two questions from: what am I working on, and what are customers actually
getting right now. Those are different rows — the draft on the rulebook, the published version behind a
pointer — and showing them together is the endpoint's entire job.

**`publishedVersion` is null until there is one**, and that is a real state rather than a missing
value. A promotion that has never been published is the normal state of a promotion somebody is still
writing.

## The refusal is 404, and it is the same 404 an invented id gets

A rulebook in another organisation answers exactly as `rb_never` does. A different refusal for a real
id would tell a caller that the id exists somewhere, which on a promotions surface is a small competitive
disclosure arriving reliably. The cross-organisation assertion lives in the shared security scenario
covering all four id-taking endpoints at once, because the claim is that they are indistinguishable and
that is only assertable across the set.

## Scenarios

| #   | Given / When                                                                   | Then                                                                                                      | Class              |
| --- | ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- | ------------------ |
| S1  | a fresh rulebook, then the same one after a publish                            | 200 both times; the draft comes back, `publishedVersion` is null and then carries version 1 and its rules | happy · round-trip |
| S2  | an id that never existed                                                       | 404 in the standard envelope                                                                              | notfound           |
| S3  | a rulebook in another organisation                                             | 404 — byte-identical to S2                                                                                | 🔒 security        |
| S4  | a guest, then an operator holding `media:manage`                               | 401, then 403 — `coupons.view` is the gate                                                                | unauth · forbidden |
| S5  | before a publish, after it, and after the draft or its audience's view changed | 200; `hasUnpublishedChanges` true, false, true; `publishedBy` names the publisher (#222)                  | happy              |

**Not applicable.** `validation` — the only input is a path id, and an unknown one is S2.
`round-trip` is folded into S1 rather than listed separately, because the thing being read back is
another endpoint's write. `conflict`, `ownership`, `list`, `locale`, `pii`, `feature-gate`,
`ratelimit` — as the list document.

## What the sharp one is sharp about

**S1 reads the published version back HERE rather than trusting the publish endpoint's own response.**
Those are two different mappers over two different queries, and an operator asking "what is live" asks
this one. A publish that returned a correct version in its own answer while this read still showed null
would be invisible to any test that only checked the publish.
