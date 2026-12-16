# Wave 9 — the close-out (task breakdown)

**Every open issue in the tracker, read one at a time and checked against the code.** 68 issues on
2026-09-20, after wave 8 merged as `5574e759`. This is not a triage: each entry below was opened,
its premise was verified against the current tree, its acceptance criteria were completed where the
issue had none, and it was sized.

> **Read this first.** Verifying the premises changed the shape of the work materially. **Five
> issues are already fixed** and need closing rather than doing, **three pairs are duplicates**, and
> two of the highest-priority issues are four-fifths done with only a product decision left. The
> tracker's own numbers — "1 critical, 11 high" — do not survive contact with the code.

## Method

- Every description pulled live from project 689, not from a mirror.
- For each, the file and function it names was opened and compared with what it claims. A verdict of
  **✅ verified** means the defect is still present as described; **🟢 already fixed** means it is
  not; **🟡 partly** means the issue names several sites and only some survive.
- Populations stated in an issue were **re-measured**, not believed. Three had moved by more than a
  factor of three.
- Sizes are `S` (one file or one guard, half a day), `M` (several surfaces or a registry, half to
  two days), `L` (a migration, a product decision, or a sweep over a large population).

## What the verification changed

| finding                                          | issues                                                                                                     |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------- |
| 🟢 **already fixed — close, do not schedule**    | #808, #982, and the post half of #957, the entry half of #1006, most of #944                               |
| 🔁 **duplicates — one fix, two issues**          | #955 ⊃ #813 · #820 ≡ #837                                                                                  |
| 🛑 **blocked on an OWNER DECISION, not on code** | #957 (profiles), #1006 (URL-target links), #1076 (via host→organisation)                                   |
| 📉 **population much smaller than filed**        | #944 (61 of 94 → **20 of 241**)                                                                            |
| 📈 **population much larger than filed**         | #1094 (one file → **50 of 71 `_meta` files**)                                                              |
| 🗂 **bookkeeping, not work**                      | #29, #120 — M30 epics whose text says "not started" while 755 of 755 endpoints carry a scenario and a test |

## Exit criteria (the wave DoD)

- [ ] Every issue below is closed, or carries a written reason it is not.
- [ ] The five already-fixed issues are closed with the commit that fixed them named.
- [ ] The three duplicate pairs are merged into one issue each.
- [ ] Gate green, `spec:diff` failures documented in `docs/api-versioning.md` with a row each.
- [ ] Every behaviour change has a scenario that fails without it.

---

# A. Already fixed — close, do not schedule

### A1 — #808 · concurrent dashboard-layout saves collide and 500 🟢

**Verified against:** `src/repositories/dashboard/dashboard-widget.repository.ts:63`.
`replaceLayoutForAdmin` now opens with
`SELECT pg_advisory_xact_lock(hashtext('dashboard:' || adminId))` before the delete-then-insert, so
the two transactions serialise instead of racing. The issue's `status::blocked` is stale too.
**Action:** close, naming the lock. **Effort:** — .

### A2 — #982 · six error messages render a literal `{placeholder}` 🟢

**Verified by running the guard**, not by reading: `test/endpoint/_meta/message-params-bound.test.ts`
passes, and its claim is _every_ throw of a placeholder message binds _every_ placeholder. All six
sites the issue tabulates are bound. Wave 8's W8.5 built the rule and fixed what it found; W8.32
extended it to `details.fields` values and to keyed helpers.
**Action:** close, naming the rule. **Effort:** — .

### A3 — #957's post half 🟢 (the profile half survives — see B1)

`getUgcForAdmin`, `moderateUgc`, `replyToUgc` and `setUgcPrivate` all resolve through
`findUgcPostInOrganization(id, reach)` (wave 1, #1062). The cross-tenant takedown, the PII read and
the staff-badge injection are all closed.

### A4 — #1006's entry half 🟢 (the URL-target half survives — see B2)

`getShortLink(id, reach)` and `listShortLinks(query, reach)` narrow through `reachableTarget`, which
admits a link with `targetEntryId: null` and otherwise requires the target entry to be in reach.

### A5 — #944 · endpoint files claiming no endpoints 📉

**Re-measured with the registry's own regex:** 241 endpoint test files, **20** claiming zero
endpoints — not 61 of 94. The defect is real and an order of magnitude smaller. Keep the issue,
re-price it to `S`, and state the number in it so the next reader does not re-measure.

---

# B. Blocked on an owner decision, not on code

These three cannot be scoped until the decision is made. Each states the options and my
recommendation; **nothing in this group proceeds past an open decision.**

### B1 — #957 · which tenant may moderate a public profile `effort:M` (after the decision)

**Current state:** `listProfilesForAdmin` and `moderateProfile` in
`src/services/ugc/ugc-admin.service.ts` take no organisation; `listProfilesForModeration` has no
organisation predicate. Any `ugc:manage` holder in any tenant can approve or reject any handle.
**Why it is a decision:** `PublicProfile` hangs off a **user**, not an organisation. A user may be a
member of two tenants. "Which tenant may moderate this handle" has no answer in the schema.

| option                                                                              | cost                                                                                      |
| ----------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| **A. the profile is instance-wide and only a platform-level grant may moderate it** | smallest; needs the `:all_orgs` shape that #989 says nobody can hold, so it depends on B3 |
| B. a profile is moderated by any tenant the user is a member of                     | no migration; one tenant's decision hides the handle on another's storefront              |
| C. per-tenant profile state (`PublicProfileOrganization`)                           | correct and the largest: a migration, a new model, and every read re-pointed              |

**Recommendation: A**, sequenced after #989 — the two are one piece of work, and A without #989 is a
gate nobody can pass.

### B2 — #1006 · does a URL-target short link have an owner `effort:M` (after the decision)

**Current state:** `reachableTarget` admits `targetEntryId: null` to every tenant by construction,
and says so in its own comment. `ShortLink` is instance-wide by declaration.

| option                                                                                            | cost                                                                                                             |
| ------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| **A. `ShortLink.organizationId`, nullable, set at mint; the key namespace stays instance-unique** | a migration and a backfill; reads narrow like `Entry`; answers "who may mint in the shared namespace" explicitly |
| B. URL-target links stay shared and `PATCH`/`DELETE` require `:all_orgs`                          | no migration; again depends on #989, and `actor`/`note` still disclose one tenant's staff to another             |

**Recommendation: A.** The declaration's stated reason — "two tenants cannot each decide where
`/s/spring` goes" — is about the KEY, and A keeps the key unique while giving the row an owner.

### B3 — #1076 · which organisation is a public visitor shopping in `effort:L` · blocked

**Verified:** `src/repositories/cart/cart.repository.ts` still writes `ROOT_ORGANIZATION_ID` in
three places (lines 65, 72, 177), and there is no host→organisation resolver in the tree. #712 is
**closed** and did not deliver one — it was about `PUBLIC_WEB_URL` being an env var, and
`PUBLIC_WEB_URL` is still an env var (`src/config/env.schema.ts:83`).
**So #1076 is still genuinely blocked**, and the thing it is blocked on is not filed anywhere as
open work. **This is the finding.** Either a new issue is filed for host→organisation resolution
(an `L` of its own), or #1076 stays open with that stated on it.

---

# C. The boundary — tenancy, authorisation, secrets and exports

### C1 — #1097 · five routes take their organisation reach from the wrong permission `effort:S`

**Verified 2026-09-20:** `src/controllers/content/…block…` calls `adminAccess(admin, "content.*.edit")`
while the route gates on `content_types.create` / `content_types.edit` / `content_types.destroy`;
`postRollbackEntry` gates on `content.*.create` and asks about `content.*.edit`.
`grantCovers("content_types.edit", "content.*.edit")` is false, so the two families do not cover one
another — it widens in one direction and narrows in the other.
**AC:**

1. Each of the five handlers passes the permission its own route gates on.
2. An operator holding `content.*.edit:all_orgs` and not `content_types.edit:all_orgs` gets
   `own_org` reach on the four block routes.
3. A `_meta` rule derives, for every admin route, the `onRequest` permission and the `adminAccess`
   argument, and fails when they differ — **this is the deliverable**, not the five edits.
   **DoD:** the rule reddens under a sabotage that changes one argument back.
   **Risk:** the rule must read the route file and the controller together; a handler registered
   indirectly is the case that will hide.

### C2 — #971 · an organisation key is an address and is re-assignable `effort:M`

**Verified:** `updateOrganization` refuses a re-key only for the root organisation
(`organization.root_cannot_be_rekeyed`).
**The precedent is in the repo and points the other way:** `assertNotSystemRole(isSystem, "rekey")`
— _"a key is an address, not a label"_.
**AC:**

1. `PATCH /admin/organizations/{id}` refuses a `key` change with `409`, for every organisation.
2. The refusal names the alternative (create-and-migrate) rather than only refusing.
3. An organisation that has never been addressed — zero memberships and zero audit rows — MAY be
   re-keyed; that is the one case with no client to break. _(Owner decision: include or not.)_
4. A `_meta` rule asserts no service writes `Organization.key` outside the create path.
   **DoD:** the two-step takeover in the issue's table is asserted as impossible end to end.

### C3 — #970 · deleting an organisation cascades 35 tables including its audit log `effort:M`

**Verified:** `deleteOrganization` refuses only `isRoot`, then `prisma.organization.delete`.
**The sibling refuses the same shape:** `deleteRoleForAdmin` 409s while anyone holds the role and
names the count.
**AC:**

1. `DELETE` with any membership, order, entry or audit row answers **409** naming each count.
2. A `?confirm=<key>` (or an explicit body) is required to proceed, so the destructive path is a
   sentence the caller wrote.
3. The audit log is **not** cascaded: `AuditLog.organizationId` becomes `SetNull`, or the rows are
   copied to a tombstone before the delete. Migration.
4. The deletion itself writes an audit row that survives it.
   **DoD:** a scenario deletes a populated organisation and reads the audit trail back afterwards.
   **Risk:** the migration is the real work; 35 relations means the cascade set must be enumerated in
   the test, not summarised.

### C4 — #989 · no capability can grant a scoped permission `effort:L`

**Verified:** `grep -c ':own\|:all_orgs' src/services/authz/legacy-aliases.ts` → **0**. `scopeFor`
returns `all` and `orgScopeFor` returns `own_org` for every HTTP caller, always.
**Why it is not cosmetic:** B1 and B2 both want `:all_orgs` as their answer, and nobody can hold it.
**AC:**

1. A capability may carry a scope suffix, stored somewhere a role write can set.
2. `permissionsForCapabilities` propagates it into `actor.grants`.
3. `scopeFor` / `orgScopeFor` return something other than the default for at least one seeded role,
   asserted end to end over HTTP — the witness the issue says does not exist.
4. The two stale comments in `test/integration/ownership-filter.test.ts` are rewritten (they point
   at #136, which is closed).
   **DoD:** an end-to-end scenario where two roles differing only in scope get different row sets.

### C5 — #1065 · an exemption naming an admin caller needs a structural predicate `effort:M`

**Verified:** the class #1063 left uncovered. Depends on C4 conceptually (both are about the scope
vocabulary) but is independently testable.
**AC:** a `DELIBERATELY_UNSCOPED` entry whose callers include an admin service fails unless a scoped
sibling exists and is named; the predicate is structural (the sibling's signature), not prose.

### C6 — #1086 · `PATCH /me/profile` claims a sign-in identifier unverified `effort:L`

**Verified:** `phoneVerifiedAt` is read by the privacy export, the admin mapper and
`test-send.service.ts`, and **written by nothing**.
**AC:**

1. `PATCH /me/profile` no longer writes `User.phone` directly.
2. A claim starts a verification: an OTP to the claimed number, and the column moves only on success.
3. `phoneVerifiedAt` is set by that flow and by no other.
4. An unverified claim cannot be used to sign in (`identifierWhere` requires `phoneVerifiedAt`).
5. Releasing a number clears both columns together.
   **DoD:** the squatting scenario in the issue is asserted as refused.
   **🔔 Notifications:** the OTP itself, and a notice to the ADDRESS BEING RELEASED when a number moves.

### C7 — #810 · any `settings:manage` admin can publish a Setting row `effort:M`

**Verified:** `isPublic` is an ordinary writable property (`settings.service.ts:271`).
**AC:** a key may become public only if it is on a declared allowlist; a secret key can never be;
`ensureDbSecret`-provisioned keys are refused by construction; a `_meta` rule pins the allowlist.

### C8 — #811 · editing an auto-provisioned secret leaves it undecryptable `effort:M`

**Verified:** `ensureDbSecret` reads the value as a secret-box envelope; the PATCH stores plaintext.
**AC:** a secret-typed setting is refused by the ordinary settings write, or is encrypted on the way
in; and there is a documented path back for an instance already in the broken state.

### C9 — #812 · the pinned overridable set reads one of two seed files `effort:S`

**Verified:** `test/unit/setting-overrides.test.ts:34` reads only `prisma/seed/settings.ts`;
`prisma/seed/security.ts` registers eight more, all `group: "security"`, none classified.
**AC:** the parser reads every file under `prisma/seed/` that registers a setting; the eight security
keys appear in the pinned diff and are classified; `security` is added to `INSTANCE_ONLY_GROUPS` or
each key is classified with a reason.

### C10 — #815 · nothing checks response schemas for credential fields `effort:M`

**Verified by its own method:** the guard is the response schema, and `expectNoPii` tests the
serializer.
**AC:** a rule walks all 755 response schemas and fails on a property whose NAME reads as credential
material (`passwordHash`, `secret`, `token`, `otp`, …), with an exemption list carrying a reason each.

### C11 — #955 (⊃ #813) · CSV formula injection in two exports `effort:S`

**Verified:** `src/services/user/admin-user.service.ts:19` and
`src/services/newsletter/newsletter-admin.service.ts:6` both import `toCsv` from `utils/csv.js`,
which does RFC-4180 quoting only. `src/lib/spreadsheet/formula-guard.ts` exists and is thorough.
**#813 is the users-export half of #955 — merge them.**
**AC:**

1. Both exports write through `lib/spreadsheet`'s guarded writer.
2. A cell beginning `=`, `+`, `-`, `@`, tab or CR is neutralised on the way out, reversibly.
3. A `_meta` rule fails on any new import of `utils/csv.ts` outside `lib/spreadsheet`.
   **DoD:** the rule reddens when the guarded writer is swapped back.

### C12 — #814 · exporting every customer leaves no audit trace `effort:S`

**Verified:** `getUsersExport` (`admin-user.controller.ts:66`) calls `exportUsersCsv` and sends; no
`auditUser` on that path, while `GET /admin/users/{id}/sessions` audits.
**AC:** the export writes an audit row carrying the row count and the filter; a `_meta` rule asserts
every export-shaped route audits.

### C13 — #1034 · 200 MB buffered before the signature is checked `effort:M`

**Verified:** `local-upload.controller.ts:36` `request.file()`, line 53 `body: await data.toBuffer()`.
**AC:**

1. The signature, expiry and conditions are checked **before** any part is read.
2. An anonymous caller with no valid signature cannot cause more than a small bounded read.
3. The stream is consumed once — the fix must not read the part twice.
   **DoD:** a scenario posts an oversized body with a bad signature and asserts the refusal arrives
   before the bytes are consumed.

### C14 — #893 · deleting a case document leaves the identity document in storage `effort:S`

**Verified:** `case-document.service.ts` calls `deleteAsset(doc.assetId)` — the row only.
**AC:** the object is removed from storage; a storage failure does not leave a row claiming the file
is gone; `S1b` in `test/endpoint/cases/case-documents.test.ts` asserts the store is empty.
**🔒** This is an identity document; the deletion is a privacy promise.

### C15 — #1091 · an offline-payment receipt may name any asset `effort:M`

**Verified:** `offline-payment.service.ts:192` checks existence only.
**AC:** the receipt must be an asset the caller uploaded (or one minted by a receipt-scoped upload
door); the refusal reports it as missing, not as forbidden.

### C16 — #1093 · an instance-wide shipping method may reference a scoped form `effort:S`

**Verified:** `shipping-admin.service.ts:243,282` use the unscoped `findFormById`.
**AC:** a cross-boundary reference is refused at write time with the form named; the existing rows
are surveyed before the guard lands.

### C17 — #839 · disabling the coupons feature leaves every code discounting `effort:S`

**Verified:** no feature gate anywhere on the cart coupon routes.
**AC:**

1. With `coupons` off, `POST /cart/coupon` answers the feature-off refusal and attaches nothing.
2. A cart that already carries a code stops discounting on read.
3. Checkout does not carry a discount through.
4. The existing scenario `🔴 S9` is inverted rather than deleted.

---

# D. Behaviour and platform

### D1 — #807 · a disabled feature's widget is readable directly `effort:S`

**Verified:** `resolveSingleWidget` checks existence and capability, never `def.feature`.
**AC:** the by-key read answers the same 404 the catalogue's omission implies; a `_meta` rule pairs
every feature-filtered list with its by-id sibling.

### D2 — #1104 · the own-posts list masks SPAM to PENDING regardless of mode `effort:S`

**Verified:** filed by W8.24. `toOwnDTO` calls `maskStatusForAuthor` without the config.
**AC:** the mask is computed from the type's configuration on every path; under `auto` a SPAM post
reports what a clean post would have been (`APPROVED`), not `PENDING`.

### D3 — #1105 · the assist discard route keeps a blanket gate `effort:S`

**Verified:** filed by W8.31. The repair shape is in the issue — the usage row knows its action.
**AC:** `discard` resolves the usage, reads its action, and checks that action's capability; a media
operator can discard `propose_alt_text` and cannot discard `draft_description`.

### D4 — #1102 · a short key reaches unpublished content through the unpublish door `effort:M`

**Verified:** filed by W8.12. The entropy rule is at the repoint door only.
**AC:** unpublishing an entry a short key points at either lengthens the key or disables the link;
the scheduled unpublish sweep does the same; both directions asserted.

### D5 — #1101 · seven translatable entity types nothing reads `effort:M`

**Verified:** filed by W8.7, declared in the new reader rule with a reason each.
**AC:** each of the seven either gains a read path or leaves `TRANSLATABLE`; the rule that found
them fails if an eighth is added without one.

### D6 — #1103 · a soft-deleted entry cannot be restored `effort:L` · `type::feature`

**Verified:** no restore route exists.
**AC:** a list of deleted entries, a restore that refuses when the name has been taken since, and a
purge. **This is a feature, not a defect** — owner decision on whether it belongs in this wave.

### D7 — #1098 · the third side of the unknown-reference rule `effort:S`

**Verified:** `docs/api-contract-standards.md` §1 names `stored` and nothing enforces it. Three
sites answer 404 for something the caller never supplied.
**AC:** the three sites answer the agreed status for `stored`; `named-reference-answers.test.ts`
gains the third side.

### D8 — #1087 · a converted shipping quote drops its rate observation `effort:S`

**Verified:** `shipping.service.ts:112` keeps `row.rate` and discards `effectiveAt`.
**AC:** the quote publishes the observation date beside `approximate`, matching what #980 did for a
catalogue price.

### D9 — #878 · the order ownership rule is inlined six times `effort:M`

**Verified:** `loadMyOrder` has four references in the tree.
**AC:** every customer-facing order read goes through the shared loader; a `_meta` rule fails on a
second definition of the rule.

### D10 — #907 · the submission status audit records the destination only `effort:S`

**Verified:** `form-submission.controller.ts:117` — `metadata: { status }`.
**AC:** the audit carries `from` and `to`; a re-open and a close are distinguishable; a `_meta` rule
asserts every status-change audit carries both.

### D11 — #1023 · a dismissal by redirect is audited as a redirect `effort:S`

**Verified:** `redirect.service.ts:446` — the local `audit` helper hard-codes the target type.
**AC:** the `NotFoundDismiss` row carries the not-found target type; the auditor's query by
not-found path finds it.

### D12 — #1044 · the retention dry-run over-attributes cascading rows `effort:M`

**Verified:** `PURGE_JOBS` registers `notification_deliveries` ahead of `notification_attempts`.
**AC:** the dry-run predicts what the sweep will actually delete for cascading children; the four
notification tables are asserted with one overdue parent and children under it.

### D13 — #1045 · the retention report does not say what it cannot see `effort:S`

**Verified:** the gap statement exists on the dry-run (`registry.ts:518`) and not on the report.
**AC:** `GET /admin/retention/` carries the same gap list.

### D14 — #1046 · an unknown last-run count is reported as zero `effort:S`

**Verified:** `registry.ts:664` — `deleted: metadata?.deleted ?? 0`.
**AC:** the schema admits "unknown"; a run with no count reads as unknown, not as zero.

### D15 — #1056 · the remark thread read answers with one remark for a reply id `effort:S`

**Verified:** `remark.service.ts:294`.
**AC:** the id is normalised to the thread root first; asking with any member's id returns the whole
thread.

### D16 — #1057 · the remark edit comment argues for an override the code refuses `effort:S`

**Verified:** `remark.service.ts:247,277`.
**AC:** either the manager override is implemented or the comment is corrected — **decide, do not
leave the two disagreeing.** Recommendation: implement it; the comment's argument is right and a
note nobody can correct after its author leaves is the failure it names.

### D17 — #1058 · an empty PATCH on a remark advances `updatedAt` `effort:S`

**Verified:** `remark.schemas.ts` has no `minProperties`.
**AC:** `minProperties: 1`; a `_meta` rule asserts every PATCH body schema declares it.

---

# E. Test and tooling quality

### E1 — #1094 · guard registries assert inside their loops `effort:L` 📈

**Re-measured:** **50 of the 71 `_meta` files** have an `expect` inside a `for` body — the issue
names one. This is the single largest item in the wave by file count.
**AC:** every registry collects and asserts once, printing every offender; verified by breaking two
pins in one edit and seeing one failure name both; a rule fails on a new `expect` inside a loop.

### E2 — #1095 · no guard for a status a route declares and cannot answer `effort:L`

The inverse of W7.6. The issue records why W7.8 declined it; the bar is stated there.
**AC:** as the issue's own "what an attempt would have to clear".

### E3 — #1096 · 305 response properties unfiltered one level down `effort:L`

The remainder of #922, re-measured after W7.10. Large but mechanical; 150 of the 305 are the same
ten decisions, so the first pass is ten decisions and a sweep.

### E4 — #1040 · the history-writes corpus names six of eight tracked models `effort:M`

**AC:** the corpus is derived from the schema, not from a regex; `ClaimItem` and `Subscription`
writes are covered; the rule reddens when a write to either is added without capture.

### E5 — #944 · endpoint files claiming no endpoints `effort:S` 📉

**Re-priced from the re-measurement: 20 of 241, not 61 of 94.**
**AC:** every endpoint test file claims at least one endpoint, or is declared cross-cutting with a
reason; the inventory stops calling them untested.

### E6 — #880 · seven M30 bundle issues lost 24 acceptance criteria `effort:M`

`scripts/gitlab/ac-drift.mjs` exists. **Re-measure before scoping** — the number may have moved.
**AC:** the drift is zero, and `ac-drift` runs in the gate so it stays zero.

### E7 — #802 · nothing checks the milestone documents against the tracker `effort:M`

**AC:** a check in both directions: every bundle has an issue, every issue names a bundle.

### E8 — #749 · the gate does not check dependency licences `effort:M`

**Verified:** no licence step in `scripts/gate/definition.ts`.
**AC:** a gate step fails on a non-permissive licence in `dependencies`; the allowlist is explicit;
the existing one-package guard is subsumed rather than duplicated.

### E9 — #748 · `breaking-change` is both an owner gate and a CI override `effort:S`

**AC:** two labels, one per meaning; `spec:diff`'s message names the CI one; the board can tell them
apart.

### E10 — #995 · `issue-status.mjs doing` claims a closed issue `effort:S`

**AC:** `doing` refuses a closed or `status::in-review` issue and says which; `--force` exists for
the deliberate case.

### E11 — #1013 · a pinned count stated in prose inside an exemption `effort:S`

**Verified:** `list-pagination-contract.test.ts:432` still says "a vocabulary of five"; there are six.
**AC:** the count is derived from `src/services/assist/actions.ts`, not written in prose.

### E12 — #1037 · `ROUND_TRIP_MARKERS` cannot express a storage round-trip `effort:M`

**AC:** a storage assertion counts as a round-trip; a comment containing the word does not.

### E13 — #1067 · two POST-as-query endpoints assert nothing about persistence `effort:S`

**AC:** both assert they write nothing, as their nine siblings do.

### E14 — #818 · `remove.sh` cannot clean up a worktree whose directory is gone `effort:S`

**Verified:** line 43 refuses exactly that state.
**AC:** the script cleans databases and the Redis container when the directory is already absent.

### E15 — #820 ≡ #837 · backticks in an unquoted heredoc in `new.sh` `effort:S` 🔁

**Two issues, one defect** — same file, same line, same message. Merge them.
**AC:** provisioning prints no `command not found`; the generated `.env` comment keeps every word;
`bash -n` and a real provision both clean.

---

# F. Not defect work — decide, do not schedule blindly

### F1 — #29 and #120 · the M30 epics `effort:S` (bookkeeping)

#29's body says **"Not started"** and **"PHASE 0 IS 6/7 DONE (2026-08-21)"**. #120 says the 57
bundles have "deliberately not happened yet". Today `docs/endpoints/INVENTORY.md` reports **755
endpoints, 755 with a scenario, 755 with a test**, and `gen:inventory:check` is in the gate.
**Action:** close both, or re-scope them to the one part that genuinely did not happen — the
performance pass, which is #11. Leaving them open makes the board lie about the biggest programme
in the repository.

### F2 — #11 · autocannon pass on commerce endpoints `effort:M`

The half of M30 that was never in a bundle (recorded in the M30 L5 lane outcome). 39 of 755
endpoints are benchmarked today.

### F3 — #128 · TypeScript 7 — · genuinely blocked

`typescript-eslint` declares `typescript: ">=4.8.4 <6.1.0"`. The issue records that
`npm run typecheck` is already clean on TS 7.0.2 across 900+ files. **Do not force it.** Leave open,
re-check when the peer range moves.

### F4 — #535 · the stage box `effort:M`

Decision recorded in `docs/milestones/stage-environment-decision.md`. Ops work, not a defect.

### F5 — #708 · wire `dateCalendar` across the remaining list contracts `effort:M`

### F6 — #758 · stock-movement exporter and importer `effort:L` · `type::task`

### F7 — #13 · SPIKE, typed API client generator `effort:M` · a spike, its output is a decision

### F8 — ideas, owner decision only: #406, #407, #701, #801 —

None is a defect. #701 carries `new-dependency` and a media-binary decision that comes first.

---

## Candidate ideas (pending owner approval — NOT in scope)

- **IDEA-9.1 — file host→organisation resolution as its own issue.** #1076 is blocked on work that
  exists nowhere as an open issue. Whatever is decided about the wave, this should be filed.
- **IDEA-9.2 — a `status::blocked` audit.** Three of the four blocked issues were blocked on a
  decision nobody was asked for; one (#808) was blocked on nothing and already fixed. A label that
  means "somebody must be asked something" needs the question written on it.
- **IDEA-9.3 — a staleness check on issue bodies.** Five issues in this pass were already fixed.
  Each named a file and a function; a periodic job could re-check those references and flag an
  issue whose quoted code no longer matches the tree.

## Risks and open questions

1. **Three decisions gate four issues** (B1, B2, B3, and C4 which B1 depends on). Nothing in group B
   starts until they are answered.
2. **E1 is bigger than it reads** — 50 files, and each needs its assertion re-shaped without
   changing what it asserts. It is the item most likely to eat a wave.
3. **C3's migration touches 35 relations.** The cascade set must be enumerated in a test, because a
   relation added later inherits the cascade silently.
4. **#880 and #944 need a re-measure before they are scoped**; both were filed against numbers that
   have moved.

---

# The table, by priority

**Priority here is mine, not the label's.** Eighteen open issues carry no `priority::` label at
all — including five of the security ones — and the 2026-09-14 triage already flagged that. The
label is shown nowhere below because it would mislead; where my priority differs from the label,
the issue's own verified evidence is the reason.

`S` ≈ half a day · `M` ≈ half to two days · `L` ≈ a migration, a product decision, or a sweep.

### P0 · 🔒 security and data exposure — fix first · 17 issues · S=7 M=8 L=2

| #         | issue                                                                                                                                         | size |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------- | :--: |
| **#955**  | CSV formula injection: the newsletter and user exports use the unguarded CSV writer, reachable unauthenticated                                | `S`  |
| **#893**  | Deleting a case document leaves the file in storage — the row goes, the identity document does not                                            | `S`  |
| **#1034** | POST /media/uploads/local buffers up to 200 MB before checking the signature                                                                  | `M`  |
| **#810**  | Any settings:manage admin can publish a Setting row, including an instance secret, to anonymous callers                                       | `M`  |
| **#811**  | Editing an auto-provisioned secret through the settings form leaves it undecryptable, with no path back                                       | `M`  |
| **#812**  | The pinned overridable set reads one of two seed files, so the whole security group is unclassified                                           | `S`  |
| **#814**  | Exporting every customer leaves no audit trace, while listing one person's sessions does                                                      | `S`  |
| **#815**  | Nothing checks response schemas for credential fields — the PII guarantee is 749 hand-written schemas                                         | `M`  |
| **#1093** | An instance-wide shipping method may reference an organisation-scoped form or asset                                                           | `S`  |
| **#1091** | BUG — an offline payment receipt may name any asset in the instance, and has no upload door of its own                                        | `M`  |
| **#839**  | Disabling the coupons feature leaves every code still discounting the cart                                                                    | `S`  |
| **#1097** | A route gates on one permission and computes its organisation reach from another — five routes                                                | `S`  |
| **#971**  | An organisation's key is the address clients send and is freely re-assignable, so a released key silently redirects them into another tenant  | `M`  |
| **#970**  | Deleting an organisation cascades 35 tables including its audit log, with no guard, no count and no confirmation                              | `M`  |
| **#1086** | PATCH /me/profile claims a sign-in identifier without verifying it — User.phone is written unverified                                         | `L`  |
| **#989**  | No capability can grant a scoped permission, so every `:own` / `:all_orgs` reading in the authorization model is unreachable                  | `L`  |
| **#1065** | An exemption naming an admin caller should not be expressible without a scoped sibling — needs a structural predicate, not a prose classifier | `M`  |

### P0 · 🛑 blocked on an owner decision · 3 issues · S=0 M=2 L=1

| #         | issue                                                                                                 | size |
| --------- | ----------------------------------------------------------------------------------------------------- | :--: |
| **#957**  | SECURITY — one tenant's moderator can hide, reject and officially reply to another tenant's UGC by id | `M`  |
| **#1006** | An operator in one organisation can read, edit and DELETE another organisation's short links          | `M`  |
| **#1076** | A coupon minted by one organisation is redeemable on every other organisation's storefront            | `L`  |

### P1 · correctness and behaviour · 16 issues · S=12 M=4 L=0

| #         | issue                                                                                                                                   | size |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------- | :--: |
| **#807**  | A disabled feature's widget is hidden from the catalogue but still readable directly                                                    | `S`  |
| **#1104** | The own-posts list masks SPAM to PENDING regardless of moderation mode — under `auto` that is an announcement                           | `S`  |
| **#1105** | The assist discard route keeps a blanket content.*.edit gate a media operator cannot pass                                               | `S`  |
| **#1102** | A short key reaches unpublished content through the unpublish door, which the entropy rule does not watch                               | `M`  |
| **#1101** | Seven translatable entity types are stored and read by nothing — #886, seven more times                                                 | `M`  |
| **#1098** | The third side of the unknown-reference rule: what a write answers when the SERVER named the thing                                      | `S`  |
| **#907**  | BUG — the submission status audit records the destination but not the origin, so a re-open and a close are indistinguishable in the log | `S`  |
| **#1023** | A dismissal made by fixing a broken link is audited as a redirect, so it is invisible to an auditor looking at not-found paths          | `S`  |
| **#1087** | A shipping quote converted at a stored rate does not say which observation it used                                                      | `S`  |
| **#1044** | The retention dry-run over-attributes rows to a cascading child job                                                                     | `M`  |
| **#1045** | The retention report does not say what it cannot see, while the dry-run beside it does                                                  | `S`  |
| **#1046** | The retention report reports an unknown last-run count as zero                                                                          | `S`  |
| **#1056** | The remark thread read answers with one remark when asked with a reply id                                                               | `S`  |
| **#1057** | The remark edit comment argues for a manager override the code refuses                                                                  | `S`  |
| **#1058** | An empty PATCH on a remark is accepted and advances updatedAt                                                                           | `S`  |
| **#878**  | The order ownership rule is inlined six times across four services, and the shared loader it argues for has two callers                 | `M`  |

### P2 · guards, tests and tooling · 15 issues · S=7 M=5 L=3

| #         | issue                                                                                                                                                                | size |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :--: |
| **#1094** | Guard registries assert inside their loops, so one run reports one offender                                                                                          | `L`  |
| **#1040** | The history-writes guard derives its corpus from a hand-written regex that names six of the eight tracked models, so ClaimItem and Subscription writes are unguarded | `M`  |
| **#944**  | Sixty endpoint test files claim no endpoints, so the inventory calls them untested and the write-rule never runs                                                     | `S`  |
| **#1013** | A pinned count stated in prose inside an exemption's reason: the assist catalogue is six, the exemption says five                                                    | `S`  |
| **#1067** | Two POST-as-query endpoints assert nothing about persistence                                                                                                         | `S`  |
| **#1037** | ROUND_TRIP_MARKERS cannot express a storage round-trip, and a comment satisfies it                                                                                   | `M`  |
| **#995**  | issue-status.mjs doing claims a CLOSED or already-reviewed issue, so a stale lane list can duplicate a finished bundle                                               | `S`  |
| **#748**  | breaking-change is both an owner gate and a CI override, and the board cannot tell which                                                                             | `S`  |
| **#749**  | The gate does not check dependency licences, and #711 was found by hand                                                                                              | `M`  |
| **#802**  | Nothing checks the milestone documents against the issue tracker, in either direction                                                                                | `M`  |
| **#880**  | Seven M30 bundle issues carry fewer acceptance criteria than the milestone section they were generated from — 24 criteria lost                                       | `M`  |
| **#818**  | remove.sh cannot clean up after a worktree whose directory is already gone                                                                                           | `S`  |
| **#820**  | worktree new.sh: backtick in an unquoted heredoc prints 'connection_limit: command not found' on every provision                                                     | `S`  |
| **#1095** | No guard for a status a route declares and cannot answer — the inverse of W7.6 reach                                                                                 | `L`  |
| **#1096** | 305 response properties are still unfiltered one level down, and 150 of them are the same ten decisions                                                              | `L`  |

### P3 · not defect work — decide, do not schedule · 13 issues · S=2 M=4 L=2

| #         | issue                                                                                                           | size |
| --------- | --------------------------------------------------------------------------------------------------------------- | :--: |
| **#29**   | M30 — Endpoint QA & Performance                                                                                 | `S`  |
| **#120**  | M30 Phases 1–3 — generate and execute the 57 endpoint bundles                                                   | `S`  |
| **#11**   | Autocannon performance pass on commerce endpoints                                                               | `M`  |
| **#13**   | SPIKE — Typed API client generator: orval vs kubb vs openapi-typescript + react-query                           | `M`  |
| **#535**  | Stand up the Quarkino Core stage box, deployed by CI                                                            | `M`  |
| **#708**  | Wire dateCalendar across the remaining date-ranged list contracts                                               | `M`  |
| **#758**  | Stock-movement exporter and importer, so cost can arrive by import                                              | `L`  |
| **#1103** | A soft-deleted entry still cannot be restored — there is no restore surface and no way to list what was deleted | `L`  |
| **#128**  | TypeScript 7 — blocked on typescript-eslint peer support                                                        | `—`  |
| **#406**  | IDEA-43.9 — Report favourites and landing views                                                                 | `—`  |
| **#407**  | IDEA-43.10 — Per-report freshness display                                                                       | `—`  |
| **#701**  | IDEA-60.1 — Video posters, and the media-binary decision that comes first                                       | `—`  |
| **#801**  | IDEA-30.8 — `dummy` as a demo-data command for white-label instances                                            | `—`  |

### ✅ close now — verified already fixed / duplicate · 4 issues · S=0 M=0 L=0

| #        | issue                                                                                               | size |
| -------- | --------------------------------------------------------------------------------------------------- | :--: |
| **#808** | Concurrent saves of one admin's dashboard layout collide and 500                                    | `—`  |
| **#982** | Six error messages render a literal {placeholder} to the operator — and no test can see it          | `—`  |
| **#813** | The users CSV export does not neutralise formula-leading cells, and the guard has existed since M42 | `—`  |
| **#837** | scripts/worktree/new.sh: backticks in a heredoc comment run as a command during provisioning        | `—`  |

## Roll-up

|                                              |  count |
| -------------------------------------------- | -----: |
| open issues                                  | **68** |
| actionable (sized)                           | **59** |
| `S`                                          |     28 |
| `M`                                          |     23 |
| `L`                                          |      8 |
| close on sight (fixed or duplicate)          |      4 |
| owner decision before they can be scoped     |      3 |
| no size — ideas, a spike, an ecosystem block |      9 |
