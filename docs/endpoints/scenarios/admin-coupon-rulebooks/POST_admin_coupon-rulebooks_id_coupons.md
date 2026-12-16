---
id: POST /admin/coupon-rulebooks/{id}/coupons
auth: admin
feature: "—"
test: test/endpoint/admin/coupon-rulebooks.test.ts
dependsOn:
  - POST /admin/coupon-rulebooks/
settings: []
i18n: n/a
notes: "Codes are doors into one promotion. All or none, because a partly-minted influencer batch is worse than a refused one."
---

# POST /admin/coupon-rulebooks/{id}/coupons — minting codes behind one rulebook

Up to two hundred codes, all pointing at one rulebook. This is what a rulebook is _for_: the promotion
is authored once and the codes are doors into it, so an influencer batch of eighty is one promotion and
eighty ways in rather than eighty promotions to keep in step.

**All or none.** If one code in the batch is taken, none of them is created and the refusal says which.
A partly-minted batch is the worst outcome available: the operator does not know which half landed, and
re-running it collides with its own successes.

Codes are upper-cased on the way in, and the collision check is case-insensitive — so `infl-a` and
`INFL-A` are the same door.

## Minting is `coupons.create`, not `coupons.publish.create`

Worth stating because it looks like it should be the stronger permission. It is not, and the reason is
the separation the whole bundle rests on: a code minted behind an unpublished rulebook is worth
**nothing**. Handing somebody a door into a promotion that does not exist yet costs no money. Making the
promotion exist is the act that needs the second permission.

## Scenarios

| #   | Given / When                                           | Then                                                            | Class              |
| --- | ------------------------------------------------------ | --------------------------------------------------------------- | ------------------ |
| S1  | three codes in one call                                | 201; all three upper-cased, all three pointing at this rulebook | happy · round-trip |
| S2  | a batch of three where the middle one is already taken | 409 naming the taken code; **none** of the three is created     | conflict           |
| S3  | a batch of two                                         | two separate audit entries — each code is a code somebody made  | audit              |
| S4  | an empty batch; 201 codes; an undeclared property      | 400 `REQUEST_VALIDATION` for each; nothing is written           | validation         |
| S5  | a rulebook id that never existed                       | 404; nothing is written                                         | notfound           |
| S6  | a rulebook in another organisation                     | 404                                                             | 🔒 security        |
| S7  | a guest, then an operator holding `media:manage`       | 401, then 403                                                   | unauth · forbidden |

**Not applicable.** `ownership` — the organisation is the scope. `list`, `locale` — a write of
codes. `pii` — a code names no person; who receives it is not recorded here. `feature-gate`,
`ratelimit` — the permission, at the shared write tier.

## What the sharp one is sharp about

**S2 asserts the row count, not the status code.** A 409 proves the collision was noticed; it says
nothing about whether the two innocent codes were written before the failure was reached. The all-or-none
claim is only visible in the table, and the natural implementation — a loop that creates as it goes and
throws on the duplicate — returns exactly the same 409 while leaving one code behind.

**S3 counts two audit entries rather than one.** A batch is an operator convenience, not an act: each
code is separately a thing somebody made and separately the thing an auditor will ask about. One entry
saying "minted 80 codes" answers a different and less useful question.
