---
id: PATCH /admin/coupon-rulebooks/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/coupon-rulebooks.test.ts
dependsOn:
  - POST /admin/coupon-rulebooks/
settings: []
i18n: n/a
notes: "Editing is free and invisible to every customer. That is the claim, and it is asserted against the published version rather than against the draft column."
---

# PATCH /admin/coupon-rulebooks/{id} — editing is free, and invisible to every customer

Half of the bundle's central boundary. Editing a draft is free: it reaches no redemption, moves no money,
and needs only `coupons.edit`. Publishing is the other half and needs a permission a marketing operator
does not hold.

## 🔴 AC1 is asserted against the PUBLISHED version, not against the draft column

The criterion asks that editing a draft leaves the money on an existing cart's coupon unchanged, "asserted
by evaluating the same cart before and after the edit and comparing the figures — **not** by asserting
that the draft column changed". That distinction is the whole point: a test that watched
`draftRules` move would pass against an implementation that also republished on every edit.

The full before-and-after cart evaluation lives at the service layer, in
`test/integration/coupon-rulebook-publish.test.ts` — "leaves the money exactly where it was when the
draft is rewritten" — which can evaluate a cart directly and is the better place for it.

What the endpoint layer adds is the structural half, and it is not a duplicate: publish 10%, edit the
draft to 90%, then assert the **version row is byte-identical**, the pointer still names it, and there is
still exactly one version. If any of those three moved, the money would have moved with it. Three
assertions, because an implementation can break each independently — rewriting the version in place,
repointing to a new one, or quietly creating a second.

## Scenarios

| #   | Given / When                                              | Then                                                                                                         | Class              |
| --- | --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | ------------------ |
| S1  | a rename, then a draft rewrite, on the same rulebook      | 200 for both; the row carries the new name **and** the new draft — the second patch did not revert the first | happy · round-trip |
| S2  | a published rulebook whose draft is then rewritten to 90% | 200; the version row is unchanged, the pointer still names it, and there is still exactly one version (AC1)  | 🔒 correctness     |
| S3  | an undeclared property, and a name past 200               | 400 `REQUEST_VALIDATION` for both                                                                            | validation         |
| S4  | an id that never existed                                  | 404                                                                                                          | notfound           |
| S5  | a rulebook in another organisation                        | 404, and its name is unchanged afterwards                                                                    | 🔒 security        |
| S6  | an operator holding `coupons:manage`                      | 200 — drafting needs `coupons.edit`, which that expands to                                                   | forbidden          |

**Not applicable.** `conflict` — a patch states the end state; two operators editing one draft is
last-writer-wins, which is correct for a draft and would not be for a version. `ownership` — the
organisation is the scope (S5). `list`, `locale`, `pii`, `feature-gate`, `ratelimit` — as the
siblings.

## What the sharp one is sharp about

**S1 patches twice and asserts both fields.** A single patch asserting its own field passes against a
handler that replaces the whole row from the body, defaulting everything it was not given — and that
handler would silently clear a draft every time somebody renamed a promotion. The second patch is what
makes the first field's survival the assertion.

**S6 is a 200 and belongs here.** The permission split is usually asserted by its refusal, on the publish.
The other direction — that the ordinary marketing capability genuinely reaches the edit — is what stops
the split from being "nobody can do anything", and it costs one line.
