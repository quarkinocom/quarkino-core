---
id: POST /admin/coupon-rulebooks/
auth: admin
feature: "—"
test: test/endpoint/admin/coupon-rulebooks.test.ts
dependsOn:
  - POST /admin/auth/login
settings: []
i18n: n/a
notes: "A draft is allowed to be half-written. The vocabulary is checked at PUBLISH, not here — and that is the design, not an omission."
---

# POST /admin/coupon-rulebooks/ — a promotion, not yet worth anything

Creating a rulebook cannot move money. Nothing redeems against it until a publish, which is the whole
reason drafting and publishing are separate acts with separate permissions.

## 🔴 The body schema checks the SHAPE and deliberately not the vocabulary

`createRulebookBodySchema` validates that `draftRules` is an array of well-formed rule objects. It
does **not** check that each `type` is a rule the system knows. So a draft naming `NOT_A_RULE` is a 201.

That reads like a gap and it is the opposite. An operator authoring a promotion must be able to save
half-finished work — the alternative is a form that refuses to save until it is perfect, which is how
people end up keeping the real draft in a text file. The refusal comes at publish, which is the only
moment an invalid rule can cost anybody anything, and it comes naming the index and the type.

The two halves are asserted as a pair: S2 here and S3 of the publish document. Testing either alone
would make the other look like a bug.

## Scenarios

| #   | Given / When                                                    | Then                                                                                                                              | Class              |
| --- | --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| S1  | a rulebook with rules, and one with none                        | 201 for both; each read back from the row, with `draftRules` defaulting to `[]` rather than null, and **no version row anywhere** | happy · round-trip |
| S2  | a draft whose second rule names a type that does not exist      | 🔴 201, saved with both rules (AC4, first half)                                                                                   | happy              |
| S3  | no `name`; an undeclared property; a rule that is not an object | 400 `REQUEST_VALIDATION` for each; nothing is written                                                                             | validation         |
| S4  | a guest, then an operator holding `media:manage`                | 401, then 403 — `coupons.create` is the gate; nothing is written                                                                  | unauth · forbidden |

**Not applicable.** `notfound` — the create names no existing row. `conflict` — a rulebook has no
unique key beyond its id; two promotions may share a name, because the name is a label an operator reads
and the codes are what customers type. `ownership` — the acting organisation is stamped on the row and
the read side is where that is asserted. `list`, `locale`, `pii` — as the list document.
`feature-gate`, `ratelimit` — the permission, at the shared write tier.

## What the sharp one is sharp about

**S1 asserts that no version row exists, which is not about this endpoint's output at all.** The claim
being made is the bundle's central one: creating a promotion changes nothing anybody can redeem. A
round-trip over the rulebook row alone would be satisfied by an implementation that helpfully published
version 1 on create, and that implementation would look correct in every response this endpoint
produces.

**S1 also uses two payloads because the bare one is the only thing that exercises the defaults.**
`draftRules: []` and `publishedVersionId: null` are both real states with meanings, and a single
furnished fixture never reaches either.
