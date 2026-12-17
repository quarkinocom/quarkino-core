---
id: GET /content/{typeKey}/{slug}/ugc-form
auth: public
feature: "—"
test: test/endpoint/public/content-satellites.test.ts
dependsOn:
  - GET /content/{typeKey}/{slug}
settings: []
i18n: per-locale
notes: "One URL, two bodies, and the difference is somebody's email address — the cache directive is part of the contract."
---

# GET /content/{typeKey}/{slug}/ugc-form — scenarios

- **Auth:** public, optional — a recognised caller gets more · **Test:** `test/endpoint/public/content-satellites.test.ts`

## What it is for

The review/comment form a storefront renders under an entry: which fields to show and whether each is
required, the rating settings, what to pre-fill, and whether this viewer may post or reply at all —
with the reason, when they may not.

## One URL, two bodies

This is the sharp thing about the endpoint and the reason it is documented at length. `authenticateOptional`
means a tokenless request is unchanged and a signed-in one is **recognised**, so the same URL answers:

- a guest with a blank matrix, every field `prefilled: false` and no `value` key at all;
- a signed-in viewer with their own name, email address and phone in `plan.fields[].value`.

Two properties have to hold together, and each is the other's falsification. A guest body carrying a
value is a disclosure. A personalised body that a shared cache may keep is the same disclosure, one
hop further away. S3 asserts both in one test for that reason, rather than as two assertions that
could pass in the wrong pairing.

The router closes the storing half deliberately — `private, max-age=0, no-store` the moment
`request.authUserId` is set, with a comment saying that serving one visitor's own state to the next
is the failure the line exists to prevent.

## 🔴 The matching half — #928, closed in W7.22

`Vary` was `Origin, Accept-Language`. Nothing in it named the credential that decides which of the
two bodies this is, so a shared cache holding the guest copy (`public, max-age=60`) could match and
answer a request that carries a session cookie.

The dangerous direction was already closed: a personalised response is never stored, so it can never
be the entry served to somebody else. What could happen was the reverse — a signed-in viewer gets the
guest copy and meets a form that has forgotten who they are, or a `canPost: false` with
`denyReason: "login_required"` while they are in fact logged in. A correctness bug in the presence of
an intermediary rather than a leak, which is why #928 was filed low.

The router now appends `Cookie, Authorization` to `Vary`. 🔴 **On both branches, and the guest one is
the assertion that matters**: `Vary` governs matching through the STORED response, and the stored one
is the guest copy. A fix that varied only the personalised branch — the branch that is never stored —
would satisfy every plausible assertion and change nothing a cache does. S3 asserts it on the guest
response for exactly that reason, and appending rather than setting is asserted too, because `Origin`
is CORS's and `Accept-Language` is the locale plugin's and losing either would be the worse bug.

## `canPost: false` without a reason is useless to a UI

`denyReason` is `submit_closed`, `login_required` or `guests_not_allowed`, and it is omitted entirely
when posting is allowed. S5 uses a genuinely different configuration rather than a second assertion
about the first, because "the flag is false" and "the flag is false FOR THIS REASON" are different
claims and only the second lets a frontend say anything useful.

## Two real actors, not one

S4 asks the same URL as two different people. A single actor cannot see a memoised or cross-contaminated
plan; two can, and their ETags must differ for the same reason their bodies do.

## 🔒 A members-only entry, or another storefront's, is a 404 here (F-054)

The post form reads the entry through the same gate the entry's own page uses
(`findReadableEntry` in `content-read.service.ts`): a published entry whose `data.requires_entitlement` the reader does not hold,
and an entry that belongs to another organisation's storefront, answer **404** in the standard
envelope, byte-identical to an unknown slug. It used to answer 200 for both, so the page was closed
and its satellite stayed open. A member whose entitlements open the page reads this surface
too. Proved in `test/endpoint/public/members-only-entry-surfaces.test.ts` (guest, signed-in non-member, member, other storefront).

## Not applicable

`round-trip` (a read), `conflict`, `forbidden` (there is no capability to lack — a viewer who may not
post still gets the form, with the reason), `list`, `feature-gate` (the type's own `ugc.enabled` is
config; it produces the 404 in S6), `ratelimit` (the public tier's). `unauth` does not apply in its
usual form: a tokenless request is the ordinary case, not a refusal — what stands in for it is S1's
guest body and S5's `login_required`.

| #   | Given / When                                                                               | Then                                                                                                                       | Class        |
| --- | ------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------- | ------------ |
| S1  | a guest, on two different entries                                                          | 200 with the resolved matrix in declaration order, every field `prefilled: false`                                          | happy        |
| S2  | a signed-in viewer with a name, email and phone                                            | 200 with exactly those three marked `prefilled` and carrying their values                                                  | happy        |
| S3  | 🔴 the same URL as a guest and as that viewer                                              | guest: no value anywhere, `public, max-age=60`, **`Vary` names the credential**; viewer: values, `private…no-store` (#928) | pii          |
| S4  | 🔴 two different signed-in viewers                                                         | each body carries its own address and not the other's; the two ETags differ                                                | ownership    |
| S5  | `requireLogin` on, as a guest and then signed in                                           | `canPost: false` with `denyReason: "login_required"`, then `canPost: true` with no reason                                  | happy        |
| S6  | a type that accepts no UGC; a draft entry; unknown slug; unknown type                      | 404 in the standard envelope, all four                                                                                     | notfound     |
| S7  | an unknown query field; `locale=z`; `locale=zz`                                            | 400 naming each of the first two; 404 for the third, never a 500                                                           | validation   |
| S8  | both bodies, scanned whole                                                                 | no credential material in either                                                                                           | pii          |
| S9  | 🔒 a members-only entry, as a guest and as a signed-in non-member (F-054)                  | 404, the unknown-slug envelope                                                                                             | notfound     |
| S10 | 🔒 the same entry as a member; a public entry on another organisation's storefront (F-054) | 200 for the member; 404 on the foreign storefront                                                                          | feature-gate |

## Sabotage

The personalisation half is proved by S4 rather than by a patch: two actors reading one URL is a
falsification a single-actor test cannot perform, and a plan that leaked between them would fail it
without any code being broken. The cache directive is asserted literally, so any change to the
router's `onSend` moves it.
