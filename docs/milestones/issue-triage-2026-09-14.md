# Open-issue triage — 2026-09-14

**273 open issues, every one placed in exactly one family.** This is the plan for finishing them:
where to start, what batches with what, and — the part that matters most — **where to stop treating
the list as a queue.**

## Method, so the numbers can be checked rather than trusted

- Pulled every open issue from the tracker with its labels, not from `docs/ISSUES.md` (a mirror can lag).
- Families are **mine**, chosen for _how the work batches_, not read off the `area::` labels — several
  issues in one area belong to different fixes, and several fixes cut across areas.
- The assignment was verified **complete and disjoint** by script: every open issue in exactly one
  family, no issue in two, no family naming an issue that is not open. That check failed three times
  while I built it (six unplaced, fourteen double-placed, one closed issue still listed) and this
  document was only written once it passed.
- **Priorities are as labelled.** I did not re-price 273 issues, and I flag below where I think the
  label is wrong.

**One issue was closed during this pass: #1064.** Its fix and its guard are both in the tree and gate
18 is green on them — it was left open by bookkeeping, not by remaining work. The counts here are 273,
not 274.

## The shape of it

|       | family                   |       n |     🔴 |     🟠 |     🟡 |     ⚪ |      — |     🔒 |
| ----- | ------------------------ | ------: | -----: | -----: | -----: | -----: | -----: | -----: |
| **T** | Tenant isolation         |  **23** |      8 |     10 |      2 |      2 |      1 |     16 |
| **Z** | Authorisation vocabulary |  **27** |      4 |      7 |     13 |      3 |        |     14 |
| **R** | Races                    |  **12** |      3 |      4 |      4 |        |      1 |      1 |
| **A** | Identity                 |  **22** |      1 |      7 |      5 |      4 |      5 |      7 |
| **M** | Money                    |  **18** |      1 |      6 |      7 |      3 |      1 |        |
| **V** | Write-path validation    |  **29** |      1 |      9 |     17 |      2 |        |        |
| **C** | API contract             |  **44** |      1 |      2 |     13 |     28 |        |      1 |
| **S** | Content, i18n & SEO      |  **32** |        |      3 |     19 |     10 |        |      2 |
| **N** | Notifications            |   **9** |        |      1 |      6 |      2 |        |      1 |
| **O** | Platform & ops           |  **33** |        |      8 |      7 |     11 |      7 |      4 |
| **Q** | Test & tooling quality   |  **22** |        |      6 |      6 |      7 |      3 |        |
| **X** | Epics & trackers         |   **2** |        |      1 |        |        |      1 |        |
|       | **total**                | **273** | **19** | **64** | **99** | **72** | **19** | **46** |

🔒 = carries `area::security`. **46 of 273.**

Three families hold **15 of the 19 criticals** and **39 of the 64 highs** between them: **T**, **Z**
and **R**. They are also the three whose issues share a _root_ rather than a _subject_ — which is why
they are the first three waves and why each is cheaper than its count suggests.

The bottom four families — **C, S, N, O** — are 118 issues and hold **1 critical**. That is not an
argument for ignoring them; it is an argument for not starting there.

## The order

### Wave 0 — Enablers · 4 issues · ✅ DONE 2026-09-14 (!273, merged as `b4589358`)

All four merged. `#1014` also surfaced a live product defect — a 400 on the submissions
export that no broad-actor test could see — filed as **#1074**, unfixed because choosing
between its three answers is a product decision. Open count: **273 → 270**.

| id        | why it goes before the work, not after                                                                                                                                                                                                                                     |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **#1021** | The lane fast check has no lint and no prettier, so ten gate steps went red on `main` this round with nobody at fault. **~1 second** scoped to a branch's own files, against 90 s repository-wide. Cheapest item on this page.                                             |
| **#1014** | `asAdmin(app, [caps])` resolves **upward** to a system role holding far more — **442 call sites**. Until this is fixed, every permission test in Waves 1 and 2 proves less than it appears to, and you would be building the tenant fix on an instrument that cannot fail. |
| **#761**  | The gate has failed twice with tests that pass in isolation. Its AC3 — record which worker slot ran a failing file — is **independent of which hypothesis is right**, so it is the only work in that issue that cannot be wasted.                                          |
| **#1005** | A `_meta/` guard that every scenario document's front matter parses. Cheap, and it protects the documents the next six waves will be editing.                                                                                                                              |

~~**#1014 is the one to argue about.**~~ _(Settled — done first, as argued.)_

**#1014 is the one to argue about.** It is labelled `high`, it is 442 call sites, and it is tempting to
push behind the criticals. Do not: it is the measuring instrument for them.

### Wave 1 — Tenant isolation · 23 issues · ✅ DONE 2026-09-14 (!274, merged as `00a45921`)

**20 closed, 3 half-done with the decision recorded on each.** Gate 10/10, 13 754 tests. The full
report — the root, the four phases, a commit per issue, every measurement and every sabotage — is
`docs/mr/wave1-tenant-isolation.md`. Open count: **270 → 251**.

The triage's prediction held and its scale did not: the fix **was** one root and a registry rather
than 23 hand edits, and the registry work turned out to be half the wave rather than a footnote,
because the three instruments that should have caught the defects had checks that did not match
their claims (#972 per-prose, #984 per-model, #986 per-file).

| what the wave found that nobody had reported                                                                                                                                                                                                                       |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 🔴 **#1075** — every entry created through the admin API landed in `org_root`. **The whole wave's narrowing was filtering a constant**, and every cross-tenant fixture passed either way because they seed foreign rows through Prisma directly. Fixed.            |
| 🔴 `advanceOrderStatus` — the one order surface never measured, and the most consequential: a transition runs the workflow's effects against a shop that did not ask. Fixed.                                                                                       |
| 🔴 The entry-PRICE admin surface — a fourth `requireEntry` on the unnarrowed read, found by walking #1053's fifteen members instead of reading its summary. Money. Fixed.                                                                                          |
| 🔴 A three-hop delegation in the exemption registry — `claimOrderRefund` → `transitionOrder` → `findOrderById`, which does not narrow. **Every pin was correct the whole time**, because every instrument inspects a node and the defect lives in the edge. Fixed. |
| 🔴 **#1076** — a coupon minted by one organisation is redeemable on every other's storefront. Unreachable until #826 was fixed; **not fixable until #712** answers which organisation a visitor is shopping in. Filed.                                             |

**Two issue-authored proposals were wrong, and only measuring said so.** #1006's option 1 would have
made short links uneditable by everybody — no seeded role carries an `:all_orgs` grant. #972's
re-key would have added a word and no property to 158 of 186 entries.

Still open and needing the owner: **#957** (`status::blocked` — `PublicProfile` is `global_` by
design, so per-tenant profiles are a product decision with a migration), **#1006**
(`status::blocked` — a URL-target short link has no organisation anywhere on it), **#1065**
(`status::backlog` — its preferred mechanism is measured out at module granularity), **#1076**
(blocked on #712).

### Waves 2–4 — the work that changes what the product does

| wave  | families                                     |   n |  🔴 |  🟠 | the leverage                                                                                                                                                                                                                                                                             |
| ----- | -------------------------------------------- | --: | --: | --: | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **1** | **T** — tenant isolation                     |  23 |   8 |  10 | **One root.** `findEntryById` has no organisation parameter; `findEntryInOrganization` does. The by-id path picked the wrong sibling. The fix is a fail-closed registry making the unscoped sibling unreachable from a service — **not 23 hand edits**. #1025 alone names 32 call sites. |
| **2** | **Z** — authorisation vocabulary             |  27 |   4 |   7 | **One check subsumes #1054, #1061 and #1073:** for every pair of route-level permissions the code treats as distinct, assert some capability set holds one without the other. All three were written as _reachability_ questions because reachability is the easy one to write.          |
| **3** | **R** + **A** — races, identity              |  34 |   4 |  11 | R is one pattern applied twelve times: **claim before you act**, not check-then-act. A is not one pattern, but it is where account takeover lives (#816, #804, #805, #853).                                                                                                              |
| **4** | **M** + **V** — money, write-path validation |  47 |   2 |  15 | V is where "the system accepts what it cannot honour" lives — partial reorders, impossible ranges, unknown ids. #975 notes **the correct check already exists elsewhere in the codebase**.                                                                                               |

**Cumulative at the end of Wave 4: 131 issues, 18 of 19 criticals, 43 of 64 highs.**

### 🛑 This is the exit

After Wave 4 the remaining **142 issues hold one critical and 21 highs**. They are worth doing and they
are not worth _queueing_. Past this line, work by batch and by area when you are already in that code —
not by working down a list.

### Waves 5–7 — the batches, not the queue

| wave  | families                                             |   n | how to attack it                                                                                                                                                                                                                                                       |
| ----- | ---------------------------------------------------- | --: | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **5** | **C** — API contract                                 |  44 | **Do not do these one at a time.** #876 is 425 endpoints and #922 is 43, both with one shared cause: the shared list contract's `?sort`/`?page` produce a 400 its adopters never declare, and the contract's own comment says so. One sweep, one generator, one guard. |
| **6** | **S** + **N** — content/i18n/SEO, notifications      |  41 | Mostly "the cache outlives the change" and "the refusal names the wrong thing". Batch by surface.                                                                                                                                                                      |
| **7** | **O** + **Q** + **X** — platform/ops, tooling, epics |  57 | #970 (deleting an organisation cascades **35 tables including its audit log**, no guard, no count) is `high` and does not belong this late — pull it into Wave 1, it is a tenancy issue wearing an ops label. The rest is genuine backlog.                             |

## Four things I would change before starting

1. **#970 is mis-filed.** Deleting an organisation cascading 35 tables with no guard is tenant-boundary
   work, not ops. Move it into Wave 1.
2. **262 of 273 issues carry no milestone.** The waves above should become milestones, or the tracker
   cannot answer "how far through are we" for the rest of this programme.
3. **The 72 `low` are not one decision.** Roughly half are genuine small defects and half are
   observations that will never be scheduled. They should be read together once and split into _fix in
   passing_ and _close_, rather than sitting as a permanent 72.
4. **19 issues carry no priority at all** (#803–#817 and five others) and several look like `high` on
   their titles — #816 (an admin can take over a customer account by moving its email), #810 (any
   `settings:manage` admin can publish an instance secret), #813 (users CSV export, formula injection,
   _and the guard already exists_). They should be priced before Wave 3, not during it.

---

# Full breakdown

Every open issue, by family, newest concern first within each priority.

### T — Tenant isolation · 23 issues

One organisation reaching another's data. One root: a by-id handler with no access predicate.

|     | id    | title                                                                                                                                                                    |
| --- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 🔴  | #850  | SECURITY — the admin order read is unscoped by tenant, behind an exemption whose stated reason is false                                                                  |
| 🔴  | #957  | SECURITY — one tenant's moderator can hide, reject and officially reply to another tenant's UGC by id                                                                    |
| 🔴  | #966  | SECURITY — an editor in one organisation can read, reshape, reorder and delete another organisation's page layout by entry id                                            |
| 🔴  | #983  | SECURITY — an editor in one organisation can mint a working preview link to another organisation's unpublished entry, and revoke theirs                                  |
| 🔴  | #991  | SECURITY — an editor in one organisation can queue a machine translation of another organisation's entry, and read any translation job by id                             |
| 🔴  | #1010 | SECURITY — pinning and re-parenting take no access at all: one tenant can pin another's article, and splice their entry into its own tree                                |
| 🔴  | #1052 | An operator can read, close and reopen another organisation's orders by id: the admin order list is narrowed and every by-id handler is not                              |
| 🔴  | #1062 | An operator reads another organisation's entry, UGC post and case by id — three of #1053's rows confirmed at runtime                                                     |
| 🟠  | #826  | BUG-COMMERCE-01 — a coupon created by a non-root organisation is written into the root organisation                                                                      |
| 🟠  | #972  | The organisation-scope registry is keyed per function and decides per caller — three critical cross-tenant defects through one hole                                      |
| 🟠  | #976  | SECURITY — capturing a page with its data publishes one tenant's content to every tenant, and falsifies the reason layout templates are exempt from organisation scoping |
| 🟠  | #984  | `global_` in scoped-tables.ts is an exemption with the noise removed: it hides every read of a model from the scope scanner, forever                                     |
| 🟠  | #986  | role-writes.test.ts checks the cache bust per FILE, so it cannot see the six-becomes-five degradation its own header describes                                           |
| 🟠  | #1006 | An operator in one organisation can read, edit and DELETE another organisation's short links                                                                             |
| 🟠  | #1025 | Tenancy is skipped where the accessor lets it be: 32 call sites use findEntryById (no organisation axis) against 4 using findEntryInOrganization                         |
| 🟠  | #1032 | The admin serial lookup ignores the acting organisation, so a tenant sees another tenant's piece and what it cost                                                        |
| 🟠  | #1051 | A label can be applied to a record that does not exist, or belongs to another organisation                                                                               |
| 🟠  | #1053 | The by-id surface is unscoped where the list surface is scoped — 15 org-scoped resolvers to triage                                                                       |
| 🟡  | #1065 | An exemption naming an admin caller should not be expressible without a scoped sibling — needs a structural predicate, not a prose classifier                            |
| 🟡  | #1072 | Two scope exemptions can delegate their safety to each other, and every instrument in the registry inspects nodes                                                        |
| ⚪  | #988  | The translation-memory savings read is instance-wide, so a tenant operator sees every organisation's savings                                                             |
| ⚪  | #990  | The generic export job list takes its organisation reach from `users.list`, a permission unrelated to what it lists                                                      |
| ·   | #806  | The document-reviews badge counts every organisation's pending documents                                                                                                 |

### Z — Authorisation vocabulary · 27 issues

Permissions the routes distinguish that no grant can hold apart.

|     | id    | title                                                                                                                                                                       |
| --- | ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 🔴  | #942  | BUG-WALLET-01 — an admin can credit their own wallet; the self-credit refusal in AC1 does not exist                                                                         |
| 🔴  | #965  | `DELETE /admin/roles/{id}?reassignTo=` assigns a role without checking it, so an operator grants themselves any role on the instance                                        |
| 🔴  | #978  | An organisation admin can give themselves any role on the instance, including the install tier, in one request                                                              |
| 🔴  | #1028 | No operator can move a return: the claim workflow stores a permission where the runner checks a capability, so every admin transition is 403                                |
| 🟠  | #848  | BUG — the submissions export declares forms.view but is gated by submissions.export, and an operator without personal_data:export gets a 400 instead of the impersonal file |
| 🟠  | #867  | Per-entry visibility is honoured by the entry detail read and by nothing else — eleven sibling endpoints ignore it, including DELETE                                        |
| 🟠  | #930  | BUG-ORDERS-01 — PATCH /admin/orders/{id}/status moves the order AS THE SYSTEM, bypassing the workflow's admin and capability checks                                         |
| 🟠  | #964  | The customer tax surface documents orders:manage, enforces users:manage, and its masked read has no caller                                                                  |
| 🟠  | #1024 | Upload-policy AC 1 is unwitnessable: media:manage grants media.create and media.config inseparably, so four write gates are decorative                                      |
| 🟠  | #1047 | Nobody can confirm an entry timeline node: confirmPermission names content_types.publish, which the catalog does not declare                                                |
| 🟠  | #1048 | Timeline confirm gate has an empty refusal set: orders:manage grants orders.process, so reading a timeline implies confirming it                                            |
| 🟡  | #690  | No role can read the customer list without also being able to import into it                                                                                                |
| 🟡  | #925  | notifications:manage grants 'process' — the right to make the instance send — to anyone who may list a channel                                                              |
| 🟡  | #940  | Three saved-view endpoints skip the resource capability check the gate's own comment promises                                                                               |
| 🟡  | #956  | One hundred and sixty-seven route permissions, thirty-eight capabilities, and no actor can tell most of them apart                                                          |
| 🟡  | #981  | Every content.* permission comes from one capability, so the action distinction on content routes cannot be granted apart                                                   |
| 🟡  | #989  | No capability can grant a scoped permission, so every `:own` / `:all_orgs` reading in the authorization model is unreachable                                                |
| 🟡  | #1033 | AC6 asks for inventory.config to be separate from settings.manage, and settings:manage is the only capability that reaches it                                               |
| 🟡  | #1060 | inventory_cost:manage declares thirteen write actions and is kept read-only only by the resource catalogue                                                                  |
| 🟡  | #1061 | A drill-through's record permission is not separable from the report permission for three of the four reports                                                               |
| 🟡  | #1068 | Half the named impersonation denials are never driven — the per-action test keeps its own copy of the list                                                                  |
| 🟡  | #1069 | Least-privilege tests on the orders surface prove the gate, not the split — and two grant capabilities that do not exist                                                    |
| 🟡  | #1071 | 27 audit actions are written outside the AuditAction registry — and three of them gate a customer's security feed                                                           |
| 🟡  | #1073 | The order desk's five route-level permissions collapse to one capability — no role can hold any of them apart                                                               |
| ⚪  | #865  | Deactivating a content field is gated on content_types.create rather than .edit — latent until the fine permissions are grantable                                           |
| ⚪  | #952  | The bulk feature setter is guarded by features.list while the single toggle uses features.config                                                                            |
| ⚪  | #1017 | The publish/edit split these routes are gated on cannot be expressed — no grant yields content._.edit without content._.publish                                             |

### R — Races · 12 issues

Check-then-act on a path that must be claimed. Doubled money, doubled sessions, doubled orders.

|     | id    | title                                                                                                                                    |
| --- | ----- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| 🔴  | #882  | Two concurrent deliveries of one Stripe event settle the order twice, email the customer twice, and answer 500 so Stripe retries         |
| 🔴  | #909  | A stranger can restore a withdrawn marketing consent — the account branch of subscribe re-subscribes unconditionally                     |
| 🔴  | #1018 | An OTP code can be spent twice: verifyOtp reads and checks, consumeOtpToken writes unconditionally, and nothing claims                   |
| 🟠  | #829  | BUG-COMMERCE-03 — two concurrent redemptions of a single-use coupon both succeed                                                         |
| 🟠  | #863  | A repeated checkout on the same cart creates a second order for the same one-of-one piece                                                |
| 🟠  | #884  | A concurrent payment callback drives one order to paid two or three times: settlePaymentTransaction's changed flag is a read-then-write  |
| 🟠  | #1029 | Two simultaneous decisions on one return item both succeed, and the change history then records two exclusive transitions out of PENDING |
| 🟡  | #842  | BUG-COMMERCE-06 — a lost race on campaigns and coupons answers 500 instead of 409 or 404                                                 |
| 🟡  | #892  | BUG-PAYMENTS-04 — Revoking a card twice calls the gateway twice, and a stolen card becomes a customer's choice                           |
| 🟡  | #1003 | Two simultaneous applies with one preview token both succeed — the nonce is spent after the apply, not claimed before it                 |
| 🟡  | #1019 | claimPaymentTransaction does not claim: check-then-act on status, so two concurrent receipts both report changed                         |
| ·   | #808  | Concurrent saves of one admin's dashboard layout collide and 500                                                                         |

### A — Identity · 22 issues

Auth, 2FA, sessions, account takeover, guest-order access.

|     | id    | title                                                                                                                                    |
| --- | ----- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| 🔴  | #862  | Any guest order can be paid, or have a forged receipt claimed against it, by anyone holding its id                                       |
| 🟠  | #834  | POST /auth/google bypasses an enrolled second factor                                                                                     |
| 🟠  | #835  | A deactivated or soft-deleted account is signed in by the one-time-code and Google paths                                                 |
| 🟠  | #841  | POST /auth/password raises a proof-of-work challenge the client cannot answer, so three wrong guesses disable the correct password       |
| 🟠  | #853  | Nothing asserts email_verified, and it is the only check between a Google token and an existing account                                  |
| 🟠  | #856  | A passkey-only account has no recovery path — losing the device locks it out permanently                                                 |
| 🟠  | #864  | Revoking a session does not end it — the revoked device keeps full access for 15 minutes and can revoke everyone else                    |
| 🟠  | #875  | The guest order lookup authenticates on an email plus a consecutive order number, so the pair carries no entropy                         |
| 🟡  | #838  | A 2FA challenge token is reusable — one login attempt can mint several sessions                                                          |
| 🟡  | #857  | GET /me/security/2fa reports enabled:false for an account protected by a passkey                                                         |
| 🟡  | #870  | PATCH /me/profile says whether a phone number is already registered, one endpoint away from a flow that deliberately does not            |
| 🟡  | #908  | Newsletter subscribe answers 'subscribed' for a registered address and 'pending' for an unknown one — account enumeration                |
| 🟡  | #946  | The case id in /admin/cases/{id}/documents/{docId}/* is never checked — a document is reviewed and downloaded through any case's URL     |
| ⚪  | #836  | POST /auth/otp/verify distinguishes 'no code requested' from 'wrong code' in the response body                                           |
| ⚪  | #998  | POST /admin/report-schedules/ tells a real report key from an unknown one (403 vs 404) while every read on the surface hides it          |
| ⚪  | #1004 | The import upload answers 403 for a withheld importer while the template answers 404 — the oracle the template's own comment warns about |
| ⚪  | #1050 | Timeline confirm reveals whether a node id exists before checking the caller's rights, while the read endpoint gates first               |
| ·   | #803  | An admin who forgets their password has no way back in                                                                                   |
| ·   | #804  | An admin's login email can be changed with a session cookie and no password                                                              |
| ·   | #805  | A password change leaves the account's other sessions alive                                                                              |
| ·   | #816  | An admin can take over a customer account by moving its email: no notice to the owner, no destination in the log                         |
| ·   | #817  | Demotion revokes the password and keeps the role grants, so re-promotion silently restores every capability                              |

### M — Money · 18 issues

Settlement, refunds, wallet, tax, mandates, price bounds.

|     | id    | title                                                                                                                                        |
| --- | ----- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| 🔴  | #889  | BUG-PAYMENTS-01 — Two membership endpoints answer 500 on every success, and the write commits anyway                                         |
| 🟠  | #890  | BUG-PAYMENTS-02 — A revoked card stays attached, and auto-renewal can be turned back on against it                                           |
| 🟠  | #891  | BUG-PAYMENTS-03 — Nothing ever authorises a mandate, so the stored-card surface is unreachable and no membership can renew                   |
| 🟠  | #904  | BUG-SHIPPING-03 — an unknown taxClassKey on a shipping method is accepted, then silently taxed under another class                           |
| 🟠  | #963  | Money refunded through a claim is invisible in the tax and sales reports                                                                     |
| 🟠  | #987  | Confirming an offline payment settles money as the SYSTEM, with no audit naming the operator                                                 |
| 🟠  | #1059 | Seven commerce bounds cannot be changed: their keys are registered on no sale panel, so the resolver never carries them                      |
| 🟡  | #854  | A per-type reservation rule never reaches the cart, so a sale-rules toggle may be silently inert                                             |
| 🟡  | #855  | Wallet history: total ignores the date filter the rows are narrowed by                                                                       |
| 🟡  | #883  | The Stripe webhook answers a missing secret and a forged signature identically, so an unarmed deployment is indistinguishable from an attack |
| 🟡  | #943  | BUG-WALLET-02 — admin wallet reads display the materialised counter, so a drifted balance is shown rather than surfaced                      |
| 🟡  | #953  | BUG-TAX-01 — GET /admin/tax/resolve reports a rate the engine will not charge, because it cannot express or return the treatment             |
| 🟡  | #1020 | A free line with no quantity is a 500, and the same missing default sits in the spend bound                                                  |
| 🟡  | #1043 | Nothing serves the public membership-plan list: listPublicPlans has no caller in src/, so AC6's invite-only filtering runs only in tests     |
| ⚪  | #896  | The card delete validates a mandate id with the subscription id schema — correct only by coincidence                                         |
| ⚪  | #967  | Bulk translation: the quoted price is not carried into the spend, so a confirm step cannot fail                                              |
| ⚪  | #980  | Two currency-conversion contracts, and the one documenting stale-rate behaviour has no caller                                                |
| ·   | #736  | The payment port needs supportsRefund — and the order desk is the caller that makes it real                                                  |

### V — Write-path validation · 29 issues

The system accepts what it cannot honour: impossible ranges, unknown ids, partial reorders.

|     | id    | title                                                                                                                                                            |
| --- | ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 🔴  | #830  | BUG-COMMERCE-04 — PATCH /admin/coupons/{id} silently ignores rules once the rulebook is published                                                                |
| 🟠  | #819  | BUG — PATCH /admin/form-fields/{id} with config:null does not clear the config, and a FILE field with a policy cannot change type                                |
| 🟠  | #821  | BUG — a form FILE field's upload policy is not enforced on the public upload route                                                                               |
| 🟠  | #825  | PATCH /admin/content-fields/{id} applies a key or type change over stored entry data, and the next entry save destroys the value                                 |
| 🟠  | #827  | A rename in the same PATCH bypasses the item-field destructive guard and its audit entry                                                                         |
| 🟠  | #828  | BUG-COMMERCE-02 — coupon rule configs are not validated at write time, so a mistyped gate becomes a no-op                                                        |
| 🟠  | #843  | Field reorder accepts a subset, an unknown id, duplicates and another type's field — leaving duplicate or non-contiguous positions                               |
| 🟠  | #851  | BUG-SHIPPING-01 — a shipping rate in an unknown or unconvertible currency is accepted, then quoted as the order currency                                         |
| 🟠  | #902  | A SELECT key's option set can be shrunk under stored values — the sheet renders a retired option and the entry can no longer be saved                            |
| 🟠  | #1022 | A return reason that requires evidence counts the asset ids and then discards them — nothing is stored, resolved or owner-checked                                |
| 🟡  | #832  | A content field accepts an impossible range (min above max, minLength above maxLength) and can then never hold a value                                           |
| 🟡  | #844  | Detaching a field leaves its entry values orphaned, and detaching one that is not attached returns 200                                                           |
| 🟡  | #860  | POST /admin/entries silently ignores isTemplate — the create omits the column the update writes                                                                  |
| 🟡  | #868  | PUT /admin/entries/{id}/prices does not validate priceListId — an unknown id is a 500 and a foreign-currency list is accepted                                    |
| 🟡  | #869  | Per-entry spec disable lists are stored but never consulted on write — a disabled required key makes the entry unsavable                                         |
| 🟡  | #871  | PUT /admin/entries/{id}/terms does not bust the taxonomy cache for a REMOVED term — the public term page keeps listing the entry                                 |
| 🟡  | #879  | A postcode is never validated against its country, and the shipping zone matcher matches postcodes across countries — while the tax resolver explicitly does not |
| 🟡  | #881  | Term sortOrder is never a permutation of a parent's children — reorder accepts a subset and a duplicate, create and reparent never assign one                    |
| 🟡  | #885  | Deleting a spec form leaves stale ids in EntrySpec's disable lists — the entry spec read then returns a payload its own write refuses                            |
| 🟡  | #903  | Spec group and key ordering: create uses count() so it collides after a delete, and both reorders accept a subset and a duplicate                                |
| 🟡  | #905  | BUG-SHIPPING-04 — a carrier credential field can never be removed once written                                                                                   |
| 🟡  | #910  | A form submission may reference any asset in the instance — existence is checked, ownership is not                                                               |
| 🟡  | #911  | BUG-SHIPPING-06 — a shipping method whose form is deleted silently stops asking its required checkout questions                                                  |
| 🟡  | #936  | Menu items are all created at sortOrder 0, and the reorder accepts a subset and a duplicate — the fourth surface with this shape                                 |
| 🟡  | #938  | GET /menus?slugs= has no cap and issues one lookup per slug                                                                                                      |
| 🟡  | #975  | Four reorder endpoints accept a request that is not a permutation — the correct check already exists, eleven lines, shared by two endpoints                      |
| 🟡  | #1030 | An operator cannot withdraw a return: the cancel guard demands a confirm field the admin route's body schema forbids                                             |
| ⚪  | #852  | BUG-SHIPPING-02 — a shipping zone with no match dimensions is accepted and can never match anything                                                              |
| ⚪  | #1039 | A signed-in customer joining a waitlist or registering a warranty is recorded as anonymous                                                                       |

### C — API contract · 44 issues

What an endpoint declares versus what it answers.

|     | id    | title                                                                                                                                                                        |
| --- | ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 🔴  | #1042 | Four of the nine membership-plan endpoints answer 500 on success, two of them after writing: the response schemas describe the entity where the controllers send an envelope |
| 🟠  | #939  | A menu item's href accepts javascript: and data: URLs and serves them on the public menu — the one authored URL on this surface with no scheme check                         |
| 🟠  | #949  | Three endpoints empty a declared JSON field on the wire — a union type array serialises to {}                                                                                |
| 🟡  | #822  | BUG — a form field accepts minLength greater than maxLength, making a required field unsatisfiable on the public form                                                        |
| 🟡  | #823  | BUG — GET /admin/form-fields/ is an unbounded list, and its pagination exemption states a reason belonging to a different schema                                             |
| 🟡  | #833  | Per-type config rejections return BAD_REQUEST with no details.fields, so the panel cannot attach the error to a field                                                        |
| 🟡  | #876  | 425 endpoints can answer 400 and do not document it, and the guard layer's 422 is undocumented everywhere                                                                    |
| 🟡  | #887  | The public case tracker's timeline has no serialisation net, and a CaseEvent carries an officer's free-text note                                                             |
| 🟡  | #894  | A case-document download token is bound to the address, not the caller — another signed-in user on the same network can redeem it                                            |
| 🟡  | #922  | Forty-three endpoints return their whole response unfiltered, and the serialiser is what protects the rest                                                                   |
| 🟡  | #932  | One question, four answers: what a write does when it names something the system does not know                                                                               |
| 🟡  | #947  | A bulk action records counts and no ids, and the comment justifying that claims a per-record audit that does not exist                                                       |
| 🟡  | #951  | Sorting support visits by volume ignores every filter and miscounts the total                                                                                                |
| 🟡  | #1009 | PATCH on a short link answers 200 and discards the new target when targetType is omitted                                                                                     |
| 🟡  | #1026 | upload.too_large reports a rounded megabyte figure: 0 MB for any sub-512KB policy, and a limit LARGER than the real one whenever it rounds up                                |
| 🟡  | #1049 | A system-written timeline node is served as a deleted human account: actorKind never reaches the client                                                                      |
| ⚪  | #824  | BUG — /admin/form-fields returns 422 for an unknown upload policy key but declares only 400/401/403/404/409                                                                  |
| ⚪  | #831  | BUG-COMMERCE-05 — PATCH /admin/campaigns/{id} treats an explicit null startsAt as absent when validating                                                                     |
| ⚪  | #840  | Cart requiresShipping is computed, tested below the HTTP layer, and stripped before any client sees it                                                                       |
| ⚪  | #859  | BUG-COMMERCE-07 — an unknown campaign currency is refused as a 404, so the form has no field to mark                                                                         |
| ⚪  | #866  | Two entry sub-resource reads answer 200 with an empty payload for an entry that does not exist, where seven others 404                                                       |
| ⚪  | #877  | config.shared and config.unique cannot be set through the admin field API — accepted, 201, silently dropped                                                                  |
| ⚪  | #895  | Three DELETE routes declare an empty object schema and answer {}, discarding what the service returns                                                                        |
| ⚪  | #912  | PATCH a spec group always answers keys: [] — the response asserts the group is empty whatever it holds                                                                       |
| ⚪  | #913  | One spec form can hold two keys with the same machine key — the flat field-metadata surface then emits two fields with one key                                               |
| ⚪  | #914  | BUG-SHIPPING-07 — the shipping method write endpoints return 409 and 422 but declare neither in the OpenAPI spec                                                             |
| ⚪  | #921  | A route comment documents 422 for a parity failure the code answers 400 for                                                                                                  |
| ⚪  | #924  | An upload above the outer ceiling answers 413 with a 400's error code and an untranslated parser string, undeclared on the route                                             |
| ⚪  | #928  | A personalised public content response is not varied by the credential that personalises it                                                                                  |
| ⚪  | #929  | The spec-compare route validates locale differently from its six sibling endpoints                                                                                           |
| ⚪  | #941  | The saved-view query cap is named in bytes and enforced in UTF-16 code units                                                                                                 |
| ⚪  | #954  | Renaming a field set onto an existing key answers 500 instead of the 409 the route declares                                                                                  |
| ⚪  | #959  | A published entry slugged `filters` is unreachable at its canonical address                                                                                                  |
| ⚪  | #961  | The filter-discovery route declares a 404 it cannot emit, and echoes an unchecked type key                                                                                   |
| ⚪  | #968  | A rearrangement's catch-all rewrites the specific refusal above it — layout.version_invalid is unreachable from every route, and a server fault reads as a client error      |
| ⚪  | #973  | GET /admin/reports/{key} answers 400 for an undeclared filter, and does not declare 400                                                                                      |
| ⚪  | #977  | A duplicate layout-template key answers 400 where the sibling content-type create answers 409, and the route declares no 409 at all                                          |
| ⚪  | #992  | Adjacent routes disagree with themselves about 422 — translate can return one and does not declare it, duplicate declares one it cannot return                               |
| ⚪  | #994  | Ten of the order desk's routes can return 400 and none of them says so                                                                                                       |
| ⚪  | #999  | Report-schedule bodies publish "required … refused otherwise" for dayOfWeek/dayOfMonth, and the code defaults and nulls them                                                 |
| ⚪  | #1011 | The short-link click series has an inclusive 'to' and a lifetime 'total', so adjacent windows double-count and an empty window reports 15 clicks                             |
| ⚪  | #1031 | The return queue's route types name raisedAtFrom/raisedAtTo; the querystring accepts raisedFrom/raisedTo and refuses the declared pair                                       |
| ⚪  | #1035 | A path parameter over 100 characters escapes the error envelope, and three schemas declare 128                                                                               |
| ⚪  | #1038 | POST /media/uploads/local answers an undeclared 406 with code BAD_REQUEST and an untranslated message                                                                        |

### S — Content, i18n & SEO · 32 issues

Caches that outlive the change, slugs, locales, sitemaps, assist actions.

|     | id    | title                                                                                                                                                         |
| --- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 🟠  | #849  | BUG — the submissions export resolves columns from the form's CURRENT fields, so removing a field erases every historical answer from the file                |
| 🟠  | #933  | A saved search cannot hold a filter — every field predicate is refused at save and at run                                                                     |
| 🟠  | #996  | Duplicating an entry with children answers 500 whenever two copies want the same url key — and `count` above 1 with a subtree always does                     |
| 🟡  | #858  | A soft-deleted entry keeps its slug forever, is absent from every admin surface, and cannot be restored                                                       |
| 🟡  | #861  | Re-publishing a live entry moves its publishedAt to now, and the date is public                                                                               |
| 🟡  | #873  | A cancelled order is told it has already been dispatched: one refusal message for every reason a cancel is refused                                            |
| 🟡  | #888  | A case moved backwards to 'needs more information' stays uneditable, so the customer cannot answer                                                            |
| 🟡  | #898  | A guest can attach any private asset to a comment — the UGC ownership check skips both unowned sides                                                          |
| 🟡  | #901  | The spam mask is defeated by the edit refusal — a masked post says PENDING and 409s                                                                           |
| 🟡  | #923  | A truncated but genuine image is a 500, and leaves its original in storage with no asset row to find it by                                                    |
| 🟡  | #926  | A case type serves an unpublished form's fields, while /forms/{slug} refuses the same form                                                                    |
| 🟡  | #927  | A single-use download link is spent even when the file turns out to be unservable                                                                             |
| 🟡  | #935  | Deleting an asset leaves the public menu cache serving its URL for an hour — and the delete is not refused, though the orphan report counts the icon as a use |
| 🟡  | #948  | Two locale sisters sharing a slug: one is dropped from the sitemap, and both surfaces emit an hreflang pointing at itself                                     |
| 🟡  | #950  | robots and the sitemap index advertise the same documents at two different paths                                                                              |
| 🟡  | #958  | Hiding a review leaves its star average on the cached product page for an hour — the privacy toggle does not bust, the moderation decision does               |
| 🟡  | #985  | An empty PATCH to a glossary term advances the revision, discarding the tenant's whole translation memory                                                     |
| 🟡  | #993  | `staleOnly` cannot be used without `force`, and the refusal says every language already has a version                                                         |
| 🟡  | #1000 | Two of the six assist actions cannot be accepted — an SEO suggestion never reaches the seo column and a term suggestion never becomes a term                  |
| 🟡  | #1001 | The two media assist actions are unreachable by media operators — a blanket content.*.edit gate sits in front of the per-action check                         |
| 🟡  | #1012 | `GET /admin/entries/filters` always answers an empty list — no filter declares the `admin_entries` surface                                                    |
| 🟡  | #1041 | A collection accepts a soft-deleted user as a member, creating personal data about an erased account                                                          |
| ⚪  | #886  | A spec form's translated name and description are stored and rendered nowhere — the form-level translation endpoint has no reader                             |
| ⚪  | #899  | Reviews: display off withdraws the list and keeps publishing the star average — comments do the opposite                                                      |
| ⚪  | #900  | GET /me/ugc/ — the total ignores the date filter the items obey                                                                                               |
| ⚪  | #906  | BUG-SHIPPING-05 — carrier settings stores and returns plaintext beside a credentials field that does not                                                      |
| ⚪  | #916  | The first-run tour is silently truncated at twenty steps by a list helper's default                                                                           |
| ⚪  | #962  | A refused filter surface is reported with the wrong-filter message, naming the parameter as if it were a filter                                               |
| ⚪  | #969  | Bulk translation: the two POSTs answer an undeclared 422 for an unenabled target locale                                                                       |
| ⚪  | #974  | Bulk translation: the unconfigured-provider refusal shows "{purpose}" to the operator                                                                         |
| ⚪  | #1007 | The short-link entropy re-check misses the generated key, which is the case its own comment describes                                                         |
| ⚪  | #1008 | The short-link search is case-sensitive, so a code typed off a printed box in capitals finds nothing                                                          |

### N — Notifications · 9 issues

Channels, routes, templates, delivery reporting.

|     | id    | title                                                                                                                                             |
| --- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| 🟠  | #918  | A channel's masked credential can be pointed at an operator-chosen host and replayed there                                                        |
| 🟡  | #915  | BUG — a staff reply's emailedAt records the hand-off to the notifier, not the delivery, and notify cannot fail                                    |
| 🟡  | #917  | Notification channel verify/test echo the provider's raw error back to the caller                                                                 |
| 🟡  | #919  | The channel delete guard protects the default instead of the last reachable channel, and PATCH walks round it                                     |
| 🟡  | #931  | The event test-send fires through a disabled event or a disabled route and reports plain success                                                  |
| 🟡  | #934  | The template save endpoint accepts patternRef/patternArgs, discards them, and erases a stored pattern on every edit                               |
| 🟡  | #960  | An official reply past the configured thread depth is accepted, approved and never rendered — and the moderator is emailed about it               |
| ⚪  | #920  | The channel-list pagination exemption states a reason belonging to the provider registry nested inside it                                         |
| ⚪  | #1002 | Provider configuration validates every purpose against the translation registry, so a generation-only or vision-only adapter cannot be configured |

### O — Platform & ops · 33 issues

Retention, exports, audit trails, deployment, remarks, media storage.

|     | id    | title                                                                                                                                         |
| --- | ----- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| 🟠  | #839  | Disabling the coupons feature leaves every code still discounting the cart                                                                    |
| 🟠  | #893  | Deleting a case document leaves the file in storage — the row goes, the identity document does not                                            |
| 🟠  | #945  | A case document's download is attributable to nobody — the token is not bound to the admin who minted it, and the download audit has no actor |
| 🟠  | #955  | CSV formula injection: the newsletter and user exports use the unguarded CSV writer, reachable unauthenticated                                |
| 🟠  | #970  | Deleting an organisation cascades 35 tables including its audit log, with no guard, no count and no confirmation                              |
| 🟠  | #971  | An organisation's key is the address clients send and is freely re-assignable, so a released key silently redirects them into another tenant  |
| 🟠  | #1015 | Field metadata serves presentation from a definition's stored config (AC 2), and the guard that forbids it is vacuous                         |
| 🟠  | #1034 | POST /media/uploads/local buffers up to 200 MB before checking the signature                                                                  |
| 🟡  | #11   | Autocannon performance pass on commerce endpoints                                                                                             |
| 🟡  | #13   | SPIKE — Typed API client generator: orval vs kubb vs openapi-typescript + react-query                                                         |
| 🟡  | #407  | IDEA-43.10 — Per-report freshness display                                                                                                     |
| 🟡  | #535  | Stand up the Quarkino Core stage box, deployed by CI                                                                                          |
| 🟡  | #758  | Stock-movement exporter and importer, so cost can arrive by import                                                                            |
| 🟡  | #907  | BUG — the submission status audit records the destination but not the origin, so a re-open and a close are indistinguishable in the log       |
| 🟡  | #982  | Six error messages render a literal {placeholder} to the operator — and no test can see it                                                    |
| ⚪  | #406  | IDEA-43.9 — Report favourites and landing views                                                                                               |
| ⚪  | #701  | IDEA-60.1 — Video posters, and the media-binary decision that comes first                                                                     |
| ⚪  | #878  | The order ownership rule is inlined six times across four services, and the shared loader it argues for has two callers                       |
| ⚪  | #997  | `transfer.saved_view_not_yours` is thrown from nowhere, and the two comments that keep it alive are both wrong                                |
| ⚪  | #1023 | A dismissal made by fixing a broken link is audited as a redirect, so it is invisible to an auditor looking at not-found paths                |
| ⚪  | #1044 | The retention dry-run over-attributes rows to a cascading child job                                                                           |
| ⚪  | #1045 | The retention report does not say what it cannot see, while the dry-run beside it does                                                        |
| ⚪  | #1046 | The retention report reports an unknown last-run count as zero                                                                                |
| ⚪  | #1056 | The remark thread read answers with one remark when asked with a reply id                                                                     |
| ⚪  | #1057 | The remark edit comment argues for a manager override the code refuses                                                                        |
| ⚪  | #1058 | An empty PATCH on a remark is accepted and advances updatedAt                                                                                 |
| ·   | #708  | Wire dateCalendar across the remaining date-ranged list contracts                                                                             |
| ·   | #801  | IDEA-30.8 — `dummy` as a demo-data command for white-label instances                                                                          |
| ·   | #807  | A disabled feature's widget is hidden from the catalogue but still readable directly                                                          |
| ·   | #810  | Any settings:manage admin can publish a Setting row, including an instance secret, to anonymous callers                                       |
| ·   | #811  | Editing an auto-provisioned secret through the settings form leaves it undecryptable, with no path back                                       |
| ·   | #813  | The users CSV export does not neutralise formula-leading cells, and the guard has existed since M42                                           |
| ·   | #814  | Exporting every customer leaves no audit trace, while listing one person's sessions does                                                      |

### Q — Test & tooling quality · 22 issues

The guards, the gate, the inventory, the lane loop.

|     | id    | title                                                                                                                                                                |
| --- | ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 🟠  | #761  | The full gate has failed twice with tests that pass in isolation, and neither cause was found                                                                        |
| 🟠  | #880  | Seven M30 bundle issues carry fewer acceptance criteria than the milestone section they were generated from — 24 criteria lost                                       |
| 🟠  | #944  | Sixty endpoint test files claim no endpoints, so the inventory calls them untested and the write-rule never runs                                                     |
| 🟠  | #1005 | Guard: a _meta/ test that asserts every scenario document's front matter parses, reporting all offenders in one run                                                  |
| 🟠  | #1014 | asAdmin(app, [caps]) resolves UPWARD to a system role holding far more — 442 call sites, none exact, and it produces guards that are red for the wrong reason        |
| 🟠  | #1021 | Add lint and prettier --check to the lane fast check, scoped to the files a bundle touches — a branch green by its own tools keeps publishing a red main             |
| 🟡  | #748  | breaking-change is both an owner gate and a CI override, and the board cannot tell which                                                                             |
| 🟡  | #749  | The gate does not check dependency licences, and #711 was found by hand                                                                                              |
| 🟡  | #845  | The pagination sweep counts a nested array as a top-level one, which is what makes its exemption map unauditable                                                     |
| 🟡  | #897  | The conformance sweep cannot tell a documented response from one documented as nothing                                                                               |
| 🟡  | #995  | issue-status.mjs doing claims a CLOSED or already-reviewed issue, so a stale lane list can duplicate a finished bundle                                               |
| 🟡  | #1040 | The history-writes guard derives its corpus from a hand-written regex that names six of the eight tracked models, so ClaimItem and Subscription writes are unguarded |
| ⚪  | #128  | TypeScript 7 — blocked on typescript-eslint peer support                                                                                                             |
| ⚪  | #818  | remove.sh cannot clean up after a worktree whose directory is already gone                                                                                           |
| ⚪  | #820  | worktree new.sh: backtick in an unquoted heredoc prints 'connection_limit: command not found' on every provision                                                     |
| ⚪  | #837  | scripts/worktree/new.sh: backticks in a heredoc comment run as a command during provisioning                                                                         |
| ⚪  | #1013 | A pinned count stated in prose inside an exemption's reason: the assist catalogue is six, the exemption says five                                                    |
| ⚪  | #1037 | ROUND_TRIP_MARKERS cannot express a storage round-trip, and a comment satisfies it                                                                                   |
| ⚪  | #1067 | Two POST-as-query endpoints assert nothing about persistence                                                                                                         |
| ·   | #802  | Nothing checks the milestone documents against the issue tracker, in either direction                                                                                |
| ·   | #812  | The pinned overridable set reads one of two seed files, so the whole security group is unclassified                                                                  |
| ·   | #815  | Nothing checks response schemas for credential fields — the PII guarantee is 749 hand-written schemas                                                                |

### X — Epics & trackers · 2 issues

Not work items.

|     | id   | title                                                         |
| --- | ---- | ------------------------------------------------------------- |
| 🟠  | #120 | M30 Phases 1–3 — generate and execute the 57 endpoint bundles |
| ·   | #29  | M30 — Endpoint QA & Performance                               |
