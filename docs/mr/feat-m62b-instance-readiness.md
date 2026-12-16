# M62b — Instance Readiness

**Branch:** `feat/m62b-instance-readiness` · **Milestone:** M62b · **Breakdown:**
[`docs/milestones/M62b-instance-readiness.md`](../milestones/M62b-instance-readiness.md)

Five tasks that share nothing but the first day of a second customer: the per-organisation
settings overlay, a second real payment gateway, a first-run tour that is content, a buyer's own
download library, and a demo instance somebody can open.

Closes #674, #2, #8, #1, #28 — each on its own commit, because GitLab drops the tail of a long list
(#699).

## What this milestone is really about

**A seam that was declared and never crossed.** Three times, in three unrelated places, this
milestone found the same shape — a capability the code advertises, with nothing on the other side of
it:

1. **#674 itself.** `OrganizationSetting` existed, `isOverridable` existed, and **no reader
   consulted either**. Every operator-tunable value in the product was instance-wide, and the model
   that said otherwise had been there since M33. T62.1 moved twelve readers onto the resolver, and
   the guard that keeps them there reads the directory off the filesystem rather than a list.
2. **`supportsCurrency`, on the payment port.** Declared, documented, and called by nobody — so a
   provider could refuse a currency and the checkout would charge in it anyway. Found by a
   **sabotage that passed**: removing the checkout's guard left 24 tests green, because the only
   coverage was of the provider's own answer, one layer in from where it mattered.
3. **The album gate and the purchase grant.** A digital product's album is usually `members`-gated,
   and a buyer is usually not a member. **Two independent gates, each correct, whose conjunction
   refused a file somebody had paid for** — invisible until the milestone where both features meet.

The first was the milestone's own subject; the other two were found on the way. All three are the
same defect as #691: a declaration nobody is obliged to honour is not a contract, it is a comment
with a type signature.

## 🔴 What a reviewer should look at first

- **The redirect gateway is not yet usable end-to-end for a customer who abandons the bank page.**
  That is **#734, held for the next round by the owner** — not a gap this lane left. The disposition
  is on the issue: a cancelled attempt fails the ORDER through `failRelatedOrder` and
  `startPaymentForOrder` then refuses it, while the resume branch returns a client secret a redirect
  provider does not have. Both roads out are closed. Keeping the existing behaviour and pointing the
  test at the issue is endorsed on the issue as the right call: forking shared checkout money logic
  inside a milestone with no mandate for it would have been worse. The sentence worth carrying
  forward: **taking a payment is half a gateway — the other half is what happens when the customer
  does not finish.**
- **T62.4 AC 4 is unmet because the provider cannot satisfy it.** ZarinPal documents no refund API.
  The port's `refund` is mandatory, so the provider throws a classified `AppError`, which
  `refund-claim.ts` records as a `FAILED` attempt with its reason and releases the claim — rather
  than returning the `{kind:"none"}` success branch, which would write a row saying a customer was
  paid back when nothing was sent.
- **Three pinned counts changed**, one of which another lane also changes. They are listed under
  each task and summarised at the end.

---

## Status

| task  | issue | state |
| ----- | ----- | ----- |
| T62.1 | #674  | done  |
| T62.4 | #2    | done  |
| T62.7 | #8    | done  |
| T62.8 | #1    | done  |
| T62.6 | #28   | done  |

### The gate

`TEST_WORKERS=3 npm run gate`, unpiped, with nothing else running in the worktree —
**10 of 10 commands, every one `exit 0`**, `750` test files and `7636` tests passed.

`typecheck 0 · lint 0 · build 0 · format:check 0 · gen:inventory:check 0 · gen:bundles:check 0 ·
gen:collection:check 0 · gen:index:check 0 · spec:diff 0 · test 0`

`format:check` returning **0 with no output at all** is worth a word, because the familiar result
is one expected warning about `tools/project-mcp/knowledge/99-notes.md`. That file is simply clean
in this worktree, so the zero means what it says rather than meaning "the usual warning".

### The public surface this adds, in full

`spec:diff` against `c88f376b` reports **no breaking changes**. Everything it found is additive:

| change                                                          | kind                        |
| --------------------------------------------------------------- | --------------------------- |
| `/checkout/return/{providerKey}`                                | a new path                  |
| `/me/downloads`                                                 | a new path                  |
| `/me/downloads/{id}/link`                                       | a new path                  |
| `/me/onboarding`                                                | a new path                  |
| `/me/onboarding/complete`                                       | a new path                  |
| `POST /checkout/{orderId}/pay` — 200 also returns `redirectUrl` | a new **response property** |

The last row is the one to read rather than skim. A new path is obvious in a diff; a new property on
an existing response is the change a reviewer's eye slides over, and it is the category `spec:diff`
has misjudged before (#744). It is additive here, and the schema is where to check it: `required`
stays `["clientSecret", "publishableKey"]`, and `redirectUrl` is optional and emitted only by a
gateway that finishes on its own page. A client written against the old shape parses the new
response unchanged; the card flow's response is byte-for-byte what it was.

---

## Running log

### Lane setup

Worktree is the harness one (`<worktree>`), provisioned by hand with
lane 1's resources exactly as `scripts/worktree/new.sh 1` would: databases `qc_wt1` / `qc_wt1_test`,
Redis container `qc-wt1-redis` on 6391, `TEST_WORKERS=3`, `npm ci`, `prisma generate`,
`migrate deploy` on both databases. `test/harness/worker-isolation.test.ts` passes and names
`qc_wt1_test`. Cleared with the coordinator.

`doing M62b` swept **#672** — closed, and `status::deferred` — into `status::in-progress`. Restored
by hand with a note. The coordinator has since fixed the tool (a milestone-wide target now skips
closed and parked issues).
---

## T62.1 — the per-organisation override, decided and then made true (#674)

**D62.1, option 2.** Every reader in `src/services/settings/` resolves through `resolveSettingValue`
/ `resolveSettingValues`; `commerce` stays in `INSTANCE_ONLY_GROUPS` with its #153 reason intact.

Twelve readers moved: `site-identity`, `seo-`, `ugc-`, `case-`, `media-`, `report-`, `workflow-`,
`security-`, `engagement-`, `auth-`, `notification-`, `commerce-settings`. Each grew an optional
trailing `organization?: OrganizationContext | null`, so **no call site changed** and `typecheck` is
green without one — an absent organisation takes the resolver's `isInstance` early return and gets
exactly today's answer.

**Two files are exempt, in writing and as a ratchet:** `settings.service.ts` (the admin CRUD surface
— it needs the ROW, and applies the same classification through `overridesFor`) and
`ensure-secret.ts` (provisioning: resolving would let a tenant's override convince the instance it
was already provisioned).

### The design decision that cost thought

**Every reader resolves, whether or not its keys are overridable today.** `commerce-settings.ts`
calls the resolver even though `commerce` is denied. That looks like dead code and is the point: it
is what makes the classification the only thing deciding. Before this, `order_close_after_days` was
instance-wide for **two** reasons — the denied group, and a reader that had never heard of the
overlay — and F50.3 could not tell them apart. Now there is one, so option 3 (splitting the group)
is a change to `setting-overrides.ts` alone.

**Multi-key readers batch.** AC 6's real risk was the overlay turning one read into N. Several
readers were already fanning out — `getSeoDefaults` made five `findSetting` calls — so moving them
to `resolveSettingValues` made them **cheaper than before**: one query for the registry, one for the
overlay, independent of key count.

### Registries touched

None of the five model registries. No schema change, no migration, no new permission, no new i18n
key. Nothing another lane in this round writes.

### Guards verified against broken code

All four run against the committed tree at `47b31553`, restored with `git checkout -- <file>`.

| break                                                                    | what failed, and how it named the problem                                                                                                                                                                                                                                                                            |
| ------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `site-identity.ts` put back on `findSetting`                             | **3 failures.** Both derived rules named `src/services/settings/site-identity.ts`, and the per-reader case `site-identity.ts · site_title` failed on the value.                                                                                                                                                      |
| `resolveSettingValue` stops calling `isOverridable` (AC 4 — the way OUT) | **10 failures**, one per instance-only row, each naming its key and the wrong value: `case_tracking_prefix ... expected 'TEN' to deeply equal 'INST'`, `reports_timezone ... expected 'Asia/Tehran' to deeply equal 'Europe/Rome'`, and so on. The "no overlay query for a key the instance keeps" count failed too. |
| `getSeoDefaults` fans out into one resolve per key (AC 6)                | **2 failures.** `the five registry rows come back in one batched read: expected 5 to be 1` — the N+1 as a number, not a duration.                                                                                                                                                                                    |
| a stale `EXEMPT` entry, and one naming a file that does not exist        | **2 failures.** `exempted and not reading the registry any more` and `exempted and absent — a stale key silences nothing`. The ratchet holds in both directions.                                                                                                                                                     |

### Acceptance criteria

| AC                                                           | state                                                                          |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------ |
| 1 — the choice recorded in `setting-overrides.ts`            | ✅ D62.1 section, with why option 3 got cheaper                                |
| 2 — derived enumeration, fails on a reader that does neither | ✅ `test/unit/setting-reader-overlay.test.ts`                                  |
| 3 — an override served **by that reader**, per reader        | ✅ 16 cases over 12 readers, `test/integration/setting-reader-overlay.test.ts` |
| 4 — 🔒 refused on the way OUT, per reader                    | ✅ same table; the override row is written first in every case                 |
| 5 — `order_close_after_days` + M50 F50.3 corrected           | ✅ both, plus IDEA-50.5 and the M50 risk list                                  |
| 6 — not N queries per request                                | ✅ counted on the delegate, not timed                                          |

### Reported, not fixed

**#731 — twenty-eight modules outside `src/services/settings/` still read the registry directly.**
The same defect one directory out, with the measured list. Two of them want a decision rather than a
rewrite: `sale-rules/resolve.ts` (where does a per-organisation answer sit relative to a
per-content-type rule?) and `i18n/locale-settings.ts`. Out of D62.1's scope, and migrating
twenty-eight modules across auth, i18n, SEO, invoicing and payments mid-round would collide with
most of the other four lanes.

### One thing that went wrong, recorded because it nearly cost more

Sabotaging `seo-settings.ts` and restoring it with `git checkout -- <file>` **reverted the file to
`HEAD`, discarding the migration I had not yet committed.** The standing rule says restore with
`git checkout --` and never from a `/tmp` copy — that rule assumes the work is already committed.
It was not. Caught immediately (the guard went on failing, naming the same file), and the file was
rebuilt. Every sabotage from here on runs against a committed tree.

---

## T62.4 — a second gateway that really charges (#2)

**ZarinPal**, as `providers/zarinpal.provider.ts` + one registry line. Sandbox proven against
`sandbox.zarinpal.com` with a UUID merchant id; no account was needed, and the two facts a sandbox
cannot prove — server-IP allow-listing (`-10`) and callback-domain matching (`-14`) — are recorded
as deployment facts rather than claimed as tested.

Credentials come from `PaymentMethod.credentials` through the M10 secret-box, and `callback_url` /
`sandbox` from `PaymentMethod.settings`. **No new environment variable, no new setting key, no
migration.** `decryptMethodCredentials` already existed and had no caller; this is the joining.

### 🔴 AC 7's answer — the seam held, and it was missing three things

The gateway itself is one file. **Three port capabilities were declared-but-unbuilt or absent, and
each belongs to every provider rather than to this one.** That is the milestone's finding.

1. **The return step did not exist.** `PaymentStartResult.kind` has said `"redirect"` since M29 —
   _"most bank gateways"_ — but the only inbound route was the signature-verified
   `POST /webhooks/payment/:providerKey`, which is a PUSH. A redirect gateway is a PULL: the
   browser comes back with unsigned query parameters and the server makes its own verify call.
   Added as `supportsReturn` + `completeReturn` on the port, `PaymentReturnOutcome` as a classified
   union, and `GET /checkout/return/{providerKey}`.
2. **`PaymentSession` had nowhere to put a redirect URL.** It was shaped for the only provider that
   existed. `redirectUrl?` added as an optional field; `clientSecret`/`publishableKey` stay required
   and empty, so no client changes.
3. **`supportsCurrency` had no caller.** On the port since M29 and consulted by nothing — a declared
   control indistinguishable from a working one until a provider answers `false`. Now checked in
   `startPaymentForOrder` before the attempt row is written (AC 8).

### 🔴 ZarinPal documents no refund, and that is the honest half of the finding

A thirty-minute **reverse** (`-63`) and nothing else. `refund` is not optional on the port and
neither is its return (#677). Taken as **option 1** of the three in `docs/payments-zarinpal.md`: an
explicit classified failure.

`{ kind: "none" }` would have compiled and would be a lie — that branch means _the refund happened
and the gateway names no reference_, and `refund-claim.ts` records it `SUCCEEDED`. So it throws an
`AppError`, which `classifyRefundFailure` reads as `FAILED`: the attempt is recorded with the
reason and the claim is **released**, leaving the money refundable by hand.

**`reverse` was deliberately NOT added to the port.** It would be a member nothing calls, on a
window no order-desk workflow can reach — the declared-but-unenforced shape items 1 and 3 above are
this milestone's evidence against. Option 2 stays available and is cheap once an order desk has
somewhere to say "this can still be cancelled for 22 more minutes".

### Rate-limit tier

`GET /checkout/return/{providerKey}` → **`public-unauthenticated`, keyed by address**, 100/minute.
Asserted from the generated spec, not asserted by reading the route.

It is `webhook`-SHAPED but is not a webhook and is not signature-keyed: no provider ever calls it, a
customer's browser does. It is deliberately **not `metered`** — D49.6's reasoning applied to the far
end of the same flow. Metering keys a guest, who has no account, by address at 30/hour, and the
failure mode is refusing to record a payment the customer has **already made**. It mints no
capability, discloses nothing, and can only cause a verify call about an authority the caller would
have to already know.

### Reported, not fixed

**#734 — an abandoned redirect payment leaves the order unpayable.** Two pre-existing behaviours
meet where no provider had ever taken anybody: a cancelled attempt fails the ORDER
(`failRelatedOrder`), and `startPaymentForOrder` then refuses it; and the resume branch returns a
client secret a redirect provider does not have. Both roads out are closed. Neither half is new and
neither is provider code — both are shared checkout money logic where the answer is a product
decision — so T62.4 kept the existing behaviour rather than forking it, and
`payments-zarinpal-return.test.ts` asserts today's answer with a comment pointing at the issue.
🔴 **The redirect gateway is therefore not yet usable end-to-end for a customer who abandons the
bank page.** That is stated rather than discovered.

### Acceptance criteria

| AC                                                                            | state                                                                                                                                                                      |
| ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 — `kind: "redirect"` + `redirectUrl` + `providerRef` recorded               | ✅                                                                                                                                                                         |
| 2 — 🔒 confirmed only after a server-to-server verify; forged return refused  | ✅ sabotage-verified                                                                                                                                                       |
| 3 — duplicated return idempotent, one payment                                 | ✅ `101` is success, twice through the route                                                                                                                               |
| 4 — the gateway's own reference stored                                        | ⚠️ **cannot be met by this gateway** — it documents no refund. Met as far as the port allows: a classified failure, a `FAILED` attempt with its reason, no false reference |
| 5 — a retried refund pays once                                                | ✅ against a non-Stripe redirect provider                                                                                                                                  |
| 6 — `supportsMandates: false`, subscription refuses clearly                   | ✅                                                                                                                                                                         |
| 7 — no file outside `providers/` + registry, or say what was missing          | ✅ **said** — three port capabilities, above                                                                                                                               |
| 8 — `supportsCurrency` honest, unsupported currency never reaches the gateway | ✅ and now enforced for every provider                                                                                                                                     |

### Guards verified against broken code

| break                                                                                     | what failed                                                                                                                                                                                                                                                                                                                                                                                          |
| ----------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `completeReturn` short-circuits on `Status=OK` (AC 2 — the milestone's security property) | **7 failures.** The load-bearing one: `a forged successful return does NOT pay an unpaid order` — `expected { status: 'confirmed' } to deeply equal { status: 'cancelled' }`.                                                                                                                                                                                                                        |
| `101` removed from the verify-success set (the classic ZarinPal bug)                      | **2 failures**, one unit and one through the route, both naming the double-click case.                                                                                                                                                                                                                                                                                                               |
| the checkout's `supportsCurrency` check removed (AC 8)                                    | **PASSED FIRST TIME — which is information, not a pass.** The unit tests covered the provider's own guard and nothing covered the enforcement at `startPaymentForOrder`, so removing it left 24 green. A checkout-level test was written and the break re-run: it now fails (`expected 400 to be 409`). The provider's own guard is a backstop and stays; what the new test proves is the outer one. |

The third row is why the sabotage pass is worth the time. Three of the eight ACs would otherwise
have been reported met on the strength of tests that could not see the code that meets them.

---

## T62.7 — the first-run tour, and the progress that survives re-authoring (#8)

The tour is **content**: steps are entries of a seeded `tour` COLLECTION type carrying an authored
`step_key`, `step_body`, `step_target` and `step_feature`. An instance edits and translates its own
first run in the panel it already has.

`GET /me/onboarding` returns the localised, feature-filtered tour with this account's progress;
`POST /me/onboarding/complete` records a step.

### The design decision that cost thought

**Progress is keyed by the authored `step_key`, never by an entry id** — and the whole of AC 6
falls out of that one choice, so it is written into the service rather than left emergent:
re-authoring a step keeps its progress, a new step is incomplete for everyone including people who
finished the tour, a translation is not a second step, and a removed step's row is left alone so
re-adding the step restores it. An entry id is per-locale and re-minted on re-authoring, so the
shortcut resets everybody the first time an instance improves its own onboarding — silently, months
later, for all users at once.

**The default locale is the spine.** The tour is listed in the default locale and each step is then
resolved into the reader's locale through `findSisterInLocale` — the existing content i18n path.
Listing in the reader's locale instead makes the tour SHORTER in an under-translated language
rather than falling back, which is what AC 1 forbids. Each step reports the locale it was actually
served in, so a fallback is visible instead of looking translated.

**No steps are seeded — only the type and its fields.** A shipped tour would be this repository's
own onboarding shown to another client's customers, which is #121's mistake in a new place. An
instance with nothing authored gets an empty tour and a 200 (AC 3).

**An unknown feature key hides its step**, matching `isFeatureEnabled` everywhere else, rather than
inventing a second convention. A typo therefore hides a step instead of pointing a new operator at a
surface that does not exist.

**`complete` checks the key against the authored steps, not the filtered tour**, so a client one
moment behind a feature toggle is not failed; an invented key is a 404 rather than a row nothing can
ever read.

### Registries and pinned counts

| file                                                    | change                                                                     |
| ------------------------------------------------------- | -------------------------------------------------------------------------- |
| `prisma/schema.prisma`                                  | `OnboardingProgress` appended + the relation on `User`                     |
| `prisma/migrations/20260905210000_onboarding_progress/` | new table, `@@unique([userId, stepKey])`, FK cascade from `users`          |
| `src/services/authz/scoped-tables.ts`                   | `OnboardingProgress: global_(…)` — no organisation column                  |
| `src/services/privacy/personal-data.ts`                 | `holds: "personal"`, linked by `userId`, `export: "full"`, `erase: delete` |
| `src/services/retention/policy.ts`                      | `retained(…)`                                                              |
| `src/i18n/messages/{en,fa}/onboarding.ts`               | new domain file, one key, both locales                                     |
| `scripts/endpoint-inventory/bundle-map.ts`              | **T30.170** appended (lane L4, phase 3) — this lane's block is 170–174     |

**Pinned counts changed — two, both in `test/endpoint/_meta/bundle-map.test.ts` and one more in a
sibling:**

- the under-floor bundle list gains **`T30.170`** — see T62.8's registry table for the counted
  before/after, which supersedes the eyeball figure this line first carried;
- `list-pagination-contract.test.ts`'s `EXEMPT` gains **`onboardingTourResponseSchema`** — a tour is
  one ordered sequence a client walks, not a page of anything;
- `test/unit/endpoint-bundles.test.ts`'s `SKIPPED_BY_BLOCK_ALLOCATION` gains **169**: M61 has landed
  on `main` using four of 165–169, so its tail will never exist and this branch is the first whose
  own block sits above the gap.

No factory was needed in `organization-leakage-matrix.test.ts` — the model is global, and
`scopingColumns()` does not yield it.

🔴 **A SIXTH place a new model must reach, and it is not in any checklist I had.** `OnboardingProgress`
is classified `holds: "personal"` with `export: "full"`, and `test/integration/export-bundle.test.ts`
fails on any such model that the subject-access bundle neither renders nor explicitly defers. So it
needs a section in **`src/services/privacy/export-sections.ts`** and a renderer in
**`export-records.ts`** — `onboarding`, reporting the step KEY and the completion time. The key
rather than the entry id, for the reason progress is stored that way: an export taken today and one
taken after the tour is rewritten must describe the same completions.

The five-registry list in the lane skills does not mention it, and the gate that catches it is an
integration test rather than one of the model-level ones a lane runs early. Worth adding to the
checklist beside the leakage-matrix factory.

**A section named in the map must also really exist in a built bundle**, which is a second assertion
in the same file — so the map entry alone would have failed too.

And **`test/integration/export-bundle-models.test.ts` is a third assertion again**: every mapped
model needs a row **factory** in `test/integration/export-bundle-furnishing.ts` (or a written
deferral in `OWED`), and the bundle must carry that row's witness **in that model's own section**.
Added.

That last one is the assertion worth having. Sabotaged by replacing the renderer with
`sections.onboarding = []` — the section still exists, the person's rows are gone — and the
section-level test stayed **green** while this one failed naming the model, the section and the
witness. A subject-access bundle that answers an empty list where somebody's rows should be is the
quietest possible failure of the right of access, and only the per-model guard sees it.

### Acceptance criteria

| AC                                                    | state                                                                                            |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| 1 — locale through the EXISTING i18n resolution       | ✅ + asserted structurally (`test/unit/onboarding-locale-path.test.ts`)                          |
| 2 — progress persists; completing twice is idempotent | ✅ asserted over the ROW, since a refreshed timestamp looks identical in the body                |
| 3 — no tour authored → an empty tour, not a 404       | ✅ both shapes: no steps, and no content type at all                                             |
| 4 — a step for a disabled feature is omitted          | ✅ and excluded from `totalCount`, so a tour can still reach 100 %                               |
| 5 — 🔒 progress is the actor's                        | ✅ two users, plus an assertion **by absence** over the generated spec: no user-naming parameter |
| 6 — the contract when the tour changes                | ✅ written into the service doc AND asserted: delete-and-recreate, a new step, a translation     |

### Guards verified against broken code

Six breaks, each restored with `git checkout --`.

| break                                                                     | what failed                                                                                                                                                      |
| ------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| progress keyed by **entry id** instead of `step_key` (AC 6's whole point) | **3 failures.** The load-bearing one: `keeps progress when a step is deleted and re-created under the same key` — `completed: true` became `false`.              |
| the feature filter removed (AC 4)                                         | **2 failures** — `expected [ 'welcome', 'subscribe' ] to deeply equal [ 'welcome' ]`, and the unknown-key case beside it.                                        |
| the spine listed in the READER's locale instead of the default (AC 1)     | **2 failures.** The tour SHORTENED: `expected [ 'b' ] to deeply equal [ 'a', 'b', 'c' ]` — exactly the failure AC 1 forbids.                                     |
| the unknown-step-key refusal removed                                      | 1 failure — `expected 200 to be 404`, and the stored-row assertion behind it.                                                                                    |
| the `userId` filter dropped from the progress read (🔒 AC 5)              | 1 failure — the second user's tour came back `completed: true`. The leak, named.                                                                                 |
| a second locale resolution written beside the first (structural, AC 1)    | the structural guard failed in both directions: `prisma.entry` appearing in the service, and the route reading `request.query` instead of the shared negotiator. |

### Tests

`test/integration/onboarding-tour.test.ts` — 18. `test/unit/onboarding-locale-path.test.ts` — 4.

---

## T62.8 — the buyer's library, and the mint behind it (#1)

`GET /me/downloads` lists what this account has bought; `POST /me/downloads/{id}/link` mints a fresh
link for one of those files. The download itself is **M18's existing route consuming M18's existing
token** — no second grant type, and a structural test says so.

An entitlement IS the `DownloadGrant` the purchase already issued, so nothing new models "what this
person may download". What the row grew is `issueCount` / `lastIssuedAt`: the record of how many
links have been minted, which AC 3 asks for and which is the only signal separating a buyer who lost
an email from a token being passed around.

### The three rules this surface had to decide

**A partially refunded order KEEPS its entitlement.** Refunds are recorded against the order —
`refundedCents` is a running total with no allocation to lines, and there is no
`PARTIALLY_REFUNDED` payment status — so nothing can tell whether the money returned was for the
file or for the postage beside it. Revoking takes a file from somebody refunded €5 of shipping;
not revoking leaves a fully-refunded buyer holding it, which an operator can see and fix by
cancelling the order — the state change that already revokes. One failure is invisible to the
operator and the other is not, so the rule follows the visible one.

**The same file bought twice appears twice**, each row naming its own order. Each purchase carries
its own allowance and its own expiry; collapsing them would have to pick one and hide the other's
remaining downloads.

**Entitlements belong to an ACCOUNT, never to an email address.** Matching the grant's email
snapshot would hand a stranger's files to whoever registers with the address a guest ordered under.
A guest keeps their emailed link; what they do not get is a library.

### A re-issue does not reset the allowance

`reissueGrant` replaces `tokenHash`, extends `expiresAt` and increments `issueCount` — it does not
touch `usedCount`. The previous token dies at that instant (so an old link is never re-served, and a
leaked one is cut off by asking for a new one), while `download_limit` stays a property of the
PURCHASE. A limit that reset whenever somebody asked for another link would not be a limit, and
every "can I download my file" test would still pass.

### 🔒 The seam that was two correct gates

A digital product's album is usually not `public`, and a buyer is usually not a member. Before this
task, `resolveAlbumDownload` applied the album's access level and nothing else, so a purchase grant
for a `members` album could not open the file it was minted for — two independent gates, each
correct, whose conjunction is the bug. A PURCHASE grant (`orderId` set) now satisfies any access
level; a lead grant cannot reach one, because `requestLeadDownload` refuses to mint outside a
`lead` album. Nothing M18 or M48 decided is widened: without a token, the album's own gate answers
exactly as before, asserted in the same test.

### Registries and pinned counts

| file                                                           | change                                                              |
| -------------------------------------------------------------- | ------------------------------------------------------------------- |
| `prisma/schema.prisma`                                         | `issueCount` / `lastIssuedAt` on `DownloadGrant`                    |
| `prisma/migrations/20260905223000_download_grant_issue_count/` | two columns, defaulted so every existing grant reads as issued once |
| `src/config/rate-limit-tiers.ts`                               | `POST /me/downloads/{id}/link` declared **metered**                 |
| `scripts/endpoint-inventory/bundle-map.ts`                     | **T30.171** appended (lane L4, phase 3)                             |
| `src/i18n/messages/{en,fa}/downloads.ts`                       | new domain file, two keys, both locales                             |

**Pinned counts changed — 🔴 report these to the coordinator:**

- `test/endpoint/_meta/rate-limit-policy.test.ts` — the metered list size **20 → 21**. Another lane
  declaring a metered endpoint changes the same number.
- `test/endpoint/_meta/bundle-map.test.ts` — the under-floor list **24 → 26**, gaining `T30.170` and
  `T30.171`. Counted with a parser over the expectation array, not by eye: eight further ids appear
  only inside that block's explanatory comments, and an eyeball count picks some of them up. My
  first report of this said 22 → 24 and was wrong for exactly that reason.
- `test/endpoint/_meta/list-filter-contract.test.ts` — `NO_FILTERS` gains `/me/downloads`.
- `test/endpoint/_meta/organization-scope-parent-reads.test.ts` — `DELIBERATELY_UNNARROWED` gains the
  three entitlement reads, under the map's existing category 1 (a person's own rows, on a surface
  with no acting organisation).

No new model, so no registry row: `DownloadGrant` was already classified everywhere.

### Acceptance criteria

| AC                                                          | state                                                                                 |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| 1 — lists exactly this buyer's entitlements, paginated      | ✅ (page metadata through the baseline contract; filters exempted with the reason)    |
| 2 — 🔒 another buyer's id answers as a non-existent one     | ✅ the two bodies asserted **against each other**, not merely against 404             |
| 3 — a fresh grant, old one never re-served, issues counted  | ✅ asserted over the stored row                                                       |
| 4 — refunded/cancelled not listed and refused; partial rule | ✅ both halves, and the partial rule is written down here and in the service          |
| 5 — an expired grant is re-mintable                         | ✅ and the row stays listed with `expired: true`                                      |
| 6 — 🔒 the mint is `metered`, bounded per actor             | ✅ asserted from the generated spec, with the list beside it deliberately not metered |
| 7 — the same file through two orders                        | ✅ **twice**, with the reason stated                                                  |

### Guards verified against broken code

Six breaks, each restored with `git checkout --`.

| break                                                                    | what failed                                                                                                                                   |
| ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| the re-issue also resets `usedCount` (AC 3's silent failure)             | 1 failure — `expected 1 to be 2` on the stored row. This is the break that no behavioural test of "can I download my file" would have caught. |
| the ownership predicate dropped from the single read (🔒 AC 2)           | **2 failures** — another buyer's entitlement minted a link (`expected 200 to be 404`), and the refunded case fell with it.                    |
| `revokedAt: null` dropped from the entitlement predicate (AC 4)          | 1 failure — a refunded order's file stayed listed and mintable.                                                                               |
| the metered declaration removed (🔒 AC 6)                                | 1 failure — `expected 'authenticated-write' to be 'metered'`, read from the generated spec.                                                   |
| the purchase grant no longer satisfies the album's access level          | **5 failures**, every one of them a download that should have worked: `expected 401 to be 200`.                                               |
| the library service reads the model directly (structural)                | 2 failures in `download-grant-reuse.test.ts` — the second reader named, and the service named.                                                |
| the `orderId` narrowing dropped from `consumeOrderGrant` (🔒 the bypass) | 1 failure — a LEAD grant opened a `members` album: `expected 200 to be 401`. The property the bypass rests on, asserted rather than argued.   |

⚠️ **The metered break took two attempts and the first one was a false green.** Prettier had
reflowed the entry onto one line, so the edit matched nothing and the test passed against unbroken
code. A sabotage that does not fail is information: here the information was about my own edit, and
it was worth the second look rather than the note "verified".

### Tests

`test/integration/downloads-library.test.ts` — 17. `test/unit/download-grant-reuse.test.ts` — 6.

---

## T62.6 — `dummy --demo`, an instance somebody can open (#28)

### 🔴 A finding about the issue, before the work

**#28's premise is stale.** It says nothing assembles the factories into a runnable instance; in
fact `scripts/dummy.ts` has existed since M30 T30.4, with `scripts/dummy/plan.ts` holding
`assertSafeTarget`, `cleanupPlan`, `countsFor` and a tagged `--clean`, and `npm run dummy` wired in
`package.json`. What was missing was **demo mode**, not a seeder.

This programme has now hit the same shape four times, and the rule it keeps proving is **read the
code before the issue**: an issue that says "build X" when X exists invites a second X, and the
second one is the one that gets maintained badly. So T62.6 is a mode on the existing generator —
which is also the most precise reading of AC 5's "uses the existing factories".

`ALLOW_DEMO_SEED=1 npm run demo` (or `npm run dummy -- --demo`).

### 🔒 The guards, written first — the whole risk of the task

**Two independent switches, and `--force` does not satisfy the second.** `assertDemoTarget` runs the
existing target check (production, disposable name) and then requires `ALLOW_DEMO_SEED`. `--force`
exists to override the NAME heuristic on a database somebody knows about; if it also waived the demo
flag there would again be **one argument** between a real database and an invented shop.

**`assertEmptyForDemo` refuses a database in use** — any order, any authored (non-generated) entry,
or any user whose address is not on an RFC-reserved domain. It deliberately ignores reference and
configuration rows: a merely-seeded database is still empty of anybody's work, and a guard too
strict is a guard people route around. It names _everything_ it found rather than the first thing,
so an operator does not discover the next obstacle at the next attempt.

Both are pure functions in `plan.ts`, testable by calling them — that file's own stated reason.

**Two bugs found by their own tests, in the guards themselves:** `qc_demo` was not a disposable
name (`_demo` added to the pattern — otherwise a demo could not name its own database without
`--force`, which is the argument the rule exists to make unnecessary), and a bare `@localhost` was
not recognised as reserved (RFC 6761 reserves it; it has no dot, so the `.localhost` suffix missed
it).

### AC 1 — derived from the inventory, not from a list

`test/integration/demo-instance.test.ts` reads `docs/endpoints/openapi.json`, takes **every** admin
`GET` with no path parameter whose 200 body carries an array — **83 surfaces** — calls each with an
admin cookie, and fails naming any that comes back empty. A surface added next month is checked
without anybody remembering to add it.

The exemptions are a **ratchet**: an exempt surface that turns out to be populated fails too, so an
entry cannot outlive its reason. The demo went from **39 empty of 83** to **25**, and the 25 are
exempted in four groups, each with the argument for it:

- **a record of what people did** — audit logs, login attempts, IP blocks, 404s, refund attempts,
  gateway transactions, export jobs, the translation review queue and memory. Seeding these invents
  history, and the first operator to trust one has been taught to trust a fiction;
- **a process in flight** — claims and stock reservations. A demo shows the desk; a seeded dispute
  invents an unhappy customer and every screen downstream explains a fiction;
- **a fault** — media orphans. Seeding one ships a demo with a known problem so a screen is not
  blank;
- **a surface that needs a parameter, or a feature that is off** — search, saved views, permission
  explain, entry filters, the draft-order typeaheads, and wallets (404: a disabled feature hides its
  own existence, M23 D3).

What the demo now seeds beyond the install and the factories: coupons and a rulebook, a campaign, a
price list, membership categories and plans, newsletter subscribers in each consent state, profile
fields, labels, a redirect, a short link, glossary terms, one form submission — and the tour steps
T62.7 deliberately does not ship in the install.

### 🔒 The install's operator is hidden while the demo runs

The install seeds an admin from `ADMIN_EMAIL`, which on a developer's machine is a **real address**.
A demo box that inherited it would hold a routable address for a real person — exactly what AC 4
forbids — and would hand that person's login to whoever opens the demo. So the demo unsets those
variables around `install()` (restored in a `finally`) and brings its own operator,
`demo.admin@demo.test`, with a per-run generated password printed once and stored only as an argon2
hash. There is no credential in the repository for that account.

### Acceptance criteria

| AC                                                          | state                                                                                     |
| ----------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| 1 — every admin surface has something to show               | ✅ derived from the inventory; 25 of 83 exempted with reasons, as a ratchet               |
| 2 — 🔒 refuses real data and an unflagged environment       | ✅ both halves, sabotage-verified                                                         |
| 3 — deterministic given a seed                              | ✅ two runs fingerprinted equal; a different seed asserted to differ                      |
| 4 — 🔒 no real credential, every email on a reserved domain | ✅ asserted over the users AND the order email snapshots, plus the install-operator fix   |
| 5 — uses the existing factories                             | ✅ structurally: no `defineFactory` in the demo, and every volume key is a registry model |

### Registries and pinned counts

None. No model, no endpoint, no permission, no queue, no message — the demo is a script.
`package.json` gains `"demo"`; `plan.ts`'s disposable-name pattern gains `_demo`.

### Guards verified against broken code

Six breaks, each restored with `git checkout --`, and each edit confirmed to have landed before
anything was concluded from it.

| break                                                     | what failed                                                                                                                                         |
| --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| 🔒 the `ALLOW_DEMO_SEED` requirement removed entirely     | **2 failures** — the flag test and the truthy-value test.                                                                                           |
| 🔒 `--force` made to waive the demo flag                  | 1 failure, and it is the exact hazard the two switches exist for: `expected [Function] to throw an error`.                                          |
| 🔒 the emptiness guard no longer called                   | 1 failure — the second run against a populated instance **succeeded**: `promise resolved instead of rejecting`.                                     |
| the install's operator no longer hidden (AC 4)            | 1 failure — `admin@<the first client's domain>`, a routable address for a real person, in a demo database. This is the break that names the reason. |
| the demo's extra content no longer seeded (AC 1)          | 1 failure naming **14** newly-empty admin surfaces.                                                                                                 |
| the PRNG seeded from the clock instead of the seed (AC 3) | 1 failure — two runs at seed 42 no longer matched.                                                                                                  |

### Tests

`test/unit/demo-guards.test.ts` — 13. `test/integration/demo-instance.test.ts` — 6.

---

## The milestone's bundle block, closed

The round-8 coordinator assigned this lane **T30.170–T30.174**. It spent **two**:

- **T30.170** — `/me/onboarding` + `/me/onboarding/complete` (T62.7);
- **T30.171** — `/me/downloads` + `/me/downloads/{id}/link` (T62.8).

**172–174 will never exist**, and are on the permanent skip list with that reason rather than left
as an unexplained gap: T62.1 moved settings readers onto the overlay and added no endpoint, T62.4's
redirect return joined the existing `checkout` area, and T62.6 is a script. The entry was written
once the count was real rather than predicted — the M62a precedent.

**169 is also on that list**, with M61's reason: M61 held 165–169, `bundle-map.ts` shows it claimed
165–168, and M61 has landed on `main`. Nothing will ever claim 169. This branch is the first whose
own block sits directly above the gap, so it is the first that has to explain it.

`RESERVED_BY_ANOTHER_LANE` gains **nothing**: this block is the lowest in the round, so there is no
gap beneath it, and ids above it break no contiguity run.

---

## Pinned counts and shared files, in one place

| where                                                      | before → after | note                                                                           |
| ---------------------------------------------------------- | -------------- | ------------------------------------------------------------------------------ |
| `rate-limit-policy.test.ts` — metered list size            | **20 → 21**    | 🔴 M60 changes the same number; merged value 22                                |
| `bundle-map.test.ts` — under-floor bundles                 | **24 → 26**    | counted with a parser, not by eye                                              |
| `endpoint-bundles.test.ts` — `SKIPPED_BY_BLOCK_ALLOCATION` | +169, +172–174 | M61's unused tail, and this milestone's own                                    |
| `list-filter-contract.test.ts` — `NO_FILTERS`              | +1             | `/me/downloads`                                                                |
| `list-pagination-contract.test.ts` — `EXEMPT`              | +1             | `onboardingTourResponseSchema`                                                 |
| `organization-scope-parent-reads.test.ts` — unnarrowed     | +3             | the entitlement reads, under the map's existing "a person's own rows" category |
| `demo-instance.test.ts` — `EXPECTED_EMPTY`                 | new, 25        | a new ratchet, not a pinned count: exempt-and-populated fails too              |

Shared files touched: `prisma/schema.prisma` (one model appended, two columns on `DownloadGrant`),
`scoped-tables.ts`, `personal-data.ts`, `retention/policy.ts`, `privacy/export-sections.ts`,
`privacy/export-records.ts`, `config/rate-limit-tiers.ts`, `scripts/endpoint-inventory/bundle-map.ts`,
`src/routes/index.ts`, both i18n `index.ts` files, `prisma/seed.ts`, `package.json`.

Two migrations, both additive and both referencing only tables that existed on `origin/main` at the
branch point: `20260905210000_onboarding_progress` and `20260905223000_download_grant_issue_count`.

## Generators: the chain is four, but only three belong in a branch

`gen:inventory && gen:bundles && gen:collection` are derived from **this branch's code** and are
committed here. `gen:index` is not: it rewrites `docs/ISSUES.md` from the **live tracker**, so
running it would drag every other lane's issue closures into this merge request, conflict with all
of them, and buy nothing — `gen:index:check` is formatting-only and passes against the committed
file. **A generator whose input is the outside world does not belong in a feature branch.**

The lane brief's "regenerate" reflex names two of the four. `gen:collection` is the one nobody
remembers, and it failed this branch's first full gate.

## What was deliberately not done

- **#734** — the abandoned-redirect-payment dead end. **Held for the next round by the owner**, with
  its disposition on the issue. Existing behaviour kept; the test points at it.
- **#731** — the twenty-eight settings readers OUTSIDE `src/services/settings/`. T62.1's guard covers
  the directory D62.1 names, deliberately: a cross-`src` ratchet mid-round is the "a rule one lane
  adds while another writes what it forbids" hazard, with four other lanes adding services. The
  measured list is on the issue instead.
- **#736** — a `supportsRefund` capability on the payment port. Not added: a port member nothing
  calls is the same defect as the `supportsCurrency` finding this milestone opened with. The issue
  names the order desk as the caller that would make it real.
- **T62.6's exempted admin surfaces** — 25 of 83, each with the argument for why a demo should leave
  it empty rather than invent history, invent a dispute, or ship a known fault.
