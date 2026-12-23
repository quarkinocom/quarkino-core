# Changing the API without breaking it

There is a gate on every merge request that compares the API contract this branch describes against
the one on `main`, and fails if the branch takes something away. This page is what to do when it
fails.

## Before 1.0.0

Until `v1.0.0` is released no product is built on the core, so nothing can break. The owner's
decision is that no change carries the `breaking-change` label (or a `!`/`BREAKING CHANGE` marker)
before then. While the repository has no final release tag (`vN.N.N`, N ≥ 1; a pre-release such as
`v1.0.0-rc.1` does not count), CI runs the contract check accepting a breaking change on its own:
the list is still printed, and every change of meaning is still recorded on this page. From the
first final release on, the rules below hold in full.

## What just happened

CI printed something like:

```
BREAKING (1):
  GET /admin/entries/ — 200 response no longer returns `entries`  [response-property-removed]

1 breaking change. If they are intended, label the merge request `breaking-change` …
```

That is one line per change, naming the path, the operation and what moved. The bracketed name is
the rule — [oasdiff's vocabulary](https://www.oasdiff.com/docs/breaking-changes), so it can be
looked up.

The comparison is against the **merge base**, not `main`'s tip, so a change somebody else merged
while you were working is never reported as yours.

## The three things to do, in order

**1. Check it is not an accident.** Most failures are. A response field renamed for tidiness, a
`required` added to a request property that "should always have been required", an enum alias
dropped from a sort allow-list — each is a real break for whoever is already calling the endpoint,
and each is usually an afterthought rather than a decision. If you can keep the old shape, keep it.

**2. If it is deliberate, make it additive instead.** Add the new field beside the old one, mark the
old one deprecated in its description, and remove it in a later release once nothing reads it.
Additive changes are not breaking and the gate stays quiet. This is almost always available and
almost always cheaper than the alternative.

**3. If it genuinely must break, label the merge request `breaking-change`.** The gate then exits 0
**and still prints the change list**, so the decision is in the review record. The label is not a
way to silence the gate — it is a way to say "yes, and here is who agreed".

**If `spec:diff` is WRONG, that is a different label (#748).** A false positive is a tool defect,
not a break, and it does not go under `breaking-change`: M59 once carried that label for eight
false positives, and from then on nothing on the board could tell a change that needs a decision
from a defect being routed around. File the defect, label the merge request
`gate-override::spec-diff`, and put `spec-diff false positive: #<issue>` in the **first lines** of
its description. CI reads only the first 2 700 characters of it. The gate passes an override only
when that citation is there, and its summary says it passed a false positive, not a decision. A
merge request carrying both labels is a decision, so `breaking-change` wins.

### Who applies the label, and the thing that confuses everybody first

**`spec:diff` is red LOCALLY on every branch that changes the API, break or no break.** The local
gate runs it without `--allow-breaking` because there is no merge request on your laptop whose
labels could be read; `.gitlab-ci.yml` reads `$CI_MERGE_REQUEST_LABELS` and passes the flag. So a
red `spec:diff` in `npm run gate` is a question, not a verdict. Ask it properly:

```bash
npm run spec:diff -- --base $(git merge-base HEAD origin/main) --allow-breaking
```

**Whoever opens the merge request applies the label** (owner's standing decision, 2026-09-07) —
it is not a separate approval to go and fetch. What is NOT optional is steps 1 and 2 above and a
row in this file: the label records that somebody read the list, tried to make it additive, and
wrote down why they could not. A label with no row here is the failure mode this whole file
exists to prevent, because six months later the label is a boolean and the reasoning is gone.

The checklist is in `.claude/skills/merge-request/SKILL.md`, which is where somebody opening a
merge request is actually looking.

**The label needs a breaking marker, and a marker needs the label (M74 T74.3).** The label is what
a reviewer sees; the release reads commits, not labels (D-005). So the commit that breaks says so:
`feat(api)!: …`, or a `BREAKING CHANGE:` footer. `release:hygiene` fails a merge request that
carries one without the other, and names the commits. It asks the release's own commit analyzer,
so a marker it accepts is one the release reads. CI reads the labels when the pipeline is created:
after adding or removing one, run a new pipeline.

## After 1.0: what a release promises

Until `v1.0.0` every break on this page was free: SemVer keeps major version zero for initial
development, and nothing was installed outside CI and stage. 1.0.0 ends that, and the rows under
"Breaks that were taken, with the label" below are the record of the era before it.

From 1.0.0:

- **A stable operation breaks only in a major release.** The `breaking-change` label still passes
  the gate, and from 1.0 it means "this merge request makes the next release a major": its commit
  carries the breaking marker (`type!:` or a `BREAKING CHANGE:` footer), which `release:hygiene`
  holds to the label, and the release job computes the major from it. Making the change additive
  (step 2 above) is the answer that has to be defeated in writing first.
- **An experimental operation may change or go in a minor.** It carries `x-stability: experimental`
  in the document. `spec:diff` prints a break of it under "Additive / informational" with
  `(experimental: allowed in a minor release)` and exits 0. What counts is the mark on the BASE
  side: marking an operation experimental in the same change does not excuse breaking it, and
  taking a stable operation back to experimental is itself a break (`api-stability-decreased`).
  The change still owes an upgrade note saying what a caller must do.
- **An operation leaves experimental by losing the mark** (`api-stability-increased`,
  informational). From the release that ships without it, it is stable.
- **Which operations are which** is in
  [`releases/1.0-surface-review.md`](releases/1.0-surface-review.md), with the reason for every
  experimental mark. A new operation is stable unless its route says otherwise.

### What `info.version` says

The document's `info.version` is the **contract's** version, `1.0.0`: the major line it promises.
It is not the build's version and does not move with a minor or a patch, so the `openapi.json` a
`1.4.2` release publishes still says `1.0.0`. It becomes `2.0.0` with the first release that breaks
stable operations (`API_CONTRACT_VERSION` in `src/plugins/swagger.plugin.ts`).

The public line starts at `1.0.0`: its first release is `1.0.0-rc.1`, and the stable `1.0.0`
follows the candidates. Before the project moved to GitHub, a private pre-release line reached
`2.0.0-rc.6`; no instance outside it runs that line, and its numbers are history (the
`since: "2.0.0"` of some extension points, the milestone records). Nothing upgrades from it. The running build's version is `GET /admin/system/info`'s to report, and a
release's own number is the tag its asset hangs from (#1353).

### An error key is contract, from 1.0.0

Every error response carries `error.key` beside `error.code` (M80 T80.6): `code` says what kind of
refusal it is (`CONFLICT`), `key` says which one (`wallet.insufficient_funds`), and the key is the
same in every language. The keys the API can answer with are listed in
[`endpoints/error-keys.md`](endpoints/error-keys.md), generated from the throw sites by
`npm run gen:error-keys`, and published in the OpenAPI document itself as `x-error-keys`, so a
release carries the list with its contract.

That page is the core's list. A module that is not part of the core (a project's, under
`src/projects/`) has a list of its own, written by the same command beside its `module.ts`
(#1381, [`building-a-project.md`](building-a-project.md) step 7). The document an instance serves
lists both: the core's keys and those of each such module it runs. The document a core release
publishes is the core's, and is not changed by a project's keys.

From the first release of the public line, 1.0.0 (and its candidates):

- **A key that is removed or renamed is a breaking change** (`error-key-removed`). A client that
  shows its own wording switches on the key, and a renamed key no longer matches. Keep the old key
  on the throw and add nothing, or take the break with the label.
- **A new key is additive** (`error-key-added`). A client that does not know a key still has
  `error.code` and the localised `error.message`.
- **Moving a refusal from one key to another** is a removal if nothing else throws the old key, and
  additive if something does. The list cannot see that the meaning of a response changed; a change
  of that kind is declared by hand on this page, like a status that changes.
- `error.details` is documented where a key carries any: `fields` and `fieldKeys` for a validation
  failure (the sentence and the key of each rejected field, over the same field names), and
  `retryAfterSeconds` for a refusal that sets `Retry-After`.

A site that throws with no key of its own answers with its class's: `error.not_found`,
`error.conflict`, and so on (`src/i18n/error-keys.ts`). Giving such a site a precise key later is
additive, by the rule above, as long as another site still answers with the class's key.

Two families of response are outside the envelope and carry no key: the provider webhooks
(`/webhooks/*`), which answer the provider and not a client, and the proof-of-work challenge.

### Against the last release, not only the merge base

The merge-base comparison answers "did this branch break something". From 1.0 a second one answers
"what has changed since the contract the last release promised":

```
npm run spec:diff -- --against-release latest
npm run spec:diff -- --against-release v1.0.0-rc.2
```

Every release carries its `openapi.json` as an asset (`.releaserc.json`), and this mode downloads
it from the release (`CI_API_V4_URL`, `CI_PROJECT_ID`, and `CI_JOB_TOKEN` or `GITLAB_TOKEN`). The
verdict and the two labels are the same. CI runs it on every merge request (`spec:release`).

`main` may hold an accepted breaking change for a while before the release is cut. A merge request
opened in that time is not failed for it: CI passes `--merge-base <sha>`, and a breaking change the
merge base already has against the release is listed under "Already on the merge base" and not
counted. What the branch itself breaks is counted as before, and needs its label as before.
`latest` before the first release passes and says there is no released contract yet. A named tag
that does not exist, or a release without the asset, is an error and not a pass.

**What the report prints, in either mode.** Breaking changes, unclassified changes and the breaks
already on the merge base are printed one line each, always. The additive section is printed whole
up to 40 rows; past that it is a count by rule and its first 40 rows, with every break of an
experimental operation still on its own line, and the verdict follows on the same screen. Since
1.0.1 the comparison with a release carries thousands of additive rows, and the CI log was cut above
the verdict. For every row, run the same command with `--all`:

```
npm run spec:diff -- --base $(git merge-base HEAD origin/main) --all
```

## Why a rename shows as a removal

Nothing pairs a removed field with an added one and calls it a rename. Guessing that two unrelated
changes are one is a heuristic that is wrong exactly when it matters, and the verdict is the same
either way: a client looking for the old name will not find it. So a rename appears as one removal
and one addition, and only the outermost field is named — renaming a container removes everything
beneath it, and reporting all of that would bury the finding under its own descendants.

## What counts as breaking

Taken from oasdiff and implemented in `scripts/spec-diff/lib.ts`, where each rule carries its
identifier.

| Change                                                     | Breaking? |
| ---------------------------------------------------------- | --------- |
| A path or an operation is removed                          | yes       |
| A documented response status is removed                    | yes       |
| A response field is removed or renamed                     | yes       |
| A **new required** request property appears                | yes       |
| An existing request property or parameter becomes required | yes       |
| A **response** enum gains a value                          | yes       |
| A **request** enum loses a value                           | yes       |
| A **request** bound tightens (see below)                   | yes       |
| A **request** field stops admitting `null`                 | yes       |
| A **response** bound loosens (see below)                   | yes       |
| An **error key** is removed or renamed (from 1.0.0)        | yes       |
| A **response** field may now be `null`                     | yes       |
| A **response** field is no longer required                 | yes       |
| An `operationId` is renamed or removed (see below)         | yes       |
| Anything added — a path, an operation, an optional field   | no        |
| A **response** enum loses a value                          | no        |
| A **request** enum gains a value                           | no        |
| The reverse of each bound, `null` and requirement row      | no        |
| `nullable: true` respelled as `type: [<type>, "null"]`     | no change |
| An `operationId` added where there was none                | no        |

A **bound** is one of `minimum`, `maximum`, `exclusiveMinimum`, `exclusiveMaximum`, `minLength`,
`maxLength`, `minItems`, `maxItems`, `minProperties` and `maxProperties`, on a body, a property or a
parameter. A bound **tightens** when a `min*` rises, a `max*` falls, or either is set where there was
none. On a request, that refuses something a client used to be able to send. On a response, the
**loosening** is the break, because a client may rely on the old limit.

These rows arrived with #1122. Before it, a bound or a nullability change was _unclassified_. Each
now prints under oasdiff's own identifier, such as `request-body-min-properties-set` or
`response-property-became-nullable`. Re-run over wave 9 (`5574e759..520d4503`), the new rules report
42 `request-body-min-properties-set` lines, which are exactly the 42 routes #1058's row lists. They
also report #1046's `lastRun.deleted` becoming nullable. Both breaks had been written up here by hand
before the comparator could see them. The unclassified count for that range falls from 142 to 108.

The `operationId` row is **stricter than oasdiff**, and on purpose (#1132). oasdiff reports
`api-operation-id-removed` at `info`, because the HTTP exchange is unchanged. But the panel's data
layer is generated from this document (#13), and an `operationId` is the name of the function every
call site imports. Renaming one stops the panel compiling, so the comparator calls it breaking.
oasdiff documents raising the level for exactly this case. `docs/api-contract-standards.md` rule 4
has the naming convention.

### The enum rows are opposites, and that is not a typo

They are the two rows people misread, so they are worth stating the long way:

- A **response** enum says what you may **receive**. Adding a value breaks a client that switches
  exhaustively over it and has no default branch. Removing one cannot break anybody — the client
  already handles a superset.
- A **request** enum says what you may **send**. Removing a value breaks a client that sends it.
  Adding one cannot break anybody — the server simply accepts more.

So the dangerous direction is _outward_ for responses and _inward_ for requests.

## What the gate is silent about, and why silence is not coverage

It is **prospective**. It compares this branch against the merge base, so a break that was already in
the base is not a finding — it is the baseline. Two consequences that are easy to get wrong in
opposite directions:

- **Anything that merged before this gate shipped was never checked by it, and never will be.** The
  gate arrived in M49; the API existed for a long time before that. A field removed in an earlier
  release is now simply part of the contract the gate defends.
- **A green from this step is not always a statement about your branch.** When the merge base carries
  no `docs/endpoints/openapi.json` at all — the first merge request after the artefact landed, or a
  shallow clone that does not contain the base — there is nothing to compare, and the step passes
  while printing `Nothing to compare against — passing. This is not a contract check result.` Read
  that line before treating the job's green as "no breaking changes". It exits 0 on purpose: failing
  would punish a CI configuration problem as though it were an API change nobody made, and a gate that
  fails for reasons unrelated to its subject gets switched off. `test/unit/spec-diff.test.ts` asserts
  the exit code and that message together, because either one alone is the bug.
- **It compares schemas, so a field whose MEANING moves under a stable name is invisible to it.**
  `GET /admin/notifications/events` returned `total` before M51 and returns `total` after it, both
  times an integer — but it counted events and now counts groups. Nothing in the document changed,
  every rule passes, and a client paginating on it is wrong from the first request. This is not a
  gap that can be closed by adding a rule: the two documents are genuinely identical on that field,
  and only prose can carry the difference. Say it on the merge request.

So: **a change this gate did not report is not thereby a change that did not break anything.** Where a
break predates the gate, say so where a release-notes writer will look — on the merge request that
made it — rather than letting a later silence be read as coverage.

### Breaks that predate this gate

The list, so that "why did the gate not catch this?" has an answer in the same file as the
explanation. Each entry is a change the gate would have reported had it existed, verified against the
schema rather than taken from a merge-request description.

| Change                                                                                                                                                                                                          | Surfaces                                                                                                                                                   | Rule it would have hit                  |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| `events` removed from the customer order projection (M50, #229) — `customerOrderSchema` is now `orderSchema` minus `events`, with a `tracker` added beside it                                                   | `GET /me/orders` · `GET /me/orders/{id}` · `POST /me/orders/{id}/cancel` · `POST /orders/lookup` · the embedded `order` in `POST /me/orders/{id}/withdraw` | `response-property-removed`, five times |
| `events` replaced by `groups` on the notification-event list (M51, #344) — `eventListResponseSchema` required `["events", …]` and now requires `["groups", …]`, where each group carries its own `events` array | `GET /admin/notifications/events`                                                                                                                          | `response-required-property-removed`    |

M50's replacement is additive — `tracker` on the responses that gained it — so a client reading only
`order` still parses. A client that read `order.events` does not.

M51's is not additive: the events did not move beside `groups`, they moved **inside** it, one level
deeper. A client reading `body.events` gets `undefined` rather than a changed shape, which is the
kinder failure of the two but is still a failure. Its second break is the one above — `total` went
from counting events to counting groups — and only the first of the two is in this table, because
only the first is a thing the gate could ever have said.

That both entries in this table are a field called `events` being removed is a coincidence of two
unrelated milestones. It is worth one sentence anyway: `events` is the name a projection reaches for
when it grows a second dimension, and it is therefore the name most likely to be reshaped next.

### A request property removed, which the gate calls informational and a SENDER calls a break

`POST /admin/layout-templates/capture` lost `includeData` (#976, wave 1). `spec:diff` reports it as

```
Additive / informational (1):
  POST /admin/layout-templates/capture — request property `includeData` is gone
  (a strict schema will now reject it)  [request-property-removed]
No breaking changes.
```

and that classification is defensible on the tool's own terms: nothing a client **receives** changed.
It is also exactly the asymmetry the enum rows above spell out one section earlier — _the dangerous
direction is outward for responses and inward for requests_ — applied to a property rather than to an
enum value. A client that **sent** `includeData` now gets a 400, because the body schema is
`additionalProperties: false`.

So the row is here rather than in the table below: **no `breaking-change` label was applied, because
the gate did not ask for one**, and the reasoning is written down anyway, in the file where the next
person will look for it.

**Why it was removed rather than kept.** The flag copied a page's block **data** into a
`LayoutTemplate`, and a template is instance-wide — so an editor ticking "include the content"
published their page's words to every other tenant, and it held when the page was their own. The
alternatives were a migration plus a `LayoutTemplate` that is `global_` on some rows and not on
others, or a sentence beside the toggle that changes nothing. Removing the flag is the repair that
adds neither a concept nor a column, and it makes the registry's stated reason for the `global_`
classification true by construction rather than true-with-an-exception.

**AC 2 of the M46 bundle asked for this flag; AC 4 of the same bundle said "a template is a shape".**
Only one of those can be true of a shared artefact. AC 4 is the one that survives, and the withdrawal
is recorded in `test/integration/layout-templates.test.ts` where AC 2's case used to be, rather than
by deleting it.

**No client exists.** Per the paragraph above, that is the fact that makes this cheap, and it is the
fact that will stop being true.

## Additive changes that still earned a row

The gate classifies an added response property as informational and passes, which is right: no
existing client can be broken by a field it does not read. A row is still owed when the addition
**changes what the surface means** rather than adding detail to what it already said — a new field
that a reader must now consult to interpret the old ones. Those are invisible in a diff of the
label, and a reviewer six months on has no way to find them.

### The install tier may grant a capability no role holds by default (#5: F-232)

`POST /admin/roles`, `PUT /admin/roles/{id}/capabilities` and `PUT /admin/users/{id}/roles` answered
**403** `role.cannot_grant_capability_you_lack` to everybody for a capability of
`UNASSIGNED_BY_DEFAULT`, since no role holds one. An actor holding `instance:manage` is now answered
201 or 200 for one. Every other actor is answered as before.

### A bulk result no longer carries a fault's text, and a sale-rules diff names `enabled` (#7: F-083, F-043)

| Surface                                        | Before                                      | After                                                                                                           |
| ---------------------------------------------- | ------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `POST /admin/bulk/{resource}`, a failed record | `error` was any exception's message         | a refusal keeps its sentence and key; a fault is `"Something went wrong."`, `errorKey: "INTERNAL_SERVER_ERROR"` |
| `PUT /admin/content-types/{key}/sale-rules`    | the audit diff and alert left out `enabled` | `{ key: "enabled", panel: "enabled", from, to }` when it changes                                                |

No shape changed; a client that showed `error` now shows a generic sentence for a fault.

### Baskets, codes, campaigns and delivery slots do what they say (#12: F-128 to F-132, F-136, F-138, F-139, F-141 to F-143, F-145, F-147, F-148)

| Operation                                                                      | What changed                                                                                                                                                                                                                                                                  |
| ------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DELETE /cart/lines/{productId}`                                               | **Change of meaning.** The line's hold is released, so the piece is on the shelf again                                                                                                                                                                                        |
| the cart merge at sign-in                                                      | **Change of meaning.** Lines are compared by size and not by product, and a code keeps the rules it was entered under                                                                                                                                                         |
| any payment that settles an order                                              | **Change of meaning.** What the order bought leaves its basket, with the order's codes                                                                                                                                                                                        |
| `POST /checkout/`, the desk's drafts                                           | **Change of meaning.** A `FREE_SHIPPING` code makes the delivery cost 0. A method's `category_allow` and `category_deny` are asked with the products' real categories, so an allowed category can be ordered and a denied one is a `400 checkout.shipping_option_unavailable` |
| delivery offers                                                                | **Change of meaning.** `maxOffers` limits its own method only. A basket past the last bounded tier pays the last tier; it paid nothing                                                                                                                                        |
| codes with `MIN_ITEMS` or `BUY_X_GET_Y`                                        | **Change of meaning.** They count pieces and not lines                                                                                                                                                                                                                        |
| `POST /admin/coupon-rulebooks/{id}/preview`                                    | Additive: `lines[].quantity`, one when left out                                                                                                                                                                                                                               |
| every price                                                                    | **Change of meaning.** With the `coupons` feature off no campaign applies. In a currency nothing is authored in, the buyer's price list, or the variant's own price, is converted before the base price is                                                                    |
| `PUT /me/tax-profile`, `PUT /admin/tax/customers/{userId}/tax-profile`         | **Change of meaning.** The number already on file, sent again, is not checked again and keeps its confirmation                                                                                                                                                                |
| `DELETE /admin/shipping/slots/{slotId}`, `DELETE /admin/shipping/methods/{id}` | **New refusal.** `409 shipping.slot_booked` / `409 shipping.method_booked` while a live booking is on it for today or later                                                                                                                                                   |

### Checkout, downloads, tax and promotions, second part (#12: F-133 to F-135, F-137, F-140, F-144, F-146, F-203, F-209 to F-213)

| Operation                                                                               | What changed                                                                                                                                                                                                                      |
| --------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /checkout/`                                                                       | Additive: `shippingMethodKey`, `deliverySlotId`, `deliveryDate`, `deliveryFormAnswers`. **New refusal.** `422 checkout.shipping_service_required` when a method has several services and none is named; the first one was charged |
| `PUT /admin/orders/drafts/{id}/shipping`                                                | Additive: `shippingMethodKey`, with the same refusal                                                                                                                                                                              |
| the public delivery offers                                                              | Additive: `formSlug`, the form a method asks                                                                                                                                                                                      |
| `GET /me/downloads`                                                                     | Additive: `availableUntil`, when the purchase ends                                                                                                                                                                                |
| `POST /me/downloads/{id}/link`                                                          | **New refusal.** `409 downloads.window_closed` past `download_window_hours`. A link's `expiresAt` never passes the window. A purchase from before this has no end                                                                 |
| a paid order                                                                            | Additive: a guest is mailed `order.download_ready` with the link to each file; an order no invoice can be issued for has the event `invoice_not_issued`, and `order.invoice_not_issued.ops` goes to operations                    |
| `POST /admin/coupons/`, `PATCH /admin/coupons/{id}`, publishing a rulebook              | **New refusal.** A rule `GIFT_WITH_PURCHASE` is a 400: no gift was ever put on an order. Stored rules answer as before                                                                                                            |
| `POST /admin/coupon-rulebooks/{id}/publish`                                             | **Change of meaning.** The audience's view may belong to the colleague who wrote the draft                                                                                                                                        |
| `GET`, `PUT /admin/tax/customers/{userId}/tax-profile`, `POST …/vat-id/confirm`         | Additive: `vatIdConfirmationNote`. **Change of meaning.** `vatIdRegisteredName` is only ever a registry's answer; notes stored there are moved                                                                                    |
| `GET /me/tax-profile`                                                                   | **Change of meaning.** `vatIdRegisteredName` no longer shows an operator's note                                                                                                                                                   |
| saving a VAT number                                                                     | Additive: the setting `vat_id_provider` (`none` by default) chooses VIES                                                                                                                                                          |
| `POST /admin/campaigns/`, `PATCH /admin/campaigns/{id}`                                 | **Change of meaning.** The ceiling is the lowest of the types the campaign can reach, and is asked on a change only when the discount or its reach is sent. `stackable` left out follows `campaigns_stackable_default`            |
| the sale-rule panels                                                                    | Removed: `shipping_free_zone`, which nothing read                                                                                                                                                                                 |
| `POST /admin/tax/rates`, `PATCH /admin/tax/rates/{id}`, `PATCH /admin/tax/classes/{id}` | **New refusal.** A class of kind `ZERO` or `EXEMPT` holds no rate above 0 %: 422 on the rate, `409 tax.class_still_charges` on the class                                                                                          |
| `DELETE /admin/tax/rates/{id}`                                                          | New, experimental: 204. For the root organisation; `403 tax.rates_are_the_instances` otherwise                                                                                                                                    |

### A draft order changes whole or not at all (#10: F-116 to F-122, F-125, F-204)

Before 1.0.0, so free. The shapes only grow; what a client sees change:

- Every answer with a draft order (`/admin/orders/drafts/{id}` and its changes, and
  `/admin/reservations/{id}/convert`) carries `couponsDropped` beside `order`: the codes this request
  took off, each with its reason, as the cart does.
- A refused change no longer moves the version. A client that re-read after every refusal still works.
- `PUT …/adjustment` takes `percent` or `amountCents`, exactly one: 422 `order_desk.adjustment_one_of`.
- `POST …/finalise` answers 409 `order_desk.coupon_lost` when a code stopped applying since the last
  read, instead of going on at the higher total.
- `PATCH /admin/orders/{id}/status` on a draft answers 409 `order_desk.finalise_required` for anything
  but giving it up.
- The customer fields a shop requires are asked at finalising, no longer at opening.

### The wallet reads publish whether the counter and the ledger agree (wave 5 — #943)

| Surface                                                | Before                                         | After                                    |
| ------------------------------------------------------ | ---------------------------------------------- | ---------------------------------------- |
| every wallet read, customer and admin                  | `balanceMinor` and `settledMinor` side by side | plus `drifted` and `driftMinor`          |
| `GET /admin/wallets/`, `GET /admin/wallets/{id}`       | a drifted counter shown as sound               | the disagreement named, and quantified   |
| `GET /me/wallets/`, `GET /me/wallets/{id}`             | the same                                       | the same — see below                     |
| `POST /admin/wallets/`, `/{id}/status`, `/{id}/adjust` | the wallet summary                             | the same summary, so the fields ride too |

**Additive by the gate and by any other reading** — fourteen `response-property-added` lines, nothing
removed, nothing renamed, no status changed. `balanceMinor` still means what it meant: the
materialised counter. It is deliberately **not** replaced by the recomputed figure, because it is the
column the write path guards and an operator reconciling a wallet needs to see the wrong number in
order to correct it.

**Why it earns a row anyway.** Before this, a client reading `balanceMinor` had no way to know the
number might be wrong. Both operands of the comparison were already on the wire, so the information
was technically present and no client was told it was a comparison. The addition tells a reader that
`balanceMinor` is now a field to be checked against another, which is a change in what the old field
means even though the old field did not change.

**The customer door answers the same way, on purpose.** Not because a customer can act on drift, but
because withholding a conclusion whose two premises are both published is not discretion — it is a
client-side reimplementation waiting to be written differently by each caller. What protects the
customer is `availableMinor`, which is settled − held and therefore never the counter: a counter that
overstates buys nothing. Whether a storefront renders the flag is the storefront's decision.

**No client exists** — see the preamble to the next section.

### Every response is now filtered by its own schema (wave 7 — #922)

| Surface                                                           | Before                                                      | After                                                         |
| ----------------------------------------------------------------- | ----------------------------------------------------------- | ------------------------------------------------------------- |
| 43 operations, 2xx JSON                                           | `additionalProperties: true` at the ROOT — nothing filtered | the property set declared, read from the mapper               |
| `GET /config/`                                                    | a pre-serialised string, so the serialiser never ran at all | the object, through a schema that names every field           |
| `POST /auth/password`                                             | an open root with a comment naming "three faces"            | the three faces enumerated, as the admin login already did    |
| `GET /content/{typeKey}/{slug}/page` · `…/preview`                | open, with `layout` as the only described property          | entry · breadcrumbs · reverse · layout · specs · ugc          |
| `POST /admin/notifications/events/{key}/templates/{kind}/preview` | open, "because an SMS preview has no subject"               | the union of all five `ChannelMessage` shapes                 |
| everything else on the list                                       | open by inheritance rather than by decision                 | closed, or `openResponse(reason)` with the reason on the wire |

**The gate calls this additive, and on its own terms it is right.** Measured against `622aa2e6`
(the wave's previous tip): **327 `response-property-added`, four `request-parameter-added`, three
`response-status-added`, one `unclassified`, and no breaking changes at all.**

**It is also the wave's largest behavioural change, and the diff cannot see it.** The two halves
are worth separating, because they point in opposite directions:

- **What the diff DOES see** reads as the opposite of what happened. Three hundred and twenty-seven
  properties "appear" in the document — but almost all of them were always on the wire. They were undocumented,
  which is what an open root means: the body was whatever the mapper returned, and the spec said so
  by saying nothing. Nothing was added to any response. The document caught up with it.
- **What the diff CANNOT see** is the change itself. From here, a property a mapper returns that the
  schema does not name is **dropped** — by Fastify, silently, exactly as it already was on the other
  ~450 operations. A comparator works from two documents; the old document described no properties
  for these bodies, so there is nothing for it to report as removed. The one classification that
  would describe this change is the one the tool structurally cannot emit.

So the risk is not in the diff, it is in the property lists: a field the mapper sends and the schema
forgets disappears from the API with no test and no diff line to say so. Three things bound it.

**The lists were read from the mappers, not from an observed response.** A temporary recorder in
`responseShapeProbe.plugin.ts` captured the real serialised key set of every route under the full
endpoint suite, which gave ground truth for 42 of the 43 — and was then removed. But an observed key
set is a **floor, not a contract**: `ContentPage` declares `layout`, `specs` and `ugc` as optional
sections that no fixture on that route turned on, so all three were absent from the recording and
present in the type. They are in the schema because the interface was read, not because the recorder
saw them. The same trap took two attempts earlier in this task — an admin case list whose four
joined fields the recorder could not see because it records ROOT keys and they live on items, and an
admin case detail whose `documents` is an array where the customer sibling it was copied from sends
an object.

**The serialiser is now what cuts the wire, and that was proved rather than assumed.** With
`authorEmail` added to `toPublicItem` in `ugc-read.service.ts`, the public comments listing's leak
test stays green — the schema drops it. Reopen that one root with the mapper still leaking and the
same test fails on the address. That is the property the 43 did not have.

**`spec-open-response` holds the line going forward**, in
`test/endpoint/_conformance/rules.ts`, failing in both directions: an open root with no reason, and
a reason on a root that is not open. Its population is now zero in both directions — it is a gate on
the next one written, not a measurement — so a corpus floor on the 691 2xx JSON roots sits beside it
to report the rule going blind. It is deliberately scoped to ROOTS; 305 nested nodes over 150 schema
paths are still open and unexplained, and that is `#1096` rather than a silent tail of this one.

**Six rows are real changes rather than documentation catching up**, and they are the half of this
task that closing the roots CAUSED rather than revealed. Four existing `_meta` registries went red
on the new schemas, each because it reads response schemas and there had been none to read:

| Surface                                         | What the registry found                                | What changed                                                                                                                                            |
| ----------------------------------------------- | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /me/notifications`                         | took `page`/`pageSize` and answered with neither       | `total`, `page`, `pageSize` — and a querystring schema, which it also had none of                                                                       |
| `GET /me/saved-articles`                        | returned every saved article, unpaged                  | paged, with the metadata and a querystring                                                                                                              |
| `GET /admin/ugc` · `GET /admin/ugc/profiles`    | paged the query, not the answer                        | `page` and `pageSize` beside the `total`                                                                                                                |
| `GET /profiles/{handle}`                        | same, on a member's public posts                       | the same three                                                                                                                                          |
| `GET /admin/cases/{id}` · `GET /admin/cases`    | `assignedToId` as a bare cuid (#545)                   | `assignee` as the shared actor; the detail's `owner`/`assignee` objects become `ownerEmail`/`assigneeEmail`, which is what the list already called them |
| `GET /admin/ugc` · `/{id}` and the three writes | `userId` as a bare cuid on a moderation surface        | `author` as the shared actor, resolved per page                                                                                                         |
| `GET /admin/cases/{id}` timeline                | `actorId` as a bare cuid on the "who did this" surface | `actor` as the shared actor, one query for the whole timeline                                                                                           |

The first five are #531's silent-truncation defect — a caller receives twenty rows and cannot learn
there are two hundred — on surfaces nobody had looked at because there was nothing to look at. The
last three are #545's bare-actor-id defect. **One removal in the set**: the admin case detail's
`owner` and `assignee` objects, which carried `{id, email}` under names the LIST next door used for
plain email strings. Two names and two shapes for one question, on one surface; the detail now
answers the way the list does.

**`GET /config/` also documents a 304 it always answered**, and `POST /admin/auth/login`'s
`unclassified` line is an added `example: true` on `challengeRequired` — reviewed by hand, and the
consequence of three login endpoints finally describing the anti-automation challenge from one
declaration instead of three.

**A client exists? No.** As of 2026-09-18 nothing consumes this API — which is why this could be
done in one pass rather than behind a version.

### Four responses that discarded what the service computed (wave 7 — #895 #912 #840 #1049)

| Surface                                                     | Before                                                            | After                                           | What a client may stop inferring                                              |
| ----------------------------------------------------------- | ----------------------------------------------------------------- | ----------------------------------------------- | ----------------------------------------------------------------------------- |
| `DELETE /me/payment-cards/{id}`                             | `200 {}`                                                          | `200 { mandate }` — the card, `REVOKED`         | which card was removed, by re-fetching the list and diffing it                |
| `DELETE /admin/membership-plans/{id}` · `…/categories/{id}` | `200 {}`                                                          | `{ plan }` / `{ category }`                     | that the row is gone, from a status code alone                                |
| `PATCH /admin/spec-forms/{id}/groups/{groupId}`             | `keys: []`, always                                                | the group's real keys, in order                 | nothing — this one was WRONG rather than absent                               |
| `GET /cart/` and every cart write                           | `requiresShipping` stripped                                       | declared and on the wire                        | whether an all-digital basket needs an address                                |
| `GET /admin/timeline/{targetType}/{targetId}`               | no `actorKind`; the system sentinel rendered as an erased account | `actorKind`, and `actor: null` for the sentinel | an automated step from a deleted operator — which it could not, and got wrong |

**Additive by the gate: twelve `response-property-added`, nothing removed, no status changed.** The
row is here because the fourth column is the point — a client that had built a workaround for each
of these can now delete it, and a client that had not was reading something untrue.

**One of the five is not additive in the sense the gate means it.** The spec group PATCH already
declared `keys`, and `keys` is in `specGroupSchema.required` — so the body did not omit the group's
contents, it positively asserted there were none. No diff line marks it because no property moved;
the VALUE changed from a lie to the truth. A comparator cannot see that, and it is worth naming
beside the four it can.

**`requiresShipping` is answered on the CART, not per line.** The decision checkout makes is about
the basket, and `kind` is the internal line vocabulary this surface deliberately does not publish —
so a client reducing `kind` over the lines would be reimplementing `basketRequiresShipping` from a
field it cannot see. The scenario still asserts `kind` is absent.

**`actorKind` is `null` on a borrowed timeline node.** A `CaseEvent` records WHO and not WHAT KIND —
an officer on the admin paths, the applicant on `submitCaseForUser` — so `null` says the source
cannot answer. Inventing `ADMIN` there would be #1049 pointing the other way. Only a row with no
actor at all is certainly the system.

🔴 **The #1049 repair landed in a shared resolver and fixed a second surface.**
`resolveAdminActors` tombstoned every id it could not resolve, including the `system` sentinel —
which has no `User` row — so `deleted: true` was published for work no person ever did. The change
history has published `actorKind` since M37 _and_ carried a comment saying "the system sentinel is
not an account, so it resolves to nothing", which was not true of the resolver it described. The
sentinel is now excluded in the resolver, so both surfaces answer `actor: null` and `deleted` keeps
its documented meaning: the account has been ERASED.

**A client exists? No.** As of 2026-09-18 nothing consumes this API.

## Breaks that were taken, with the label

The other half of the record. A merge request labelled `breaking-change` exits 0 and prints its
change list, which is a review artefact and not a durable one — six months later the label is a
boolean and the reasoning is gone. So the reasoning goes here, at the time, in the same file as the
rule that classified it.

### 🔴 Read this before reading the rows: every break here was free, and that ends

At the time of writing, **nothing consumes this API**. There is no admin panel, no storefront and
no third-party integration; the endpoints are served and the stage box runs, and no client has ever
been written against either. So every row below cost the paperwork and nothing else. No consumer had
to be migrated, because there was no consumer — which is why the entries read like easy decisions.
They were easy decisions.

This is written down because the alternative reading is worse. A reader six months from now finds
three rows and a boolean and concludes that this API breaks the people using it routinely. It has
never broken one. What the rows record is enum widenings taken while nobody was listening.

**The exemption has an expiry date, and it is the first client that ships.** From that day the
rows stop being bookkeeping and start being a debt somebody else pays, and the order of the steps
above changes with them: step 2 — make it additive — becomes the answer that has to be DEFEATED in
writing before the label is reached, rather than the one that happened not to exist. A break taken
today is a decision about a document. A break taken after a panel exists is a decision about
somebody's Tuesday.

If you are adding a row below and a client now exists, say so in the row. That sentence is the
difference between the two eras, and this file is the only place it will be recorded.

### Reach checks: a module's capability, a serial's cost, a desk line, a mention (#5: F-233, F-073, F-084, F-034)

| Surface                                                   | Before                                                                                                           | After                                                                                                                             |
| --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `POST /admin/roles`, `PUT /admin/roles/{id}/capabilities` | The body's enum listed the core's capabilities only, so a project module's was **400**                           | The enum lists every declared capability; the service decides as before                                                           |
| `GET /admin/inventory/items/{serial}`                     | `acquisitionCostMinor` for any `inventory.view` holder; several organisations' pieces resolved to the first row  | The cost only with `inventory_cost.view`; the acting organisation's piece, or **409** `inventory.serial_in_several_organizations` |
| Desk drafts: create, add a line, convert a hold           | An unpublished product was accepted by id from anyone                                                            | **422** `order_desk.piece_not_sellable` without `order_desk.unpublished.create`                                                   |
| Remark mentions                                           | A disabled, deleted or demoted operator was mentioned; the right was judged in the person's default organisation | Such a handle is plain text; the right is judged in the record's organisation                                                     |

### An import no longer writes a status, and its refusals are 400s (#7: F-075–F-079, F-194, F-250–F-252)

| Surface                                                     | Before                                     | After                                                          |
| ----------------------------------------------------------- | ------------------------------------------ | -------------------------------------------------------------- |
| `people.customers` import, `status` column                  | written                                    | read-only: validated, never written                            |
| `content.entries` import, `status`, `publishedAt`           | written; a new entry could be created live | read-only; a created entry is a draft                          |
| `POST /admin/imports/jobs/{id}/preview`, `/apply`           | the importer right asked only at upload    | asked again; a lost right is **404**, the token not spent      |
| `POST /admin/imports/jobs/{id}/preview`                     | any status previewed                       | **409** `transfer.import.preview.not_previewable` once started |
| an unreadable file or a refused run                         | **500**                                    | **400** with the message key                                   |
| `catalog.prices` export                                     | —                                          | plus `typeKey` and `locale` columns (optional on import)       |
| `catalog.prices` import, a reference naming several entries | priced the first one found                 | row error `transfer.import.price.ambiguous_reference`          |
| `GET /admin/imports/jobs/{id}/failures`                     | —                                          | new: the failed rows as the operator's file                    |

**A change of meaning the gate does not see.** The import schemas still list the status columns, so
`spec:diff` reports only the new route, the 409 and the new export columns. A file that used to block
a customer or publish an entry now leaves both as they were: blocking is `users.block`, which also ends
the sessions, and publishing passes the type's steps. An import's uploaded file is deleted once the
export file window has passed.

### A shipping method's `taxClassKey` must name a class that exists (wave 5 — #904)

| Surface                                   | Before                             | After                                   |
| ----------------------------------------- | ---------------------------------- | --------------------------------------- |
| `POST /admin/shipping/methods`            | any string up to 80 chars accepted | **422** naming `taxClassKey` if unknown |
| `PATCH /admin/shipping/methods/{id}`      | the same                           | the same                                |
| `taxClassKey: null` or omitted, on either | accepted — the order's default     | unchanged, deliberately                 |
| all three method surfaces                 | —                                  | plus `taxClassResolved` (additive)      |

**BREAKING, and invisible to the gate.** The request schema did not change: it still says
`{ type: ["string","null"], maxLength: 80 }`, because what is now refused is a **value**, not a shape.
`spec:diff` reports only the added response property. A caller sending a body that was accepted
yesterday gets a 422 today, which is a break whatever the schema says — this is the class
`docs/api-versioning.md` already records under _what the gate is silent about_.

**🔒 The compliance impact, which is the reason it is worth a break.** Nothing checked the key, so a
mistyped one stored cleanly and the shipping line was then taxed under whatever `componentsFor` fell
back to — **measured at 22% where 10% was configured, and at 0% on a shop whose default class names
no rate entry**. VAT was charged, invoiced and reported under a class the operator did not choose,
and nothing anywhere said so. A mistyped key was indistinguishable from an omitted one, and an
omitted one is a documented choice.

**What deliberately did NOT change.** `componentsFor` still falls back rather than throwing. Making
the resolver strict is the tempting repair and it is the wrong one: a misconfiguration would become a
**failed checkout** for every customer of that shop, which is worse than the wrong rate it replaces.
The gap was always upstream and that is where it closed. Pinned in `compute.test.ts` so the fallback
reads as load-bearing rather than as an oversight.

**Rows already stored with an unresolvable key are not migrated and unrelated edits are not
blocked** — an operator should be able to fix a typo in a method's title without also having to
choose a tax class they may know nothing about. Instead `taxClassResolved` appears beside the key on
the surfaces an operator already opens, which is the same move #943 made for the drifted wallet
counter: publish the comparison rather than require somebody to run a report.

**No client exists** — see the preamble to this section.

### `POST /webhooks/stripe` answers 503 when it was never armed (wave 5 — #883)

| Surface                    | Before                   | After                        |
| -------------------------- | ------------------------ | ---------------------------- |
| no `STRIPE_WEBHOOK_SECRET` | `400 {"received":false}` | **`503 {"received":false}`** |
| a signature that failed    | `400 {"received":false}` | unchanged                    |
| no signature header        | `400 {"received":false}` | unchanged, deliberately      |

**BREAKING: a new status on a public machine surface.** Stripe treats any non-2xx as a failed
delivery and retries, so the delivery semantics are unchanged; a client enumerating the route's
declared responses gains a member.

**Why.** Three conditions collapsed into one 400, so a deployment that never set the secret — a
fresh white-label instance, a restored environment, a rotated secret that did not land — was
byte-identical to an attacker posting garbage. No order settled, Stripe's dashboard showed a wall
of 400s either way, and nothing said the endpoint was unarmed. The three sibling webhook surfaces
have answered `503 webhook_not_configured` for exactly this since M30 T30.22, whose acceptance
criterion asks for the two to be distinguishable.

**What did not move, and why that is the harder half.** A missing signature header is still a 400.
The 503 is a disclosure aimed at an OPERATOR — their deployment cannot settle an order — and
answering it to a caller who merely omitted a header would tell every scanner whether this instance
is armed. The route's own comment is right that a failed signature is Stripe's 400; it said nothing
about the unarmed case.

**All four surfaces are now asserted together**, in one scenario, rather than each describing the
rule in its own file — which is how the fourth came to drift away from the other three.

**No client exists** — see the preamble to this section.

### The content model stops losing data on edit (issue #13)

Each row is a change of answer on an existing endpoint. Nothing here adds a field to a response.

| Endpoint                                                                          | Request                                                                                   | Was                                                                                                                                                                                                                                                                  | Now                                                                                                                                                                                                             |
| --------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PATCH /admin/content-fields/{id}`                                                | `config` drops a member of a group **nested inside** a group, answers hold it (F-174)     | 200                                                                                                                                                                                                                                                                  | **409 `content.item_field_has_values`** naming the path (`place.street`) and the count; `force` keeps the answers and audits it                                                                                 |
| `PATCH /admin/spec-forms/{id}/groups/{gid}/keys/{keyId}`                          | `config.subFields` drops a member (at any level) that stored answers hold (F-174)         | 200                                                                                                                                                                                                                                                                  | **409 `spec.subfield_has_values`**, no force (there is nowhere to move an answer)                                                                                                                               |
| `PATCH /admin/field-sets/{id}`                                                    | `members` drops a member a product sheet (a spec GROUP key using the set) answers (F-176) | 200                                                                                                                                                                                                                                                                  | **409 `field_set.member_has_values`** naming the member, the key and the count; `force` keeps the answers and audits `spec.<key>.<member>`                                                                      |
| `PATCH /admin/content-fields/{id}`                                                | `config.options` drops an option entries hold (F-175)                                     | 200                                                                                                                                                                                                                                                                  | **409 `content.option_has_values`** with the options and the count; `force` keeps the entries' values and audits `content.field_option_removed`                                                                 |
| `PUT /admin/entries/{id}/specs`                                                   | the save, after a key was retired or the entry's category changed (F-179)                 | the answers of keys outside the current sheet were **deleted**                                                                                                                                                                                                       | those answers are **kept** (only the current sheet's keys are replaced); nothing in the request changes                                                                                                         |
| `POST /admin/content-types/{id}/fields`                                           | `required` omitted, the definition has `requiredByDefault: true` (F-229)                  | attached with `required: false`                                                                                                                                                                                                                                      | attached with `required: true`; a sent `required` still wins                                                                                                                                                    |
| `POST /admin/content-types/{id}/fields`                                           | `fieldId` of a deactivated definition (F-229)                                             | 200                                                                                                                                                                                                                                                                  | **422 `content.field_inactive`** on `fieldId`                                                                                                                                                                   |
| `POST /admin/forms`, `PATCH /admin/forms/{id}`                                    | a `fields` entry without `required`, the question has `requiredByDefault: true` (F-229)   | `required: false`                                                                                                                                                                                                                                                    | `required: true`; a sent `required` still wins                                                                                                                                                                  |
| `POST /admin/forms`, `PATCH /admin/forms/{id}`                                    | a `fields` entry naming a deactivated question the form does not already have (F-229)     | 200                                                                                                                                                                                                                                                                  | **422 `form.field_inactive`**; one the form already has is kept                                                                                                                                                 |
| `PATCH /admin/content-types/{id}`                                                 | `config.autoShortLink: true` (F-178)                                                      | stored nowhere: the section was dropped                                                                                                                                                                                                                              | stored, returned, and kept by every later config or sale-rules save; a value that is not a boolean is a **422** on `config.autoShortLink`                                                                       |
| `PATCH /admin/content-types/{id}` and `PUT /admin/content-types/{key}/sale-rules` | the two made at the same moment (F-177)                                                   | the later write replaced the whole config from its own earlier read, and took the other's section back                                                                                                                                                               | each writes its own section under the type's lock: **both changes are kept**. A sale-rules `updatedAt` is judged under that lock (409 `sale_rules.stale_write` as before). No request or response shape changes |
| `PATCH /admin/content-fields/{id}`                                                | `{ key }` changed, with `force` when entries hold values (F-173)                          | moved the values of live entries and versions only; conditions, computed inputs, inheritance, breadcrumb, reverse relations, claims, reference edges, grants, the options of variants and saved searches kept the old key, and entries in the trash were left behind | all of those follow the new key, trash included, in the same transaction. A rename over **no** stored values now carries them too (it did nothing before). No request or response shape changes                 |

### The document says once what a generated client needs (#86, #87, #91)

Documentation only: no request that was served is refused, no response body is written
differently. `spec:diff` reads every 429 that moved to a shared response as unchanged (it now
resolves a response and a parameter `$ref`); what it lists is additive, except one line: `convertReservation` "requires a new parameter `header:if-match`", which says in the document what the service always refused with 422, and eight `request-property-max-set` lines (`PUT /admin/entries/{id}/prices`, `POST /admin/shipping/rates`, `PATCH /admin/shipping/rates/{id}`, `POST /admin/wallets/{id}/adjust`, `POST /checkout/`, `POST /me/wallets/{id}/deposits`, `POST /me/wallets/{id}/transfers`): the rule reads a new `maximum` on a request as a tightening, and here it states the ceiling the service already refuses with 422, so no request that was served is refused.

| Surface                                           | Before                                       | After                                                                                                                                                                                                                                                                                            |
| ------------------------------------------------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 429 on every operation that has a rate-limit tier | declared on 47 of 898, without `Retry-After` | one `components.responses.RateLimited` (`ErrorResponse`, `Retry-After`), referenced by every operation with an `x-rate-limit-tier`                                                                                                                                                               |
| `Accept-Language`                                 | in prose only                                | `components.parameters.AcceptLanguage`, optional, on every operation (the locale plugin answers every response in the negotiated language)                                                                                                                                                       |
| `X-Organization`                                  | in prose only                                | `components.parameters.ActingOrganization`, optional, on every `/admin` operation but the four whose `x-authorization` is `public`                                                                                                                                                               |
| multipart bodies                                  | no `requestBody` on ten upload operations    | `multipart/form-data` with the part names and a `format: binary` `file` (`x-multipart` on the route, turned into the body when the document is built)                                                                                                                                            |
| `If-Match` on `convertReservation`                | not declared (422 without it)                | declared, required, in the form the order-draft writes carry. Still the service's 422, not a schema 400                                                                                                                                                                                          |
| money properties (`…Minor`, `…Cents`)             | 6 of 270 carried a `maximum`                 | `maximum: 2147483647` on every stored or authored one, request and response (webhook payloads too); the table of what is left out is `MONEY_EXCLUSIONS` in `openapi-shared.ts`. A `maximum` already there is kept. In the document only: the service's 422 `money.amount_too_large` is unchanged |

**Why.** The panel backs off on 429 in one place; a generated client typed 851 operations as unable
to answer it. The response is attached to the finished document (`src/plugins/openapi-shared.ts`),
not to routes, so the body is what the error handler already wrote.

### Two membership endpoints answer 200 in an envelope, where they used to answer 500 (wave 5 — #889)

| Surface                                | Before                              | After                               |
| -------------------------------------- | ----------------------------------- | ----------------------------------- |
| `GET /me/memberships/{id}`             | **500** on every success            | `200 { subscription: { … } }`       |
| `POST /me/memberships/{id}/auto-renew` | **500**, with the write committed   | `200 { subscription: { … } }`       |
| all three membership reads             | no `autoRenew` anywhere in the body | `subscription.autoRenew` (additive) |

**BREAKING by the gate's rule, and a repair by any other reading.** `spec:diff` reports the
subscription's properties as removed from the 200 and `subscription` as added, because they moved
one level down into the envelope. Nothing was taken away.

**What was actually happening.** Both services return `{ subscription: SubscriptionView }`; both
routes declared `subscriptionResponseSchema`, which describes the subscription ITSELF with seven
required properties. fast-json-stringify found none of them and threw — **after the handler had
run**, so the auto-renew write committed and the customer was told it had failed. Every call, every
account, since the routes were written. `GET /me/memberships` worked for exactly the opposite
reason: its schema already had the wrapper, and that is why the wrapper is the half that was kept.

**A second, quieter half, found by the repair's own test.** With the envelope in place the auto-renew
endpoint answered 200 with a body that could not report `autoRenew`, because `SubscriptionView` did
not carry it. An endpoint whose whole purpose is to set one flag was answering without it. It is on
the view now — additively, and on all three reads. `mandateId` deliberately is not: it points at a
credential, and `GET /me/payment-cards` is where a customer looks at their cards.

**Also reached by this: M48 T48.2b AC10.** "Being in grace is never indistinguishable from being
fully active" was satisfiable only through the list, because the single read could not answer 200 at
all. `inGrace` and `graceEndsAt` are now visible on both, with a control asserting the flag is not a
constant.

**No client exists** — see the preamble to this section.

### Editorial and assist repairs (#14 — F-180 to F-190, F-224 to F-226, F-261)

Behaviour changes and additions in the editorial lane. None removes a field from a response or
changes a response's shape; the two new key names and the new routes are additive.

| Surface                                                               | Before                                                                           | After                                                                                                                                                                            |
| --------------------------------------------------------------------- | -------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| any entry save, and the entry import (F-180)                          | removed every assigned term that no TAXONOMY field names, hand-set ones included | removes only terms whose taxonomy a TAXONOMY field of the type names; a detached field's terms stay                                                                              |
| `POST /admin/entries/{id}/versions/{versionId}/rollback` (F-183)      | restored a snapshot's unique code without claiming it                            | 409 `entry.shared_field_value_taken` when another product holds it; shared fields mirrored after                                                                                 |
| the same rollback (F-184)                                             | kept the schedule times of the entry as it stood                                 | clears `scheduledPublishAt` and `scheduledUnpublishAt`                                                                                                                           |
| `DELETE /admin/entries/{id}` (F-185)                                  | a public page read during the delete could be cached again after it              | the pages are busted again after the row is marked deleted                                                                                                                       |
| `PATCH /admin/entries/{id}/blocks/{blockId}` (F-181)                  | a restricted editor's save blanked the fields they may not see                   | withheld fields keep their stored value; submitting a withheld key is refused                                                                                                    |
| `POST /admin/entries/{id}/layout/apply` (F-182)                       | nested rows not copied, applied in several writes, audited before the write      | nested rows copied, one transaction (all or nothing), audited after                                                                                                              |
| album download links, order and library grants (F-186)                | a link meant a position in the album                                             | a link means the file it was issued for: `assetId` on the grant (new column); a removed file is 404 for a mailed link, unspent; a bought link opens the file that took its place |
| `POST /admin/entries/{id}/translate` with `force` (F-187)             | a published sister stayed published with the machine text                        | the sister is demoted to DRAFT after the write                                                                                                                                   |
| translation jobs (F-188)                                              | a job that threw stayed RUNNING for ever                                         | FAILED with a `job_error` result; a sweep fails stalled jobs (`job_stalled`)                                                                                                     |
| translation job start (F-189)                                         | two starts for the same entry and locale ran twice                               | 409 `translation_job.already_active`; bulk translate skips it as `already_running`                                                                                               |
| translation job start with `staleOnly` (F-225)                        | stopped at `sister_exists` and translated nothing                                | `staleOnly` implies `force`                                                                                                                                                      |
| `POST /admin/assist/actions/suggest_terms/{run,accept}` (F-190)       | offered only the terms the entry had; accepting replaced the assignment          | offered the vocabulary of the entry's type (`candidateTerms`); accepting adds to the terms it has                                                                                |
| a type's `config.ugc.perEntryOverride` (F-224)                        | accepted, stored and returned, and did nothing                                   | not part of the config; a stored key is ignored                                                                                                                                  |
| `GET/POST /admin/automation/providers`, `PATCH/DELETE …/{id}` (F-226) | none: a vendor could be configured only in the database                          | new routes on `settings.*`; credentials write-only; only for an operator of the instance (403 `automation.providers_are_the_instances`)                                          |
| `GET /admin/automation/suggestion-quality` (F-261)                    | none: the figure was computed and read by nobody                                 | new route: per action, spend per kept answer                                                                                                                                     |

### A withheld catalogue key is refused exactly as an unknown one (wave 4 — #998 · #1004)

| Surface                                                  | Before                     | After                                          |
| -------------------------------------------------------- | -------------------------- | ---------------------------------------------- |
| `GET /admin/reports/{key}`                               | `403`                      | `404 report.unknown_report` for a withheld key |
| `POST /admin/reports/{key}/export`                       | `403`                      | `404 report.unknown_report`                    |
| `GET·POST·PATCH·DELETE /admin/reports/{key}/annotations` | `403`                      | `404 report.unknown_report`                    |
| `POST·PUT /admin/report-schedules/`                      | `403`                      | `404 report.unknown_report`                    |
| `POST /admin/imports/{key}`                              | `403 import.not_permitted` | `404 transfer.unknown_definition`              |
| `POST /admin/exports/`                                   | `403 export_forbidden`     | `404 transfer.unknown_definition`              |

**BREAKING: a status a client can branch on changes, on six surfaces.** A caller who holds the
definition's permission sees no change at all; a caller who does not now gets the answer a
nonexistent key gets, to the byte.

**Why, in one sentence.** Each of these surfaces has a catalogue endpoint that publishes only the
definitions the caller's grants cover — so the set they may NOT run is withheld there, and a refusal
that said "that key is real, but no" recovered that set one guess at a time, which is the whole of
what the hiding was for.

**It is one property, not six fixes.** `test/endpoint/_meta/catalogue-refusals.test.ts` derives every
place a caller is refused by comparing their grants against a definition's own `permission`, and
fails when a new one arrives undeclared. Two of the six above were found by that census rather than
by an issue — the annotations surface, and the direct export request path whose own sibling callers
had already worked around it locally.

**Byte-identical, not merely the same status.** `report.unknown_report` interpolates the key, so the
refusal carries `params: { key }`; a shared status with two different messages is the same oracle
wearing a different hat, and the endpoint tests compare the bodies.

**What did NOT change.** The export worker still refuses a requester who has LOST the permission
mid-flight with `403 transfer.export_forbidden`, on their own job, because nothing is learned there
and it is the one refusal an operator can act on. Timeline confirm still answers `404` for an unknown
node id and `403` for a node they may not see — its vocabulary is public and its ids are cuids, so
there is no withheld set to recover (#1050, exempted with the reasoning at the lookup).

**Cost, stated:** an operator who mistypes a key and one who lacks its grant now get the same answer,
and the panel cannot tell them apart. The precise reason is in the log on every path.

**No client exists** — see the preamble to this section.

### The OTP verify refusal no longer says whether a code is in flight (wave 4 — #836)

| Surface                 | Before                                                                                                                                      | After                                   |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| `POST /auth/otp/verify` | `400 OTP_INVALID` with one of TWO messages — "No active code for this email. Request a new one." or "Invalid or expired verification code." | `400 OTP_INVALID`, one message for both |

**BREAKING only for a client that branched on the message text**, which is not a contract this API
offers: the status and the error code are unchanged, and `message` is a localised string.

**Why.** It was never an account-existence oracle — addresses with and without an account were
already byte-identical, and still are. What it disclosed was whether a sign-in was IN FLIGHT for an
address, unauthenticated, one request per address. That is a fact about a person, and it is what times
a phishing message to land while somebody is already expecting a code.

**The precision moved to the log.** `auth.otp_no_active_code` stays in the catalogue and is written
to the request log with the address; it is deliberately no longer reachable in a response. This is
the line `password-login.ts` drew first: the attempt log is precise, and the answer is not.

**No client exists** — see the preamble to this section.

### `PATCH /me/profile` can answer 429 when the phone number is changed too often (wave 4 — #870)

| Surface             | Before                             | After                                                                 |
| ------------------- | ---------------------------------- | --------------------------------------------------------------------- |
| `PATCH /me/profile` | `200` / `400 account.phone_in_use` | plus `429 account.phone_changed_too_often` after 6 phone CHANGES/hour |

**BREAKING: a new status on an existing route.** A client that treats any non-2xx as fatal is
unaffected in kind; one that enumerates the route's declared responses gains a member.

**Only the phone number is metered**, and only when it actually moves. Every other field on the
profile stays editable at the ceiling, and re-sending the number already stored is not a change — a
client that PATCHes its whole form is not charged for standing still.

**What this does and does not do, stated because the ceiling could read as a fix.** `User.phone` is
`@unique`, so the STATUS is the signal: a 400 means that number has an account here and a 200 means
it does not. The ceiling **narrows** the probe by about two orders of magnitude in rate; it does not
close it. Closing it needs the two-phase shape the email change uses — hold the number pending, commit
it when a code sent to it comes back — and that verification flow does not exist yet
(`UserPhone.verifiedAt` is "always null in M54", by the schema's own words).

**The message was deliberately kept.** Genericising `account.phone_in_use` would narrow nothing,
because the message is not the signal, and would leave the one person with a real collision without a
usable hint.

**No client exists** — see the preamble to this section.

### Reports: the CSV is metered, schedules speak for their organisation, an expired answer is computed again (#7: F-080, F-081, F-082, F-255, F-256)

| Surface                                                             | Before                                                                                                                                                                                                       | After                                                                                                                                                                                                                                                                                                                             |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /admin/reports/{key}?format=csv`                               | No budget of its own: the same file `POST /admin/reports/{key}/export` meters at 30 an hour                                                                                                                  | 30 an hour per operator, then **429** `report.csv_too_often` with `Retry-After`; the JSON read is not counted                                                                                                                                                                                                                     |
| `POST /admin/report-schedules/`, `PUT /admin/report-schedules/{id}` | A recipient was accepted on the right wherever it was held                                                                                                                                                   | The right as held **in the schedule's organisation**: a recipient who is not an active member there is **400** `report_schedule.recipient_not_permitted`                                                                                                                                                                          |
| A schedule firing                                                   | Each recipient (and the creator) was resolved without an organisation; a recipient holding the personal-column right was refused the file; the alert went to every recipient holding the report's permission | Both resolved in the schedule's organisation, and one who left it receives nothing; the file leaves personal columns out for everybody; the alert goes only to a recipient whose own run reaches the creator's figure (not an `:own` grant under a creator who sees every row, not one organisation under a creator who sees all) |
| `GET /admin/reports/runs/{id}`                                      | `ready` once, then `queued` for ever after the answer expired, with nothing queued                                                                                                                           | The run is queued again and the answer is `queued` until it lands, then `ready` with the fresh result                                                                                                                                                                                                                             |
| `GET /admin/reports/{key}` for a heavy report                       | `202` with the old `ready` handle after the answer expired                                                                                                                                                   | The same handle, `queued`, with a job behind it                                                                                                                                                                                                                                                                                   |

**Changes of shape.** One: `GET /admin/reports/{key}` declares `429`. Everything else is a change of meaning with the shape it had.

**Kept on purpose.** F-080's other half, the reason a CSV through this URL writes in the operator's name, stays as `RUN_ENDPOINT_REASON` records it. A recipient whose reach is narrower than the creator's still gets their own file, built with their own grants; only the alert, which is the creator's figure, is withheld. A schedule's alert is evaluated once, as the creator: a narrower recipient gets none rather than an evaluation of their own, which would need a band history per recipient.

### Exports: a schedule's reason, a firing's own file, and the panel's file collected by its job (#7: F-247, F-248, F-249)

| Surface                                       | Before                                                                                                                                             | After                                                                                                                                                                                                                                         |
| --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /admin/export-schedules/`               | A reason on an impersonal column set was saved, and the firing that passed it on failed every time                                                 | **400** `transfer.reason_not_required`, as a manual export answers; a blank reason is stored as none. A row saved before is not sent its reason at firing                                                                                     |
| A scheduled export or report firing           | The export was queued as well as built by the firing, and a worker that claimed it first left the firing with no file (or, for a report, no link)  | Built by the firing alone; nothing is queued                                                                                                                                                                                                  |
| `GET /admin/exports/jobs/{id}/download` (new) | — the file a panel export queued for the worker could not be collected: the token reached only the runner, and the worker had nobody to give it to | The requester collects the file by its job: 200 with the file, 403 `transfer.download_refused` while it is unfinished, 404 `transfer.download_expired` after its seven days, 404 for anybody else's job or an import, each collection audited |

**Changes of shape.** One new operation, `downloadExportJob`. The token route keeps its shape and its answers.

### Catalogue: a rate the column holds, a price list's delete warned, the stale-rate setting read, the waitlist mail kept (#8: F-149, F-150, F-216, F-218, F-219)

| Surface                                   | Before                                                                                                                               | After                                                                                                                                                                 |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /admin/currencies/{code}/rates`     | Any `rate` with `Number(rate) > 0`: `1e-20` was stored as `0`, `1e20` overflowed the column                                          | A plain positive decimal, non-zero at ten places and under fourteen integer digits, else **422** naming `rate`; stored rounded as the column rounds                   |
| `DELETE /admin/commerce/price-lists/{id}` | Deleted the list and every price on it, at once                                                                                      | A list holding prices is **409** `price_list.has_prices` naming how many, unless `?force=true`; an empty list is deleted as before; the count goes in the audit entry |
| The stale exchange-rate alert             | Read `commerce_exchange_rate_stale_days`, which no setting declares                                                                  | Reads `exchange_rate_max_age_days`, the setting the panel offers                                                                                                      |
| The back-in-stock mail                    | Told once per place, never again after leaving and rejoining; the shop link was the site's name and the unsubscribe link had no host | Told again after a rejoin; both links absolute (`shopUrl`, `leaveUrl`); `unsubscribeToken` is still offered to a customised template                                  |

**Changes of shape.** One: the delete takes an optional `force` query parameter and declares `400`. A client that deletes a price list holding prices must now confirm with `force=true`, which is F-150's decision: the cascade stays, and is said before it is done.

### A case document is reached only through its own case (#946)

| Surface                                                   | Before | After                                      |
| --------------------------------------------------------- | ------ | ------------------------------------------ |
| `PATCH /admin/cases/{id}/documents/{docId}/review`        | `200`  | `404` when the document is in another case |
| `POST /admin/cases/{id}/documents/{docId}/download-token` | `201`  | `404` when the document is in another case |
| `GET /admin/cases/{id}/documents/{docId}/download`        | `200`  | `404` when the document is in another case |

**BREAKING only for a request that was lying.** The `{id}` segment was read into the handler's type
and never used, so a document was reviewed, tokened and downloaded through ANY case's URL. A client
sending the correct case id — which is the only URL the panel builds — sees no change.

**Not a privilege escalation, and never was.** An admin holding `cases.process` may already reach
every case document through its correct URL. What changed is that the URL now means what it says, and
that the per-case assignment rule this product already has the machinery for (`POST
/admin/cases/{id}/assign`) will be enforceable where it is written.

**The refusal is the same 404, in the same envelope, that an unknown document id already gives** —
a caller must not be able to tell "that document is somewhere else" from "there is no such document".

**A token minted under the right case cannot be SPENT through the wrong one**, and the check runs
before the single-use token is consumed, so a mistyped case id costs a request rather than the token.

**No client exists** — see the preamble to this section.

### Money recorded at the desk, and the payment link: what each may now refuse (#9: F-107 to F-112, F-206)

| Surface                                          | Before                                                                                                                       | After                                                                                                                                                              |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `POST /admin/orders/{id}/payments`, no key       | The key defaulted to order + amount + method, so a second equal instalment was answered 201 with the first one's row         | Each request with no `idempotencyKey` records a payment of its own. A client that wants double-click safety sends a key                                            |
| `POST /admin/orders/{id}/payments`, a key        | A key spent on another order answered 201 with THAT order's transaction; a replay after a failed move to paid returned early | **409** `order_payment.key_reused` for a key of another order. A replay on the same order drives the move the first request left undone                            |
| `POST /admin/orders/{id}/payments`, state        | A draft, a delivered, cancelled or refunded order, and a closed one, took recorded money                                     | **409** `order_payment.order_draft`, `order_payment.order_ended` or `order_payment.order_closed`, and nothing is written                                           |
| `POST /admin/orders/{id}/payments`, date         | `effectiveAt` was any date                                                                                                   | **422** `order_payment.effective_at_future` or `order_payment.effective_at_too_old`, bounded by the desk's own `order_backdate_max_days`                           |
| `POST /admin/orders/{id}/coupons/{code}/release` | A closed order's code was released and its total raised                                                                      | **409** `order_payment.order_closed`                                                                                                                               |
| `POST /admin/orders/{id}/payment-links`          | A draft got a link the payer could pay                                                                                       | **409** `order_payment.order_draft` (now declared on the route); a link whose order went back to a draft is the indistinguishable 404 of `POST /checkout/pay-link` |
| `POST /checkout/pay-link`                        | For a redirect gateway the 200 had an empty `clientSecret` and nothing else                                                  | The 200 carries `redirectUrl`, optional, present when the gateway finishes on its own page                                                                         |

**Changes of shape.** `redirectUrl` is a new optional response property of `POST /checkout/pay-link`; `POST /admin/orders/{id}/payment-links` declares 409. The rest are new refusals on statuses the routes already declared, and a change of meaning for a request with no key, which `spec:diff` cannot see.

### An operator cancels, and money received by hand goes back by hand (#9, #10, #59: F-199, F-101)

Before 1.0.0, so free. The shapes only grow; what a client sees change:

- `PATCH /admin/orders/{id}/status` takes `reason` and cancels a placed order: 422
  `order.cancel_reason_required` without one. It used to answer 422 `order.cancel_must_confirm` always,
  which is still the answer for each order of a bulk advance.
- `POST /admin/orders/{id}/payments/returns` is new: it records money given back by hand.
- An order cancelled after it was paid by hand keeps `paymentStatus: PAID`, with a `refund_due` event
  naming the amount, until the return is recorded. It used to say `REFUNDED` at once.
- `POST /admin/orders/{id}/refund` answers 422 `order.refund_return_by_hand_first` while hand-taken money
  is held. A confirmed receipt is hand-taken money; it used to be "refunded" with nothing sent.
- Cancelling or refunding an order after a return gives back the store credit that is left, not all of it.

### Order numbers carry entropy (#875)

| Surface               | Before            | After                            |
| --------------------- | ----------------- | -------------------------------- |
| every `orderNumber`   | `ORD-2026-000123` | `ORD-2026-000123-K4QF2`          |
| `POST /orders/lookup` | number + email    | unchanged — the number is longer |

**Not a breaking API change**: `orderNumber` was and is an opaque string, no schema changes, and no
endpoint gained or lost a field. It IS a change any client that PARSES the number will see — the
format has a fourth segment.

**Why**: the guest lookup authenticates on the number plus an email, and the number was a running
count. That pair was one address that is not secret plus an index that is not secret, and a
successful guess returns the full delivery address of a named buyer.

**The ordinal is unchanged** and still consecutive, so an operator reads the sequence exactly as
before. The five added characters are drawn from an alphabet with no `I`, `L`, `O`, `U`, `0` or `1`,
because these numbers are read off screens and dictated over telephones.

**Invoice numbers are untouched** — they are a separate sequence in this codebase, which is what made
this option cheap.

**Orders numbered before this keep their old format**, and keep the old property. Nothing new is
issued without entropy.

**No client exists** — see the preamble to this section.

### Paying an order and settling it: the paid attempt, a part refunded, a resumed amount (#9: F-102 to F-106, F-169)

| Surface                                            | Before                                                                                                         | After                                                                                                                                                             |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| An order's `paymentProviderKey`, `paymentIntentId` | Named the attempt started last, so a refund went to it                                                         | Name the attempt that paid, once it is confirmed                                                                                                                  |
| `POST /webhooks/stripe`, `charge.refunded`         | Any refund moved the whole order to refunded                                                                   | A part raises `refundedCents` and writes `partially_refunded`; the order moves only when the card's part is back in full. The unrecorded event carries the amount |
| `POST /checkout/{orderId}/pay`                     | An open card attempt was resumed for the amount it was created with, also after a deposit                      | Resumed only for what is owed now; otherwise it is closed `CANCELLED` and a new attempt starts for the balance                                                    |
| `POST /checkout/{orderId}/offline-payment`         | A refused transfer answered `409 payments.attempt_closed` for ever; a second method got the first method's row | A refused transfer can be sent again (201, a new attempt); each method is its own attempt                                                                         |
| `POST /me/orders/{id}/cancel` and the unpaid sweep | An order with a deposit or a receipt waiting was cancelled through the edge that refunds nothing               | Refused: `order.cancel_deposit_held`, `order.cancel_receipt_waiting`                                                                                              |
| `POST /admin/payments/transactions/{id}/confirm`   | An outgoing attempt was confirmed like a receipt                                                               | **409** `payment.outgoing_not_confirmable`                                                                                                                        |

**Changes of shape.** None in the API. `ConfirmedPayment` (the payments module's kind contract) gains `providerRef`, and `UnrecordedGatewayEvent.amountMinor` is now set for `refunded`. Both are additions a module reads, not a request or response shape.

### A guest order needs its cart token, not just its id (#862)

| Surface                                            | Before                   | After                        |
| -------------------------------------------------- | ------------------------ | ---------------------------- |
| `POST /checkout/{orderId}/pay`                     | id alone → `200`         | `404` without the cart token |
| `POST /checkout/{orderId}/offline-payment`         | id alone → `201`         | `404` without the cart token |
| `POST /checkout/{orderId}/offline-payment/receipt` | id alone → `200 CLAIMED` | `404` without the cart token |

**BREAKING, and deliberately so.** A caller who sent only an order id used to be authorised; that is
the defect. It cannot be made additive — an opt-in flag would be set by whoever holds the id, which is
the party the check exists to stop.

**What a legitimate guest sends is what they already send.** The `cart_token` cookie is set at the
first cart touch and is not cleared by checkout, so the storefront's own flow is unchanged. A guest
order records the SHA-256 of that token at composition.

**A signed-in caller may act on a guest order carrying their own address.** Signing in merges and
clears the guest cart cookie, so without this a guest who then created an account would lose their own
order. The address comes from the session, never from the request body.

**🔴 Orders placed before this cannot be paid by their guest.** The column cannot be backfilled: an
order does not reference the cart it came from. Those orders keep `NULL` and are unreachable by any
guest — an operator settles them through a **payment link**, which is the mechanism the product
already has for a payer who cannot authenticate. Instances with live unpaid guest orders should expect
to issue links for them.

**The refusal is a `404`, not a `403`**, so it does not confirm that an id names a real order.

**No client exists** — see the preamble to this section.

### Claims and refunds: an unanswered refund holds the order, and a return counts quantities (#9: F-099, F-100, F-126, F-127)

| Surface                                                                        | Before                                                                                                                    | After                                                                                                                                               |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| A move that refunds (`POST /admin/orders/{id}/refund`, a transition, a cancel) | With a refund left `ERROR`, a second press claimed nothing, answered "nothing to refund", and the order moved to refunded | **409** `refund_resolution.attempt_unanswered` until the attempt is resolved at `POST /admin/refund-attempts/{id}/resolve`; the order does not move |
| `GET /admin/refund-attempts`                                                   | An `ERROR` row carried `answeredAt`                                                                                       | `answeredAt` is null on an `ERROR` row: the gateway never answered. Rows written before keep their value                                            |
| `POST /me/orders/{id}/claims`, `POST /admin/claims`                            | Any claim not cancelled closed its whole line, a refused one included                                                     | Counted by quantity still coming back; more than is left is **409** `claim.quantity_exceeds_unclaimed` (`item`, `remaining`)                        |
| `POST /me/orders/{id}/claims`, `POST /admin/claims`                            | A reason without a window (`authenticity`) was accepted on an unpaid, cancelled or refunded order                         | **409** `claim.order_not_paid` for an unpaid order, `claim.not_eligible` for an ended one                                                           |

**Changes of shape.** None: three new error keys, on 409s the routes already declared. The rest is
a change of meaning, which `spec:diff` cannot see: a second claim on a line is now accepted where
it was refused, and `answeredAt` is null where it used to be set.

### The role flip answers with the grants, and now outranks (#817)

| Surface                        | Before                     | After                                      |
| ------------------------------ | -------------------------- | ------------------------------------------ |
| `PATCH /admin/users/{id}/role` | `{ user }`                 | `{ user, roleKeys }` — **additive**        |
| `PATCH /admin/users/{id}/role` | demote anyone you may edit | `403` demoting somebody you do not outrank |

**The response is additive**: `roleKeys` is a new required property on a body that already existed,
and `user` is untouched. Nothing a client reads today changes.

**The 403 is BREAKING for one case**: an operator demoting somebody whose role sits at or above their
own now gets `403 role.cannot_act_on_role_at_or_above_your_level`. In practice that means a
super-admin can no longer demote another super-admin — only `developer` outranks them.

It cannot be made additive, because the point is to refuse. It is not a new rule either:
`PUT /admin/users/{id}/roles` has always refused to let an operator strip a role they do not outrank,
and the coarse flip was a way around that — it leaves the assignment rows and ends the person's
ability to use them, which from the instance's point of view is the same act by another verb.

**Demotion still keeps the grants** (§9.8). `roleKeys` exists so that an operator re-promoting an
account cannot believe they created a blank administrator: the same list comes back, and the audit row
carries it.

**No client exists** — see the preamble to this section.

### Finalising a return: the refund leaves once, splits once, records what moved, and takes back what the lines granted (#9: F-096, F-097, F-098, F-207, F-195)

| Surface                                         | Before                                                                                                                     | After                                                                                                                                       |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /admin/claims/{id}/transition`, finalised | A second finalisation, or one retried after an effect failed, refunded what was left of the card part again                | The refund is keyed by the claim: a paid one is answered from, one still at the gateway is **409** `refund_resolution.attempt_in_flight`    |
| the same, an order paid partly by store credit  | The card was asked for the whole accepted amount and the wallet credited its share on top; `wallet_refundable` was ignored | One split in the order's proportion: the card gets its share, the wallet its own where `wallet_refundable` allows, and nothing moves across |
| the claim's `refundedMinor`, the notification   | The accepted amount, on every way out, also when nothing was paid                                                          | What the card refund allocated plus what the wallet was credited; 0 where nothing moved                                                     |
| a reason with `refundsShipping`                 | Read by nothing                                                                                                            | The delivery fee comes back with the first claim that gives anything back, once per order                                                   |
| a returned file or membership                   | The download kept working and the membership kept running                                                                  | The returned lines' grants are revoked and the memberships only they bought end; other lines keep theirs                                    |

**Changes of shape.** None: one new error key on a 409 the route already declared. The rest is a
change of meaning, which `spec:diff` cannot see: what a claim refunds, and what `refundedMinor`
says.

### Moving a customer's address now tells the old one, and names both (#816)

| Surface                         | Status    | Change                                      |
| ------------------------------- | --------- | ------------------------------------------- |
| `PATCH /admin/users/{id}/email` | unchanged | one new notification; richer audit metadata |

**Not breaking.** Same request, same statuses, same response body. What changed is what the act
leaves behind: a message to the address being left, and an audit row carrying `{ from, to,
markVerified }` where it carried only `markVerified`.

**Operators should know** that the customer is now told — including on the `markVerified` path, which
skips the verification mail but not this one.

**Audit consumers** reading `user.email_change` metadata gain two keys and lose none. The row is now
written by the service rather than the controller; there is still exactly one per change.

**No client exists** — see the preamble to this section.

### Reminders, broadcasts, channel tests, push and cases do what they say (#16: F-235 to F-245, F-253, F-254)

| Surface                                                    | Before                                                                                                         | After                                                                                                                                                                                                           |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /admin/notifications/reminders/`                      | four reminders                                                                                                 | five: `membership.expiring`, off by default, one offset of 7 days (F-235)                                                                                                                                       |
| Reminder scan, send-time re-check, frequency cap, deferral | claimed subjects filled the batch; cancelled unpaid orders reminded; cap per subject; a deferral's job dropped | scan excludes claimed; cancelled (by state category) and desk drafts refused; cap per person across subjects; a deferral has its own job (F-236, F-237, F-244, F-245)                                           |
| `POST /admin/broadcasts/{id}/send`                         | a refused queue left the broadcast QUEUED for ever                                                             | `503 broadcast.queue_unavailable`, the broadcast is a draft again; a sweep re-queues a stranded one (F-238)                                                                                                     |
| `POST /admin/notifications/channels/{id}/test`             | always to the operator's email; no email: 400 for every kind                                                   | to the destination of the channel's kind; a kind the operator cannot be reached on is `400 notification.test_send_*`; a refused render is `{ok:false, error:"notification.test_render_refused"}` (F-239, F-542) |
| Web push send                                              | all devices gone: recorded as sent                                                                             | no device received it: the delivery fails (terminal); gone devices are still removed (F-242)                                                                                                                    |
| `GET /config/`                                             | no `push`                                                                                                      | `push: { vapidPublicKey: string \| null }`, the PUBLIC key of the active web push channel (F-241)                                                                                                               |
| Tracked links (stored destinations)                        | `&amp;` kept in the stored address                                                                             | decoded: a link with two parameters redirects exactly (F-243)                                                                                                                                                   |
| Case notices; a new case's organisation                    | second question / resubmission sent nothing; every case in root                                                | one notice per move; the case takes its entry's organisation (F-253, F-254)                                                                                                                                     |

Not breaking: `push` is an added key, the others change what happens behind an unchanged request or
refuse what could never have worked. A client of `/config/` that rejects unknown keys must allow it.

**Existing rows are not migrated.** Cases created before this change stay in the root organisation
(they may belong to another organisation's entry); reminders already claimed keep their job ids.

### A block on one action refuses that action, and a forged session lifts no block (#4: F-001, F-002)

| Surface                                                                              | Before                           | After              |
| ------------------------------------------------------------------------------------ | -------------------------------- | ------------------ |
| A route that declares a blocked action (sign-in, codes, password reset, reactions)   | served; only a `*` block refused | `429 RATE_LIMITED` |
| Any route, an address under a `*` block, with an unverifiable `Authorization` header | served as if signed in           | `429 RATE_LIMITED` |

Not a change of contract: `429` was already documented on every route, and a block the operator
set is now the refusal it claimed to be. A signed-in person whose own address is blocked keeps
their session, and a refresh is still let through so it can end in a signed-in request.

### What the public may read: one gate for every surface of an entry, and nothing personal cached (#6: F-052 to F-058, F-085)

| Surface                                                                                                                                                                                    | Before                                                                          | After                                                                                                                            |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `GET /content/{typeKey}/{slug}/comments`, `/reviews`, `/specs`, `/breadcrumb`, `/reverse/{key}`, `/ugc-form`, `/case-form`, `/albums/.../download`; `GET /content/{typeKey}/specs/compare` | `200` for a members-only entry, and for another storefront's entry              | `404`, as the entry's own page answers (a slug left out of a comparison)                                                         |
| `POST /content/{typeKey}/{slug}/react`, `/comments`, `/reviews`, `/ugc-attachment`, `/albums/{field}/lead`; `POST /me/cases`                                                               | accepted on a members-only entry and on another storefront's                    | `404`                                                                                                                            |
| `GET /forms/{slug}`, `POST /forms/{slug}/submissions`, `POST /forms/{slug}/upload/{fieldKey}` with a storefront key                                                                        | any organisation's form                                                         | `404` for another organisation's form                                                                                            |
| `GET /me/saved-articles`, `GET /me/dashboard` (`savedCount`)                                                                                                                               | every saved entry not deleted, with its current title                           | only entries the person may still read; `total` counts the same rows                                                             |
| `POST /me/saved-articles`                                                                                                                                                                  | `204` for a members-only or role-restricted entry                               | `400`, the refusal an unpublished entry gets                                                                                     |
| `GET /me/dashboard` `announcements`, `faq`                                                                                                                                                 | every published entry of the type, any organisation and language, all of `data` | the public read: the instance's own entries, in the request's language, that the reader may see; `data` is the public field view |
| `GET /content/{typeKey}`, `/content/{typeKey}/{slug}` and every public entry payload                                                                                                       | a field naming a `readPermission` was sent                                      | withheld, as the panel withholds it from an operator without the permission                                                      |
| `GET /content/{typeKey}` with a filter, a term, a search or a pinning type                                                                                                                 | role-restricted entries listed; with a storefront key, `500`                    | role-restricted entries and templates left out; the storefront narrows                                                           |
| `GET /search` `snippet`                                                                                                                                                                    | the author's text unescaped                                                     | HTML-escaped; `<mark>` around the match is the only markup                                                                       |
| `GET /catalog/*` and `GET /content/{typeKey}/{slug}/comments`, `/reviews`, signed in                                                                                                       | `Cache-Control: public, max-age=…`                                              | `private, max-age=0, no-store`; `Vary: Cookie, Authorization` on both                                                            |
| `POST /content/{typeKey}/{slug}/ugc-attachment`                                                                                                                                            | open with comments and reviews off; no limit of its own                         | `404` when both are off; `429` past 20 uploads in 10 minutes from one address                                                    |

**A change of meaning, not of shape.** No schema changed except one added `429` on the attachment
upload. Each row is a read or a write that answered more than it should; the new answer is the one
the entry's own page, or the panel, already gave. A member is not affected: their entitlements open
every surface the page opens. A snippet consumer that rendered the excerpt as HTML keeps doing so;
one that escaped it itself now escapes twice and should stop.

**Copies keep visibility (F-052).** Copying a row between pages and duplicating an entry carry each
block's `requiresEntitlement`, `visibleFrom` and `visibleUntil`; a gated block was public on the copy.

**For the maintainer:** the home page reads the instance's own (root) organisation's announcements,
because `/me` consults no storefront; and it shows only those written in the request's language, with
no fallback, as every public read does.

### Two new endpoints: an administrator can recover their own password (#803)

| Surface                                    | Status              | Change  |
| ------------------------------------------ | ------------------- | ------- |
| `POST /admin/auth/password-reset`          | `200` always, `429` | **new** |
| `POST /admin/auth/password-reset/complete` | `200`, `400`, `429` | **new** |

**Purely additive.** No existing operation, schema or status changed. Nothing that worked before
behaves differently, so there is nothing for a client to adapt to; the panel gains the second half of
its "login and forgot password" screen, which previously had no backend.

Three properties are contractual and a client may rely on them:

1. **The request endpoint always answers `200` with the same body**, for a known address, an unknown
   one, a customer's, a disabled or deleted admin's, and a repeat inside the cooldown. A client must
   NOT render "no such account" — there is no such response, on purpose.
2. **Every refusal of the TOKEN on completion is one `400` with one message** — unknown, expired and
   already-spent are deliberately indistinguishable, because the token is a 256-bit secret with
   nothing to enumerate. A `422` is a different thing: the token was fine and the PASSWORD was
   refused by the policy, which is a different fix for the person typing it.
3. **Completion ends every session the account has**, including any the person is still holding. That
   is the difference from #805, which keeps the acting session: nobody is signed in here.

Both routes carry a bespoke per-IP ceiling (`5` and `10` per 10 minutes) readable from
`x-ratelimit-limit`. A second, per-ADDRESS floor lives inside the service and is deliberately
invisible — a "too soon" refusal would answer differently for an address with an account.

**No client exists** — see the preamble to this section.

### Every proof of a secret counts toward one lock, and a risk challenge is not a sign-in (#4: F-003, F-005, F-007, F-012, F-017, F-018, F-020)

| Surface                                                                                                                        | Before                             | After                                                                                                                            |
| ------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `POST /me/security/2fa/disable`, `/2fa/recovery-codes/regenerate`, `/me/security/step-up`, the admin's current-password checks | unlimited guesses                  | wrong answers count toward the sign-in lock; while it holds, even a right answer is refused with the same error a wrong one gets |
| `POST /auth/password` for an account with a second factor and a risky sign-in                                                  | the second step was offered        | the risk challenge comes first, as for an account without one                                                                    |
| `POST /auth/otp/verify`                                                                                                        | a wrong code was not in the ledger | right and wrong codes are recorded (`otp`), and the code's own attempt limit holds under concurrency                             |

Not a change of shape, and no new status: the refusals are the ones each route already answered.
What changes is when they come. A client that retried a wrong second-factor code in a loop now
reaches the lock, which is the point. The admin's sign-in activity now shows a risk challenge as a
challenge (`risk_challenged`), not as a successful sign-in.

### Every sensitive action counts its failures, and a payment start can be refused (#4: F-260)

| Surface                                                                                   | Before             | After                                                                                               |
| ----------------------------------------------------------------------------------------- | ------------------ | --------------------------------------------------------------------------------------------------- |
| `POST /auth/otp/request` (400, 422, 429)                                                  | not counted        | counted toward `auth.otp_request`; an address that trips it is refused with `429`                   |
| `POST /admin/auth/password-reset/complete` (400)                                          | not counted        | counted toward `auth.password_reset`                                                                |
| `POST /forms/{slug}/submissions`, `/forms/{slug}/upload/{fieldKey}` (refusals)            | no action declared | counted toward `engagement.form_submission`, `media.public_upload`; refused with `429` once tripped |
| `GET /payments/return/{providerKey}`, `/checkout/return/{providerKey}` answering `failed` | not counted        | counted toward `commerce.payment_attempt`; the return itself is never refused                       |
| `POST /checkout/{orderId}/pay`, `POST /me/payments`                                       | no action declared | refused with `429` once the address trips `commerce.payment_attempt`                                |

No new status: `429` is documented on every route. The thresholds are the ones the operator was
already shown; they could not be reached before. A declined payment is counted only where a
redirect gateway sends the browser back: a card confirmed on the gateway's side (Stripe) reports
its failure by webhook, which carries no client address.

### A password change ends the account's other sessions (#805)

| Surface                                 | Status | Rule                    |
| --------------------------------------- | ------ | ----------------------- |
| every `/admin` route, on other sessions | `401`  | _(not oasdiff-visible)_ |

**No specification changed.** `401` was already the answer for a request without a live session, and
that is what the account's other sessions become the moment the password is replaced.

**BREAKING for a person, not for a client**: an admin signed in on a second device is signed out when
they change the password on the first. That is the operation doing what its name promises — a
password is changed by somebody who believes another person has it — and it is the outcome the issue
was filed to get.

**The session that made the change is kept.** An admin who signs themselves out by changing their own
password learns not to change it. Without a resolvable refresh token the call ends every session,
which is the safe direction.

**A new notification, `account.password_changed`**, in the mandatory `account_security` group — whose
own comment predicted this event ("there is no password-change event today; when one is added it
belongs here"). It is sent to the address the account held when the request ARRIVED: one call can
move the email and the password together, and notifying the new address would notify whoever just
took the account.

🔴 **`authenticateAdmin` was missing #864's session check**, so a revoked admin session kept full
panel access; the check is now in both guards. #864's own scenarios are customer ones, which is how
it passed. Found by this task's test.

**No client exists** — see the preamble to this section.

### Changing an account's second factors needs a step-up; Google obeys the sign-up and method switches (#4: F-006, F-009, F-019, F-021)

| Surface                                        | Before                                   | After                                                                   |
| ---------------------------------------------- | ---------------------------------------- | ----------------------------------------------------------------------- |
| `POST /me/security/2fa/setup`, `/2fa/enable`   | `200` from the session alone             | `403 STEP_UP_REQUIRED` when the account already has a second factor     |
| `POST /me/security/webauthn/register/options`  | `200` from the session alone             | `403 STEP_UP_REQUIRED` when the account already has a second factor     |
| `DELETE /me/security/webauthn/{id}`            | `200` from the session alone             | `403 STEP_UP_REQUIRED` without a step-up                                |
| `POST /auth/google`, a subject with no account | `200`, an account made                   | `401`, as the other doors refuse, while `auth_registration_open` is off |
| `POST /auth/google`                            | `200` while `auth_google_enabled` is off | `403`, the refusal of a switched-off method                             |

**BREAKING for a caller that sent these requests from a session alone.** The 403 is the point: a
stolen session must not be able to replace an authenticator, its recovery codes, or a passkey. A
client already handles `STEP_UP_REQUIRED` (the admin credential change answers it), and the proof
is the cookie or `X-Step-Up-Token` from `POST /me/security/step-up` or from any finished sign-in.
An account with no second factor adds its first one without a step-up: it has nothing to step up
with. A passkey-only account steps up by signing in again (every finished sign-in issues the proof)
or with a recovery code; a passkey assertion at `POST /me/security/step-up` is not offered yet.

The Google rows make the route do what the settings already said: the descriptor hid the button
and the registration switch closed the other doors. An existing account still signs in while
registration is closed.

**Additive beside them:** removing a passkey and adding one are audited (`account.passkey.remove`,
`.add`) and told to the owner (`auth.passkey_removed`, `_added`, mandatory notices). Turning off the
authenticator keeps the recovery codes while a passkey remains (F-008), where it used to delete them.

### The admin's own login email moves in two phases (#4: F-004)

| Surface                                      | Before                                  | After                                                                                       |
| -------------------------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------------- |
| `PATCH /admin/auth/me` `{ email }`, proven   | `200`, `admin.email` is the new address | `200`, `admin.email` unchanged, `admin.pendingEmail` the new one until its link is followed |
| `GET /admin/auth/me`, `PATCH /admin/auth/me` | —                                       | `pendingEmail`, `pendingEmailExpiresAt` (additive)                                          |

**A change of meaning that `spec:diff` cannot see:** the `200` used to say the address had moved
and now says a move was asked for. A panel that showed "your email is now X" from the response
shows `pendingEmail` instead and says the link was sent. It cannot be made additive: writing the
address at once is the defect, since a typo or a stolen session takes the login with it, and the
old address is never told. An address another account holds is still `409`, after the proof, as #804 settled it, and now before any mail goes out.

The admin's change is now the customer's, through the same service: the old address is told, the
admin calls it off with `DELETE /me/profile/email`, and the move is audited (`user.email_change`)
when its link is followed, for customers too.

### Moving the admin's own login email needs the password or a step-up (#804)

| Surface                | Before                    | After                                      |
| ---------------------- | ------------------------- | ------------------------------------------ |
| `PATCH /admin/auth/me` | `{ email }` → `200`       | `403 STEP_UP_REQUIRED` with no proof       |
| `PATCH /admin/auth/me` | —                         | `400` when `currentPassword` is wrong      |
| `PATCH /admin/auth/me` | `{ panelLocale }` → `200` | unchanged — a preference, not a credential |

**BREAKING for a caller that sent `{ email }` and nothing else.** It cannot be made additive: the
request that used to succeed is exactly the request being refused, and a flag to opt in would be set
by whoever holds the cookie, which is the party the check exists to stop.

**No client exists** — see the preamble to this section.

The 403 is deliberate over a 400. `STEP_UP_REQUIRED` is a code the panel already handles, and the
step-up flow is the one a 2FA admin can actually complete; a 400 would send them to a password prompt
their account may not answer. A wrong `currentPassword` is still a 400 naming that field, because
there the caller made a specific claim and it was false.

**The wall runs before the uniqueness lookup.** That ordering is part of the fix, not a side effect:
an unproven caller who could tell "already in use" from "accepted" would have an account-existence
oracle over every address on the instance, from a session cookie alone.

**Unchanged on purpose:** replacing the password still requires the current password and a step-up
token does **not** substitute — there the current password is the thing being retired.

### Ended sessions stay ended, and a support visit cannot reach the account's own identity (#4: F-010, F-011, F-013, F-016)

| Surface                                                       | Before                                                         | After                                       |
| ------------------------------------------------------------- | -------------------------------------------------------------- | ------------------------------------------- |
| `POST /auth/refresh` with a token its owner signed out        | `401`, and every other session of the account ended as a theft | `401`, and nothing else is touched          |
| `POST /auth/refresh` for a disabled account                   | `200`, a new pair                                              | `401`, and the account's chains are revoked |
| A route open to guests, with the token of an ended session    | served as the person                                           | served as a guest                           |
| A route open to guests, during a support visit that has ended | served as a guest                                              | `401`, as on any signed-in route            |
| `/me/identities/*`, `/me/profile/*` during a support visit    | allowed                                                        | `403`, like `/me/security/*`                |

**BREAKING for a support tool that edited a customer's profile or sign-in identities while
impersonating them.** That is the change: an operator on a support visit must not be able to move
the address the account is recovered at, or attach a sign-in of their own. The visit still reads
them. `/me/phones` stays open on purpose: a number is reached only through its own verification.

The refresh rows narrow what a stolen token can do and widen nothing a client relied on: the
signed-out device is told what it was always told (`401`), and the owner's other devices stay
signed in. A refresh raced from two tabs leaves one living chain instead of two (F-014).

### A restore is asked what an edit is asked, and history stays inside its organisation (#5: F-035–F-038)

| Surface                                                          | Before                                    | After                                                                                                             |
| ---------------------------------------------------------------- | ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `POST /admin/history/setting/{key}/restore`                      | asked `settings:manage`, wrote the row    | also the group's own right, the publish rule and the value's rules: `403`, or `409 history.value_no_longer_valid` |
| the same, from inside an organisation                            | wrote the instance's row                  | `403 history.restore_belongs_to_the_instance`                                                                     |
| the same, a value cut at the history's cap, or a creation        | wrote half a value, or nulls              | `409 history.value_truncated`, `409 history.creation_not_restorable`                                              |
| the same, a secret setting's value                               | put the recorded value (or envelope) back | `409 history.values_not_recorded`                                                                                 |
| a recorded text value such as `"5"`                              | came back as the number 5                 | read by the setting's type: text stays text                                                                       |
| `GET /admin/history/{claim_item,subscription}/{id}`              | `200` for another organisation's record   | `404`                                                                                                             |
| `POST /admin/history/search` over claims and memberships         | listed other organisations' matches       | answers as a search that matched nothing                                                                          |
| A secret setting's `value` in `GET /admin/history/setting/{key}` | the old value, as typed or as an envelope | `valuesRecorded: false`, no values; older rows are scrubbed by `npm run data:upgrade`                             |

No status is added to any route: `403`, `404` and `409` were each documented already. Four error keys
are new: `history.value_no_longer_valid`, `history.restore_belongs_to_the_instance`,
`history.value_truncated` and `history.creation_not_restorable`. A restore is recorded with
`operation: RESTORE`, as before.

### People, consent and personal data: what each request may now do with them (#6: F-059, F-060, F-062 to F-064, F-067 to F-072, F-074, F-086, F-089, F-172, F-258, F-259)

| Surface                                                                                                                      | Before                                                                                     | After                                                                                                                                                                            |
| ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PATCH /me/profile` moving or removing `phone`                                                                               | a session cookie was enough                                                                | `403 STEP_UP_REQUIRED` without a fresh step-up; the other fields ask nothing                                                                                                     |
| `PATCH /me/profile` removing `phone`, `PATCH /admin/users/{id}` changing it                                                  | the new (or no) number kept `phoneVerifiedAt`                                              | `phoneVerifiedAt` cleared with the number; a number sent back unchanged keeps it                                                                                                 |
| `PATCH /admin/users/{id}` changing `phone`                                                                                   | silent, audited only as `user.update`                                                      | the person is mailed (`account.phone_changed_by_support`), the audit row `user.phone_change` carries `{ from, to }`, and `429` past six moves of one account's number in an hour |
| `GET /profiles/{handle}` of a deactivated or erased account                                                                  | `200`                                                                                      | `404`                                                                                                                                                                            |
| `POST /forms/{slug}/submissions`                                                                                             | the thank-you mail went to the address typed in the form                                   | only to a signed-in account's verified address; a guest gets none                                                                                                                |
| `POST /newsletter/subscribe` for an address that opted out                                                                   | back to subscribed-pending, opt-out date cleared                                           | the opt-out stands until the mailed link is followed                                                                                                                             |
| `GET /newsletter/confirm/{token}`                                                                                            | confirmed the row alone                                                                    | also links the account with that address and sets its marketing consent                                                                                                          |
| `PATCH /me/notification-preferences`                                                                                         | a group left out of the body reverted to its default                                       | merged over what is stored                                                                                                                                                       |
| The one-click marketing opt-out link in a tracked mail                                                                       | rewritten through the click tracker                                                        | left as it is                                                                                                                                                                    |
| `POST /inventory/warranty/register`                                                                                          | a serial and an order number were enough                                                   | the address must be the order's, or the caller the order's own account; otherwise the refusal an unknown serial gets                                                             |
| `PATCH /admin/ugc/{id}/private` with `isPrivate: false`                                                                      | made public any private post                                                               | `409 ugc.author_kept_private` when the author made it private; the summary carries `authorPrivate`                                                                               |
| `POST /checkout/{orderId}/pay` on a guest order, signed in; the guest orders, submissions and download grants in a data copy | matched by the account's address                                                           | matched only once that address is verified                                                                                                                                       |
| The data-copy mail (`account.data_export_ready`)                                                                             | linked to `GET /me/data-export/{token}/download` on the API                                | links to `{storefront_url}/account/data-export/{token}`, a page the front end owes, which then calls the same route                                                              |
| `GET /me/data-export` after a failed or lost build                                                                           | `FAILED` with the file still stored; a lost job `PENDING` for ever, refusing a new request | the file is removed; a request unfinished after an hour is `FAILED`, and a new one may be made                                                                                   |
| `DELETE /admin/users/{id}` refused (the last administrator)                                                                  | the stored data copy was already deleted, its row still `READY`                            | the copy and the row are untouched; files are removed only after an erasure goes through                                                                                         |
| `POST /me/push-devices`, `POST /auth/logout`, `POST /auth/logout-all`                                                        | a registration outlived the sign-out, and the next account on that browser got `403`       | a registration belongs to its session: a sign-out removes it, a device whose session ended is sent nothing and may be registered by another account                              |

**Changes of shape.** `PATCH /me/profile`
declares `403`, `PATCH /admin/users/{id}` declares `429`, and `PATCH /admin/ugc/{id}/private`
declares `409`, each with its error key in the registry. The admin UGC summary gains `authorPrivate`.
Everything else is a change of meaning with the shape it had.

**A step-up for the phone (F-070).** The decision recorded in #22: moving the sign-in number asks a
fresh step-up, as the email does, and the new number is then confirmed by code
(`phone-change.routes.ts`) as before. The rate budget is spent only after the step-up.

**Push registrations (F-064).** A registration made before this release names no session. It is
kept, delivered to and refused to another account as before, until its owner removes it or signs out
everywhere; there is no record of which session made it.

**For the maintainer.** A guest who sends a form gets no thank-you mail at all (F-059): the address
was typed by whoever sent it, and a thank-you was a way to mail anybody.

### The customer's order and the subscriber file: two narrowings spec:diff calls breaking (#6: F-061, F-065)

| Surface                                                                                                                         | Before                                                     | Now                                                                                                                                                                                 |
| ------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /orders/lookup`, `GET /me/orders/`, `GET /me/orders/{id}`, `POST /me/orders/{id}/cancel`, `POST /me/orders/{id}/withdraw` | the order row as stored, operator ids and reasons included | an allow-list: no `closedByAdminId`, `createdByAdminId`, `priceLockedBy`, `referrerUserId`, `manualDiscountReason`, `suppressionReason`; a line has no `reason` or `overrideReason` |
| `GET /admin/newsletter/subscribers/export`                                                                                      | asked `newsletter.list`                                    | asks `newsletter.export`; the new capability `newsletter:view` reads the list without it                                                                                            |

**Changes of shape.** The customer's order loses eight fields it should never have carried; a client
that displayed one of them was displaying an operator's note to its subject. The admin's
`capabilities[]` may now hold `newsletter:view`, which spec:diff counts as a new value in a response
enum. Both are reported as breaking (43 removed response properties, 3 enum values added). They land
without the `breaking-change` label: before 1.0.0 is released nothing is built on the core, so the
contract check accepts a breaking change on its own (see "Before 1.0.0" at the head of this file).

**For the maintainer.** The customer's allow-list is in `src/models/order/customer-order.fields.ts`;
a field a client needs back is one line there. `newsletter:view` is unassigned by default: no system
role holds it, so nothing changes for an existing role.

### Money in, money out: webhook claims, wallet reversals, payment codes (#11: F-162 to F-171)

| Surface                                                                                                                                  | Before                                                                                                         | Now                                                                                                                                                                                 |
| ---------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /webhooks/stripe`                                                                                                                  | a claim left by a process that died was answered 200 for ever and the event never applied                      | an unfinished claim older than ten minutes is retaken by one repeat; settlement stays conditional, so a second handling moves nothing twice (F-162)                                 |
| `charge.refunded` of a wallet top-up paid at the card gateway                                                                            | logged; the credit stayed                                                                                      | the credit is debited again: whole for a whole refund, the same share for a part, nothing for a repeated notice; a spent credit freezes the wallet and tells operators once (F-163) |
| `POST /webhooks/payment/{providerKey}` with a `status` or `providerRef` that is not text                                                 | 500, repeated by the sender                                                                                    | 202, nothing done (F-164)                                                                                                                                                           |
| `POST /webhooks/payment/{providerKey}` with no `bankRef`                                                                                 | the stored `bankRef` became null                                                                               | the stored `bankRef` stays; a notice that names one replaces it (F-165)                                                                                                             |
| `POST /admin/payments/transactions/{id}/reject`                                                                                          | the reason was also written over `bankRef`, or null when none was given                                        | the reason is in `reason` only; `bankRef` is what the payer gave (F-165)                                                                                                            |
| `POST /me/wallets/{id}/transfers` met by a freeze between the status check and the move                                                  | 201, the money left the frozen wallet                                                                          | 422 `wallet.frozen` (F-166)                                                                                                                                                         |
| A payment's `trackingCode`                                                                                                               | `PAY-<year>-<count of the year + 1>`; attempts started together collided and the start failed after five tries | `PAY-<year>-<number>` from a database sequence started above every code issued; the form is the same, the number does not restart each year (F-167)                                 |
| `POST /me/payments/{id}/receipt` and `/receipt/upload`, `GET /me/payments/{id}`, after the offline method was trashed or its key renamed | 409 `payments.not_awaiting_receipt` while the payment still said it was awaiting one                           | the receipt is taken, and the payment keeps its instructions; `PATCH /admin/payments/methods/{id}` with a new `key` also moves `methodKey` on its payments and top-ups (F-168)      |
| `POST /me/wallets/{id}/deposits/{depositId}/confirm` after the product's store id was edited                                             | 422 `wallet.receipt_provider_unavailable`, or a verdict refused as another product                             | the store is asked about the id the deposit was opened with; a deposit already open has none stored and falls back to the product's id as it is, as before (F-170)                  |
| `POST /admin/wallets/{id}/adjust` with an `idempotencyKey`                                                                               | the key was the ledger's own key, shared with the system's (`deposit:<id>`, ...)                               | the ledger key is `admin:<key>`; the request and the response are the same. A key already used and stored as typed is still recognised as a retry (F-171)                           |

**For the maintainer.** `webhook_events` gains `claimed_at` and `handled_at`; every row that existed is
backfilled as handled. `wallet_deposits` gains `reversed_minor`, how much of the credit has been taken
back (a store's refund sets it to the whole); `wallet_deposits.provider_product_id` is the store's id
for the product when the deposit was opened (null on a deposit that was open before). The sequence `payment_transactions_tracking_seq` is
started by its migration at the highest number already in a `PAY-<year>-<number>` code, plus one.

**A decision to weigh (F-163).** A part refunded at the gateway reverses the same share of the credit
(rounded down), not nothing and not the whole; the order path only records a part. A dispute
(`charge.dispute.created`) is not a refund and is still not handled.

### A trail names only the parents its reader may read (#6: F-653; #14: F-396)

| Surface                                                       | Before                                                                                                   | Now                                                                                                                                    |
| ------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /content/{typeKey}/{slug}/breadcrumb`, default and `via` | a parent was named when published and not restricted to a role, whatever its entitlement or organisation | a parent is named only when the reader could open it: also in the storefront's organisation, and not gated by an entitlement they lack |
| `GET /content/{typeKey}/{slug}/page`, `breadcrumbs`           | the same, for every reader                                                                               | the same rule as the breadcrumb, for the reader the page is cached for                                                                 |
| A tree type's trail with a draft or deleted ancestor          | no parents at all, only the entry                                                                        | the parents below the hole                                                                                                             |

**The rule.** Walking up from the entry, the first parent the reader may not read cuts the trail:
the parents below it stay, and it and everything above it go. A draft, deleted or role-restricted
parent was already cut this way by the climb by reference field; a members-only parent and one in
another organisation were named, title and slug, to a reader whose request for that parent is a 404. The tree's trail did not cut at a hole but emptied (F-396); it cuts now, as the climb does.

**Changes of shape.** None; spec:diff is silent. This is a change of meaning: a trail may be shorter
than before for a guest, a non-member, or a storefront, and a tree trail with a hole may be longer.

**For the maintainer.** The gate is `entryReaderCheck` in `src/services/content/content-read.service.ts`,
the same check `findReadableEntry` makes for the entry itself. The editor's preview has no reader
and keeps the published-and-unrestricted filter for parents. A cross-organisation parent can only
come from a reference field: the tree refuses one at write (`entry.parent_wrong_organization`), but
the reference validator resolves an id from any organisation.

### A revoked session is refused on its next request, not fifteen minutes later (#864)

| Surface                            | Status                                     | Rule                    |
| ---------------------------------- | ------------------------------------------ | ----------------------- |
| every authenticated customer route | `401`                                      | _(not oasdiff-visible)_ |
| `POST /auth/logout-all`            | `401` on a second call with the same token | _(not oasdiff-visible)_ |

**No specification changed** — `401` was already the documented answer for a request without a valid
session, and that is what a revoked session now is.

**What changed** is that the access token carries `sid`, the `RefreshToken` row's id, and the shared
guard reads it. Before, the token was `{ userId }` and nothing else, so `authenticate` could ask "is
this ACCOUNT still allowed in" and had no way to ask "is this SESSION still allowed in". Revocation
wrote `revokedAt` on a row only `/auth/refresh` ever consulted.

**Why it is more than a shortened window.** For up to fifteen minutes the revoked device kept reading
the account, could read the session directory to see what the owner had just done, and could call
`revoke-others` to end every legitimate session — so the owner's response to a compromise handed the
attacker the last word. A containment action became a denial of service against the rightful owner.

**`POST /auth/logout-all` now ends the caller's own session too**, which is what its name says and
what it did not do. A second call with the same token is a `401`. The operation is still idempotent on
the rows.

**Ops — the deploy window.** A token minted before this carries no `sid` and is honoured until it
expires, at most one access-token lifetime. Refusing them would sign out every person holding a live
session at the moment of deploy. Nothing mints a `sid`-less token any more, so the gap closes on its
own and cannot re-open. Cost: one indexed point read per authenticated request, on a path that already
does `findUserById`.

**Not listed as a break.** The `200` a revoked device used to receive was the defect — the endpoint
answering success for a session the account holder had ended.

**No client exists** — see the preamble to this section.

### Ranks and reach on grants, members and organisations (#5: F-025–F-033)

| Surface                                                                                  | Before                                         | After                                                                                                               |
| ---------------------------------------------------------------------------------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `PATCH /admin/users/{id}/role` to `ADMIN`                                                | `200` whatever grants the account kept         | `403` when the actor does not outrank every grant it kept                                                           |
| `PUT /admin/users/{id}/roles`, `DELETE /admin/roles/{id}?reassignTo=`                    | rank only                                      | `403` also when a role newly handed out carries a capability the actor lacks                                        |
| `GET`, `PUT /admin/users/{id}/roles` of an erased account                                | `200`                                          | `404`                                                                                                               |
| `DELETE /admin/roles/{id}?reassignTo=`                                                   | moved grants became permanent, lapsed ones too | each moved grant keeps its end date; a lapsed one is not moved                                                      |
| `PATCH`, `DELETE /admin/organizations/{id}/members/{userId}` (status, end date, removal) | no rank                                        | `403` when the actor does not outrank the member's role there, and in root every role they hold                     |
| The last-administrator rule                                                              | counted lapsed memberships                     | counts live ones only, so it refuses more often                                                                     |
| `POST /me/organizations/invitations/{token}/accept`                                      | reactivated a suspended membership             | `410 organization.invitation_membership_suspended`; the invitation stays unspent; an active member keeps their role |
| `POST /admin/organizations` with a retired key                                           | `409`, and the organisation was made           | `409`, and nothing is made                                                                                          |
| `PATCH /admin/organizations/{id}` `key` or `status`                                      | an organisation's own administrator could      | `403 organization.platform_admin_required` unless a platform administrator                                          |

No new status on any route: each refusal is one its route already documented. What changes is who
is refused. The rule throughout is the one `setUserRoles` already had: an operator acts only on
what they outrank, and hands out only what they hold.

### Enrolling a passkey on an unprotected account returns recovery codes (#856)

| Surface                                      | Change                           | Rule                      |
| -------------------------------------------- | -------------------------------- | ------------------------- |
| `POST /me/security/webauthn/register/verify` | 200 also returns `recoveryCodes` | `response-property-added` |

**Additive** — `spec:diff` reports one `response-property-added` and no breaking changes.

**What was wrong.** Enrolling a passkey while TOTP is off made that passkey the account's only way
in, and every door shut behind it: the first factor stopped signing them in, a recovery code could not
be attempted (the branch was guarded by `user.twoFactorSecret &&`), there were none to attempt, the
endpoint that mints them refused with `security.2fa_not_enabled`, and removing the passkey needs a
session. One lost device ended the account, with no self-service route back and no server-side one
short of a database edit — and it landed hardest on the people who enrolled the **stronger** factor.

**Present only when the account would otherwise be unrecoverable.** An account that already has TOTP,
or unused codes, gets none: `replaceRecoveryCodes` replaces, so issuing on every enrolment would
silently invalidate the set the person has already written down. A recovery path that looks intact and
is not is worse than the lockout, because nobody finds out until they need it.

**🔴 The response is flat, not nested.** The first draft returned
`{ credential, recoveryCodes }` and typecheck passed — `reply.send()` is loosely typed, and the
route's response schema would have silently stripped it to an empty object at runtime. Nesting is also
a breaking change for any reader of `id`. The codes sit beside the credential's own fields instead.

**No client exists** — see the preamble to this section.

### Instance-wide records are the instance's to change, and a row behind its own capability stays behind it (#5: F-041, F-042, F-044 to F-046)

| Surface                                                                                                                 | Before                                                                                                    | After                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ----------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Writes to vocabularies and terms, spec forms (groups, keys, translations), layout templates, sale rules, form questions | Any operator with the route's permission, in any organisation, changed the rows every organisation shares | **403** with the area's `…_are_the_instances` key unless the caller acts in the root organisation or holds the permission with `:all_orgs`, as content types, fields and field sets already were. The same rows written through `PUT /admin/i18n/translatable/{entityType}/{id}` (content types and fields, vocabularies and terms, spec forms, groups and keys, form questions, settings) answer **403** `translation.rows_are_the_instances` |
| `PATCH /admin/content-types/{id}` with `config.sale`                                                                    | Any sale rule written with a shape check only; a config without `sale` erased the type's sale rules       | A `sale` different from the stored one is **422** `content.sale_rules_have_their_own_endpoint` (use `PUT /admin/content-types/{key}/sale-rules`); sent back unchanged it is accepted; a config without it, or `null`, keeps it                                                                                                                                                                                                                 |
| `POST /admin/settings/`, `PATCH /admin/settings/{key}` with a declared key                                              | A declared key could be filed under a group with another guard (`i18n_active_locales` under `general`)    | The declared group's capability is asked too (403); a group with another guard is **422** `settings.key_belongs_to_its_group`; a group with the same guard is still accepted                                                                                                                                                                                                                                                                   |
| `GET`/`PUT /admin/i18n/translatable/setting/{key}`, `GET /admin/i18n/coverage`                                          | A setting of a developer-only group read and relabelled with `settings:manage`                            | **404** `translation.entity_not_found` without the group's capability, and left out of coverage. A translatable can declare this with the surface's optional `allows(row, capabilities)`                                                                                                                                                                                                                                                       |
| `GET /admin/i18n/review/` and `/{id}`, approve, reject                                                                  | Narrowed by organisation only                                                                             | Also by the caller's visibility: a draft restricted to other roles is not listed, and is **404**                                                                                                                                                                                                                                                                                                                                               |
| `GET /admin/entries/{id}/translations`, `/translation-coverage`                                                         | Every sister listed, restricted or in another organisation                                                | A sister out of sight is not listed; its locale is not offered as missing, and coverage leaves it out                                                                                                                                                                                                                                                                                                                                          |

### `GET /me/security/2fa` says whether the account is protected, without redefining `enabled` (#857)

| Surface                | Change                                            | Rule                      |
| ---------------------- | ------------------------------------------------- | ------------------------- |
| `GET /me/security/2fa` | 200 also returns `hasSecondFactor` and `passkeys` | `response-property-added` |

**Additive, and deliberately so.** `spec:diff` reports two `response-property-added` and no breaking
changes.

**What was wrong.** Two functions disagreed about what "has a second factor" means.
`getTwoFactorStatus` read `Boolean(user.twoFactorEnabledAt)`; the login flow reads
`userRequiresSecondFactor`, which also counts a passkey. So an account with a passkey and no TOTP was
challenged at every sign-in while the security screen told it two-factor was off — and the likely
support ticket is "it says 2FA is off but it keeps asking me".

**🔴 `enabled` was NOT widened, and that is the decision.** The issue proposed making it mean "has ANY
second factor", which is a change of meaning for a shipped field. Two reasons against, and a third
that settles it:

1. `enabledAt` and `recoveryCodesRemaining` sit beside it and are TOTP facts. A widened `enabled` with
   a null `enabledAt` and a zero count describes nothing coherent.
2. Every existing reader of `enabled` would silently start getting a different answer for the same
   account.
3. An additive form exists and answers the question better — `hasSecondFactor` is resolved by calling
   `userRequiresSecondFactor` itself, so the screen and the login flow cannot give different answers
   without a test failing.

The owner's 2026-09-07 rule is to try to make it additive before reaching for the label. Here additive
was not only possible, it produced the more honest object: `enabled` keeps saying the true thing it
always said, and the field that answers "is this account protected" is named for that question.

**Not a break, so no label.** A caller reading `enabled` sees exactly what it saw before.

**No client exists** — see the preamble to this section.

### An entry's other reads withhold what its own read withholds (#5: F-047 to F-051)

| Surface                                            | Before                                                                               | After                                                                                                                                               |
| -------------------------------------------------- | ------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /admin/entries/{id}/effective`                | Walked the inheritance parents as the system and returned every field                | Parents are walked as the caller (one they may not open is not walked); fields they may not read are left out of `own`, `inherited` and `effective` |
| `GET /admin/entries/{id}/versions/{versionId}`     | `data` whole                                                                         | Fields the caller may not read are left out, as in the entry read                                                                                   |
| `POST /admin/entries/{id}/duplicate` with children | Children read as the system, so restricted ones were copied into the caller's drafts | A child the caller may not open is not copied, nor anything under it                                                                                |
| Creating an entry with `translationOf`             | Any id, in any organisation, was joined                                              | An id outside the caller's reach is **404** `entry.translation_source_not_found`                                                                    |
| Block create and update, rollback                  | A file was checked against the root organisation's library                           | It is checked against the entry's own organisation: its own files are accepted, the root's alone are refused                                        |

### Search matches and quotes only what the public may read (F-654)

No shape changes; what a search matches changes. A field whose assignment names a `readPermission`,
and a computed field that reads one (transitively), are withheld from every public entry read. The
search index (`entries.search_vector`) and the `/search` snippet were built from every value of
`data`, so the same reader could find an entry by a word in the withheld field and read it in the
snippet.

| Surface                                                     | Before                                                           | After                                                                                |
| ----------------------------------------------------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `GET /search/`                                              | matched every string in `data`; `snippet` drawn from every value | matches and quotes only the fields the public may read                               |
| `GET /content/{typeKey}?q=`                                 | matched every string in `data`                                   | matches only the fields the public may read                                          |
| Admin search (entries) and the entry list's search          | matched every string in `data`, for every operator               | the same index, so a restricted field is matched for no operator, whatever they hold |
| Setting or lifting a field's read permission or computation | the type's existing entries kept their old vectors until edited  | the type's vectors are rebuilt in the same transaction                               |

**`spec:diff` cannot see this.** The admin half is a loss of recall, accepted rather than given a
second, per-permission index: an operator who may read a restricted field opens the entry to see it,
and one who may not is no longer told by the search that it holds a word. The migration rebuilds the
vectors of every type that withholds or computes anything; see
`docs/upgrade-notes/search-index-public-fields.md`.

### A counted unit is held and sold by quantity (#8: F-092)

No shape changes; what a counted unit (`tracksQuantity`) does changes.

| Surface                                          | Before                                                  | After                                                                        |
| ------------------------------------------------ | ------------------------------------------------------- | ---------------------------------------------------------------------------- |
| A hold on a counted unit (cart, checkout, draft) | took the whole unit off sale; a second cart was refused | holds the line's quantity; refused only when fewer are free                  |
| A sale of a counted line                         | wrote −1 and sold the unit out, whatever the line said  | writes the line's quantity; sold out only when the count reaches nothing     |
| A cancellation, return or line removal           | +1                                                      | the line's quantity, and for serials the same pieces                         |
| A counted unit's `availability`                  | moved like a single piece                               | `sold` at nothing, `reserved` when all that is left is held, else `in_stock` |
| `GET /admin/reservations`, `quantity`            | always 1                                                | what the hold keeps                                                          |

A counted unit the old code left `sold` or `reserved` while stock remained is set right by its next
movement, hold or release; no migration rewrites it.

### Stocktakes, returns and warranties (#8: F-094, F-095, F-215)

| Surface                                        | Before                                             | After                                                       |
| ---------------------------------------------- | -------------------------------------------------- | ----------------------------------------------------------- |
| `POST /admin/inventory/stocktakes`             | a unit could be on two open counts                 | **409** `inventory.stocktake_unit_already_counted`          |
| A claim finalised with a damaged item          | one `written_off` movement: the stock fell twice   | `returned_in` then `written_off`: the ledger nets to nought |
| A claim finalised with a good item             | the movement was written, the unit stayed sold out | the unit is back `in_stock`                                 |
| `GET /admin/inventory/items/{serial}/warranty` | —                                                  | new: the registration on one piece, behind `inventory.view` |

### Editing a placed order: computed again, refused on a draft, one code at a time (#10: F-113 to F-115, F-123, F-200, F-508, F-637)

| Operation                                                                                                     | What changed                                                                                                                                                                                                                                                                                                                                           |
| ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `PUT /admin/orders/{id}/address`                                                                              | **Narrowed request.** `address: null` is a `400`. It was accepted, changed nothing, and mailed the customer a correction. The draft's own route still takes `null`                                                                                                                                                                                     |
| `POST /admin/orders/{id}/lines`, `DELETE /admin/orders/{id}/lines/{lineId}`, `PUT /admin/orders/{id}/address` | A draft answers `409 order_desk.edit_draft`. Use the draft routes, which hold the piece and check the version                                                                                                                                                                                                                                          |
| the same, and the coupon release                                                                              | **Change of meaning.** The order's money is computed again under the rules frozen on it. Net, VAT and every line's share move with the total, and a line leaves at the price agreed for it. Before, VAT stayed and net moved by the gross                                                                                                              |
| `POST /admin/orders/{id}/coupons/{code}/release`                                                              | An invoiced order answers `409 order_desk.edit_invoiced`. On the seeded graph the payment issues the invoice, so a **paid order no longer releases its code**. Each code of an order can be released, not the first only. `409 coupon.release_share_unknown` when the order carries several codes and was placed before each one's amount was recorded |
| `GET /admin/orders/{id}/edit-policy`                                                                          | A reopened order answers `mayEditAddress: true`; a draft answers `refusedBecause: order_desk.edit_draft`                                                                                                                                                                                                                                               |
| the close sweep                                                                                               | Counts its days from the last reopen when that is later than the finish                                                                                                                                                                                                                                                                                |

### An order acts on its own holds only (#8: F-090, F-091, F-124)

| Surface                                             | Before                                               | After                                                                                          |
| --------------------------------------------------- | ---------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Cancelling or abandoning an order                   | released any hold on its pieces, another buyer's too | releases the order's own holds                                                                 |
| A payment for an order that no longer holds a piece | sold the piece, taking it from whoever held it       | the order is paid; the piece stays with its holder; an order event `stock_unavailable_at_sale` |
| A sale with no hold                                 | left no record of which order it went to             | a `CONSUMED` hold names the order                                                              |
| Cancelling a paid order, removing a line            | restocked the piece's last sold item, any order's    | gives back what that order sold or holds                                                       |
| A hold under an order (draft or unpaid)             | released by the sweep at its own end                 | ends with the order: draft expiry, cancellation or sale                                        |
| `POST /admin/reservations/{id}/extend`              | extended a hold released in between                  | **409** `order_desk.hold_not_active`                                                           |
| `POST /admin/reservations/{id}/release`             | released every hold on the piece                     | releases that hold                                                                             |

No shape changed. An operator reads the new order event in the order's history and refunds or
finds the piece.

### A sale names its piece, and a finalised order's hold has no date of its own (#8: F-214, F-091, F-093)

| Surface                                                          | Before                                                  | After                                                         |
| ---------------------------------------------------------------- | ------------------------------------------------------- | ------------------------------------------------------------- |
| A serial-tracked sale                                            | the order line named no piece: a warranty never matched | the line's `inventoryItemId` is the piece sold                |
| `POST /admin/reservations/{id}/extend`, a finalised order's hold | extended a date nothing acted on                        | **409** `order_desk.hold_ends_with_order`                     |
| `POST /admin/reservations/{id}/extend`, a draft's hold           | the draft could expire before the extended hold         | the draft's `expiresAt` moves with the hold                   |
| The expiring-hold notice                                         | announced a finalised order's hold                      | only holds that end on their own date: a cart's and a draft's |

### `POST /auth/password` accepts the answer to its own challenge (#841)

| Surface               | Change                                                  | Rule                              |
| --------------------- | ------------------------------------------------------- | --------------------------------- |
| `POST /auth/password` | `powPrefix`, `powSolution`, `captchaToken` now accepted | `request-property-added-optional` |

**Additive, and the gate says so in as many words** — `spec:diff` reports three
`request-property-added-optional` and no breaking changes. A caller sending the old two-property body
is unaffected; that is the whole test for additive.

**What changed** is that the endpoint can now be answered. It raised a proof-of-work challenge after
`powAfterFailures` failures (3 by default) and the body was `additionalProperties: false` with exactly
two properties — so the only request that could satisfy the challenge was a `400 REQUEST_VALIDATION`.
Three wrong guesses from one address disabled the **correct** password for the rest of the window, for
anybody who knew the identifier. The service has taken all three fields since M34 T34.4b and the admin
body has declared them since T20.12; the customer body and controller were the gap.

**🔴 The comparator gained a rule in the same commit.** An optional new request property used to be
skipped in silence, so this endpoint came back as _"unclassified — review by hand"_ and a person
reviewed by hand what the tool already knew. `docs/api-versioning.md` invites exactly that fix where
"unclassified" describes something with a real answer, and this was one.

**No client exists** — see the preamble to this section.

### A state change that lost a race answers `409` instead of landing on top of the winner (#1079)

| Surface                              | Status | Rule                    |
| ------------------------------------ | ------ | ----------------------- |
| `PATCH /admin/orders/{id}/status`    | `409`  | _(not oasdiff-visible)_ |
| `POST /admin/claims/{id}/transition` | `409`  | _(not oasdiff-visible)_ |
| `POST /me/returns/{id}/cancel`       | `409`  | _(not oasdiff-visible)_ |

**No specification changed** — all three already declare `409`, and an illegal move has always been
one. The message keys `order.state_moved` and `claim.state_moved` are new, in `en` and `fa`, but the
error envelope's shape is unchanged and no enum lists them.

**What changed** is which move is illegal. The runner resolved the legal transitions from the state
it had read, ran the effects, and wrote the new state last — so two operators moving one order at the
same moment both found their move legal, both ran their effects, and the second write replaced the
first. The order ended in one state having done the work of two. The move is now claimed with the
state it came from in the `WHERE`, **before** the effects run, so a loser refuses without doing them.

**Not listed as a break.** The `200` a loser used to receive was for a transition its own workflow
forbade from the state the order was actually in. A client handling the sequential `409` handles this.

**No client exists** — see the preamble to this section.

### A download link is spent by the write, so a raced second `GET` answers `410` (#1081)

| Surface                                | Status | Rule                    |
| -------------------------------------- | ------ | ----------------------- |
| `GET /me/data-export/{token}/download` | `410`  | _(not oasdiff-visible)_ |

**No specification changed** — `410` with `account.export_already_collected` was already the answer
for a link that had been used, and it carries the same `DataExportReplayed` audit row it always did.

**What changed** is that "used" is now decided by the write. `collectedAt` was read in one statement
and stamped in another, so two requests arriving together both saw `null` and both received one
person's complete personal data. The claim also moved **above** the storage fetch: a loser no longer
pulls the bundle out of storage in order to be told it may not have it.

**`BUILDING` is not observable.** #1081 added a fourth `DataExportStatus` so the worker's claim has
somewhere to put the row, and `describe()` maps it to `"PENDING"` — the enum in the response schema is
unchanged, which the gate confirms. It is an internal state with a public name it does not use.

**No client exists** — see the preamble to this section.

### Withdrawing an invitation that was accepted at the same moment answers `409` (#1082)

| Surface                                                       | Status | Rule                    |
| ------------------------------------------------------------- | ------ | ----------------------- |
| `DELETE /admin/organizations/{id}/invitations/{invitationId}` | `409`  | _(not oasdiff-visible)_ |

**No specification changed** — `409` with `organization.invitation_already_accepted` was already the
documented answer, and an already-revoked invitation still answers `200` with the row.

**What changed** is that the two state pre-checks were **deleted** rather than moved. They read
`acceptedAt` and `revokedAt` a statement before the write, so an invitation accepted and revoked at
the same moment did both: the accept stamped `acceptedAt` and the revoke wrote `revokedAt` over the
top, leaving a membership whose invitation says it was withdrawn. The organisation-bound read stays,
because the `404` is a question about the address rather than about the row's state.

**The rest of #1082 has no surface.** Seven of its eight sites are reached by workers, jobs and
services with no route: the translation and link-check runners, the invoice render queue, stocktake
completion, `holdItem`/`moveItem` (no caller in `src/` at all yet), and `subscription.transition` —
whose new key `membership.subscription_moved` is therefore unreachable from the API today. When a
route reaches one of them, its refusal is new to that route's contract and belongs in this file.

**No client exists** — see the preamble to this section.

### A mandate charged while it was being revoked cannot write over the revocation (#1080)

| Surface | Status | Rule |
| ------- | ------ | ---- |
| _none_  | —      | —    |

**Recorded with no surface, deliberately.** `chargeMandate` is reached by the renewal path and not by
any route — there is no endpoint that charges a card on demand. The repair is still a behaviour
change worth a row: the card was checked `ACTIVE`, the **gateway** was called, and the result written
afterwards, which is the widest window in the codebase and it is on money. A decline arriving after a
revocation used to overwrite it, putting the card back into a state the holder had cancelled.

This row exists so the entry is already here the day a route reaches it, rather than being argued
then. **No client exists** — see the preamble to this section.

### A concurrent demotion of the last administrators answers `409` instead of succeeding (#1078)

| Surface                                  | Status | Rule                    |
| ---------------------------------------- | ------ | ----------------------- |
| `PATCH /admin/users/{id}` (role, status) | `409`  | _(not oasdiff-visible)_ |
| `DELETE /admin/users/{id}`               | `409`  | _(not oasdiff-visible)_ |
| `PUT /admin/roles/{id}/capabilities`     | `409`  | _(not oasdiff-visible)_ |
| `PUT /admin/users/{id}/roles`            | `409`  | _(not oasdiff-visible)_ |

**No specification changed and the gate agrees** — `spec:diff` prints _"No contract changes"_. `409`
with `user.last_admin`, `user.last_instance_admin` or `role.would_lock_the_instance_out` was already
the documented answer on every one of these; the route's contract has always said the last
administrator cannot be removed.

**What changed** is that the refusal now also happens when two operators act at the same moment.
Before, each one counted the administrators independently, each found enough, and both writes landed
— so a caller could be told `200` for a removal the contract forbids, and the instance was left with
nobody able to undo it.

**Not listed as a break, and the distinction is worth stating** rather than assumed. A caller who
previously received `200` may now receive `409`, which has the shape of a break. It is not one: the
`200` was never promised. It was the defect — the endpoint answering success for an operation its own
documented rule refuses. A client that handled `409` from the sequential case already handles this;
a client that did not was relying on a race.

**No client exists** — see the preamble to this section.

### A checkout that no longer holds its pieces answers `409` instead of creating an order (#1083)

| Surface          | Status | Rule                    |
| ---------------- | ------ | ----------------------- |
| `POST /checkout` | `409`  | _(not oasdiff-visible)_ |

**No specification changed** — `409` with `checkout.piece_unavailable` was already the documented
answer for a piece somebody else is holding, and that is exactly what a piece taken by another
checkout now is.

**What changed** is that a checkout which reaches its claim after another has taken the cart's holds
is refused, where before it created an order. #863 made the cart's holds the thing a checkout
claims, and the claim was an enumeration over the ids read a moment earlier: an empty list claimed
nothing and the order committed. The endpoint now requires that every piece the checkout needs is
still held by this cart.

**Not listed as a break.** A caller who previously received `201` was receiving a second order for a
one-of-one piece — the defect, not a promise. There is nothing a client could have built on it that
was not already broken at the point the two orders were reconciled.

**No client exists** — see the preamble to this section.

### A coupon use is spent from the moment the order exists, not from the moment it is paid (wave 3, #829)

| Surface          | Field | Rule                    |
| ---------------- | ----- | ----------------------- |
| `POST /checkout` | —     | _(not oasdiff-visible)_ |

**The gate cannot see this one either.** No path, status, field or enum moved: `409` with
`coupon.usage_limit_reached` was already a documented answer, because the cap was already meant to
be enforced. What changed is **when** a use is counted — and `spec:diff` compares shapes, not
meanings.

**What changed.** The caps counted PAID orders, so a checkout in flight consumed nothing and two
concurrent redemptions of the last use both succeeded (#829). They are counted from a ledger row
claimed under the rulebook's row lock now, and a row is `HELD` from the moment the order is created.

| situation                                           | before              | after                      |
| --------------------------------------------------- | ------------------- | -------------------------- |
| two concurrent redemptions of the last use          | **both admit**      | one admits, one `409`      |
| a second redemption while the first order is unpaid | admits              | **`409`** until it expires |
| a redemption after the first order is cancelled     | admits              | admits (unchanged)         |
| a code deleted and re-created with the same string  | keeps the old count | **starts at zero**         |

**Why it could not be made additive.** The second row is the cost of the first. "At most N" cannot
be a unique constraint — an N+1st row duplicates nothing — so the claim has to be a real row taken
before payment, and a row taken before payment is a use somebody else cannot have. Leaving unpaid
orders uncounted would leave the race exactly where it was.

**What bounds it.** `cancel_unpaid` now carries `auto_after_minutes = 2880`, the same 48-hour window
as `DEFAULT_RESERVE_TTL_HOURS`, so an abandoned checkout releases its claim on the same clock that
puts its pieces back on the shelf. Without that the first row's fix would make a single-use campaign
die on its first abandoned tab.

**The fourth row is a second, smaller change.** The count used to be by code STRING, so deleting a
code and re-creating it inherited every redemption ever made against the old one. It is keyed on the
row now. An operator who deletes a code means to delete it.

**What a caller has to do.** Nothing. A storefront already handles `409` from `/checkout`; it will
simply see it in a case where the cap was previously not enforced at all. **No client exists** — see
the preamble to this section.

### A lost race answers what the route documents, instead of `500` (wave 3, #842, #808)

| Surface                                             | Status | Rule                    |
| --------------------------------------------------- | ------ | ----------------------- |
| `DELETE /admin/{coupons,campaigns,shipping/*}/{id}` | `404`  | _(not oasdiff-visible)_ |
| `POST /admin/{campaigns,organizations}`             | `409`  | _(not oasdiff-visible)_ |
| `PATCH /admin/organizations/{id}`                   | `409`  | _(not oasdiff-visible)_ |
| `PUT /admin/dashboard/layout`                       | `200`  | _(not oasdiff-visible)_ |

**Not a break, and here for the opposite reason.** Nothing in the specification changed: these
statuses were always the documented answers and the `500` was never one. The row exists because the
observable behaviour of every one of these endpoints changed under concurrency, and a reader
comparing two releases would otherwise find no record of it.

A caller that retried on `500` will now get a deterministic `404` or `409` and should stop retrying;
that is the only adjustment, and it is in the direction of less work.

### `POST /newsletter/subscribe` answers `pending` where it used to answer `subscribed` (wave 3, #909, #908)

| Surface                      | Field    | Rule                    |
| ---------------------------- | -------- | ----------------------- |
| `POST /newsletter/subscribe` | `status` | _(not oasdiff-visible)_ |

**The gate will not catch this one, which is why it is here.** The response schema is unchanged:
`status` was already `"pending" | "subscribed"` and still is. What changed is WHICH value an
unauthenticated caller gets, and `spec:diff` compares shapes, not meanings. A contract change the
tooling cannot see is exactly the kind that has to be written down by hand.

**What changed.** The branch used to be chosen by whether the ADDRESS had an account. It is now
chosen by whether the CALLER is that account:

| request                                  | before       | after                    |
| ---------------------------------------- | ------------ | ------------------------ |
| signed-in owner of the address           | `subscribed` | `subscribed` (unchanged) |
| anyone else, address has an account      | `subscribed` | **`pending`**            |
| anyone else, address already on the list | `subscribed` | **`pending`**            |
| anyone else, unknown address             | `pending`    | `pending` (unchanged)    |

**Why it could not be made additive.** There is no second field to add: the whole point is that the
answer must carry **no** information about the address, and any additive shape that preserved the
old value for strangers would preserve the leak. #908 is the leak — an endpoint that tells anyone
whether a given address has an account here — and #909 is what the same branch was used for, which
was restoring a withdrawn marketing consent on a stranger's say-so.

**What a caller has to do.** Nothing, if it renders the two statuses as "you're on the list" and
"check your email". A caller that infers account existence from `subscribed` was reading an oracle
and should stop.

**Is there a client?** No. At the time of writing nothing consumes this API — see the note above
this section. The storefront footer form will be written against the new behaviour.

**The one accepted cost**, recorded so it is a decision rather than a surprise: an anonymous
visitor re-subscribing an address that is already subscribed is told to check their email and
receives none, because mailing a fresh confirmation link to somebody already subscribed is how this
endpoint becomes a way to send mail to a victim on demand. The owner, signed in, still gets
`subscribed` immediately.

### The order desk is told whether its gateway can refund, before it offers the action (#736)

| Surface                            | Change                                   | Rule                      |
| ---------------------------------- | ---------------------------------------- | ------------------------- |
| `GET /admin/orders/{id}`           | 200 also returns `order.refundSupported` | `response-property-added` |
| `POST /admin/orders/{id}/handover` | 200 also returns `order.refundSupported` | `response-property-added` |

**Additive**, and `spec:diff` agrees. Operator-only: it is on `adminOrderSchema`, not `orderSchema`,
on the same reasoning as `handedOverTo` beside it — a fact about the shop's plumbing, which a
customer told "this cannot be refunded" would read as a decision about their order.

**What it answers, and what it does not.** Whether the gateway that took _this_ payment can reverse
it. Not "may this order be refunded", which also depends on the payment having settled and not
already been reversed — those are the `refunded` transition's own guards, they answer with a reason,
and folding them together would give the desk a boolean that says no for three causes with no way to
tell an operator which.

**`supportsRefund` on the payment port defaults to `true`**, unlike every other flag there.
`refund` is mandatory on the port, so every provider that ever existed could do it and an absent
flag has to keep meaning yes; `supportsMandates` and `supportsReturn` are optional capabilities
where absent means no. A default that quietly turned every existing gateway's refund off would be a
far worse failure than the one this closes. **ZarinPal declares `false`** — it documents a
thirty-minute reverse and no refund at all.

🔒 **The flag is a courtesy to the caller, never the enforcement.** `refund` still throws, a refund
attempted anyway is still refused and still recorded as a `FAILED` attempt with its reason, and the
claim is still released. `test/endpoint/_meta/provider-capability-flags.test.ts` pins that every
capability on this port has a reader outside the adapters **and** that every `providerSupports*`
helper has a caller — the failure `supportsCurrency` had for four milestones, and the same failure
one level further out.

**No client exists** — see the preamble to this section.

### A public membership shelf, and it does not serve the operator's projection (#1043)

| Surface                 | Change     | Rule             |
| ----------------------- | ---------- | ---------------- |
| `GET /membership/plans` | a new path | `api-path-added` |

**Additive**, and `spec:diff` agrees. Recorded because of what the endpoint deliberately does _not_
carry, which is a contract decision somebody will otherwise re-open.

`listPublicPlans` had no caller anywhere in `src/`, so T48.1a AC 6's public half was satisfied by a
function nothing could reach. Wiring it up naively would have published the **operator's**
`PlanView`: `entitlements` (the shop's internal permission vocabulary), `customerGroupId` (its
segmentation), and its category and activity flags. The service returns a `PublicPlanView` now and
the response schema declares only those fields.

**No price.** A plan carries `productEntryId` and not an amount. A price belongs to the entry,
resolved against a currency, a customer group and the shop's tax behaviour, and `/catalog` answers
that with the whole context; answering it again here would be two answers to one question.
`productEntryId: null` means a plan that exists only to be granted.

**Anonymous, and `Cache-Control: public`.** The response cannot vary by viewer — the service takes
an organisation and nothing else — which is what makes the cache header safe. If per-group
visibility ever arrives, the auth hook, a `Vary` and the header change together; splitting them is
what makes the leak.

**Unpaginated**, with the reason in `list-pagination-contract.test.ts`: it is a shelf, bounded by
how many plans an operator has written, and a storefront renders all of it so a customer can
compare tiers. The operator's own catalogue is where a long list is read and is paginated.

**No client exists** — see the preamble to this section.

### Two new endpoints, and one optional flag, wire the stored-card surface up (#891)

| Surface                        | Change                                          | Rule                              |
| ------------------------------ | ----------------------------------------------- | --------------------------------- |
| `POST /me/payment-cards/setup` | a new path                                      | `api-path-added`                  |
| `POST /me/payment-cards`       | a new operation                                 | `api-operation-added`             |
| `POST /checkout/{orderId}/pay` | a new **optional** request property `storeCard` | `request-property-added-optional` |

**Additive, and `spec:diff` agrees** — all three land in the informational section. Recorded here
anyway because the `storeCard` flag is the kind of addition that is additive in the specification
and load-bearing in the product, and because one of them was very nearly a break.

🔴 **The near-break.** `POST /checkout/{orderId}/pay` took **no body at all**. Declaring
`body: { type: "object", … }` on it makes an absent body a `400 REQUEST_VALIDATION` with
`details.fields._: "Must be of type object."` — so adding an _optional_ flag would have broken
every existing client, which all send none. The schema is `type: ["object", "null"]` for that
reason, and a scenario posts no body at all and asserts a 200.

**What the flag does, and why it has to be on the START.** A gateway records the customer's
agreement to be charged off-session on the authorisation itself — Stripe's `setup_future_usage` —
and the later renewal claims its exemption under that record. Nothing added after the money moves
can stand in for it. Sending it is ignored for a guest order, a gateway that cannot hold a stored
card, and an order with no membership plan on it.

**It does NOT arm automatic renewal.** Agreeing that we may keep the card and agreeing that we may
charge it every month are two consents. The second is given at
`POST /me/memberships/{id}/auto-renew`, which since #890 requires exactly the ACTIVE mandate the
first one creates.

**🔒 What the new endpoints hand out.** `.../setup` returns a gateway setup authority — a client
secret. It carries no money, it is bound to a setup the gateway created for this account, and it is
useless to anyone who cannot complete the gateway's own card form. No card data reaches this API at
any point: the customer types the number on the gateway's side, and `POST /me/payment-cards` reads
the token back _from the gateway_ rather than accepting one from the browser. The provider token —
the entire standing authorisation to charge somebody — is never in a response, asserted over the
whole serialised body.

**No client exists** — see the preamble to this section.

### Arming automatic renewal needs a card that can be charged, not merely a card (#890)

| Surface                                | Status | Rule                    |
| -------------------------------------- | ------ | ----------------------- |
| `POST /me/memberships/{id}/auto-renew` | `409`  | _(not oasdiff-visible)_ |

**No specification changed.** The route already declares `409`, and the message key
`membership.auto_renew_needs_card` is the one it already answered for a membership with no card at
all — deliberately the same answer, because from the customer's side "we have no usable card for
this" is one fact and naming which of the two gives them nothing to act on.

**What changed** is which memberships have a card. Revoking a stored card detached it only from
subscriptions whose `autoRenew` was already **true**; one with renewal off kept `mandateId`
pointing at a card the gateway had released. The guard on arming renewal asked whether that pointer
was non-null — the same rule the check constraint encodes — so the customer could switch renewal
back on against it. Three surfaces then disagreed about one row: the toggle said it would renew,
`GET /me/memberships/{id}/next-charge` answered all-null, which its own description defines as
"nothing will be charged", and the renewal sweep claimed the row and failed on it every run.

The detach no longer filters on `autoRenew`, `setAutoRenew` requires an `ACTIVE` mandate, and
`attemptRenewal` skips a subscription whose mandate cannot be charged.

**Not listed as a break.** The `200` this used to return armed renewal against a card that would be
refused, on a membership whose own "next charge" screen said nothing was due — so the request never
did what its success implied. A client handling the existing `409` for "no card" handles this
unchanged.

**No client exists** — see the preamble to this section.

### A settlement a person caused is refused when the workflow gates it, and names them when it does not (#987)

| Surface                                          | Status | Rule                    |
| ------------------------------------------------ | ------ | ----------------------- |
| `POST /admin/payments/transactions/{id}/confirm` | `403`  | _(not oasdiff-visible)_ |
| `POST /admin/orders/{id}/payments`               | `403`  | _(not oasdiff-visible)_ |
| `POST /admin/bulk/orders` (`advance`)            | `200`  | _(not oasdiff-visible)_ |

**No specification changed.** All three already declare their statuses; the bulk runner has always
answered `200` with per-record failures in `results`. Two response schemas gained nothing, and no
enum moved: the two new `AuditAction` values are constants in a TypeScript object, not a contract.

**What changed** is which move is permitted, and by whom.

`permitted()` returns `null` for `{ kind: "system" }` before it reads anything, so a system actor
written where a person is present skips the workflow's `allowAdmin` and its `requiredCapability`
entirely. #930 closed that on `PATCH /admin/orders/{id}/status`; #987 named the offline receipt
desk; the `driveOrderToPaid` census found two more that no issue named. All four now pass a named
actor — `operator` where the workflow chose the state and a person caused the move, `admin` where a
person picked the state off a list.

Three consequences a client could observe:

1. **A shop that gates the settling transition** — `settle_payment.requiredCapability`, which is
   data and which the default workflow leaves null — now refuses an operator who lacks that
   capability with `403 order.transition_capability_required`. It used to succeed. On a default
   install nothing changes.
2. **Bulk `orders:advance` to a state the workflow marks `allowAdmin: false`** now fails that
   record with `order.transition_not_manual`, where it used to succeed. In the seeded workflow that
   is exactly one destination: `paid`. An operator could move an order to paid in bulk — running
   the stock commit, the coupon count and the customer's receipt — through the one route that
   passed no actor at all, while the single-order route beside it had refused since #930.
3. **`OrderEvent.metadata.actor`** reads `"operator"` on these paths where it read `"system"`, and
   carries `adminUserId`. Anything reading the event's actor as a closed set of three sees a
   fourth. The gateway webhook still reads `"system"`, asserted as a control.

**Listed as a break for (2), and not for (1) or (3).** (2) removes a capability that existed — even
though it was a bypass of the shop's own rule, a client automating bulk settlement was relying on
it, and "we took away a thing that worked" is the test, not "it should never have worked". (1)
cannot fire on any workflow that does not opt into it. (3) widens an open string field.

**No client exists** — see the preamble to this section.

### `jsonl` and `json` added to the export format enums (M57, #377)

| Surface                                                                             | Enum                    | Rule                  |
| ----------------------------------------------------------------------------------- | ----------------------- | --------------------- |
| `GET /admin/exports/`                                                               | `definitions[].formats` | `response-enum-added` |
| `POST /admin/exports/` · `GET /admin/exports/jobs` · `GET /admin/exports/jobs/{id}` | `job.format`            | `response-enum-added` |

The request enum on `POST /admin/exports/` gained the same two values and is **not** breaking —
a request that was valid before still is.

**Why it could not be made additive.** Step 2 above is the usual answer and it does not exist here:
the value a job reports its format in is one field, and a second field beside it saying the same
thing in a wider vocabulary would leave two sources for one fact — a client reading the old one
would be told `CSV` about a JSONL file. The break is that a client which exhaustively switches on
the format now meets a value it has never seen. That is real, and it is the smaller harm.

**What a caller has to do.** Treat the format as an opaque string, or add the two arms. A caller
that only ever asks for `csv`/`xlsx` never receives the new values, because the format on a job is
the one that was requested — so the exposure is limited to clients rendering _somebody else's_
jobs in a shared list.

**The values, written down here on purpose.** After the change the enums are exactly:

| enum                                  | values                         |
| ------------------------------------- | ------------------------------ |
| `definitions[].formats` (response)    | `csv`, `xlsx`, `jsonl`, `json` |
| `job.format` (response)               | `CSV`, `XLSX`, `JSONL`, `JSON` |
| `format` on the create body (request) | `csv`, `xlsx`, `jsonl`, `json` |

They are listed because the only other place this fact lives is
`src/models/export/export.schemas.ts`, and that file was edited by two lanes in the same round. A
conflict resolution is exactly where one region of a file survives and another is dropped — and if
the RESPONSE enum were the half that went, the change would silently become non-breaking while the
merge request kept its `breaking-change` label. **A label that is wrong in the direction that looks
safe is the worst way for a label to be wrong.**

Reading is the fallback, not the guard. `test/integration/transfer-json-formats.test.ts` asserts each
of these enums **at its own path in the generated document**, per surface, so losing one half fails
the build naming which one. It did not always: the first version searched the whole spec for the
string `"csv","xlsx","jsonl","json"`, which appears in the request enum too — so dropping the
response half alone would have left it green. That was verified by doing it.

### An explicit `columns` request now returns the exporter's file order (M57, #376)

Not a schema change, so the OpenAPI gate is silent about it — and that silence is the reason it is
written here. `POST /admin/exports/` with an explicit `columns` list used to produce the file in the
order the caller typed; since T57.7 it produces the exporter's own order, filtered by the requested
set.

**Why.** A preset and a hand-typed request naming the same three columns would otherwise produce two
files with different headers, and a downstream reader that indexes by position breaks on whichever
one it did not see first. One file order, always.

**What a caller has to do.** Read by header name rather than by position — which the CSV and XLSX
headers, and the JSON/JSONL object keys, all support. A caller that already does is unaffected.

**How it surfaced.** The M42 assertion that pinned the old behaviour
(`src/services/export/gate.test.ts`) was left standing when the behaviour changed, so the suite went
red one task later rather than at the change. It is now inverted, with the reason next to it.

### `translation_review:manage` added to the capability enums (M61, #453)

| Surface                                                                  | Enum                   | Rule                                 |
| ------------------------------------------------------------------------ | ---------------------- | ------------------------------------ |
| `POST /admin/auth/login` · `GET /admin/auth/me` · `PATCH /admin/auth/me` | `admin.capabilities[]` | `response-property-enum-value-added` |

The same value on the REQUEST enums of `POST /admin/roles` and
`PUT /admin/roles/{id}/capabilities` is **not** breaking — a request that was valid
before still is. Only the response half is, and for the M57 reason: a client that
switches exhaustively over the capabilities it knows now meets one it has never seen.

**This is the second entry for this field in one round, deliberately.** !124 (R7-A,
#691) widened the same `admin.capabilities[]` enum by two values on the same three
surfaces and merged with the same label earlier the same day. Two labelled breaks on
one field in one round is not drift: this enum grows whenever a capability is added,
which is what a capability system is for, and every addition is breaking under
`response-property-enum-value-added` no matter how ordinary it is. The rows are kept
separate rather than merged because each names the value it added and the milestone
that added it — a reader asking "when did my client start seeing this string" needs
the row, not the total. If a third arrives, expect the same shape again and resist
the urge to generalise these into one paragraph that names no values.

**Why it could not be made additive.** Step 2 does not exist here, and for a sharper
reason than the export formats. `capabilities[]` is the answer to "what may this
operator do"; a second field beside it listing _additional_ capabilities would leave
two sources for one fact and every reader would have to union them or be quietly
wrong. Worse, the failure would be silent and in the permissive direction — an admin
UI reading only the old field would hide a control the operator legitimately holds,
which reads as a missing feature rather than as a version skew. The single list is
the contract.

**What a caller has to do.** Treat a capability as an opaque string and ignore ones
it does not recognise, which is what the array's shape already asks for. A client
that renders a checklist of known capabilities simply omits this one until it is
taught it; no client breaks by receiving it unless it validates against a closed set.

### Four cost and stocktake capabilities added to the same enums (M67, #247 · #249)

| Surface                                                                  | Enum                   | Rule                                 |
| ------------------------------------------------------------------------ | ---------------------- | ------------------------------------ |
| `POST /admin/auth/login` · `GET /admin/auth/me` · `PATCH /admin/auth/me` | `admin.capabilities[]` | `response-property-enum-value-added` |

The values, named as the row above insists they be: **`inventory_cost:manage`**,
**`costing_policy:manage`**, **`stocktake:manage`** and **`stocktake_review:manage`**.
The same four on the REQUEST enums of `POST /admin/roles` and
`PUT /admin/roles/{id}/capabilities` are **not** breaking, for the reason given twice
above.

This is the third entry for this field, and it is the shape the M61 row predicted. It
is also the first one that was not a choice: `inventory_cost` and `stocktake` were
declared in the catalogue by this milestone and expanded to by **no capability at
all**, which is #691 — `commerce.margin` answered 403 to every actor including a
super-admin, and the reports endpoint being generic (`/reports/:key`) meant the route
scanner in `permission-reachability.test.ts` could not see the gate. Making the
permissions grantable is the fix, and widening this enum is what making a permission
grantable IS.

**Why it could not be made additive.** The M61 row's answer holds unchanged — the
single list is the contract, and a second field beside it would leave two sources for
one fact and fail silently in the permissive direction. The only other way to avoid
the widening would be to leave the permissions ungrantable, which is the defect.

**A client exists? No.** As of 2026-09-08 nothing consumes this API — no panel, no
storefront, no third party — so this break cost the paperwork and nothing else.

**The value, written down here on purpose:** `translation_review:manage`. Held by
`developer` and `super_admin`, granted by migration
`20260905200600_grant_translation_review_capability`, and deliberately NOT given to
editors — the whole point of T61.7 is that the person who ran a machine translation
is not the person who approves it.

**What stops the enum vanishing while the label stays.** M57's entry warns that a
conflict resolution can drop the response half of an enum and leave the merge request
labelled for a break that no longer exists — a label wrong in the direction that
looks safe. That cannot happen the same way here, and the reason is structural rather
than vigilant: there is exactly ONE source, `CAPABILITIES` in
`src/services/authz/capabilities.ts`, from which both the generated spec enum and the
role grants derive. `test/unit/system-roles.test.ts` reads that constant and refuses
any role spec the shipped migrations do not back, so deleting the value fails the
suite naming the role, not the spec. One source with a migration-backed pin is a
better guard than two literals and a test that reads them.

### 🔴 NOT a break: a required property of a new OPTIONAL object (M59, #403)

**The label on this merge request does not record a break. It records a defect in the rule**, filed
as **#744**, and this entry exists so nobody six months from now reads the boolean and believes the
API broke.

| Surface                                                              | Fields reported                                             | Rule                              |
| -------------------------------------------------------------------- | ----------------------------------------------------------- | --------------------------------- |
| `POST /admin/report-schedules/` · `PUT /admin/report-schedules/{id}` | `anomalyRule.metric` · `.comparison` · `.band` · `.reAlert` | `request-property-added-required` |

T59.3 adds an **optional** `anomalyRule` to the two schedule write bodies. Its four inner properties
are required _within it_ — a band with no edges can never fire, a rule naming no metric watches
nothing — and #530's per-part validation is exactly where that belongs.

**Why it is not breaking.** `anomalyRule` is absent from the body's top-level `required`:

```
top-level required: ['name', 'reportKey', 'cadence', 'recipientIds']
anomalyRule required: ['metric', 'comparison', 'band', 'reAlert']
```

A caller that omits it is unaffected, and a caller that sends it could not have done so before,
because the object did not exist. There is no request that was valid before and is not now — which
is the whole definition of the rule being applied.

**Why the rule says otherwise.** `lib.ts:309` flattens the body to dotted paths and asks whether each
newly-appeared path is required. `a.required` is built per object, so `anomalyRule.band` is required
_inside `anomalyRule`_ and nothing asks whether an **ancestor** on that path is optional. The fix in
#744 is to walk the dotted path and skip a field with any optional ancestor;
`request-property-became-required` needs it for the same reason.

**Why it was not fixed here.** `scripts/spec-diff/lib.ts` classifies every lane's API surface, and a
feature lane changing what "breaking" means for four other lanes mid-round is the change that should
be one commit by the coordinator rather than five. Every optional nested request object added from
here on hits this, so it will recur until #744 lands.

**Why weakening the schema was rejected as the cheaper route.** Dropping `required` from
`anomalyRule` would silence the gate and would also let `{"anomalyRule": {}}` past the schema to be
caught only by `validateAnomalyRule`. The runtime guard does refuse it — but moving a contract out of
the contract to satisfy a linter is the wrong direction, and #530 exists because that trade was taken
too often.

### `GROUP` added to the spec-key type enum (M58, #193)

| Surface                                                                                                                                                                                                                                          | Enum                                                           | Rule                                 |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------- | ------------------------------------ |
| `GET /admin/spec-forms/{id}` · `PATCH /admin/spec-forms/{id}/groups/reorder` · `PATCH .../keys/reorder` · `PUT .../translations/{locale}` (both) · `POST .../groups` · `PATCH .../groups/{groupId}` · `POST .../keys` · `PATCH .../keys/{keyId}` | `key.type` / `group.keys[].type` / `form.groups[].keys[].type` | `response-property-enum-value-added` |

Nine endpoints, one enum, one value. The same value on the REQUEST enums of
`POST /admin/spec-forms/{id}/groups/{groupId}/keys` and its PATCH is **not** breaking — a request
that was valid before still is.

**This break should have happened in M35, and the three-milestone delay is the interesting part.**
M35 T35.2b widened the shared field registry so that `group` is accepted on exactly two surfaces,
`content` and `spec`. It never widened `SPEC_KEY_TYPES` in `src/models/spec/spec.schemas.ts`, so the
one type that milestone added to the spec surface could not be written through the API and could not
appear in a response. The enum value was declared and unreachable, which is why no gate reported it:
**a contract diff sees reachability, not intent.** T58.4 needed a spec key that holds members, tried
the obvious thing first, and got a 400 from the request schema. Making it reachable is what the gate
is now reporting — the break is three milestones old and is being taken today.

**Why it could not be made additive.** Step 2 above does not exist here, for the M57 and M61 reason
in its sharpest form: a spec key's `type` is the answer to "what is this key", and a second field
beside it naming a wider vocabulary would leave two sources for one fact. A client reading the old
one would be told `TEXT` about a key that holds sub-fields, and would then render a text input over
a group — silently, and in the direction that looks like working software.

**What a caller has to do.** Treat the type as an opaque string, or add the arm. Exposure is narrow:
`GROUP` appears only on a spec form somebody has deliberately configured with one, so a client
breaks on it the day an operator uses the feature, not the day this merges.

**The value, written down here on purpose:** `GROUP`. After the change `SPEC_KEY_TYPES` is exactly
`TEXT`, `TEXTAREA`, `BOOLEAN`, `NUMBER`, `SELECT`, `MULTISELECT`, `GROUP`.

**What stops the enum vanishing while the label stays.** M57's entry warns that a conflict
resolution can drop the response half of an enum and leave a merge request labelled for a break that
no longer exists. That cannot happen the same way here, structurally rather than vigilantly: there is
exactly ONE `SPEC_KEY_TYPES` constant, and both the response schema (`specKeySchema`) and the request
body (`createKeyBodySchema`) read it — the two halves cannot part company because they are not two
literals. On top of that, `test/integration/field-sets.test.ts` POSTs a `GROUP` key through the real
route and asserts the members that land in its config, so deleting the value fails the suite with a
400 naming the request, not with a quietly narrower document.

### `impersonation_readonly:manage` added to the capability enums (M64, #170)

| Surface                                                                  | Enum                   | Rule                                 |
| ------------------------------------------------------------------------ | ---------------------- | ------------------------------------ |
| `POST /admin/auth/login` · `GET /admin/auth/me` · `PATCH /admin/auth/me` | `admin.capabilities[]` | `response-property-enum-value-added` |

**The third entry for this field, and it is the same shape as the second.** The row above
says: expect this again, and resist the urge to generalise these into one paragraph that
names no values. So this one names its value and its milestone, like the two before it.
`admin.capabilities[]` grows whenever a capability is added, which is what a capability
system is for, and every addition is breaking under `response-property-enum-value-added`
however ordinary it is.

The same value on the REQUEST enums of `POST /admin/roles` and
`PUT /admin/roles/{id}/capabilities` is **not** breaking — a request that was valid before
still is.

**Why it could not be made additive.** The reasoning of the row above holds unchanged:
`capabilities[]` is the answer to "what may this operator do", and a second field beside
it listing additional capabilities would leave two sources for one fact, failing silently
in the permissive direction. There is nothing this milestone could have done differently:
the alternative was not adding the capability, and the capability IS the feature — the
whole of T64.1's D64.2a is that "may enter an account" and "may change it" stop being one
right, which cannot be expressed without a second grant.

**What stops the value vanishing while the label stays.** `capabilities.ts` declares it in
`CAPABILITIES`, and three tests read that list rather than a literal:
`developer-capabilities.test.ts` asserts the developer and unassigned sets are disjoint
subsets of it, `system-roles.test.ts` compares every seeded role's grants against the
shipped migrations, and `catalog.test.ts` refuses a capability expanding to no declared
permission. Removing the value fails all three by name.

**A client exists? No.** As of 2026-09-08 nothing consumes this API — no panel, no
storefront, no third party — so this break cost the paperwork and nothing else. The first
row added after a client ships must say so, and must be argued rather than recorded.

### Fifteen capabilities added to the same enums (wave 2, option 4 — #690 #925 #942 #964 #981 #1017 #1024 #1033 #1048 #1061 #1073)

| Surface                                                                  | Enum                   | Rule                                 |
| ------------------------------------------------------------------------ | ---------------------- | ------------------------------------ |
| `POST /admin/auth/login` · `GET /admin/auth/me` · `PATCH /admin/auth/me` | `admin.capabilities[]` | `response-property-enum-value-added` |

**The fourth entry for this field, and the largest.** Fifteen values in one branch:
`tax_confirm:manage`, `wallet_adjust:manage`, `users:read`, `content:read`, `content:author`,
`media:read`, `media:author`, `notifications:author`, `order_desk:author`,
`inventory_config:manage`, `orders:author`, `cases:author`, `orders:report`, `content:report`,
`subscriptions:report`. The rows above say to expect this and to resist generalising them into a
paragraph that names no values, so this one names all fifteen.

The same values on the REQUEST enums of `POST /admin/roles` and
`PUT /admin/roles/{id}/capabilities` are **not** breaking — a request that was valid before still
is, and these are the enums that make the new grants mintable at all.

**Why it could not be made additive.** The reasoning of the three rows above holds unchanged:
`capabilities[]` is the answer to "what may this operator do", and a second field beside it listing
additional capabilities would leave two sources for one fact, failing silently in the permissive
direction. The alternative was not adding the capabilities, and the capabilities ARE the fix — seven
issues describe route-level separations that no grant could express, and a separation nobody can
configure is one roles get designed against and nothing enforces.

**Thirteen of the fifteen cannot be RECEIVED by any client today, which is worth knowing and is
not a defence.** `users:read` and the rest of the narrow tier are `UNASSIGNED_BY_DEFAULT`: no seeded
role holds them, so no `/admin/auth/me` response carries one until an instance mints a role that
does. The two that can appear immediately are `tax_confirm:manage` and `wallet_adjust:manage`, which
are granted to `developer` and `super_admin` by migration because each carves a power OUT of
`users:manage` and would otherwise be a gate nobody can pass. The gate is right to call all fifteen
breaking: "no seeded role holds it" is a fact about today's seed, not about the contract.

**What stops a value vanishing while the label stays.** `capabilities.ts` declares every one of them
in `CAPABILITIES`, and four tests read that list rather than a literal:
`developer-capabilities.test.ts` asserts the developer and unassigned sets are disjoint subsets of
it, `system-roles.test.ts` compares every seeded role's grants against the shipped migrations,
`catalog.test.ts` refuses a capability expanding to no declared permission, and
`narrow-capabilities.test.ts` pins each new grant's expansion by MEMBERS together with the split it
exists to make. Removing a value fails at least two of the four by name.

**A client exists? No.** As of 2026-09-14 nothing consumes this API — no panel, no storefront, no
third party — so this break cost the paperwork and nothing else. The first row added after a client
ships must say so, and must be argued rather than recorded.

### 🔴 NOT a break, but a changed ANSWER: `GET /admin/tax/resolve` now runs the engine (wave 5, #953)

`spec:diff` reports this endpoint as purely additive — six new response properties (`treatment`,
`place`, `supplyKind`, `typeKey`, `behavior`, `buyer`) and three new **optional** query parameters
(`userId`, `supplyKind`, `typeKey`). No rule fires, and none should: nothing was removed, nothing
became required, and a client sending the old query still gets a 200.

It is recorded here anyway, because a schema diff cannot see the part that changed. The handler used
to call `resolveTaxRate` — one link of the chain, address → zone → rate. It now calls
`resolveTaxContext`, the same function checkout calls, and reports **its** rate and zone. Two
answers move as a result:

| Case                                               | Before                           | After                                                |
| -------------------------------------------------- | -------------------------------- | ---------------------------------------------------- |
| a zero-rated sale out of a tax-**inclusive** price | the destination's rate           | the **seller's** rate — the one baked into the price |
| a content type whose `tax_behavior` is `NONE`      | the configured rate's components | `[]`, with `behavior: "NONE"` saying why             |

Both are corrections: the first is the number the invoice actually unwinds, and the second is what
the engine actually charges. `zoneKey` keeps reporting where the sale is **taxed**, which for the
first row is not the zone the components came from — the engine already drew that distinction and
the preview now inherits it rather than re-deriving it, through the new `TaxContext.ratesAddress`.

**A client exists? No.** As of 2026-09-17 nothing consumes this API, so a reader of the old
behaviour cannot have been relying on it. Had one existed, this row is the one that would have
needed arguing rather than recording: an operator who had learned to read the destination's rate out
of a zero-rated preview would see a different number for the same query.

### Additive: `price.rateUsedAt` on ten public reads (wave 5, #980)

| Surface                                                                                                                                                                                                                          | Field              | Rule                      |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ | ------------------------- |
| `GET /catalog/products` · `/catalog/products/{slug}` · `/catalog/brands/{slug}` · `/catalog/collections/{slug}` · `GET /content/{typeKey}` · `/{typeKey}/{slug}` · `/{typeKey}/by-url/{urlEncode}` · `/content/singletons/{key}` | `price.rateUsedAt` | `response-property-added` |

Optional, and present only when `source` is `converted`. `ResolvedPrice` has
carried the observation's date since M29 and every DTO dropped it, so a price
converted at a six-year-old rate was indistinguishable from one converted this
morning on every response the system serves.

**Why it is not a staleness bound instead.** Nothing anywhere refuses to use an
old rate, by design: `findLatestExchangeRate` takes the newest row with
`effectiveAt <= at`, and refusing to show a price is worse than showing an old
conversion of one. Reporting the age is therefore the only mitigation available
that does not take the price away, which is why the field is added rather than a
threshold. The bound that does exist alerts instead of gating —
`commerce.exchange_rate.stale` carries an age in days.

**What was removed, and why it is not a break.** `convertForDisplay` in
`currency.service.ts` was deleted. It was never routed and had no production
caller: no path, schema or response changes. It is mentioned here because it was
the **other documented contract** for the same question — it answered "no rate?"
with `null` where the live path answers with the real amount in the base
currency — and a reader looking for the intent found the dead one first.

### Additive: a bulk translation's confirm step can now fail (wave 5, #967)

| Surface                               | Change                                       | Rule                              |
| ------------------------------------- | -------------------------------------------- | --------------------------------- |
| `POST /admin/i18n/bulk-translate/`    | `quotedCostMinor`, `quotedUnits` on the body | `request-property-added-optional` |
| `POST /admin/i18n/bulk-translate/`    | a documented `409`                           | `response-status-added`           |
| `GET /admin/i18n/bulk-translate/{id}` | `quotedCostMinor`, `quotedUnits` on the run  | `response-property-added`         |

**The 409 is not reachable by an existing caller.** It fires only when a request supplies a quoted
figure that the server's own recomputation disagrees with, and a caller that sends neither field
gets exactly the behaviour it got before: the run starts at the recomputed price. That is the whole
reason the fields are optional — a required quote would break every current client to protect them
from a window none of them can currently detect.

**Why 409 rather than 400.** The body was valid when it was written; what changed is the world it
described. The other three refusals on this route are 400s about the request itself (no provider
configured, every breaker open, nothing left to translate) and collapsing a stale quote into them
would make the operator's next action unguessable — wait, configure, accept, or re-estimate are
four different moves.

**`quotedCostMinor: null` on a run is meaningful, not missing.** It says the run was started with no
quote to check, which is a different fact from "checked and agreed". Rows that predate the columns
are null and mean exactly that; no backfill, because inventing a quote nobody gave would make the
unconfirmed runs indistinguishable from the confirmed ones — the state being repaired.

**A client exists? No.** As of 2026-09-17 nothing consumes this API, so nothing is currently
protected by the new field either. The panel that eventually drives this surface should send both.

### BREAKING: five reorder endpoints refuse a request that is not a permutation (wave 6, #975)

| Surface                                                  | Before                                                             | After                                         |
| -------------------------------------------------------- | ------------------------------------------------------------------ | --------------------------------------------- |
| `PATCH /admin/content-types/{id}/fields/reorder`         | 200 for a subset, a duplicate, an unknown id, another type's field | 400 `content.field_reorder_not_a_permutation` |
| `PATCH /admin/taxonomies/{id}/terms/reorder`             | 200 for a subset or a duplicate                                    | 400 `term.reorder_siblings`                   |
| `PATCH /admin/spec-forms/{id}/groups/reorder`            | 200 for a subset or a duplicate                                    | 400 `spec.all_ids_must_be_groups_of`          |
| `PATCH /admin/spec-forms/{id}/groups/{gid}/keys/reorder` | 200 for a subset or a duplicate                                    | 400 `spec.all_ids_must_be_keys_of`            |
| `PATCH /admin/menus/{id}/items/reorder`                  | 200 for a subset or a duplicate                                    | 400 `menu.all_ids_must_be_existing_siblings`  |
| `PATCH /admin/divisions/reorder`                         | 200 for a subset or a duplicate                                    | 400 `geo.reorder_siblings`                    |
| `PATCH /admin/entries/{id}/blocks/reorder`               | 200 for `[a,a,b,c]` over three blocks                              | 400 `block.id_set_mismatch`                   |

**Six surfaces, and the sixth is the finding.** #975 named four. A census over the routes
(`grep -rn '"/.*reorder' src/routes/`) found eight routes over six operations:
`PATCH /admin/divisions/reorder` had the same one-directional membership loop and no issue at all.

**A partial reorder did not fail.** It renumbered what it was given and left everything else at
whatever position it held, so the result was an ordering nobody authored, reported as 200, and the
next read looked fine. That is why the refusal is the repair and not a tightening.

**Why the messages changed too.** Each surface keeps its own message key, and each text now says
what the rule is — "must list every item under this parent, each exactly once" — because the old
wording ("all ids must be existing siblings") described the half that already worked.

**The refusals that already worked are unchanged:** a foreign id, an id from another parent, an id
that names nothing. Those were the direction these endpoints did check.

**The empty list is included, and is called out because a client could read it as a no-op** (wave 6,
#843). `{ fieldIds: [] }` used to answer 200 and leave every position untouched: a request that says
"this is the new order" and describes no order, acknowledged as applied. It is now a subset like any
other and earns the same 400 and the same message.

**Only `.../fields/reorder` changes here**, and the reason the other six do not is worth writing down,
because it is the same rule arriving by three different routes. Four of them — terms, menu items,
divisions, spec groups and keys — carry `minItems: 1` in the request body and already answered 400,
with `REQUEST_VALIDATION` rather than `BAD_REQUEST`. `.../blocks/reorder` carried a size comparison,
which refuses `[]` against any non-empty set for the same reason it refuses a subset. The field
reorder had neither.

That leaves one mistake answered by two different codes depending on the surface, and it stays that
way on purpose: adding `minItems: 1` to the bodies that lack it turned two unrelated **404**
scenarios into 400s, because a request naming a missing entity then failed validation before the
entity was looked up. Recorded rather than tidied — the tidying is the part that broke something.

On a parent with **no** children, `[]` is the permutation and is accepted by the guard.

**A client exists? No.** As of 2026-09-17 nothing consumes this API. Had one existed, the argument
would still be that a caller sending a subset is a caller corrupting an ordering it cannot see.

**Not a status change, but worth recording:** `PATCH /admin/entries/{id}/blocks/reorder` used to
convert **every** error from its repository into `block.id_set_mismatch` — including a genuine
database failure, reported to the editor as their own bad input. The refusal is typed now and that
catch-all is gone.

**`spec:diff` reports six `unclassified` rows and no BREAKING ones**, which is right: the refusals
above are a 400 each endpoint already documents, so the OpenAPI shape does not move. What the
comparator saw is the request bodies gaining `maxItems` and a per-item `minLength`/`maxLength` — the
input bounds the conformance ratchet wants and which none of the six carried. Read and accepted:
`maxItems` is 500 (1000 for terms, where a flat vocabulary is plausibly large), and an item's
`maxLength: 64` cannot refuse a cuid. A caller reordering more than five hundred siblings in one
request is refused, and that is a bound on work rather than on meaning.

### BREAKING: a term's position is assigned, not supplied (wave 6, #881)

| Endpoint                                             | Property    | Was                                 | Now                                            |
| ---------------------------------------------------- | ----------- | ----------------------------------- | ---------------------------------------------- |
| `POST /admin/taxonomies/{id}/terms`                  | `sortOrder` | accepted, written verbatim          | **400 `REQUEST_VALIDATION`** — not in the body |
| `PATCH /admin/taxonomies/{id}/terms/{termId}`        | `sortOrder` | accepted, written verbatim          | **400 `REQUEST_VALIDATION`** — not in the body |
| `POST /admin/taxonomies/{id}/terms`                  | —           | every new term written at `0`       | appended after its last sibling                |
| `PATCH /admin/taxonomies/{id}/terms/{termId}` (move) | —           | the term carried its old index over | placed at the end of its new siblings          |

**Could this be additive? No, and the additive version is the worse one.** The two options that keep
the property are: honour it, which is the defect — an operator-supplied index is a position that is a
permutation of nothing and had no check in front of it; or accept and ignore it, which tells a client
their write succeeded and silently does something else. A removed property at least fails loudly, at
the edge, naming the field.

**Why the column needed fewer writers, not a check.** Four things could set a term's position: the
create, the update, the reparent and the reorder. The reorder is total since #975 — it is the one that
can guarantee `0..n-1` — and the other three are each a way to produce a set that is a permutation of
nothing. The create and the reparent now compute their own index and never take one; the update no
longer writes the column at all. **One authored writer, two assigning ones, no supplied ones.**

**The arithmetic is `max(sortOrder) + 1`, not `count()`.** They agree exactly until a row is deleted:
create three, delete the first, create a fourth, and a count writes the new row at `2` beside the
sibling already there. The shared helper is `nextSortOrder` in `src/utils/ordering.ts`, beside
`assertPermutation`, and #903 and #936 take it next.

**Parallel creates are serialised** with a `pg_advisory_xact_lock` on the sibling scope, taken inside
the create's transaction — `max + 1` alone is a check-then-act, and six parallel creates against one
parent were measured producing `[0,0,0,0,4,5]`. The lock is on the scope rather than on a parent row
because a root's parent is `null`, and `FOR UPDATE` on a row that does not exist locks nothing. A
unique index on `(parent, sortOrder)` would refuse the total reorder and cannot be added over rows
that already tie. **What is not promised is contiguity:** a delete leaves a gap on purpose.

**Existing rows are not renumbered.** A vocabulary whose terms all sit at `0` today keeps them, and
its order stays the `createdAt` fallback until somebody reorders it. There is no data loss either way,
and silently rewriting the positions of a live vocabulary is a bigger act than this change.

**A client exists? No.** As of 2026-09-17 nothing consumes this API.

### Behaviour change, not a contract change: a spec group or key is appended, not counted (wave 6, #903)

No request or response shape moves, so `spec:diff` says nothing and this section is the only record.

| Surface                                         | Was                                 | Now                                      |
| ----------------------------------------------- | ----------------------------------- | ---------------------------------------- |
| `POST /admin/spec-forms/{id}/groups`            | `sortOrder = count(groups of form)` | `max(sortOrder) + 1`, under a scope lock |
| `POST /admin/spec-forms/{id}/groups/{gid}/keys` | `sortOrder = count(keys of group)`  | `max(sortOrder) + 1`, under a scope lock |

`count()` is the number of siblings and the position wanted is one past the highest; they agree
exactly until the first delete, after which a create is handed a position a live row still holds. A
client reading the assembled form sees two sections at the same index and an order decided by a
tiebreaker. Nothing a caller sends changes, and nothing it receives changes shape — what changes is
that the number is now correct.

**Existing rows are not renumbered**, the same decision as #881: a form whose sections already tie
keeps them until somebody reorders it.

### BREAKING: a coupon edit reaches the redemption, or says it did not (wave 6, #830) 💰

| Endpoint                     | Request                                                            | Was                                        | Now                                                              |
| ---------------------------- | ------------------------------------------------------------------ | ------------------------------------------ | ---------------------------------------------------------------- |
| `PATCH /admin/coupons/{id}`  | `{ rules }` on a coupon whose rulebook has a **published version** | **200**, echoing rules that decide nothing | **409 `coupon.rules_governed_by_rulebook`**, naming the rulebook |
| `GET`/`PATCH`/`POST` coupons | any                                                                | —                                          | the payload gains `rulebookId` and `rulebookPublishedVersionId`  |

🔴 **This is the wave's one `priority::critical` and it is a money defect.** `resolveRules` prefers
the rulebook's published version and reads `Coupon.rules` only in its absence — so the PATCH wrote a
column nothing evaluates, answered 200, and echoed the new terms back. Measured: halving a discount
from 50% to 5% left every cart discounted **50%, indefinitely**.

**Why a refusal.** The alternatives were editing the rulebook's draft — kinder, and it changes what
`PATCH` means without saying so, because a draft still needs publishing and the operator leaves
believing the rate has changed — or "at minimum, stop echoing a value that decides nothing". A 409 is
the smallest thing that cannot be misread, and "answering 200 while echoing an ignored value" is the
one option that could not be right.

**The refusal is only honest because the payload now says which regime a coupon is in.** Two coupons
with identical DTOs behaved differently and nothing in the response said why; a refusal naming an
endpoint this API never disclosed would be a second dead end. `rulebookPublishedVersionId: null` is
the only state in which `rules` is what the cart evaluates.

**Unchanged:** a coupon whose rulebook was never published — every coupon made through
`POST /admin/coupons` until somebody publishes — still takes a `rules` edit, and the cart still
moves. That control is asserted beside the refusal, because a guard that refused every edit would
have passed the first scenario.

**A client exists? No.** As of 2026-09-18 nothing consumes this API.

### BREAKING: `config: null` clears a config, on the writes where it means that (wave 6, #819)

| Endpoint                           | Request                                    | Was                                  | Now                         |
| ---------------------------------- | ------------------------------------------ | ------------------------------------ | --------------------------- |
| `PATCH /admin/form-fields/{id}`    | `{ config: null }`                         | 200, the stored config **unchanged** | 200, the config **cleared** |
| `PATCH /admin/form-fields/{id}`    | `{ type: "TEXT", config: null }` over FILE | **400**, with no payload that worked | **200**                     |
| `PATCH /admin/content-fields/{id}` | `{ config: null }`                         | 200, unchanged                       | 200, cleared                |
| `PATCH /admin/profile-fields/{id}` | `{ config: null }`                         | 200, cleared (the write was right)   | unchanged in effect         |
| `PATCH /admin/settings/{key}`      | `{ config: null, value: <old option> }`    | **200**                              | **422** naming `value`      |

**`??` falls back on `null` as well as on `undefined`**, so an explicit `null` — the caller asking to
clear — was read as "the caller said nothing". The stored value survived and the endpoint answered
200, which is the shape of an ignored write nobody can see.

**The form-field case was a dead end, not a lost write.** A FILE field carrying an upload policy could
never be retyped: `config: null` resolved back to the stored policy and the non-FILE guard refused it,
so there was **no** payload that succeeded. The consequence the issue is really about is one layer
further out — a policy a field still names cannot be deleted, so an unclearable config pinned an
upload policy in place forever.

🔴 **The settings row is a refusal that did not exist before, and it is the correct one.** The value is
validated against the config the write LEAVES BEHIND, not the one it is replacing: clearing a SELECT's
options while keeping a value that only those options made legal was accepted, and the row it wrote
could not be re-saved by its own editor. Send the type change with it (`{ type: "TEXT", config: null,
value: "warm" }`) and it succeeds.

**`undefined` still means "leave it alone"** on every one of these writes — asserted as its own
scenario on each surface, because a repair that read both as "clear" would pass every row above and
empty every partial PATCH.

**A client exists? No.** As of 2026-09-18 nothing consumes this API.

### BREAKING: an empty string is not a term id (wave 6, #871)

| Endpoint                        | Request             | Was                               | Now                          |
| ------------------------------- | ------------------- | --------------------------------- | ---------------------------- |
| `PUT /admin/entries/{id}/terms` | `{ termIds: [""] }` | 200, **every assignment cleared** | **400 `REQUEST_VALIDATION`** |

The service's de-duplication filter dropped empty strings before the existence check ran, so "assign
this one term" and "assign nothing" were the same request — while `["cmzzz…"]` was already a 400. The
same endpoint rejected one unknown id and silently obeyed another. `minLength: 1` on the schema's
`items` now fails it where a non-string already failed.

**Not a contract change, but the reason the task exists:** the taxonomy cache is busted for the terms
that **changed**, added and removed alike. A removal busted nothing before, and a total removal — the
case a stale listing hurts most — busted nothing at all.

**A client exists? No.** As of 2026-09-18 nothing consumes this API.

### BREAKING: a price and the list it is filed under must agree on the currency (wave 6, #868)

| Endpoint                                 | Request                                            | Was     | Now                                    |
| ---------------------------------------- | -------------------------------------------------- | ------- | -------------------------------------- |
| `PUT /admin/entries/{id}/prices`         | `priceListId` naming no price list                 | **500** | **404 `price_list.not_found`**         |
| `PUT /admin/entries/{id}/prices`         | a real list whose currency differs from the body's | **200** | **422 naming `priceListId`**           |
| `POST /admin/imports` · `catalog.prices` | a row naming a real list in another currency       | created | a cell error on the `priceList` column |

**The 200 is the breaking half; the 500 was never a contract.** An unknown id reached the foreign key
and escaped as an unmapped `P2003` — raised _inside_ the transaction that also owes the price its
history bar (M55 T55.1b AC12), so the operator got "Something went wrong" with nothing naming the
field. Both references on this body are now resolved before the transaction opens, symmetrically:
`currencyCode` through `getCurrency`, `priceListId` through `findPriceListById`.

**A mismatch is refused, not reported.** The resolver selects a list by `(group, currency)`, so a USD
row inside an EUR list is not a price that applies rarely — it applies **never**, and no toggle
anywhere rescues it. The repairs are deleting the row or changing the currency of a list other rows
depend on, which is why this one is a refusal where the detach in #844 was a report.

**Accepted, deliberately: an inactive list and one whose window has not opened.** Those columns exist
so a list can be prepared before it applies, and pricing it is what an operator does while it is off.
The line is between unreachable _for now, by design_ and unreachable _for good_.

**The importer is the second surface and moves with it.** It already refused a list that does not
exist; a real list in another currency created the same unreachable row, in the one place a hundred
of them arrive at once. The rule is `priceListHoldsCurrency` in `price-validation.ts`; the reporting
stays each surface's own — a 422 there, a cell error on the `priceList` column here.

**A client exists? No.** As of 2026-09-18 nothing consumes this API.

### BREAKING: a field definition that no value can satisfy is refused (wave 6, #832)

| Endpoint                                      | Request                          | Was | Now                                             |
| --------------------------------------------- | -------------------------------- | --- | ----------------------------------------------- |
| `POST` · `PATCH /admin/content-fields[/{id}]` | `config: { min: 100, max: 1 }`   | 201 | **400 `content.field_range_impossible`**        |
| the same                                      | `minLength: 50, maxLength: 5`    | 201 | **400 `content.field_length_range_impossible`** |
| the same                                      | an option whose `value` is empty | 201 | **400 `content.field_option_value_empty`**      |
| the same                                      | two options sharing a `value`    | 201 | **400 `content.field_option_value_duplicate`**  |

**The intersection was empty and no value could ever be saved into the field.** Each bound was valid
alone, which is all AJV can ask; `min`/`max` were copied through the config validator verbatim and
`minLength`/`maxLength` are columns that never reached it. The operator found out when an author could
not save a page — days later, a layer away, in an error about the author's value.

**`min === max` is accepted**, along with one bound alone, both absent and `null` for either. A
single-value range is a configuration, not a mistake, and refusing it would be the guard inventing a
rule.

**The PATCH checks the merged result.** Lowering only `maxLength` under a stored `minLength` is exactly
the request a check on the payload alone cannot see.

🔴 **`BAD_REQUEST` with both bounds in the message, not `REQUEST_VALIDATION` with `details.fields`** —
and the scenario had been written asking for the latter. A config rejection on this surface was
`BAD_REQUEST` without `details.fields`, and **#833** was the open issue about whether that was right;
giving these refusals a different envelope would have made a third shape for one kind of refusal and
left #833 harder to answer. A cross-field bound is semantic, which is why AJV cannot express it
either.

> **Amended by wave 7 (#833), 2026-09-18 — not superseded.** #833 is answered, and all four field
> surfaces now raise **`422 VALIDATION_FAILED` with `details.fields`** for a per-type config
> rejection. These four rows therefore answer 422 today, naming `config.min` + `config.max` and
> `minLength` + `maxLength` respectively — both bounds, because naming one is not actionable. The
> refusals themselves, and every sentence above about which ranges are refused, are unchanged. See
> _"BREAKING: one envelope for every per-type field-config rejection"_ below.

**Option values**: an option's `value` is what goes into `entries.data` and what every later read
matches on. Two options sharing a **label** are still accepted — the guard is about the value.

**Existing fields are not rewritten.** A definition already stored with an impossible range still
reads back; this closes the door, it does not audit the house.

**A client exists? No.** As of 2026-09-18 nothing consumes this API.

### BREAKING: a spec write may not both answer and disable the same key (wave 6, #869 · #885)

| Endpoint                        | Request                                                 | Was | Now                                   |
| ------------------------------- | ------------------------------------------------------- | --- | ------------------------------------- |
| `PUT /admin/entries/{id}/specs` | a required key the same request disables                | 422 | **200** — the disable exempts it      |
| `PUT /admin/entries/{id}/specs` | a required key inside a group the same request disables | 422 | **200** — same rule, other list       |
| `PUT /admin/entries/{id}/specs` | a value **and** a disable for one key                   | 200 | **400 `spec.value_for_disabled_key`** |

**The first two are the repair and the third is its price.** `validateSpecValues` iterates the resolved
KEYS, not the submitted values — that is how `required` works — so a required key an entry had
explicitly switched off was still an error, and no order of requests escaped it. Storing the disable
changed nothing about the next attempt: the entry was **permanently unsavable**.

The validated set is now the active keys minus the entry's disabled keys and the keys of its disabled
groups, through one predicate the editor's write, the public sheet and the compare matrix all call.

**The contradiction is refused rather than resolved.** The stored state can hold a value or a disable
for a key, not both, and choosing by precedence is a guess about which half the operator meant — a
write that silently drops part of what it was sent is the shape this whole wave is about. A value for a
key inside a group the same request disables is the same refusal, and the message names the key.

**Behaviour change with no status change: the disable lists are pruned on delete** (#885). A `String[]`
column is out of reach of any foreign key, so deleting a form, a group or a key left its id in every
entry that had turned it off — ids the read returned and the write refused, so an admin who opened a
spec tab and pressed save without touching anything got a 400 naming an id the interface never showed
them. All three deletes prune now, in the **same transaction** as the delete, reading the ids before it
because the cascade removes the rows the query would have found. A group delete prunes **both** lists:
an entry may have turned off one key of a group somebody later deleted whole.

**The membership refusals are unchanged.** A genuinely unknown id sent by a client is still a 400 —
the cheap alternative to pruning was to start ignoring unknown ids on write, which would have traded a
real client-error check for the convenience of not pruning.

**A client exists? No.** As of 2026-09-18 nothing consumes this API.

### BREAKING: a spec key's option set may not shrink under stored values (wave 6, #902)

| Endpoint                                                 | Request                                        | Was | Now                                        |
| -------------------------------------------------------- | ---------------------------------------------- | --- | ------------------------------------------ |
| `PATCH /admin/spec-forms/{id}/groups/{gid}/keys/{keyId}` | `options` dropping a value some entry holds    | 200 | **409 `spec.option_has_values`**, no force |
| the same                                                 | adding, reordering or retiring an unchosen one | 200 | 200 — unchanged                            |

**The entry was frozen, and the storefront hid it.** After the shrink, `GET /admin/entries/{id}/specs`
returned the stored value and `PUT` of that same body was a 422: the read returned a body its own
write refused, so an editor who touched anything on that entry could not save it and nothing said why.
Meanwhile `localizeSpecValue` falls back to the raw value when the label map has no entry for it —
correct for an untranslated option, indistinguishable from a removed one — so the retired option kept
rendering publicly, spelled exactly as stored.

**No `force`, deliberately**, and it is the same answer a type change gets in #825: there is nothing
to migrate to. The neighbouring field-set surface does offer one, and the difference is the point —
there a declaration is going away and the values go with it, so the choice is discard-or-not. Here the
declaration stays and only a member of its vocabulary leaves, so the values are not orphaned by the
removal, they are made **illegal**, and no flag can consent to that on the entry's behalf. An operator
clears the option from the entries holding it and then removes it; the refusal names every option it
would orphan and the total, so they know the size of the first act.

**Only the removed set is consulted.** Adding, reordering and re-labelling cost one set difference and
no queries — a guard that made every vocabulary edit expensive would be argued away the first time
somebody noticed.

**A client exists? No.** As of 2026-09-18 nothing consumes this API.

### BREAKING: detaching a field that is not attached is a 404, and the answer gained a count (wave 6, #844)

| Endpoint                                            | Request                               | Was                    | Now                                       |
| --------------------------------------------------- | ------------------------------------- | ---------------------- | ----------------------------------------- |
| `DELETE /admin/content-types/{id}/fields/{fieldId}` | a `fieldId` not attached to this type | 200, the type returned | **404 `content.field_not_attached`**      |
| `DELETE /admin/content-types/{id}/fields/{fieldId}` | a successful detach                   | `{ contentType }`      | `{ contentType, orphanedValues }` (added) |

`detachField` is a `deleteMany`, and a `deleteMany` matching nothing succeeds — so a caller with the
wrong id was told the same thing as a caller with the right one, and the response described a content
type that never held the field. The type half of the pair always 404'd, which is why this looked
covered.

**`orphanedValues` is additive**: the number of THIS type's entries still holding a value at the
departing field's address. Scoped to the type on purpose — a field definition is shared, and detaching
it here changes nothing for any other type that uses it; a count over every entry would report a
consequence the act does not have. It is reported as `0` rather than omitted, because a count that
appears only when it is interesting is one a client has to guess about.

**Why this reports and #825 refuses.** The operator asked for the detach; they asked for a label
change and got a schema migration. The values are unreferenced rather than destroyed and a re-attach
reaches them again, so the missing thing was never a guard — it was the sentence. The behaviour was
indistinguishable from nobody having considered it.

**A client exists? No.** As of 2026-09-17 nothing consumes this API.

### BREAKING: a field declaration may not move out from under its values (wave 6, #825 · #827)

| Endpoint                           | Request                                              | Was | Now                                                    |
| ---------------------------------- | ---------------------------------------------------- | --- | ------------------------------------------------------ |
| `PATCH /admin/content-fields/{id}` | `{ key }` changed, entries hold values               | 200 | **409 `content.field_key_has_values`** with the count  |
| `PATCH /admin/content-fields/{id}` | `{ key, force: true }`, entries hold values          | 200 | 200 — **and the values move**, audited                 |
| `PATCH /admin/content-fields/{id}` | `{ type }` changed, entries hold values              | 200 | **409 `content.field_type_has_values`**, no escape     |
| `PATCH /admin/content-fields/{id}` | `{ key, config.subFields }` dropping an answered one | 200 | **409 `content.item_field_has_values`** with the count |

**The loss this closes is delayed by one save**, which is why the 200 looked safe. An entry's content
is one JSON column addressed by the field's `key`. A rename returned 200, the values sat at an address
nothing claimed, and the next entry save that carried `data` wrote them away — `null` for the declared
key it did not carry, and the unclaimed key dropped. Correct behaviour on its own; destructive once the
declaration moved.

**Why `force` means two different things on one endpoint, on purpose.** Removing a sub-field is a
declaration going away, so `force` means _discard these values_. A rename is a declaration moving, so
`force` means _bring them along_ — one `UPDATE` over `entries.data`, plus `entry_versions.data`, in the
same transaction as the definition write. The escape hatch does the safe thing where a safe thing
exists, and the destructive thing only where nothing else is available.

**Version snapshots are rewritten too.** A version exists so an editor can restore content; one
addressed under a key nothing declares restores nothing. The values are untouched and only the address
moves, so this preserves what a version is for rather than falsifying what it recorded.

**The type change has no escape at all**, and that refuses lossless widenings (`TEXT → TEXTAREA`,
`SELECT → MULTISELECT`) along with the destructive ones. Filed as **#1089**: a table of safe
conversions that is wrong in one row corrupts silently in exactly the way this guard prevents, and
adding it inside this change would be the wrong order.

**The fourth row is #827, and it is one expression.** The sub-field guard counted entries under
`body.key ?? existing.key` — the **new** key — so a rename in the same request made it count at an
address no entry uses, find zero, and step aside with its audit entry. A guard that reads the address
the data _will_ have cannot see the data it has.

**A client exists? No.** As of 2026-09-17 nothing consumes this API. An operator does, and for them
this converts a silent loss into a refusal that names the number of entries at stake.

### BREAKING: a menu item's position is assigned, not supplied (wave 6, #936)

| Endpoint                                   | Property    | Was                              | Now                                            |
| ------------------------------------------ | ----------- | -------------------------------- | ---------------------------------------------- |
| `POST /admin/menus/{id}/items`             | `sortOrder` | accepted, written verbatim       | **400 `REQUEST_VALIDATION`** — not in the body |
| `PATCH /admin/menus/{id}/items/{itemId}`   | `sortOrder` | accepted, written verbatim       | **400 `REQUEST_VALIDATION`** — not in the body |
| `POST /admin/menus/{id}/items`             | —           | no position written; default `0` | appended after its last sibling, per parent    |
| `PATCH …/items/{itemId}` (a parent change) | —           | the item carried its old index   | placed at the end of its new siblings          |

The same change as #881 on the other tree, for the same reasons, written out there. This surface is
where it mattered most: the tie was the **starting** state, so three links added the ordinary way
already shared a slot and the first drag reordered a set that had already collided.

**Behaviour changes with no contract change**, recorded here because `spec:diff` cannot see them:

| Surface                           | Was                                      | Now                                     |
| --------------------------------- | ---------------------------------------- | --------------------------------------- |
| `POST /admin/divisions`           | no position written; default `0`         | appended after its last sibling         |
| `POST /admin/entries/{id}/blocks` | `findFirst … desc` outside a transaction | the shared helper, under the scope lock |
| `POST /admin/entries/{id}/rows`   | the same                                 | the same                                |

The last two already had the right arithmetic and neither had a lock, so two blocks added at once both
read the same maximum. `GET /admin/divisions` is the one with a visible consequence: its default sort
is `["sortOrder", "name"]`, and with every sibling at `0` the first key never did anything — a list
that looked alphabetical by design was alphabetical by accident.

**Existing rows are not renumbered**, the same decision as #881 and #903.

**A client exists? No.** As of 2026-09-17 nothing consumes this API.

🔴 **`spec:diff` files both rows under "Additive / informational", and that is the comparator's
documented choice, not a miss.** The rule is `request-property-removed`, and its own message says the
consequence out loud — "a strict schema will now reject it". `scripts/spec-diff/lib.ts` explains why
it is `info` anyway: the failure mode that gets a gate switched off is the false positive, not the
false negative, and #21 AC2 did not list it. It was left one word from `breaking` with an explicit
condition for promoting it — that it prove to be a source of escapes. This sighting is not that: the
line was printed, read, and the section above was written before the comparator ran. **The sighting is
logged beside the rule** so the promotion, if it ever comes, is made on a count rather than on
annoyance. A green `spec:diff` is not proof, which is the standing rule this is an instance of.

### BREAKING: every coupon rule config is validated at write time (wave 6, #828) 💰

| Endpoint                                    | Request                                            | Was     | Now                                                                  |
| ------------------------------------------- | -------------------------------------------------- | ------- | -------------------------------------------------------------------- |
| `POST /admin/coupons`                       | a rule config with a wrong-typed value             | **201** | **400 `BAD_REQUEST`** — `rules[i]: maxTotal must be a whole number`  |
| `POST /admin/coupons`                       | a rule config with a key the rule does not declare | **201** | **400 `BAD_REQUEST`** — `rules[i]: unknown key "maxTotall"`          |
| `POST /admin/coupons`                       | a rule config missing a key the rule needs         | **201** | **400 `BAD_REQUEST`** — `rules[i]: userIds is required`              |
| `POST /admin/coupons`                       | a `WINDOW` whose `endsAt` precedes its `startsAt`  | **201** | **400 `BAD_REQUEST`** — the campaign side's refusal, here too        |
| `POST /admin/coupons`                       | a `TIERED` tier above 100 %                        | **201** | **400 `BAD_REQUEST`** — `PERCENTAGE`'s bound, applied to tiers       |
| `PATCH /admin/coupons/{id}`                 | any of the above                                   | **200** | **400 `BAD_REQUEST`**, and the stored rules are untouched            |
| `POST /admin/coupon-rulebooks/{id}/publish` | a draft carrying any of the above                  | **201** | **400 `coupon.rulebook_draft_invalid`** naming the index and the key |

**💰 This is a money break, and it is the reason it was taken.** A mistyped config did not fail; it
**removed the restriction**. The readers in `rules/config.ts` return `null` for a wrong-typed or
misspelled value and every gate reads `null` as _not configured_, so the three shapes an operator is
most likely to produce were each a 201 and a promotion with no limit:

| Written                                             | Meant                | Did                                     |
| --------------------------------------------------- | -------------------- | --------------------------------------- |
| `USAGE_LIMIT {"maxTotal": "5"}`                     | five redemptions     | **uncapped** — a string is not a number |
| `SCOPE {"includeProducts": "p1"}`                   | 10 % off one product | **10 % off the whole cart**             |
| `TIERED {"tiers":[{"minCents":100,"percent":500}]}` | —                    | a **500 %** effect                      |

`{"maxTotal": "5"}` is what an HTML form produces without coercion. The 400s below are the correction
of a surface that answered 201 to a coupon it could not honour.

**Unknown keys are refused before any value is read**, which is the half a per-key type check cannot
do: every type check ever written for `maxTotal` passes `{"maxTotall": 5}`, because the key it checks
is absent and absent is legal. A misspelling is the commonest way to produce an unlimited coupon, so
the spec refuses a key it does not declare first, and only then looks at the values.

**An explicit `null` is a value, and the wrong one.** `{"count": null}` is refused rather than read as
"not configured" — the opposite convention to #819's patch bodies, and deliberately so: there, `null`
is the caller saying _clear this_; here, the whole config is supplied every time, so a `null` inside
one can only be a client that failed to fill it in.

**The rulebook DRAFT is still a scratchpad, and that is not an oversight.** `POST` and `PATCH` on a
rulebook save whatever passes the body schema — a half-written promotion is the point of a draft — and
the vocabulary has always been checked at publish instead. The config check went to the same place, so
the two writes that decide what a customer's code is worth (`POST /admin/coupons` and the publish) are
the two that refuse. **This is also the one place #828 reaches something already stored:** a draft
written before this change publishes to a 400 until it is corrected, which is why the audit below reads
every draft and not only the live rows.

**Stored rules are not touched, and no read refuses.** Decision §6.5: an instance may hold one of
these, and refusing at read time would switch off a live promotion at midnight with no warning, while
rewriting it would be a guess about money. `npm run audit:coupon-rules` reports every stored rule set
— the coupon column, every rulebook draft, every rulebook version — that the new validation would
refuse, and changes nothing. **That report is the migration.** A stored rule keeps behaving exactly as
it did until somebody edits it, and that edit is refused with a sentence naming the key.

**Twenty-two rule types now declare their config**, not the twenty the issue counted, and ten of them
had no `validate` at all rather than the seven it listed. The declaration is required by the type
system (`CouponRuleHandler.config` is not optional), so a new rule type cannot be registered without
one, and `test/endpoint/_meta/coupon-rule-configs.test.ts` checks both directions — every declared key
is read by some handler, and every key read by a handler is declared.

**A client exists? No.** As of 2026-09-18 nothing consumes this API. The affected caller is the admin
panel, and for it this converts a 201 that silently discarded a restriction into a 400 that names the
key to fix.

### BREAKING: a shipping rate's currency must be one the shop can quote (wave 6, #851) 💰

| Endpoint                           | Request                                                     | Was                | Now                                                           |
| ---------------------------------- | ----------------------------------------------------------- | ------------------ | ------------------------------------------------------------- |
| `POST /admin/shipping/rates`       | `currencyCode` naming no currency (`"XYZ"`)                 | **201**            | **422 `VALIDATION_FAILED`** naming `currencyCode`             |
| `POST /admin/shipping/rates`       | a currency that exists but is **inactive**                  | **201**            | **422**, same field, the "not one the shop trades in" message |
| `POST /admin/shipping/rates`       | an active currency with **no exchange rate** to the default | **201**            | **422**, same field, the "no exchange rate" message           |
| `PATCH /admin/shipping/rates/{id}` | any of the above                                            | **200**            | **422**, and the stored rate is untouched                     |
| `POST /admin/shipping/rates`       | `currencyCode` omitted                                      | stored **`"EUR"`** | stored as the **shop's default currency**                     |
| both rate writes                   | —                                                           | 422 undeclared     | `422` declared in the route's responses (additive)            |
| all three rate surfaces            | —                                                           | —                  | plus **`currencyQuotable`** (additive)                        |

**💰 The money, which is the reason the break is worth taking.** Nothing checked the currency, and the
quote-time converter finds no rate, **keeps the number** and flags it `approximate: true` — so the raw
integer reached the storefront as the order currency's minor unit. Measured on a EUR shop:
`5000 "XYZ"` was quoted **€50** from a code that means nothing, and `5000000 "IRR"` was quoted
**€50 000** of shipping. In the other direction a rate authored in a strong currency and read as a weak
one under-charges the shop on every order in that zone. `approximate: true` was the only signal, and it
is a boolean on a customer-facing response that no operator surface showed.

**The anchor is the shop's DEFAULT currency, not the order's**, because the order's is not knowable
while a rate is being authored. This is deliberately narrower than the quote: a rate convertible to the
default but not to some third currency a customer picked still reaches the fallback.

**The quote-time fallback is unchanged, and that is asserted rather than promised.** Keeping the figure
and marking it approximate is the honest last resort for a rate that became unconvertible _after_ it
was authored; inventing a conversion would be worse and failing the quote would lose the sale. S8b
deletes the exchange rate out from under a rate that was convertible when it was written and asserts
the old behaviour exactly. _(Superseded by #1087, wave 9: such a method is no longer offered at all.)_

**A shop that has configured no default currency at all is left exactly as it was.** `quoteShipping`
answers such a shop by falling back to EUR rather than failing a customer's quote, so there is no
anchor here to validate against; the guard stands aside rather than blocking a shop that has not
finished its setup.

🔴 **The omitted currency was a hardcoded EUR, which is beyond what the issue reported.** `createRate`
wrote `data.currencyCode ?? "EUR"` — in the one subsystem whose own service opens by saying it never
falls back to a hardcoded currency, "because silently pricing in the wrong currency is worse than a
failed request". On a shop whose default is not EUR, omitting the field stored a foreign rate that then
had to be converted, from an operator who had typed no currency at all. **This is a behaviour change on
a request that was always accepted**, which is why it is listed as a break rather than a fix.

**Rows already stored unquotable are not migrated and unrelated edits are not blocked** (§6.6) —
`currencyQuotable` appears beside `currencyCode` on every rate surface, the same answer #904 gave for
`taxClassResolved` one model over. Refusing to serve such a rate would take a delivery option away from
a live shop with no warning. It is named for convertibility rather than resolution because a currency
can resolve perfectly well and still have no rate to the default, which is the commoner failure.

**`422` is now declared** on both rate writes. It was already reachable on the method writes and
undeclared there, which is **#914**; this change does not repeat it.

**A client exists? No.** As of 2026-09-18 nothing consumes this API.

### BREAKING: a shipping zone must have somewhere to match (wave 6, #852)

| Endpoint                           | Request                                                 | Was            | Now                                                           |
| ---------------------------------- | ------------------------------------------------------- | -------------- | ------------------------------------------------------------- |
| `POST /admin/shipping/zones`       | no match dimension at all (`{ name }` alone)            | **201**        | **422 `VALIDATION_FAILED`**, `details.fields` naming all five |
| `POST /admin/shipping/zones`       | every dimension explicitly empty, or only a `sortOrder` | **201**        | **422**, the same refusal                                     |
| `PATCH /admin/shipping/zones/{id}` | clearing the **last** remaining dimension               | **200**        | **422**, and the zone does not move                           |
| `PATCH /admin/shipping/zones/{id}` | any edit to a zone **already** stored matching nothing  | 200            | **unchanged — still 200**, deliberately                       |
| `POST`/`PATCH` on zones            | —                                                       | 422 undeclared | `422` declared in the route's responses (additive)            |
| all three zone surfaces            | —                                                       | —              | plus **`matchable`** (additive)                               |

**A zone with all five dimensions empty could never match any destination.** `matchLevel` tests
`postcodePatterns`, `divisionIds`, `regionCodes`, `countryCodes` and `matchesUnion`, and returns `null`
when none of them do — which is what `POST {"name": "empty"}` produced, since every array defaults to
`[]` and `matchesUnion` to `false`. Every rate attached to that zone was unreachable and nothing said
so: the zone listed normally, the rates listed normally, and the offer simply never appeared.
`POST /admin/campaigns` has refused the analogous configuration since T29.11, with the reasoning
written next to it — _a targeted campaign with no targets would silently apply to nothing_ — so the
two endpoints disagreed about one sentence.

**The refusal names all five fields**, built from `ZONE_MATCH_DIMENSIONS` beside the matcher rather
than restated, so a sixth dimension cannot be added without this refusal learning about it. A
hand-written list would go stale exactly when the matcher grows, and the failure mode is a zone refused
for having no places while naming the only kind of place it has.

🔴 **The PATCH refuses a TRANSITION, not a state.** A zone stored matching nothing must still be
editable — otherwise the only way out of it is deleting the zone and every rate attached to it, and
the operator is punished for a row they may not have written. So what is refused is taking away the
last dimension; an edit to a zone that already matches nothing is still a 200, and the answer reports
`matchable: false`. This is §6.6 applied to the write path, and it is the same sentence #904 wrote for
tax classes: somebody should be able to fix a name without also having to fix a boundary.

**`matchesUnion: true` alone is a valid zone**, and it is the one the complimentary EU zone is built
from — the row a careless "at least one non-empty array" check would refuse.

**A `sortOrder` is not a place.** It ranks a match that has already happened, so a zone carrying only
one is refused.

**A client exists? No.** As of 2026-09-18 nothing consumes this API.

### Behaviour change, not a contract change: a zone that names countries applies only inside them (wave 6, #879) 💰

| Surface                                          | Was                                               | Now                                               |
| ------------------------------------------------ | ------------------------------------------------- | ------------------------------------------------- |
| `GET /shipping/offers` (and checkout's quote)    | a zone's postcode pattern matched **any** country | the zone applies only inside its own countries    |
| a zone with **no** `countryCodes`                | matched across countries                          | unchanged — still matches across countries        |
| `POST /me/addresses`, `PATCH /me/addresses/{id}` | `zip` is free text                                | unchanged, and now **said so** in the description |

**💰 The money.** `postcode` is the top of the shipping ladder, and `matchLevel` had no country test in
front of it, so `{ countryCodes: ["FR"], postcodePatterns: ["75***"] }` matched a destination in another country
whose postcode falls in that pattern, and **beat** the correct zone for its country, because a postcode match outranks
a country match. The customer was quoted French shipping while their VAT came from that country's zone,
since the tax resolver scoped its own answer correctly. One address, two countries, in one order. A
customer reaches it from ordinary input: the address write validates the country and nothing about the
postcode.

**The rule is the tax module's, word for word** — _a zone that names countries only applies inside
them, whatever else matches_ — and it is now stated in both files. The defect was never that one
behaviour is self-evidently right; it was one product holding two answers to "which zone is this
address in", with the reasoning recorded in only one place. `test/unit/zone-answer-parity.test.ts`
holds the two resolvers to one answer over a shared corpus of seven destinations, with both outcomes
represented.

**A zone with no country codes is unscoped, deliberately.** That is how a postcode or division zone
spanning countries is spelled, and an integration test already relies on it — the sabotage that scopes
_every_ zone reddens exactly that case.

🔴 **This is a break with no contract change at all**: no request or response shape moved, so
`spec:diff` is silent by construction. What changed is which zone an address resolves to, which is the
class this document exists to record.

**Postcode FORMAT is still not validated**, by decision (§6.7). Per-country formats are reference data
this instance does not carry, and a table that is wrong in one row refuses real addresses — a worse
failure than the one it prevents. The money path closed at the matcher, where one condition covers
every route in, rather than at each surface that accepts an address.

**A client exists? No.** As of 2026-09-18 nothing consumes this API.

### Additive: a carrier credential can be withdrawn (wave 6, #905) 🔒

| Endpoint                              | Property                    | Was                          | Now                                            |
| ------------------------------------- | --------------------------- | ---------------------------- | ---------------------------------------------- |
| `POST /admin/shipping/carriers`       | `credentials.<field>`       | `string`                     | `string \| null` — `null` stores no field      |
| `PATCH /admin/shipping/carriers/{id}` | `credentials.<field>: null` | **400 `REQUEST_VALIDATION`** | **200**, and the field is removed from the row |
| `PATCH /admin/shipping/carriers/{id}` | `credentials.<field>: ""`   | keeps the stored value       | unchanged, deliberately                        |
| audit log                             | —                           | —                            | new action **`shipping.credential_remove`**    |

**Additive: a body that was refused is now accepted.** No request that worked yesterday behaves
differently, and the empty-string convention — the one an operator is most likely to have relied on —
is explicitly untouched.

🔒 **Why it was worth a schema change.** A secret written by mistake could not be taken back. The
merge only ever added or overwrote; `""` is documented as _leave as-is_, so the obvious guess did the
**opposite** of what a person expects; and `null` was refused by the schema. A credential is
write-only, so the operator could not even read the field to correct it — the only signal is the
NAME, which every actor holding `shipping.view` can read. At revocation time they could disable the
carrier or delete it, but the encrypted blob survived in a row that still looked configured.

**Three spellings, one character apart, each documented where it is used.** Omitted keeps, `""` keeps
(the panel renders a set credential as an empty box and posts it back untouched, so `""` meaning
_clear_ would have every unedited form clear every secret it displayed), `null` removes.

**The withdrawal has its own audit action**, naming the carrier and the field and never the value —
"which credentials did this instance stop holding, and who said so" is a question asked on its own,
and a filter that has to read metadata to answer it is a filter nobody writes.

**Removing a field that was never set is a 200 that records nothing.** A panel posting its whole form
sends `null` for every box nobody filled in; a 404 there would make the ordinary save fail on the
absence it is asking for.

**A client exists? No.** As of 2026-09-18 nothing consumes this API.

### BREAKING: a shipping method's references must resolve, and a dangling one refuses the checkout (wave 6, #911)

| Surface                                     | Request / state                                    | Was     | Now                                                     |
| ------------------------------------------- | -------------------------------------------------- | ------- | ------------------------------------------------------- |
| `POST /admin/shipping/methods`              | `formId` naming no form                            | **201** | **422 `VALIDATION_FAILED`** naming `formId`             |
| `POST /admin/shipping/methods`              | `mediaAssetId` naming no asset                     | **201** | **422**, naming `mediaAssetId` (both at once when both) |
| `PATCH /admin/shipping/methods/{id}`        | either of the above                                | **200** | **422**, and the stored method is untouched             |
| checkout, method whose `formId` is dangling | the questions were **skipped**, the order accepted | **201** | **400 `checkout.delivery_form_missing`**                |
| all three method surfaces                   | —                                                  | —       | plus `formResolved` and `mediaAssetResolved` (additive) |

**A method whose form was deleted silently stopped asking its required checkout questions** — a door
code, an access instruction, a customs declaration. The order was accepted and looked complete, and
nothing in the response, the order record or the admin DTO said a question had been skipped.

🔴 **The same function had already decided the opposite way, four blocks up.** A method that
`requiresSlot` with no window config is a loud refusal, with the reasoning written beside it: _fail
loudly rather than silently letting the order through with no delivery_. Two operator
misconfigurations, opposite answers, in one function — and a customs declaration is not less
load-bearing than a delivery slot. The two are now asserted side by side so the pair cannot drift
apart again.

**What was NOT taken: blocking the form delete** (§6.9). `formId` carries no relation, and adding one
is a migration this wave does not otherwise need — and coupling the two resources to prevent a state
the checkout can refuse is the larger change for the smaller gain.

**`formResolved` and `mediaAssetResolved` are the other half**, on the `taxClassResolved` precedent
(#904) on the same DTO rather than a second shape for the same idea. Without them an operator's first
news of a dangling reference is a customer who cannot pay. They are computed per DISTINCT reference on
a page rather than per row.

**Rows already stored dangling are not migrated and unrelated edits are not blocked.** A method whose
form was deleted stays editable — the operator has to be able to repoint it — and the answer keeps
saying the reference is broken.

**A client exists? No.** As of 2026-09-18 nothing consumes this API. The customer-facing half is a new
refusal at checkout, which is the point: an order that silently dropped a required answer is worse
than one that cannot be placed until an operator fixes the method.

### BREAKING: a form FILE field's upload policy governs its upload (wave 6, #821) 🔒

| Surface                                | Request / state                                | Was     | Now                                              |
| -------------------------------------- | ---------------------------------------------- | ------- | ------------------------------------------------ |
| `POST /forms/{slug}/upload/{fieldKey}` | field names a policy the bytes fail            | **201** | **422 `MEDIA_UNSUPPORTED` / `MEDIA_TOO_LARGE`**  |
| `POST /forms/{slug}/upload/{fieldKey}` | field names a policy row that no longer exists | **201** | **404 `upload_policy.unknown_key`**              |
| `POST /forms/{slug}/upload/{fieldKey}` | field names no policy                          | 201     | **201, unchanged** — still judged by `form_file` |
| `GET /forms/{slug}`                    | —                                              | —       | **unchanged**: no new property                   |

**Every per-field upload rule on a form was decorative.** An operator restricting a passport field
to PDFs under 1 MB got a field that accepted any image the instance-wide `form_file` policy allows,
at that policy's cap, on an **unauthenticated** endpoint — while the admin API reported the
restriction as saved and the media library showed the asset stored under it. `uploadFormFile`'s own
doc comment described the behaviour that did not happen.

**Why this is filed as breaking rather than as a bug fix.** No schema moved; 422 and 404 were both
already declared on the route. What changed is the ANSWER to a request a client may be making today
— an upload that succeeded yesterday can be refused now — and that is the thing a consumer has to
be told about, whatever the shape of the response says. The narrowing is the entire point: the
refusal is what the operator asked for when they named the policy.

**The fallback stays `form_file`, which is the decision inside the fix** (§12.22). The shared
`policyKeyFrom` falls back to `default`, and `default` admits SVG and video and caps an image at
15 MB. Routing the form path through the shared reader without saying which fallback it wants would
have fixed the configured case by LOOSENING every unconfigured one, on the same unauthenticated
endpoint — a wider hole than the one being closed. The fallback is now an argument supplied by the
caller that knows its context; the reading of a key that IS named is identical everywhere.

**The public form descriptor did not change.** The issue's cause analysis named two links, the
second being that `toPublicFormDTO` does not carry `config`. The repair joins the first link only:
the policy is resolved from the stored field definition, server-side. Widening an unauthenticated
read to carry operator configuration would have been a second, quieter contract change made in
service of the first — and `GET /admin/form-fields/{id}`'s scenario document had already recorded
why that asymmetry is correct.

**🔒 The endpoint is unauthenticated and rate-limited at 20 per 10 minutes.** This change can only
narrow what it accepts. The 404 for a vanished policy names the key in its params, which is operator
vocabulary rather than a secret, and it is unreachable through the admin API at all —
`assertPolicyUnreferenced` refuses to delete a policy a field still names, so reaching it takes a
direct write to the database.

**Stored assets are not re-judged.** A file accepted under the old behaviour keeps its asset row and
its `uploadPolicyId`; this governs subsequent uploads only, which is the same rule M36 T36.1b AC4
already stated for a policy that is edited.

**A client exists? No.** As of 2026-09-18 nothing consumes this API. A form renderer that was
relying on being able to upload anything `form_file` allows to a restricted field was relying on the
defect.

### BREAKING: a referenced asset must be one the caller uploaded, for this (wave 6, #910 · #898) 🔒

| Surface                                                     | Request / state                                                 | Was     | Now                                                  |
| ----------------------------------------------------------- | --------------------------------------------------------------- | ------- | ---------------------------------------------------- |
| `POST /forms/{slug}/submissions`                            | a FILE value naming an asset uploaded for another form or field | **201** | **422 `VALIDATION_FAILED`** naming the field         |
| `POST /forms/{slug}/submissions`                            | a FILE value naming somebody else's upload                      | **201** | **422**, same message — one refusal for every reason |
| `POST /forms/{slug}/submissions`                            | a FILE value already referenced by a submission                 | **201** | **422** — a reference is single-use                  |
| `POST /forms/{slug}/submissions`                            | a FILE value naming a media-library or case asset               | **201** | **422** — those declare no intent                    |
| `POST /content/{typeKey}/{slug}/comments`                   | a guest naming a member's attachment                            | **201** | **403 `ugc.that_attachment_isn_t_yours`**            |
| `POST /content/{typeKey}/{slug}/comments`                   | a member naming a guest's attachment                            | **201** | **403**                                              |
| `POST /content/{typeKey}/{slug}/comments`                   | an attachment uploaded for another entry, or reused             | **201** | **403**                                              |
| `POST /forms/{slug}/upload/{fieldKey}` · `…/ugc-attachment` | —                                                               | —       | unchanged; each now records what the upload is FOR   |

**Existence is not a permission.** A form submission checked that the referenced asset row existed
and asked nothing else — not who uploaded it, not what for. So an unauthenticated submission could
carry any asset id in the instance (a case document, a data export, another visitor's CV) and the
operator opening the lead was shown a file the submitter had no right to attach, with the
submission now asserting a relationship that does not exist. The UGC door had an ownership check
whose two operands were both conditional, and each condition was a hole: a guest skipped it
entirely, and a guest's upload could be claimed by any member. The member-to-member case was
enforced, which is what made the pair look covered.

**One rule, two vocabularies.** `src/services/media/asset-intent.ts` answers "may this actor
reference this asset, here?" and returns a REASON; each surface maps it to its own words. The form
gives one 422 for all four reasons **deliberately** — "that file is not yours" and "no such file"
would together make an unauthenticated endpoint an oracle for which asset ids exist. The UGC door
keeps the 403 and 400 its scenarios already pin.

**Ownership could not have carried this**, which is why there is a new column rather than a new
comparison. `createdById` is null for every guest upload, so it separates no two guests, and
identical for every upload by one member, so it would not stop that member attaching their own case
document. What an upload was FOR is a fact only the upload holds: `assets.upload_intent`, written
when the bytes are accepted, and `assets.upload_intent_used_at`, written when a record references
it.

**A reference is single-use** (AC3, decided rather than inherited). Two anonymous visitors of one
form are both `createdById: null`, so no ownership rule can tell them apart; single use shrinks
"any guest may reference any guest's upload to this field" to "…in the window before the uploader
submits". The spend happens AFTER the record is written, so a submission refused by a later rule
does not cost the visitor their upload.

**The intent joined the asset DEDUPE KEY**, and that is a schema change with a behaviour behind it.
`Asset` is deduped on `[checksum, uploadPolicyId, organizationId]`; without the intent there, a
visitor attaching one document to two questions would get the row stamped for the first field back
from the second upload, the second reference would be refused, and re-uploading could never clear
it. The new member is `TEXT NOT NULL DEFAULT ''` rather than nullable **because Postgres treats
NULLs in a unique index as distinct** — a nullable member would silently end the dedupe for every
upload that declares no intent, one row per media-library upload of identical bytes.

**Assets uploaded before this are referenced by nobody new.** They carry the empty intent, and an
empty intent matches no reference. An upload in flight when this lands is refused on submit with the
same "please re-upload" the dangling-asset branch has always given, and no submission or post
already stored is touched.

🔴 **Two more doors of the same shape were found by the census and are NOT fixed here**: the offline
payment receipt #1091 and the profile avatar
#1092. Both are recorded as `unguarded` in
`test/endpoint/_meta/asset-reference-guard.test.ts`, which classifies every read of an asset by id
and fails closed on a new one. Neither can be closed by adding the check alone — each needs an
upload endpoint to stamp an intent at, and neither has one.

**A client exists? No.** As of 2026-09-18 nothing consumes this API. A client that uploads a file
and then submits it — the flow the two-step design exists for — is unaffected; the refusals are all
for references that flow never produces.

### BREAKING: a return's evidence is uploaded, resolved and owned (wave 6, #1022) 🔒

| Surface                                  | Request / state                                         | Was     | Now                                                                         |
| ---------------------------------------- | ------------------------------------------------------- | ------- | --------------------------------------------------------------------------- |
| `POST /me/orders/{id}/claims`            | `evidenceAssetIds` naming anything that is not an asset | **201** | **422 `VALIDATION_FAILED`** on `evidence`                                   |
| `POST /me/orders/{id}/claims`            | an asset another customer uploaded                      | **201** | **422**, byte-identical to "no such asset"                                  |
| `POST /me/orders/{id}/claims`            | this customer's asset from a DIFFERENT order            | **201** | **422**                                                                     |
| `POST /me/orders/{id}/claims`            | an asset already cited by another claim                 | **201** | **422** — a citation is single-use                                          |
| `POST /me/orders/{id}/claims`            | the same id twice in one request                        | **201** | **422** — refused, not de-duplicated                                        |
| `GET /me/returns/{id}` · the raise's 201 | —                                                       | —       | plus `evidenceAssetIds` (additive; `[]` for every claim raised before this) |
| `POST /me/orders/{id}/claims/evidence`   | —                                                       | —       | **NEW**: the endpoint the ids come from                                     |

**Three of five return reasons required evidence, and the requirement was enforced by COUNTING the
ids.** They were never resolved to an asset, never checked against the caller and never stored, so
forty characters of `x` satisfied it. The customer believed their photographs were attached; the
inspector opening an authenticity claim — the reason that exists because provenance is in question —
had nothing to look at; and the rule read as enforced in every review of the file, because
`requiresEvidence` is a column, is seeded on three reasons, is checked, and refuses.

🔴 **There was no door, and that is why this is an endpoint and not only a check.** The issue assumed
the ids "already come from the media pipeline". They do not: no customer-facing endpoint accepts an
upload at all. Adding the resolution and the ownership check alone would have refused every
evidence-bearing claim — turning "accepts a fake" into "breaks three of five reasons". `POST
/me/orders/{id}/claims/evidence` is the missing half: multipart, one file, images and PDFs to 10 MB,
stamped with the order it was uploaded against.

**A citation is checked by the rule the form and UGC doors share** (#910): uploaded for THIS order, by
THIS caller, and not cited before. 🔒 One message for every reason, because "that file is not yours"
and "no such file" would together tell a customer holding a guessed id that the file is there — the
refusal is asserted byte-identical to the one an id that never existed gets.

**Stored as an `Attachment` under `claim`/`evidence`**, the polymorphic index M36 T36.2a built for
this. No new column, no new relation, and no migration for one — the only migration is the seeded
`claim_evidence` upload policy, which is 🔒 PRIVATE: the public media proxy refuses it, because a
damage photograph is of somebody's purchase and usually of their home.

**Volunteered evidence on a reason that needs none is stored, not refused.** A customer who
photographs a withdrawal is being helpful; the checks are identical and only the demand differs.

**Nothing is backfilled and nothing could be.** No evidence has ever been stored, which is the defect.
Claims already raised read back `evidenceAssetIds: []`, which is true of them. A client that sent
placeholder ids to satisfy the requirement will now be refused — that is the repair, not a casualty
of it.

**The subject-access export names the evidence** by original filename and date, since the system now
keeps files a person sent.

**A client exists? No.** As of 2026-09-18 nothing consumes this API. A storefront that wants evidence
must now upload it first, which is the flow the two-step design already uses for form files.

### Additive: an operator can withdraw a return (wave 6, #1030)

| Surface                              | Request / state                              | Was                       | Now                                  |
| ------------------------------------ | -------------------------------------------- | ------------------------- | ------------------------------------ |
| `POST /admin/claims/{id}/transition` | `{ toStateKey: "cancelled" }`                | **422** asking to confirm | 422, unchanged                       |
| `POST /admin/claims/{id}/transition` | `{ toStateKey: "cancelled", confirm: true }` | **400 `Unknown field.`**  | **200**, and the return is withdrawn |
| `POST /me/returns/{id}/cancel`       | any                                          | —                         | unchanged                            |

**The refusal asked for something the request had no way to send.** `cancel_claim` guards on
`confirm === true`; `confirm` reached that guard only from the CUSTOMER's cancel route, whose schema
requires it. The admin transition body is `additionalProperties: false` over
`toStateKey`/`note`/`notifyUser`, so sending `confirm` was a 400 and omitting it was the 422. There
was no third option, and a refusal that names a field the caller cannot carry reads as their mistake.

**Additive, not breaking**: one optional property joins a request body, and the only answer that
changes is one that was a 400 for a field that is now accepted. Nothing that worked stops working.

**Optional rather than required**, because one transition guards on it — a body-level `required`
would make every other move ask for a confirmation nothing reads.

**`allowAdmin` is now STATED on the seeded `cancel_claim` row.** The seed applies `allowAdmin ?? true`,
so "an operator may withdraw a return" was a default nobody recorded, and the guard made that default
unusable. A default that cannot be exercised is not a permission.

**The guard still refuses an unconfirmed withdrawal from either door.** It protects against a
one-click cancel, which is a statement about how the door is opened rather than about who is at it.

**A client exists? No.** As of 2026-09-18 nothing consumes this API.

### BREAKING: the menus read is bounded (wave 6, #938) 🔒

| Surface      | Request / state                        | Was     | Now                                                   |
| ------------ | -------------------------------------- | ------- | ----------------------------------------------------- |
| `GET /menus` | more than 10 DISTINCT slugs            | **200** | **400 `BAD_REQUEST`**, naming the maximum             |
| `GET /menus` | a `slugs` string over 1 210 characters | **200** | **400 `REQUEST_VALIDATION`** on `slugs`               |
| `GET /menus` | the same slug repeated twenty times    | 200     | 200, unchanged — the cap counts DISTINCT slugs        |
| `GET /menus` | no `slugs`, or an empty one            | `{}`    | `{}`, unchanged — now documented on the route         |
| `GET /menus` | any successful read                    | —       | plus an `ETag`, and 304 on `If-None-Match` (additive) |

**The list had no cap anywhere.** One Redis read per slug plus, on a miss, one to two queries, all
issued at once — 1,200 slugs was a 200. The route is public and unauthenticated at 100 requests a
minute per address, so it was roughly a hundred-thousand-fold multiplier on one address's budget
against a connection pool a worktree sizes at five. Amplification rather than a usable denial of
service, which is why it is medium rather than high.

**Ten, and refused BEFORE the first lookup** — the order matters as much as the number, and it is
what `GET /content/{typeKey}/specs/compare` already did. Ten admits every real use: a header, a
footer, a mobile drawer and a couple of column menus is four or five, and the seed ships four.

**Two bounds, and neither is the other's substitute.** `maxLength` bounds the BYTES the parser
handles before any code of ours runs; the count bounds the WORK the handler does. A megabyte of
commas passes a count check having already been parsed, and ten one-character slugs pass a length
check having done ten lookups. 🔴 They overlap, and the character bound fires first for a long list —
a 1,200-slug request is now `REQUEST_VALIDATION`, not the cap's `BAD_REQUEST`.

**The ETag is the additive half**, and the one a storefront notices: this is the call it makes on
every page render, and it was the one surface of the pair that could not answer a 304 while its
single-menu sibling could.

**A client exists? No.** As of 2026-09-18 nothing consumes this API. A storefront asking for its
header and footer is four orders of magnitude inside the cap.

### Behaviour change, not a contract change: a signed-in customer is recorded as themselves (wave 6, #1039)

| Surface                             | Request / state                               | Was                | Now                                            |
| ----------------------------------- | --------------------------------------------- | ------------------ | ---------------------------------------------- |
| `POST /inventory/waitlist`          | a signed-in caller                            | row `userId: null` | the row carries their `userId`                 |
| `POST /inventory/warranty/register` | a signed-in caller                            | row `userId: null` | the row carries their `userId`                 |
| both                                | a guest, or an expired/rotten token           | 202/201            | unchanged — still accepted, still anonymous    |
| both                                | a DEACTIVATED account's valid token           | row `userId: null` | unchanged — the guard downgrades it to a guest |
| both                                | a signed-in caller whose body `email` differs | the typed address  | unchanged — the account does not overwrite it  |

**No request or response shape moves**, which is why this is a behaviour change rather than a contract
one: two columns that were always null now hold a value when the caller is signed in.

**Two handlers read `request.user?.userId ?? null` on routes that registered no `onRequest` hook**, so
`request.user` was never populated and the line was dead. Every waitlist entry and every warranty
registration was anonymous, while the columns, their relations and the code all read as though the
linkage worked. Nothing was broken today — the privacy export already matches on address as well,
with a comment saying why — and the cost was the next feature built on a column that is always null.

🔴 **The handlers read `request.authUserId`, not `request.user.userId`.** They are not the same value:
the first is what `authenticateOptional` DECIDED, and it excludes a 2FA challenge token and a
deactivated or deleted account. Adding the hook while keeping the payload read would have linked a
user the system had switched off, and it would have looked like the repair working.

**The hook is per-route.** `verify` and `unsubscribe` sit in the same file, read no identity, and do
not get it — a file-level hook would decode a session on two more public endpoints for nothing.

**A client exists? No.** As of 2026-09-18 nothing consumes this API. A client sees no difference at
all; only the stored rows change.

### A menu item's href is a URL, and a bad field is one envelope (wave 7, #939)

| Surface                                                | Request / state                                                            | Was                             | Now                                                        |
| ------------------------------------------------------ | -------------------------------------------------------------------------- | ------------------------------- | ---------------------------------------------------------- |
| `POST`/`PATCH /admin/menus/{id}/items`                 | `href` with a non-navigable scheme, userinfo, or a protocol-relative shape | `201`/`200`, stored             | **`422 VALIDATION_FAILED`**, `details.fields.href`         |
| the same                                               | an absolute foreign URL under `INTERNAL`, or a bare path under `EXTERNAL`  | `201`/`200`                     | `422`, `details.fields.href`                               |
| the same                                               | an href carrying a tab, LF or CR                                           | stored verbatim                 | stored **normalised** — the string a browser would follow  |
| the same                                               | a missing href for a link type that needs one; a `NONE` carrying one       | `400 BAD_REQUEST`, no `details` | `422 VALIDATION_FAILED`, `details.fields.href`             |
| the same                                               | `iconSlug` **and** `iconAssetId`; or an `iconAssetId` naming nothing       | `400 BAD_REQUEST`, no `details` | `422`, naming both fields / naming `iconAssetId`           |
| the same                                               | an undeclared body property                                                | `400 REQUEST_VALIDATION`        | unchanged — a request the API never had is not a bad field |
| `GET /menus/{slug}` (public)                           | an item whose stored href would be refused today                           | served verbatim                 | **`href: null`**, the item kept                            |
| `GET /admin/menus/{id}`                                | every item                                                                 | —                               | carries `hrefNavigable: boolean`                           |
| the `url` field type (content, profile, setting, form) | userinfo, control characters, over 2048 chars                              | accepted                        | refused `field.url.invalid`                                |
| the same                                               | a value with a tab, LF or CR                                               | stored verbatim                 | stored normalised                                          |

**Two statuses move and one property is added.** `422` is newly declared on both menu-item write
routes (`spec:diff`: `response-status-added`, additive). The refusals that moved from `400` to `422`
are the behaviour change: a client branching on `400` for a bad menu field now sees `422`.

🔴 **The `400 → 422` move is deliberate and is the one thing here a reader might call gratuitous.**
It is not: `details.fields` is the contract the admin panel renders inline field errors from, and an
endpoint that answers a bad field two different ways — one of them carrying no field at all — makes
that contract unusable for half its own refusals. That is #833's complaint, and wave 7 §6.4 answers it
by folding these into one envelope. The schema's own `400 REQUEST_VALIDATION` for an **undeclared
property** stays where it is, because a request the API never had is a different event from a value it
does not accept.

**A client exists? No.** As of 2026-09-18 nothing consumes this API.

### A download token belongs to its caller (wave 7, #894 · #945)

| Surface                                            | Request / state                                                    | Was                                                 | Now                                                                 |
| -------------------------------------------------- | ------------------------------------------------------------------ | --------------------------------------------------- | ------------------------------------------------------------------- |
| `GET /me/cases/{id}/documents/{docId}/download`    | a token minted by somebody else, from the same address             | **`200` + the bytes**                               | `404`, the surface's own not-found                                  |
| `GET /admin/cases/{id}/documents/{docId}/download` | a token minted by another officer, same address                    | **`200` + the bytes**                               | `404`                                                               |
| both                                               | the minter redeems their own token, and may still see the document | `200`                                               | unchanged                                                           |
| both                                               | the minter redeems after their access to the document has gone     | `200`                                               | `404` — access is re-checked when the token is SPENT                |
| both                                               | a row minted before this change (no recorded minter)               | `200`                                               | `404` — fails closed; costs at most one re-mint of a 2-minute token |
| both                                               | reuse, expiry, foreign address                                     | `410` / `403` / `403`                               | unchanged                                                           |
| the audit log                                      | a completed download                                               | `case_document.downloaded` with **`actorId: null`** | the row names the caller                                            |

**No request or response shape moves**, and `404` was already declared on both routes. What changes
is who a token works for.

🔴 **404 rather than 403, deliberately.** It is the answer every other document-not-yours case on this
surface gives, so a token found in a log cannot be used to enumerate which document ids exist.

🔴 **Two checks, and they answer different questions.** `mintedById === caller` makes a leaked token
useless to anybody else — including another administrator who could have minted their own. Re-running
`accessibleDocument` at redemption makes a _withdrawn_ access stop it. The minter check alone would
pass a revoked operator; the access check alone would let any `cases:manage` holder spend a token out
of a proxy log.

**Migration:** `20260919090000_case_download_token_actor` adds two nullable columns
(`minted_by_id`, `used_by_id`). No backfill — an unattributed row is refused.

**A client exists? No.** As of 2026-09-18 nothing consumes this API.

### Four JSON bags that were declared and emptied on the wire (wave 7, #897 · #949)

| Surface                                       | Property             | Was on the wire        | Now              |
| --------------------------------------------- | -------------------- | ---------------------- | ---------------- |
| `GET /admin/audit-logs/`                      | `logs[].metadata`    | **`{}`** for every row | the stored value |
| `GET /admin/support-visits/{visitId}`         | `actions[].metadata` | **`{}`**               | the stored value |
| `GET /admin/timeline/{targetType}/{targetId}` | `nodes[].payload`    | **`{}`**               | the stored value |
| six `…/coupon-rulebooks…` operations          | `…audience.query`    | **`{}`**               | the stored value |

**Additive: four properties that were always declared start carrying their contents.** A client that
branched on `metadata` being empty was branching on a serialisation bug.

🔴 **The spelling was measured, not chosen.** The union
`type: ["object","array","string","number","boolean","null"]` gives fast-json-stringify nothing to
write for an object, so it emits `{}`. The obvious repair — `{ type: "object", additionalProperties:
true }`, the idiom one module over — turns `null` into `{}`, an array into `{"0":…}` and a string
into a map of its characters; `{ type: ["object","null"], additionalProperties: true }` **throws** on
a scalar, which is a 500 raised after the handler has returned. `{}` — an open schema — is the only
declaration that round-trips every JSON value these columns may hold.

That deliberately moves them into the population #922 counts as unfiltered. It is the right trade for
a bag whose contents are decided by its writers, and the reason is written at each declaration, which
is the form #922's own rule will require.

**No status, route or request shape changes.**

### BREAKING: the form-builder's field picker is a page, not the whole catalogue (wave 7, #823 · #845)

| Surface                   | Request / state                       | Was                         | Now                                                      |
| ------------------------- | ------------------------------------- | --------------------------- | -------------------------------------------------------- |
| `GET /admin/form-fields/` | no query                              | every field in the instance | the first **20**, plus `total`, `page`, `pageSize`       |
| `GET /admin/form-fields/` | `?page=2&pageSize=50`                 | ignored — all rows          | that page, and `total` says how many there are           |
| `GET /admin/form-fields/` | `?limit=5` (or any unknown parameter) | **200**, silently ignored   | **400 `REQUEST_VALIDATION`** — the querystring is strict |
| `GET /admin/form-fields/` | `?type=SELECT` · `?isActive=false`    | did not exist               | narrows, and `total` counts the FILTERED set (additive)  |
| `GET /admin/form-fields/` | `?sort=-createdAt` · `createdFrom/To` | did not exist               | the baseline ascending list contract (additive)          |
| `GET /admin/form-fields/` | no `isActive`                         | active AND retired rows     | unchanged — still both                                   |

**The truncation is the break, and it is the point.** `listFieldDefinitions()` was
`findMany({ orderBy: { createdAt: "asc" } })` — no `skip`, no `take`, no filter — and
`FormFieldDefinition` is declared `global_("the reusable field vocabulary.")`, so the array was
every field every organisation had ever authored. Fields are RETIRED with `isActive` rather than
deleted, deliberately, "so a retired field disappears from the picker without breaking historical
submissions" — so the one thing this collection does is grow, and the screen that reads it is the
form builder's first call.

**It could not be made additive.** A page parameter that only takes effect when asked would leave
the default read unbounded, which is the defect; and the default read is precisely the one a panel
makes. The alternative — a bigger default, say 500 — is the same silent truncation with a larger
number in it. So the response gained `total`/`page`/`pageSize` (additive) and the array became a
page (breaking), on the `contentFieldListResponseSchema` precedent beside it: the content-side
field picker has paged since M58 and this is its twin.

**`isActive` omitted still returns both.** The sibling defaults to active-only; this one must not.
This is the screen an operator uses to bring a retired field back, and a filter defaulting to
active would hide the rows the screen exists to show. The filter is offered, the default is the
behaviour that was already there.

🔴 **The sweep that exists to refuse exactly this had passed for the life of the endpoint**,
because `fieldListResponseSchema` was named in its `EXEMPT` map with the sentence _"one form's
fields — reordering needs all of them"_ — which describes `formSchema` and `publicFormSchema`, the
two entries beneath it. An exemption with no reason reads as an oversight; an exemption with the
WRONG reason reads as a decision. #845 is the structural half: the map is now two maps — `EXEMPT`
(_a collection that deliberately does not page_) and `NOT_A_LIST` (_not a collection at all; the
matcher reached into an envelope_) — and each is checked against the shape of the schema it names.
Eight entries moved; one — this one — was deleted because the endpoint now pages.

🔴 **A page that repeats page one carries the metadata and truncates anyway.** The first version of
the scenario asserted `total`, `page`, `pageSize` and a length of ten, and `skip: 0` passed it. The
assertion is now that pages one, two and three are disjoint and together the whole set — measured,
by sabotage, not assumed.

**A client exists? No.** As of 2026-09-18 nothing consumes this API. The admin panel is built
against this contract rather than the other way round.

### Additive: 275 operations document the 400 they were already answering (wave 7, #876)

| Surface                                        | Request / state                              | Was                             | Now                                      |
| ---------------------------------------------- | -------------------------------------------- | ------------------------------- | ---------------------------------------- |
| 278 operations that accept an input            | a request the validator rejects              | **400** — undocumented          | **400** — documented, same body          |
| every one of them                              | any other request                            | unchanged                       | unchanged                                |
| any route with a path parameter                | a segment over 100 characters                | **414** with Fastify's own body | **414** in the contract envelope         |
| 26 path parameters declaring `maxLength` > 100 | a segment between 101 and the declared bound | **414**, before validation      | the declared bound is the one that fires |

**Nothing about the responses changed — only what the document says about them.** A documented
status is not a new status: every one of these 275 operations has answered 400 for a malformed
request since the day it was written, because Fastify validates the request against the schema the
route already declares. `spec:diff` reports all of it as `response-status-added` and nothing as
breaking, which is the correct reading.

**425 of 678 operations declaring an input did not document `400`**, and the figure had not moved
while the surface grew — so it was the default rather than a backlog. A client generated from this
document had no branch for the most common failure it will meet, and the panel renders inline field
errors from a `details.fields` contract the document never mentioned.

🔴 **Only 512 of the 678 are in the rule, and the difference is the interesting part.** Declaring a
status an endpoint cannot produce is the same defect in the other direction: a document that
promises a 400 nobody can trigger is as wrong as one that hides a 400 everybody will meet. A request
is refusable when it carries a body, a querystring, or a path parameter with a BOUND — `pattern`,
`format`, `enum`, `maxLength`, or a non-string type. A bare `{ type: "string" }` path segment cannot
fail validation: every string satisfies it, and an empty segment matches a different route or none.
The 166 operations in that position answer 404 for a bad id, which is the right answer.

🔴 **The 414 was the only response in the API a client could not parse.** Fastify raises it during
ROUTING, before `setErrorHandler` exists, so it answered with its own
`{ error, code, message, statusCode }` body — on every route that takes a path parameter. The
not-found handler was written for precisely this reason and covers a different door. `frameworkErrors`
now renders the contract envelope; the status Fastify chose is kept, because it is the right one, and
414 is a transport-level answer like 413 and 429 and is not declared per operation.

🔴 **And `maxParamLength` defaulted to 100**, which is checked before validation — so it was a silent
ceiling over every declared path bound, and twenty-six parameters declared one above it (two at 512,
twenty at 200, four at 128). A caller told the limit was 200 got a 414 at 101. Nothing was broken in
practice — the longest token the system actually mints is 69 characters — but the document described
a limit that could not be reached. The ceiling is now `MAX_PATH_PARAM_LENGTH`, consumed by both
Fastify and a conformance rule, so the two cannot drift apart again.

**A client exists? No.** As of 2026-09-18 nothing consumes this API. Every change here makes the
document match behaviour that was already there.

### Additive: 80 operations document the 422 and 409 their SERVICES throw (wave 7, #914 · #969 · #973 · #994)

| Surface                                  | Request / state                          | Was                              | Now                                |
| ---------------------------------------- | ---------------------------------------- | -------------------------------- | ---------------------------------- |
| 50 operations reaching `ValidationError` | a refusal raised below the route         | **422** — undocumented           | **422** — documented, same body    |
| 14 operations reaching `ConflictError`   | a duplicate key, a state that forbids it | **409** — undocumented           | **409** — documented, same body    |
| 8 + 8 upload operations                  | a file too large, a type not allowed     | **413** / **415** — undocumented | documented, same body              |
| `POST` + `PATCH /admin/shipping/methods` | a duplicate `key`; an unknown rule type  | 409 / 422, undeclared            | declared, matching the rate writes |
| the payment webhook                      | a transaction already settled            | 409 / 422, undeclared            | declared in the PROVIDER's shape   |

**Nothing about the responses changed.** `spec:diff` reports every one as `response-status-added` and
nothing as breaking. This is the other half of #876: that task closed the statuses a SCHEMA produces,
and these are the ones a SERVICE produces — `422` from the domain `ValidationError`, `409` from
`ConflictError`, three or four files below the `response` map that has to declare them, in a module
the route file does not import and whose name does not appear in it.

**Four issues were the same omission found by hand on four surfaces**, which is the definition of
something that should be derived. It is derived now: a function-level reach from each route's named
handler through its imports, collecting `new <Error>` to a depth of ten. The first run found **80**,
including all four issues' own routes.

🔴 **The derivation over-approximates and says so.** It is structural, so a branch a route will never
take still counts; it drops calls inside a `try`, because a swallowed throw cannot reach a client; it
starts at a NAMED handler, so 68 inline arrows are invisible — and that blindness is itself ratcheted,
because an approximation that can quietly widen is not a guard. The full list of what it cannot see is
in `test/endpoint/_meta/error-reach.ts`, written there rather than discovered later.

**The one place the shape differs:** `POST /webhooks/payment/{providerKey}` declares its 409 and 422
in `webhookErrorSchema`, the provider-facing shape the rest of that file uses, not `errorRef`. A
webhook's reader is the provider, not our own clients (#532).

**A client exists? No.** As of 2026-09-18 nothing consumes this API. Every change here makes the
document match behaviour that was already there.

### BREAKING: a refusal no handler produced answers in the house envelope (wave 7, #924 · #1038)

Two refusals reach a client without any of our code choosing them: Fastify's own — a content type it
has no parser for, a body over the limit, a path segment too long — and `@fastify/multipart`'s — not
multipart, over the request ceiling, a stream that closed early. Every one of them arrived with the
error code `BAD_REQUEST` and the library's literal English string, on a status the route did not
declare.

| Surface                         | Request                                  | Was                                                    | Now                                                                |
| ------------------------------- | ---------------------------------------- | ------------------------------------------------------ | ------------------------------------------------------------------ |
| every multipart route (9)       | a file over the request ceiling          | `413 BAD_REQUEST "request file too large"`, undeclared | `413 MEDIA_TOO_LARGE`, translated, naming the policy's own ceiling |
| every multipart route (9)       | a body that is not multipart             | `406 BAD_REQUEST "the request is not multipart"`       | `415 UNSUPPORTED_MEDIA_TYPE`, translated, declared                 |
| every multipart route (9)       | a malformed part, a forbidden field name | `400`/`406 BAD_REQUEST`, the plugin's English string   | `400 MULTIPART_INVALID`, translated                                |
| any route                       | a content type Fastify has no parser for | `415 BAD_REQUEST`                                      | `415 UNSUPPORTED_MEDIA_TYPE`                                       |
| any route                       | a JSON body over the transport limit     | `413 BAD_REQUEST`                                      | `413 PAYLOAD_TOO_LARGE`                                            |
| any route with a path parameter | a segment over `maxParamLength`          | `414 BAD_REQUEST`                                      | `414 URI_TOO_LONG`                                                 |

**Breaking because a code changed, not because a status did.** The status a caller sees is the same
in every row but one; what changed is the `code` beside it. A client switching on `error.code` was
reading `BAD_REQUEST` on a 413, a 414 and a 415 — the name of a status the response was not. The rule
now is one line and is checked against Node's own status table: **a code may not name a status other
than its own.** `codeForStatus` in `errorHandler.plugin.ts` is the only place that decides, and
`test/unit/pre-handler-refusals.test.ts` derives the statuses the installed framework and plugins can
actually produce and asserts every one of them has a row.

**The one status that moved: 406 → 415.** `@fastify/multipart` answers a non-multipart body with 406,
which is the status for "nothing I can produce satisfies your `Accept`" (RFC 9110 §15.5.7) and is not
about the body the caller sent. #1038 proposed 400 instead, reasoning that "send multipart" is one
fact to a caller and should have one answer. That reasoning is right and points past 400: **the same
route already answers `Content-Type: application/xml` with 415**, from Fastify's own content-type
check, so 400 would have left the split it was meant to close — two statuses for one mistake,
depending on which wrong type the caller guessed. 415 is the sentence HTTP already has for it, it was
already declared on six of the seven route files, and choosing it means **406 does not appear anywhere
in this API**. Both paths are asserted side by side in `local-upload.test.ts`.

**413 keeps `MEDIA_TOO_LARGE` — the same code as the per-kind 422**, deliberately. They are one fact
to a caller with one remedy: send a smaller file. The status is what separates them, and it is the
half that carries the distinction — 413 is "larger than a request may carry", 422 is "larger than
this kind's policy allows". `media-library.test.ts` S6 asserts both in one scenario, so a repair that
collapsed one into the other reddens.

**The message names the ceiling that actually applied.** The admin media upload narrows the parser's
limit per request to the policy's own, and the abort arrives carrying nothing but a code — so the
caller that narrows it records what it narrowed it to (`request.uploadCeilingBytes`), and a refusal
naming the plugin's 200 MB on a policy capped at 8 is impossible rather than unlikely. The figure is
still a rounded megabyte in both this path and the per-kind one; **#1026 (W7.18) owns the unit** and
unifies the two.

**Two declarations were removed, and that is the correction of a wrong derivation.** W7.6's reach read
`UnsupportedMediaError` as a 415 and `MediaTooLargeError` as a 413 **from their class names**; both
are 422. So `POST /admin/media/uploads/{id}/confirm` and `PUT /admin/media/{id}/focal-point` declared
two statuses nothing on those paths can produce, and the focal-point route did not declare the 422 it
can. The table is now built by constructing the classes, and the two routes declare 422.

**A client exists? No.** As of 2026-09-18 nothing consumes this API.

### BREAKING (on paper): a declaration that could not be true (wave 7, #992 · #999 · #1031 · #921)

The reverse of the two entries above, and the direction a sweep for _missing_ statuses would cement.
Four declarations that said something the code does not do.

| Surface                               | Declared                                                          | Now                                                                   |
| ------------------------------------- | ----------------------------------------------------------------- | --------------------------------------------------------------------- |
| `POST /admin/entries/{id}/duplicate`  | `422` — a status nothing on the path can produce                  | removed; the 400 it really answers is unchanged                       |
| `POST /admin/entries/{id}/translate`  | no `422` — a status it answers on any locale that is switched off | declared (by W7.6's derivation, before this task reached it)          |
| `POST`/`PUT /admin/report-schedules/` | `dayOfWeek`/`dayOfMonth` "Required for … and refused otherwise"   | the description says what the code does: defaulted, or ignored + null |
| `GET /admin/claims/`                  | (document already correct)                                        | the TypeScript naming `raisedAtFrom`/`raisedAtTo` is gone             |

**`spec:diff` reports one breaking change and it is breaking on paper only.**
`response-removed` is the right classification for the tool to make — a status leaving a document is
normally a branch a client loses — and the row is here rather than an exemption in the gate, because
the judgement belongs to a person. The 422 in question was **never answered**: the service's only
`ValidationError` is the `count` bound, and `duplicateEntryBodySchema` carries the same bound under
`additionalProperties: false`, so every value that could reach the service guard is refused by AJV
first with `400 REQUEST_VALIDATION`. The guard stays — two in-process callers (`entries.bulk.ts`,
`entry-translation.service.ts`) do not pass through the schema. What went is the claim that a client
would ever see it. `entry-derivation.test.ts` asserts the 400 and the absence of the 422 side by side.

The two bounds were also written twice, `maximum: 20` and `MAX_COPY_COUNT = 20`, with only the
schema's copy reachable from HTTP — so raising one was a silent no-op. The schema imports the
constant now.

**The report-schedule descriptions change what the document PROMISES, not what the API accepts.**
`dayOfWeek` and `dayOfMonth` published _"Required for WEEKLY and refused otherwise"_; the controller
defaults the one the cadence uses and nulls the other. A client generated from that document would
have refused a body this API accepts. The nulling is deliberate and `inputFrom` argues for it — the
database refuses a WEEKLY row carrying a day of the month, and a caller who sent both is better told
what they got than refused on a constraint whose message names a check; the response shows the null.
The defaulting was never decided anywhere, and Monday is a defensible value for it (ISO-8601 starts
the week there), so it is documented rather than removed. **The stricter reading — require the
matching day, refuse the other — was considered and not taken**: it refuses bodies that work today
for a caller who is already told what was stored.

The conditional default cannot be a JSON Schema `default`, which has no way to say _only when
`cadence` is WEEKLY_ and which AJV would apply under every cadence. So it is prose, and the scenario
reads the sentence back out of the generated document and asserts it against the three requests that
prove it.

**#1031 and #921 change no document at all.** #1031 was a TypeScript `Querystring` naming
`raisedAtFrom`/`raisedAtTo` — the only two places in the repository that named the parameter, naming
it wrongly; the real pair is `raisedFrom`/`raisedTo`, derived by `defineListContract` from the
`raisedAt` column. A TypeScript type validates no request, so nothing was broken and nothing changes:
that spelling was refused with `Unknown field.` before and is refused now. #921 was a route comment
claiming `422` for a parity failure the service answers `400` for.

🔴 **No guard was written for "declared and unreachable", and #1095 records the reason.** A
missing-status guard fails safe — its false positives add a documented status, which costs a client
nothing. This one fails the other way: a false positive **removes** a branch a client needs, and the
removal is invisible until the status arrives. Inverting an over-approximating reach gives an
under-approximation of unreachability, which is the shape that deletes a correct declaration — and
reachability standing in for something adjacent is the mistake wave 2 made twice. The three known
sites are exempted by hand, each naming the check that refuses first.

**A client exists? No.** As of 2026-09-18 nothing consumes this API.

### Behaviour change: four endpoints answer their declared success instead of 500 (wave 7, #1042)

The wave's only `priority::critical`. Four of the nine membership-plan endpoints answered
`500 INTERNAL_SERVER_ERROR` on **every** success, and two of them had already written by the time
they did it.

| Operation                                 | Was                                    | Now                |
| ----------------------------------------- | -------------------------------------- | ------------------ |
| `POST /admin/membership-plans/`           | **500**, and the plan was created      | `201 { plan }`     |
| `POST /admin/membership-plans/categories` | **500**, and the category existed      | `201 { category }` |
| `GET /admin/membership-plans/{id}`        | **500** — it had never returned a plan | `200 { plan }`     |
| `PATCH /admin/membership-plans/{id}`      | **500**, and the change persisted      | `200 { plan }`     |

The route declared the bare entity — `planResponseSchema`, whose `required` names seven properties —
where the controller sends `{ plan }`. fast-json-stringify raises on the missing properties, Fastify
turns that into a 500, and **the handler has already returned**, so the write is committed. The
operator created a plan, was told something went wrong, tried again, and was told the key was taken.
It did not work, and also it did.

The repair is two schemas, `planEnvelopeSchema` and `planCategoryEnvelopeSchema`. The entity schema is
untouched: the LIST endpoints use it as `plans: { items: planResponseSchema }` and were always
correct, which is the contrast that identified the defect.

**`spec:diff` reports 66 breaking changes here, and every one of them is the repair.** The
comparator sees `response-property-removed` sixty-six times — `id`, `key`, `name` and the rest of the
plan's properties leaving the TOP LEVEL of the 201, because they moved under `plan`:

```
POST   /admin/membership-plans/           20
PATCH  /admin/membership-plans/{id}       20
GET    /admin/membership-plans/{id}       20
POST   /admin/membership-plans/categories  6
```

That classification is correct and the tool should not be taught otherwise. **It is also the exact
inverse of the truth**, and the row is here to say which: those properties were never at the top
level of any response a client received, because every one of those responses was a 500. The document
described a body the endpoint could not produce; it now describes the body it does produce. A client
generated from the old spec had a type for a response that never arrived.

🔴 This is the case the `breaking-change` label exists for and the case a green `spec:diff` would
have been useless for. The judgement — _is a removed property a loss?_ — needs a person who knows the
endpoint answered 500, and no comparator can know that from two documents.

**The two DELETEs are deliberately unchanged.** `DELETE /admin/membership-plans/{id}` and
`…/categories/{id}` declare `200: { type: "object" }` while the services return `{ deleted: true }`,
so a schema with no `properties` serialises none and the caller receives `{}`. Same root cause,
quieter, and **one decision rather than a defect**: what a DELETE answers is settled once, in W7.12
(#895).

**The rule, which is the point.** Nothing caught this, and the reason is worth more than the fix. The
service tests proved all eight acceptance criteria against the SERVICES, with no `app.inject`
anywhere, so nothing ever serialised a response. The one suite that drove these routes asserts its
passing side as **not 403**, which a 500 satisfies — the second critical defect that weakening has
hidden on those two route files (the first is #1028). So
`src/plugins/responseShapeProbe.plugin.ts` now checks every 2xx payload against its own route's
declared `required` list before serialisation, under `RESPONSE_SHAPE_PROBE=1`, which only the test
env sets; a mismatch fails the test that provoked it, naming the route, what was sent and what was
required.

**A client exists? No.** As of 2026-09-18 nothing consumes this API.

### BREAKING: an entry id the caller cannot reach is a 404 on the sub-resources too (wave 7, #866) 🔒

`GET /admin/entries/{id}/references/incoming` answered `200 { "references": [] }` for an entry id
that does not exist, and **declared no 404 at all** — the only operation in a family of 39 that
declared none. `GET /admin/entries/{id}/versions` declared the 404 and never produced it, answering
`200 { "versions": [], "total": 0 }` instead.

| Operation                                     | Was                                         | Now                        |
| --------------------------------------------- | ------------------------------------------- | -------------------------- |
| `GET /admin/entries/{id}/references/incoming` | `200 { references: [] }`, no `404` declared | `404` + the `404` declared |
| `GET /admin/entries/{id}/versions`            | `200 { versions: [], total: 0 }`            | `404` (already declared)   |

**The 200 was the worst possible answer to that particular question.** `references/incoming` is the
list an operator reads _before deleting an entry_: it exists to make deletion safe. An unknown,
mistyped or already-deleted id answered "nothing references this", which is the most reassuring thing
it can say, on the surface whose whole job is to warn. The read is a `findMany` keyed by
`toEntryId`, and an id nobody recognises matches nothing and succeeds.

**Is that breaking? Yes, and it is recorded as breaking on purpose.** A client that branched on
`200 []` is exactly the reader this file exists for, even though the branch it took was wrong. The
alternative reading — "a 500-shaped bug, fixed" — would have let a real status change go out with no
row, which is the failure mode the rule was written against.

**A client exists? No.** As of 2026-09-18 nothing consumes this API.

#### The half the issue did not ask about 🔒

Building the census the issue's AC3 asks for — _one row per sub-resource operation declaring whether
it resolves its parent_ — turned up **seven** of the 39 operations under `/admin/entries/{id}/…`
that never resolved the parent **in the caller's organisation**. Two of the seven are the reads
above. Two of them are WRITES.

| Operation                                      | What it did                                                  |
| ---------------------------------------------- | ------------------------------------------------------------ |
| `GET /admin/entries/{id}/references/incoming`  | another organisation's referrer titles, slugs and statuses   |
| `GET /admin/entries/{id}/versions`             | another organisation's version history                       |
| `GET /admin/entries/{id}/versions/{versionId}` | another organisation's full snapshot — `data` and `seo`      |
| `GET /admin/entries/{id}/specs`                | another organisation's spec values and resolved form         |
| `GET /admin/entries/{id}/translation-coverage` | another organisation's sisterhood and its stale fields       |
| **`PUT /admin/entries/{id}/specs`**            | **wrote** spec values onto another organisation's entry      |
| **`PUT /admin/entries/{id}/terms`**            | **wrote** term assignments onto another organisation's entry |

All seven now resolve `{id}` through `findEntryInOrganization(id, access)` — the resolver whose own
doc block says an admin surface reaches it and `findEntryById` is the internal one — so an entry
outside the caller's reach is a 404 rather than a body or a write. That is not a contract change on
five of them: they already declared the 404 and already produced it for an id that does not exist
anywhere. What changes is **which** ids are "not found", and for an operator in one organisation the
answer is now the one the document always implied.

🔴 **Why no guard saw it.** `EntryReference` and `EntryVersion` are both declared `scoped("Entry")`
in `src/services/authz/scoped-tables.ts`, and
`test/endpoint/_meta/organization-scope-parent-reads.test.ts` is the guard for exactly that
declaration. It was green, correctly, under its own **form 2** — _"it addresses the row through its
declared parent … the parent relation or its foreign key"_ — because `where: { toEntryId }` and
`where: { entryId }` are precisely that. That file's own ⚠️ note says what form 2 does not prove:

> Being addressed by a parent id is safe only if that id was itself resolved in scope, and nothing
> in the type, the call or any test carries that provenance.

These are seven live instances of that sentence. The new census,
`test/endpoint/_meta/entry-subresource-parent.test.ts`, supplies the missing half for one family: it
walks each route's handler to its service and declares, per operation, **where the parent gets
resolved**, failing when a declared resolution is not reached and when an operation is missing from
the table entirely.

**`spec:diff` classifies this as additive** — one added `404` response, no property removed — which
is true of the document and false of the behaviour. The row is the record; the comparator is not.

### BREAKING: a word in a request body is a 422 with the field, never a 404 (wave 7, #932 · #859 · #824)

One question — _what does a write answer when it names something the system does not know?_ — was
answered four ways on one surface, with **two of the answers on the same endpoint** (#932). Wave 6
closed the three silent-acceptance rows (#828, #904, #911). This wave writes the rule and moves what
is left.

**The rule**, now in `docs/api-contract-standards.md` §1: the status is decided by **where the
reference came from**, not by what kind of thing it names. A **path** parameter is _addressed_ —
`404`. A field in the **request body** is _named_ — `422 VALIDATION_FAILED` with
`details.fields.<field>`, so a panel has somewhere to put the message.

| Operation                                | Field               | Was               | Now                      |
| ---------------------------------------- | ------------------- | ----------------- | ------------------------ |
| `POST /admin/campaigns/`                 | `currencyCode`      | **404** no fields | `422` + `details.fields` |
| `PATCH /admin/campaigns/{id}`            | `currencyCode`      | **404** no fields | `422` + `details.fields` |
| `POST /admin/wallets/`                   | `currencyCode`      | **404** no fields | `422` + `details.fields` |
| `PUT /admin/entries/{id}/prices`         | `currencyCode`      | **404** no fields | `422` + `details.fields` |
| `POST /admin/commerce/price-lists`       | `currencyCode`      | **404** no fields | `422` + `details.fields` |
| inventory cost writes                    | `currencyCode`      | **404** no fields | `422` + `details.fields` |
| `POST` / `PATCH /admin/layout-templates` | `contentTypeId`     | **400** no fields | `422` + `details.fields` |
| `PUT /admin/dashboard/layout`            | `items[].widgetKey` | **400** no fields | `422` + `details.fields` |
| `POST` / `PATCH /admin/content-fields`   | `fieldSetKey`       | **400** no fields | `422` + `details.fields` |
| `POST` / `PATCH /me/addresses`           | `divisionId`        | **400** no fields | `422` + `details.fields` |

Five routes gained a `422` declaration they could always answer; the rest already declared it.

**A client exists? No.** As of 2026-09-18 nothing consumes this API. The customer-facing half of the
list is the two address writes, and there the change is from a page-level 400 to a field error the
form can render — strictly more usable, and still a 4xx.

#### The trap, which is the reason this is a rule and not ten fixes

`getCurrency(code)` throws `NotFoundError`. That is **right** for its own callers — it is a lookup —
and wrong inside `validate()`, which was raising a `ValidationError` naming a field one line above:

```ts
if (!currencyCode) throw new ValidationError({ currencyCode: "campaign.currency_required" });
await getCurrency(currencyCode.toUpperCase()); // ← 404, no details.fields
```

Two adjacent lines, two different contracts, and the second one was not a decision anybody made: it
was inherited from the helper's name. **Five validators had reached for it**, which is what
"the next validator will do the same" looks like once you count. `findCurrency` now returns null and
every validator raises its own refusal.

Enforced by `test/endpoint/_meta/named-reference-answers.test.ts`, which walks every field-error
validator's call graph and fails when it can reach a `NotFoundError`.

#### Additive: two 422s that promised a field and carried none

`startOfflinePaymentForOrder` and the wallet transfer both threw
`new ValidationError({}, { messageKey: … })` — a `VALIDATION_FAILED` with an **empty**
`details.fields`, which is the one failure mode that envelope has. Both now name the field the
caller actually typed (`paymentMethodKey`, `toWalletId`), even though what is missing in each case
is instance configuration. No status changes.

#### Not changed, and filed as #1098

The rule names a **third** side. A value the SERVER supplied — an order's stored provider key, a
configured default, an effect key on a transition row — is neither addressed nor named: the caller
typed nothing and can fix nothing. Three sites report one as a client error today (two 404s and a
400). Converting a customer-facing checkout path from 4xx to 5xx is its own decision with its own
versioning row, so they are recorded in the registry with `side: "stored"` and that issue number,
where they are visible rather than excused.

#### And one that was already right

`/admin/form-fields` answers `422` with `details.fields.uploadPolicyKey` for an unknown upload policy
and declared only `400/401/403/404/409` — **#824**. W7.6's derived guard
(`thrown-status-declarations.test.ts`) found and fixed both routes before this task reached them,
which is the outcome the issue asked for: it was filed as "a sweep that drove each operation's known
error paths and asserted the status was declared would find any others", and one did.

### BREAKING: one envelope for every per-type field-config rejection (wave 7, #833 · #822)

A field-defining endpoint answered a bad request **two ways**, and only one of them carried the
pointer the admin panel renders inline errors from:

```
POST /admin/content-fields  { key: "Bad Key", … }
  → 400 REQUEST_VALIDATION  details.fields: { key: … }        ← usable
POST /admin/content-fields  { key: "sel", type: "SELECT", config: { options: [] } }
  → 400 BAD_REQUEST         (no details)                       ← an unattached banner
```

The split was structural, not careless. The route's `configSchema` is
`{ type: ["object","null"], additionalProperties: true }`, so AJV validates the **container** and the
per-type shape is checked by a service — which had no envelope to put a field pointer in.

**Now:** every per-type config rejection on all four field surfaces answers **`422
VALIDATION_FAILED`** with `details.fields` naming the path it failed at.

| Surface        | Was                          | Now                                                 |
| -------------- | ---------------------------- | --------------------------------------------------- |
| content fields | `400 BAD_REQUEST`, no fields | `422` + `config.options`, `config.subFields[1].key` |
| profile fields | `400 BAD_REQUEST`, no fields | `422` + `config.<ajv path>`                         |
| form fields    | `400 BAD_REQUEST`, no fields | `422` + `options`, `config`, `fields`               |
| setting fields | **already `422` + `value`**  | unchanged — the model the other three moved to      |

**Why 422 and not `REQUEST_VALIDATION`**, which is what §6.4's option A and both issues asked for
when they were written: `REQUEST_VALIDATION` is the code the **AJV handler** produces for a schema
failure. These refusals run _after_ the schema passed, enforcing a rule AJV cannot express because
the shape depends on the field's `type`. The repository states the split in
`test/helpers/contract.ts` — _"same contract, same `details.fields`, different status and different
code, because they are produced in different layers"_ — and a surface answering the schema layer's
code for a service rule is precisely what this wave exists to remove. The part both issues actually
need is `details.fields`, and it is identical in either envelope. Recorded as a deliberate deviation
from §6.4's literal wording in `docs/milestones/wave7-api-contract.md` §12.15.

**All four together, per wave 6's own argument.** §12.10 of that wave's document refused to give the
impossible-range check its own envelope while #833 was open, because it would have made a **third**
shape for one refusal on one endpoint: _"#833 moves them all together or not at all."_ This is that
move, and the scenarios wave 6 wrote to pin the old shape are rewritten in the same commit.

**What did not move, and is filed rather than left implied.** The content **TYPE** config — the
`config` on `PATCH /admin/content-types/{id}` — still answers `400 BAD_REQUEST` with no
`details.fields`, and two scenario documents already name it as the same shape. It is 65 more
refusals, 55 of them inside a 997-line shape validator that needs the same `path` parameter threaded
through every branch, so it is **#1099** rather than a hurried pass at the end of this one. Until it
lands, an admin screen that edits a field and a type answers the two `config`s differently.

#### BREAKING: a form field may not declare a range no answer can satisfy (#822)

| Endpoint                                   | Request                       | Was | Now                                             |
| ------------------------------------------ | ----------------------------- | --- | ----------------------------------------------- |
| `POST` · `PATCH /admin/form-fields[/{id}]` | `minLength: 10, maxLength: 5` | 201 | **422 `content.field_length_range_impossible`** |

Wave 6 closed this on the content surface (#832) and not on the one that faces the public. Attached
to a published form as a required field, such a definition refuses **every possible answer** — 0 is
"required", 3 is "at least 10", 15 is "at most 5" — by two messages that contradict each other, with
no signal to the operator anywhere in the admin surface. One mistyped number turned a live form into
a dead end for every visitor.

The `PATCH` checks the **merged** result: lowering only `maxLength` under a stored `minLength` is
exactly the request a check on the payload alone cannot see. `min === max` is accepted, as on the
content surface — a single-value range is a configuration, not a mistake.

**Existing rows are not rewritten**, matching #832: this closes the door, it does not audit the
house. An operator with a stored impossible range still reads it back, and the next edit to that
field is refused until they fix it.

**A client exists? No.** As of 2026-09-18 nothing consumes this API.

### BREAKING: one collision, one answer — a taken key is a 409 (wave 7, #954 · #977)

Four surfaces answered "that key is already taken" with a **500**, and two answered with a **400**.
None of them was a decision; each was the shape of whichever neighbour its author happened to read.

| Endpoint                               | Request                                 | Was     | Now                                 |
| -------------------------------------- | --------------------------------------- | ------- | ----------------------------------- |
| `PATCH /admin/field-sets/{id}`         | a rename onto an existing key           | **500** | **409 `field_set.key_exists`**      |
| `POST /admin/divisions/`               | a second place with one name and parent | **500** | **409 `geo.sibling_name_taken`**    |
| `PATCH /admin/divisions/{id}`          | a rename onto a sibling's name          | **500** | **409 `geo.sibling_name_taken`**    |
| `POST /admin/layout-templates/`        | a key another template holds            | 400     | **409 `layout.template_key_taken`** |
| `POST /admin/layout-templates/capture` | the same, through the capture door      | 400     | **409 `layout.template_key_taken`** |
| `PATCH /admin/auth/me`                 | an email another account holds          | 400     | **409 `account.email_in_use`**      |

**Why 409 and not 400.** It is the answer a client retries differently. A panel handles `409` as
"that key is taken, suggest another" and `400` as "the request is malformed, show the field errors" —
and a `BadRequestError` carries no `details.fields`, so the field-error branch has nothing to render.
A refusal whose own message says the value is already held and whose status says the request was
malformed sends the panel down the wrong branch.

**The 500s were not data loss.** The field-set rename writes inside a `$transaction`, so the set and
every owner it re-applies to rolled back together; the division writes are single statements. What
was wrong was the answer — and a 500 on a path whose own response schema declares 409 is the kind of
thing that trains people to ignore 500s.

**Three routes gained a `409` declaration**: both layout-template creates and `PATCH /admin/auth/me`
and `PATCH /admin/divisions/{id}`. The generated document had said a key collision could not happen
on any of them.

**The strategies are deliberately left alone.** The layout template pre-checks and refuses; the
content type attempts the insert and translates the constraint error. The pre-check is the better of
the two here, for the reason its own comment gives — a soft-deleted row keeps its key, so a raw
constraint error would be unactionable — so only the class moved.

**Two collisions are deliberately NOT refusals**, and they are in the census with their reasons: a
newsletter re-subscription and a stock waitlist re-join answer exactly as a first one does, because
"you are already on that list" is an oracle for whether an address is on it.

**A client exists? No.** As of 2026-09-19 nothing consumes this API.

### BREAKING: a rearrangement's server fault is a 500, and its version refusal is its own (wave 7, #968)

| Endpoint                                                                              | Request                                      | Was                                   | Now                              |
| ------------------------------------------------------------------------------------- | -------------------------------------------- | ------------------------------------- | -------------------------------- |
| `PATCH /admin/entries/{id}/rows/reorder` · `PATCH /admin/entries/{id}/layout/arrange` | an unparseable `expectedVersion`             | 400 `layout.arrangement_mismatch`     | 400 **`layout.version_invalid`** |
| the same two                                                                          | a fault inside the rearrangement transaction | **400 `layout.arrangement_mismatch`** | **500 `INTERNAL_SERVER_ERROR`**  |

The status is unchanged on the first row and the **message key** is not, which is a break for anyone
switching on it: a client that matched `layout.arrangement_mismatch` to mean "the row list is wrong"
was being told that about a request whose row list was perfect.

`runRearrangement` translated by **position**: `LayoutVersionConflict` by type, and everything else
onto `layout.arrangement_mismatch`. Two things fell into that. The specific `layout.version_invalid`
was raised inside the same callback and rewritten — so the key existed, was translated into both
locales, carried the offending value, and **no request in the codebase could produce it**. And every
server fault on the path — a constraint violation, a dropped connection, a Prisma error inside the
transaction — reached the editor as their own mistake and never appeared in any 5xx rate.

`assertSameSet` raises a typed `LayoutArrangementMismatch` now, the wrapper translates that and the
version conflict, and **re-throws everything else**. The generic message still answers what it is for
— a subset, a duplicate and a foreign row id — and that is asserted, because a repair to a catch-all
can take its legitimate job with it.

**The second row is the one to read twice.** Turning a 400 into a 500 makes an error VISIBLE that was
previously being absorbed; it does not make anything fail that was working. A monitor keyed on 5xx
will start seeing these, which is the point.

**A client exists? No.** As of 2026-09-19 nothing consumes this API.

### BREAKING: an upload refusal states the real limit, and a truncated image is refused (wave 7, #1026 · #923)

#### The limit the message names is the limit that applies (#1026)

Every "that file is too large" refusal was built as
`params: { mb: Math.round(ceiling / (1024 * 1024)) }`, which fails in two directions:

| Policy ceiling |        | Was        | Now              |
| -------------- | ------ | ---------- | ---------------- |
| `1_000`        | 1 KB   | "**0 MB**" | "**1000 bytes**" |
| `500_000`      | 488 KB | "**0 MB**" | "**488.2 KB**"   |
| `1_572_864`    | 1.5 MB | "**2 MB**" | "**1.5 MB**"     |
| `5_242_880`    | 5 MB   | "5 MB" ✓   | "5 MB"           |
| `2_000_000`    | 1.9 MB | "**2 MB**" | "**1.9 MB**"     |

🔴 **The rounding-up case is the dangerous one.** A 1.5 MB policy reported 2 MB: the operator believes
the number, re-exports at 1.8 MB, is refused again by the same sentence, and concludes the system is
broken rather than their file too big. `Math.floor` alone would have fixed that and left every
sub-megabyte policy saying "0 MB" — a limit no file can satisfy, which is where the avatar, thumbnail
and document-preview policies live.

**The message key now varies with the size**, which is the break for anyone switching on it:

| Ceiling    | Key                            |
| ---------- | ------------------------------ |
| ≥ 1 MiB    | `upload.too_large` (unchanged) |
| ≥ 1 KiB    | **`upload.too_large_kb`**      |
| below that | **`upload.too_large_bytes`**   |

and the same three for `upload.over_request_ceiling`, whose figure is a POLICY's whenever an admin
upload narrowed the parser's limit. Three sentences rather than one parameter because this repository
keeps every translated word in the message catalogue: the Persian sentence for a kilobyte limit spells out the unit in Persian, not
"KB". The unit is chosen in one helper — `src/utils/byte-size.ts` — shared by all
seven sites that raise these, where the issue had found two.

#### A truncated image is refused, and leaves nothing behind (#923)

| Endpoint                                         | Request                                         | Was     | Now                               |
| ------------------------------------------------ | ----------------------------------------------- | ------- | --------------------------------- |
| `POST /admin/media` · `POST /admin/media/editor` | a genuine PNG truncated to a third of its bytes | **500** | **422 `media.image_undecodable`** |

A truncated PNG is a PNG for all three cheap checks — magic bytes, IHDR header, and `metadata()`
returning a width and a height — and only runs out inside the first rendition's encoder. That is what
an interrupted browser upload, a half-synced file or a bad `scp` actually produces, so it is not an
exotic input; and 500 was not in the route's declared responses, so a generated client had no branch
for it.

**Its own message, not the sniffer's.** Both mean "not usable as an image" and the remedies differ:
bytes that were never an image need converting, an image that arrived incomplete needs sending again.

**And the bytes no longer stay.** The original used to be written before the first rendition was
attempted, so a failure left an object in the bucket with no `Asset` row — invisible and permanent,
because the orphan report counts asset rows without records and says in its own `definition` that it
does **not** count objects without rows. Every retry added a copy. The original is written last now,
and every rendition a call wrote is removed if a later one throws.

**A client exists? No.** As of 2026-09-19 nothing consumes this API.

### BREAKING: a saved view's query cap counts bytes (wave 7, #941)

| Endpoint                                   | Request                                             | Was     | Now     |
| ------------------------------------------ | --------------------------------------------------- | ------- | ------- |
| `POST` · `PATCH /admin/saved-views[/{id}]` | a `query` over 8 KB in UTF-8 but under it in UTF-16 | **201** | **400** |

`MAX_QUERY_BYTES` is 8192 and the check was `JSON.stringify(query).length`, which counts UTF-16 code
units. For ASCII the two numbers are identical — which is why it read as correct to everyone who
looked at it — and for Persian they differ by a factor of two.

A saved view with 5 000 Persian characters serialised to 5 008 code units and **10 008 bytes**, and
was stored against a cap named 8 KB. The direction is what makes it worth fixing rather than
renaming: the amount a view could store was a function of the caller's alphabet, and the alphabet
this instance is written for got twice the allowance.

**Who this can break:** an admin whose existing saved view is between 8 KB and ~16 KB of non-ASCII.
The stored row is untouched and still reads back; the next _edit_ to it is refused until the query is
smaller. That is the same posture wave 6 took for impossible field ranges — close the door, do not
audit the house.

**A client exists? No.** As of 2026-09-19 nothing consumes this API.

### BREAKING: a field definition's cross-type keys are stored, and its presentation is refused (wave 7, #877 · #1015)

| Endpoint                                      | Request                                    | Was               | Now              |
| --------------------------------------------- | ------------------------------------------ | ----------------- | ---------------- |
| `POST` · `PATCH /admin/content-fields[/{id}]` | `config.shared` / `config.unique`          | 201 · **dropped** | 201 · **stored** |
| `POST` · `PATCH /admin/content-fields[/{id}]` | `config.unique` without `config.shared`    | **201**           | **422**          |
| `POST` · `PATCH /admin/content-fields[/{id}]` | `config.subFields[i].config.shared`        | **201**           | **422**          |
| `POST` · `PATCH /admin/profile-fields[/{id}]` | a presentation key anywhere in `config`    | **201**           | **422**          |
| `GET /admin/field-metadata/{surface}[/{key}]` | a stored config holding a presentation key | served            | **stripped**     |

Three halves of one contract: what a definition may carry, and what it may serve.

**`shared` and `unique` (#877).** `config.shared` makes a field belong to the _product_ rather than
to the language — a reference code is the same code in every translation — and `config.unique` is its
partner. Both were accepted by the body schema, reached the service, and were dropped on the floor
with a `201` and `config: null` behind it. The runtime honours them in three places, so the behaviour
was implemented, tested and documented, and the only way an instance got a shared field was a
hand-written `INSERT`. For a white-label instance that is the difference between "the part number is
entered once" and "the part number is entered once per language and drifts".

They were dropped because the config validator is written per field TYPE and each branch builds a
fresh object from its own extras: a cross-type key has no branch to be named in, so it was
unreachable **by construction rather than by decision**. The carry now happens once at the
validator's single exit, so a branch written tomorrow inherits it.

`unique` alone is refused rather than stored, because uniqueness across translations is incoherent
without sharing — `sharedFieldsOf` filters on `shared` before it ever reads `unique` — and storing
the flag alone would re-create the same silent drop one layer further in. A sub-field's `shared` is
refused for the same reason: the claim table is keyed by a field key and nothing below the first
level has a reader.

**Presentation (#1015).** The field-metadata contract says a document carries no presentation at any
depth, _including inside a definition's stored `config`_, and `FORBIDDEN_PRESENTATION_KEYS` named the
right keys. The guard asserting it built its documents without ever putting a presentation key in, so
it could not fail. Three of the five surfaces served the stored config verbatim, and on the profile
surface a key got in through an ordinary `POST /admin/profile-fields` by an admin holding
`settings:manage`.

Repaired on both sides on purpose. The strip in `toFieldMetadata` covers every surface and every row
already in the database; the refusal at the front door covers the one person who can still do
something about it. A silent drop — `201`, then the key gone on read-back with nothing saying why —
is the worst of the three available answers.

**Who this can break:** a panel reading `width` / `icon` / `cssClass` out of a metadata document.
Those keys were never part of the contract the document declares, and the two surfaces that did not
leak them (`form`, `spec`) each avoided it by a private mechanism nobody had decided on, so no client
could have relied on them being there.

**A client exists? No.** As of 2026-09-19 nothing consumes this API.

### BREAKING: a spec machine key is unique per form, not per group (wave 7, #913)

| Endpoint                                            | Request                                       | Was     | Now     |
| --------------------------------------------------- | --------------------------------------------- | ------- | ------- |
| `POST /admin/spec-forms/{id}/groups/{groupId}/keys` | a machine key another GROUP of the form holds | **201** | **409** |

`SpecKey` was `@@unique([groupId, key])`, so one form could hold two keys called `ram` in two
different groups. `GET /admin/field-metadata/spec/{formKey}` flattens the groups away, so the
document it answered with carried **two fields under one `key`** — and that flat list is what an
admin form renderer is built from, where the two are indistinguishable. The public spec sheet and the
compare matrix nest their cells under the group, so both `ram`s stay tellable apart there; it is the
flat surface where the two become one name.

Option A of §6.10: the key becomes unique where the contract is flat. The alternative was to carry
the group onto the metadata field, which changes the shape of a document every panel already reads in
order to preserve a freedom nobody has asked for.

`spec_keys` gains a `form_id` column, and it is **not** a denormalisation kept true by whoever
remembers: `spec_groups` gains `UNIQUE (id, form_id)` and the key's foreign key becomes the composite
`(group_id, form_id)`, so Postgres refuses a row whose form is not its group's.

**Migrations & ops.** `20260919100000_spec_key_unique_per_form` **refuses to run** if any form
already holds a duplicated machine key, and names each form and key in the exception. That is
deliberate: two keys called `ram` in two groups hold two different sets of stored values, and no rule
this migration could apply is not somebody's data quietly disappearing. The operator renames one side
and re-runs.

**Who this can break:** an instance whose spec forms already contain a cross-group duplicate. It is
told, by name, before anything is altered.

**A client exists? No.** As of 2026-09-19 nothing consumes this API.

### BREAKING: an entry slug the public router has taken is refused, and a slug refusal names its field (wave 7, #959)

| Endpoint                                | Request                                  | Was               | Now                                                |
| --------------------------------------- | ---------------------------------------- | ----------------- | -------------------------------------------------- |
| `POST` · `PATCH /admin/entries[/{id}]`  | `slug: "filters"` or `slug: "by-url"`    | **201 / 200**     | **422**                                            |
| `POST` · `PATCH /admin/entries[/{id}]`  | a title that yields no alphanumeric slug | 400 `BAD_REQUEST` | **422 `VALIDATION_FAILED`, `details.fields.slug`** |
| `POST /admin/entries/{id}/translations` | the same, on a translation's slug        | as above          | as above                                           |

`/content/{typeKey}/filters` is a static segment and `/content/{typeKey}/{slug}` is a parameterised
one; Fastify prefers the static, correctly, or the discovery route would be unreachable. Nothing at
write time stopped an operator slugging an entry `filters` — so it published, the panel read it back,
and its canonical address answered a valid-looking JSON document of an unrelated shape. **The failure
was silent in both directions**: a successful publish and a successful read of two different
documents.

The reserved set is **derived from the route table** by an `onRoute` hook, so a static route added
later reserves its own name. And it reserves only what actually shadows: `/:typeKey/specs/compare`
ends in a literal that no entry sub-route uses, so `specs` is **not** reserved and stays available to
an operator. `by-url` is, because `/:typeKey/by-url/:urlEncode` ends in a parameter that swallows
every one of an entry's sub-paths — asked for one entry's sub-resource, the router answers with a
different entry.

The second row is the envelope, moved for W7.15's reason: `slug` is a request-body field the caller
named, `docs/api-contract-standards.md` §1 says a named body field is a 422 carrying
`details.fields`, and leaving the older refusal at 400 would give one endpoint two envelopes for one
input.

**Who this can break:** an operator publishing an entry under one of two words, and a client
branching on `400` for an unusable slug. A slug that merely starts with a reserved name
(`filters-for-authors`) is untouched — the collision is a whole segment.

**A client exists? No.** As of 2026-09-19 nothing consumes this API.

### BREAKING: the filter-discovery route drops a 404 it could not emit, and bounds the key it echoes (wave 7, #961 · #1012)

| Endpoint                                    | Request                           | Was            | Now                                 |
| ------------------------------------------- | --------------------------------- | -------------- | ----------------------------------- |
| `GET /content/{typeKey}/filters`            | any                               | declared `404` | **no `404`**                        |
| `GET /content/{typeKey}/filters`            | `typeKey` that cannot name a type | **200**        | **400 `REQUEST_VALIDATION`**        |
| `GET /content/{typeKey}` · `/specs/compare` | the same                          | 404 or 200     | **400 `REQUEST_VALIDATION`**        |
| `GET /admin/entries/filters`                | the `admin_entries` surface       | `filters: []`  | `filters: []` **plus `parameters`** |

The discovery route advertised a `404` and had no code path that could produce one — its handler
never reads the content type. Answering an unresolved key is the deliberate half and now says so in
the route's own description: this endpoint describes a **surface**, and staying silent about which
content types exist is what stops it being an enumeration oracle for the type list. What was wrong
was the declaration beside it, which a client could build a branch against and never exercise.

`typeKey` was `minLength: 1`, so any string reached the handler and was reflected back as `resource`
in a cached document. It now carries the content type key's own pattern and a length bound — the same
bound `createContentTypeBodySchema` applies at the write — so a key that could never name a type is
refused where every sibling on that router already refused it.

`GET /admin/entries/filters` answered `{"filters":[]}` for every input, which reads as "this list
supports no filtering" when the truth was "this surface was never enrolled in the registry". It now
also reports `parameters` — the four narrowings the admin entry list really applies
(`contentTypeId`, `status`, `isTemplate`, `q`), taken from the endpoint's own querystring
declaration so the two cannot drift. `parameters` is answered to an admin caller only, and is absent
where a surface has none.

**Who this can break:** a client with a `404` branch on filter discovery (it was unreachable), and
one passing an unbounded type key. A client reading `filters` is untouched; `parameters` is additive.

**A client exists? No.** As of 2026-09-19 nothing consumes this API.

### The public content router names the credential in its cache key, and its locale bound is shared (wave 7, #928 · #929)

| Endpoint                                              | Request                         | Was                             | Now                             |
| ----------------------------------------------------- | ------------------------------- | ------------------------------- | ------------------------------- |
| every `GET` on `/content/*`                           | any                             | `Vary: Origin, Accept-Language` | **… `, Cookie, Authorization`** |
| `GET /content/{typeKey}/specs/compare`                | `?locale=z` (too short or long) | **404**                         | **400 `REQUEST_VALIDATION`**    |
| `GET /content/{typeKey}/{slug}/preview`               | the same                        | **404 / 200**                   | **400 `REQUEST_VALIDATION`**    |
| `GET /content/{typeKey}/{slug}/comments` · `/reviews` | the same                        | **200**                         | **400 `REQUEST_VALIDATION`**    |

**The cache key (#928).** This router answers a different body to a signed-in caller than to a guest
— a prefill map carrying a name, an email and a phone; `engagement.reactions.mine`; a membership gate
on what a page contains — and said so in its directive: a personalised body is
`private, max-age=0, no-store`. That closed the **storing** half, and it is why this is not a
disclosure: a personalised body can never be the entry a shared cache serves to somebody else.

The **matching** half was open. `Vary` named `Origin` and `Accept-Language` and not the credential,
so a shared cache holding the guest copy, keyed on the URL alone, would answer a request carrying a
session cookie from it — handing a signed-in reader a form that has forgotten who they are, a
reaction state that is not theirs, or `canPost: false` with `denyReason: "login_required"` while they
are in fact logged in.

🔴 The header goes on **both** branches, and that is the load-bearing part: `Vary` governs matching
through the **stored** response, and the stored one is the guest copy. Putting it only on the
personalised branch — the branch that is never stored — changes nothing while looking exactly like a
repair. `Authorization` beside `Cookie` because the JWT plugin reads a bearer header as well as a
cookie. §6.8 took option B: the directive is the guarantee, `Vary` is the hint, because `Vary: Cookie`
alone is weak in shared caches where every unrelated cookie varies it.

**The locale bound (#929).** Six public content satellites took `locale` from
`publicEntryQuerySchema` (`minLength: 2, maxLength: 10`) and the compare route spelled its own out
with none — so `?locale=z` was a 400 naming the field on six routes and a 404 on the seventh.
Scanning the router rather than trusting the count found an **eighth** site, the draft preview, and
two more on the UGC routes mounted under the same prefix. All now spread the shared properties, and
`test/endpoint/_meta/public-locale-bound.test.ts` fails if a public querystring declares its own.

**Who this can break:** a caller sending a one-character or over-long `locale` to four routes that
used to ignore it. `Vary` is additive and changes no body.

**A client exists? No.** As of 2026-09-19 nothing consumes this API.

### BREAKING: a short link's PATCH keeps its new target, and its click window has one end (wave 7, #1009 · #1011)

| Endpoint                                   | Request                              | Was                    | Now                                            |
| ------------------------------------------ | ------------------------------------ | ---------------------- | ---------------------------------------------- |
| `PATCH /admin/links/short-links/{id}`      | `targetUrl` alone, on an ENTRY link  | 200, **discarded**     | 200, **the link moves**                        |
| `PATCH /admin/links/short-links/{id}`      | `targetEntryId` alone, on a URL link | 200, **discarded**     | 200, **the link moves**                        |
| `PATCH /admin/links/short-links/{id}`      | both target fields, no `targetType`  | 200, one silently wins | **422** naming both                            |
| `GET /admin/links/short-links/{id}/clicks` | `?to=2026-09-07`                     | includes the 7th       | **excludes** it                                |
| `GET /admin/links/short-links/{id}/clicks` | any window                           | `total` = lifetime     | `total` = **the window**, plus `lifetimeTotal` |

**The PATCH (#1009).** `resolveTarget` inferred the target kind from its input —
`input.targetType ?? (input.targetEntryId ? "ENTRY" : "URL")` — and `updateShortLink` handed it the
row **merged** with the patch. The row always carries a type, so `input.targetType` was never
undefined on that path and the inference was dead: the row's existing kind always won. A
`PATCH { "targetUrl": "/moved" }` on a link pointing at an entry answered **200** with `targetUrl`
still null, and the printed code still pointed where it did.

The URL-to-entry direction cost more: an operator moving a live campaign link onto a content entry
got a 200, and the link kept sending traffic to the page the campaign was moved off.

The kind is now decided from what the PATCH actually supplied, before the merge hides it. Supplying
both fields without a `targetType` is refused rather than guessed — inferring a kind from the one
field somebody set is one thing, choosing between two targets they both named is another. A PATCH
that names no target is untouched and is not a 422.

**The window (#1011), §6.11 option A.** `to` was inclusive, so `?to=2026-09-07` and `?from=2026-09-07`
both contained the 7th and a panel stitching two adjacent windows counted its clicks twice. Every
other range on this resource is half-open and says so in as many words — the list contract's own
`createdTo` description reads "two adjacent ranges cover everything once and nothing twice" — and
this endpoint declared its querystring inline with **no description at all**, so nothing told a
caller which of the two conventions they had. It now has both the behaviour and the sentence.

`total` was `link.clickCount` regardless of `from` and `to` while `series` was filtered, so an empty
October answered `{ "total": 15, "series": [] }`. `total` is now the window's sum and `lifetimeTotal`
carries the other figure under a name that says which it is, so nothing is lost.

**Who this can break:** a client reading `total` as the lifetime count, and one relying on an
inclusive `to`. Both figures are still available; the client picks the field. A PATCH that was
silently discarded now takes effect, which is the point.

**A client exists? No.** As of 2026-09-19 nothing consumes this API.

### BREAKING: an explicit null clears, and a guard reads what the request leaves behind (wave 7, #831)

| Endpoint                                        | Request                                               | Was                                  | Now                           |
| ----------------------------------------------- | ----------------------------------------------------- | ------------------------------------ | ----------------------------- |
| `PATCH /admin/campaigns/{id}`                   | `{ "startsAt": null, "endsAt": <earlier> }`           | **422** naming `endsAt`              | 200, and both persist         |
| `PATCH /admin/campaigns/{id}`                   | `{ "currencyCode": null }` on a FIXED campaign        | 200, and the campaign stops matching | **422** naming `currencyCode` |
| `PUT /admin/tax/customers/{userId}/tax-profile` | `{ "taxExempt": true, "exemptionReference": null }`   | 200, and the certificate is cleared  | **422** naming the reference  |
| `PUT /admin/tax/customers/{userId}/tax-profile` | `{ "exemptionReference": null }` on an exempt profile | 200, and the certificate is cleared  | **422** naming the reference  |

**One operator, `??`, reading two questions as one.** It falls back on `null` as well as on
`undefined`, so a caller asking to CLEAR a property was read as a caller who said nothing about it.
Wave 6 repaired five services and built `patchedValue` for exactly this (#819); these are the sites
its registry could not see, because the sweep matched `?? existing.<column>` and both of them write
`?? existing?.<column>` — an optional chain, since the stored row is a parameter the create path
does not supply.

**The campaign window (#831 as reported).** `validate` resolved the window against the stored row,
so clearing a start and pulling the end earlier in one request was refused, naming `endsAt`, for a
constraint the same request had removed. The write path beside it had always been right —
`startsAt === undefined ? {} : { startsAt }` — so a service disagreed with itself about what `null`
meant. The campaign the operator asked for, open-ended and ending in 2025, is one the CREATE path
accepts, which is the clearest statement that this was a defect and not a rule.

**The campaign currency (found by the same sweep).** The same `??` ran the other way round:
`{ "currencyCode": null }` on a FIXED campaign passed the "a non-percentage sale must name a
currency" guard on the STORED currency, and the write then cleared it. The result answered 200 and
stored a campaign that `campaignMatches` compares against the cart's currency and never matches — a
sale that applies to nothing, while the admin list still reads `active: true`. Clearing the currency
**together** with a move to `PERCENT` is accepted, because then the resulting campaign does not need
one: the guard reads the state the request leaves behind, not the stored kind.

**The exemption certificate (found by the same sweep).** `{ "taxExempt": true,
"exemptionReference": null }` satisfied "an exemption needs a certificate" using the reference the
same request was about to clear, leaving a tax-exempt customer with no certificate — the exact state
the guard exists to forbid, reached with a 200 and nothing said. The old guard also read
`input.taxExempt`, so clearing the reference alone on an already-exempt profile never reached it.
Both are refused now, and the guard runs whenever the request names either half; a request naming
neither is not judged on it, because refusing an unrelated edit for a stored state this code can no
longer create would be a second defect wearing the repair as a disguise.

**Who this can break:** a client that cleared a FIXED campaign's currency, or an exemption
certificate while leaving the flag set. Both were producing states the rest of the system treats as
invalid — a sale that discounts nothing, an exemption with nothing behind it — so the 422 is the
first time either was reported. The relaxation goes the other way: a request that was refused for a
constraint it had itself removed now succeeds.

**A client exists? No.** As of 2026-09-19 nothing consumes this API.

### BREAKING: a stored credential is not usable against a destination the operator just changed (wave 8, #918) 🔒

| Endpoint                                  | Request                                                                        | Was                                                  | Now                                                         |
| ----------------------------------------- | ------------------------------------------------------------------------------ | ---------------------------------------------------- | ----------------------------------------------------------- |
| `PATCH /admin/notification-channels/{id}` | `{ "config": { "host": "attacker.example" } }` on a channel holding a password | 200, and the stored password is sent to the new host | **422** naming `host` and `password`                        |
| `PATCH /admin/notification-channels/{id}` | the same, **with** `"password"` supplied in the request                        | 200                                                  | 200 — unchanged, and the new secret is the one that travels |
| `PATCH /admin/notification-channels/{id}` | `{ "config": { "port": 2525 } }`, or a name-only edit                          | 200                                                  | 200 — unchanged                                             |

**A secret is stored for a destination, and only the destination was named.** The channel write
keeps a secret the operator does not re-type: omit `password` and the stored one is merged back in,
which is the right behaviour and the reason the form is usable at all. `host` had no such rule, so
one `PATCH` naming only the host re-pointed the channel while the credential stayed — and the next
send, or an explicit `POST /admin/notification-channels/{id}/verify`, presented the stored SMTP
password to a server the operator had just chosen. The secret was never echoed back on any read;
this was the path that spent it.

**The rule, not the fix.** `ChannelConfigField` gained `scopesSecret`, declared on SMTP's `host` and
`user` and on Twilio's `accountSid`: _changing this invalidates the stored credential_. The write
refuses when a scoped field moves and a held secret is not re-supplied in the same request. Two
load-time registry rules keep it honest — a field may not be both a secret and the scope of one (a
credential cannot be its own scope, or the operator would need the password to set the password),
and every shipped provider that holds a secret must scope its endpoint-shaped fields or fail at
boot, by name. `port` is deliberately **not** scoped: it selects a service on a host the credential
was already given for.

🔴 **What this does not do.** It does not make the egress safe. An operator who supplies the
password together with the new host is taken at their word, and nothing here restricts which hosts a
channel may reach. An outbound allowlist is a different control with a different owner, and it is
filed as IDEA-8.1 rather than smuggled in under this row.

**Who this can break:** a client that changed a channel's host in one request and its credential in
the next. That sequence now needs one request instead of two, and the 422 names both fields. A
client that only ever edits `port`, the display name, or the whole config at once is unaffected.

**A client exists? No.** As of 2026-09-19 nothing consumes this API.

### BREAKING: a credential may not be stored in the bag that is served back in the clear (wave 8, #906) 🔒

| Endpoint                                | Request                                                  | Was                                            | Now                              |
| --------------------------------------- | -------------------------------------------------------- | ---------------------------------------------- | -------------------------------- |
| `POST`/`PATCH /admin/shipping/carriers` | `{ "settings": { "apiKey": "…" } }`                      | 200/201, stored raw and returned on every read | **422** naming `settings.apiKey` |
| `POST`/`PATCH /admin/payments/methods`  | the same                                                 | 200/201, same                                  | **422**, same                    |
| _(no route)_ automation providers       | the same, through `createProviderForAdmin`               | accepted                                       | **422**, same                    |
| all three                               | `{ "settings": { "region": "eu", "sandbox": true, … } }` | 200/201                                        | 200/201 — unchanged              |

**Two bags, treated oppositely, and nothing saying which a key belongs in.** Three models hold a
`credentials` JSON column that goes through secret-box and is masked on every read, beside a
`settings` JSON column stored and returned verbatim. Both halves are right about themselves —
`settings` is plaintext because the admin form has to render it. What was missing is the rule, so an
operator following a vendor's documentation puts `apiKey` in the readable one and every admin who
can open the page gets it, on every read, for as long as the row exists.

**The matcher is on the NAME.** `key`, `secret`, `token`, `password` — case-insensitive, substring,
at any depth, arrays included, every offender reported in one answer. A value-shaped heuristic
("this looks like a token") cannot tell a credential from an opaque account number, and being wrong
in that direction refuses legitimate configuration for a reason the operator cannot act on. A name
is something they chose and can change.

**The population is derived, and the issue named a third of it.** #906 reports the shipping carrier.
Every model in `prisma/schema/` declaring both halves is the real set — `ShippingCarrier`,
`PaymentMethod`, `AutomationProvider` — so the guard is one shared module and a fourth such model
fails the census by name on the day it is added.

🔴 **What this does not do.** It does not stop an operator putting a secret in a field named
`region`, and nothing on this side of the wire can: the value is opaque and the name is the only
signal. It buys that the mistake people actually make is refused with an answer saying where the
value belongs.

**Who this can break:** a client storing a credential-named key in `settings`. **The census says
there are none.** Every settings key this repository reads — `endpoint`, `model`, `timeoutMs`,
`callback_url`, `sandbox`, `pricePerMillionMinor` — passes, and the development database holds one
carrier with an empty blob and no payment methods. The exemption set therefore ships **empty**, and
a standing rule fails if code ever starts reading a credential-shaped key back out.

**A client exists? No.** As of 2026-09-19 nothing consumes this API.

### BREAKING: a member must be live, and an unknown one is a 422 because the caller typed it (wave 8, #1041) 🔒

| Endpoint                             | Request                                                  | Was                       | Now                                      |
| ------------------------------------ | -------------------------------------------------------- | ------------------------- | ---------------------------------------- |
| `POST /admin/collections/{id}/items` | a `memberId` no row matches                              | **404** `NOT_FOUND`       | **422** naming `memberId`                |
| `POST /admin/collections/{id}/items` | an entry in another organisation                         | **404**                   | **422** — identical to the line above    |
| `POST /admin/collections/{id}/items` | `{ "memberType": "user" }` naming a soft-deleted account | **201**, `visible: false` | **422** naming `memberId`                |
| `POST /admin/collections/{id}/items` | a term that is inactive, or whose taxonomy is            | **201**, `visible: false` | **422** naming `memberId`                |
| `POST /admin/collections/{id}/items` | a **draft** entry, an unapproved profile                 | 201, `visible: false`     | 201 — unchanged                          |
| `POST /admin/collections/{id}/items` | a `{id}` that is not a collection                        | 404                       | 404 — unchanged, and now distinguishable |

**Three member types, three liveness rules, one of them written down.** `resolveMember` refused a
soft-deleted entry, accepted a soft-deleted **user**, and accepted a term in a retired taxonomy. The
user is the one that matters: `User` is `erase: "scrub"`, so the account row survives an erasure as a
tombstone and `findUserById` keeps returning it — an operator could create a fresh personal-data row
(`CollectionItem` is `holds: "personal"`, `erase: "delete"`) about a person whose erasure had already
run, and the erasure will not run again.

They are one rule now, and it is the **liveness half of the predicate the public read pages by**, so
a member the storefront is guaranteed never to render cannot be curated in the first place. Only the
liveness half: PUBLISHED and profile-approved are states that come back, and refusing to curate a
draft would break the ordinary editorial case. The `visible` badge still reports the rest.

**The status change is §1 of the contract standards, applied.** `memberId` is a field in the request
**body** — the named side — so it is a 422 carrying `details.fields.memberId`, which a panel can draw
against the box. It was a 404, the answer the collection id in the **path** correctly gets, so a
client had no way to tell "no such rail" from "no such member". 🔒 The anti-probe property is
untouched: it is about every reason giving the **same** answer, not about which, and a made-up id, a
foreign-organisation entry and an erased account remain byte-identical.

**The account erased _afterwards_ is the erasure's half, and it was measured rather than assumed.**
`erase: "delete"` removes the placement outright; `u."deleted_at" IS NULL` in the read is the second
line, for a tombstone a future disposition change would leave behind.

**Who this can break:** a client that branches on 404 for an unknown member — it must read 422 now,
and gets a field name it did not have. A client curating deleted users or retired terms was writing
rows nothing would ever render.

**A client exists? No.** As of 2026-09-19 nothing consumes this API.

### BREAKING: an avatar must be an image the caller may use, not merely an image (wave 8, #1092) 🔒

| Endpoint                 | Request                                              | Was                                   | Now                            |
| ------------------------ | ---------------------------------------------------- | ------------------------------------- | ------------------------------ |
| `PUT /me/profile/public` | `avatarAssetId` naming somebody else's PRIVATE image | 200, and the profile records it       | **422** naming `avatarAssetId` |
| `PUT /me/profile/public` | `avatarAssetId` naming a non-image, or nothing       | **400** `BAD_REQUEST`, no field named | **422** naming `avatarAssetId` |
| `PUT /me/profile/public` | the caller's own image, private or not               | 200                                   | 200 — unchanged                |
| `PUT /me/profile/public` | any image that is not private                        | 200                                   | 200 — unchanged                |

**Existence plus `kind === "IMAGE"` is not a permission.** Any image in the instance became anybody's
avatar — a case document, an export, another member's upload. Nothing was disclosed, because the
`/media` proxy refuses to serve a private asset; what was wrong is the association the profile row
records. The rule is now the caller's own asset, or one that is not private — the same column the
proxy refuses on, so the row and what will actually be served agree.

**Deliberately not the `asset-intent` rule** (#910, #898). That one asks whether an upload was made
FOR this reference, which is right for a form field and wrong here: an avatar is chosen from a
library the member browses. The registry that tracks these doors now records **which** rule each
guarded door runs, so "guarded" stays a claim about the door rather than about one shared predicate.

**The 400 → 422 is the same §1 rule as the row above**, and it brings a field name the old refusal
did not carry. 🔒 Missing, wrong-kind and not-yours answer identically, so the refusal is not an
oracle for which asset ids exist.

**Who this can break:** a client setting an avatar to an asset the member does not own and that is
private. **A client exists? No.** As of 2026-09-19 nothing consumes this API.

### BREAKING: an asset a menu icon points at cannot be deleted unremarked, and the cached menu drops with it (wave 8, #935 · #958)

| Endpoint                              | Request                                                                           | Was                                              | Now                                                                                                                                                               |
| ------------------------------------- | --------------------------------------------------------------------------------- | ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DELETE /admin/media/{id}`            | an asset used as a menu icon, term image, avatar, case document or UGC attachment | **204**, and the reference went quietly          | **409** `CONFLICT` naming the count                                                                                                                               |
| `DELETE /admin/media/{id}?force=true` | the same                                                                          | 204                                              | 204 — unchanged, and audited as before                                                                                                                            |
| `GET /admin/media/{id}/usages`        | the same asset                                                                    | only `Attachment` rows                           | those **plus** one row per declared relation (`menu_item`/`icon`, `term`/`image`, `public_profile`/`avatar`, `case_document`/`document`, `ugc_post`/`attachment`) |
| `GET /menus?slugs=…`                  | after the icon's asset is deleted                                                 | the dead URL, for up to an hour                  | the icon is gone on the next read                                                                                                                                 |
| `GET /content/{typeKey}/{slug}/page`  | after a review is hidden                                                          | its star stayed in the average for up to an hour | the aggregate is right on the next read                                                                                                                           |

**Two sightings of one root: an invalidation that is remembered rather than
derived.** `src/lib/cache/` holds fifteen modules and exactly one — the composed
page — records what it read and busts by that. The other fourteen are
hand-maintained lists, and the census behind this change found **five** writes
that had forgotten one: hiding a review, both organisation-override paths on a
setting, an operator's reply (which changes the page's comment count), a term
delete whose RENAME sibling busts, and both halves of the content-type field
attach.

**The delete guard and the orphan report had been asking different questions.**
`orphans.ts` counted five declared relations as uses; the guard counted
`Attachment` rows and a text scan of entry JSON. A menu icon is neither, so the
report said an asset was in use and the delete said it was free — about the same
asset, on the same instance. They are one question now, and the refusal's number
and the `/usages` list are read from **one** call, because two counts from two
queries drifting apart is how "it says it is used but shows nothing" happens.

**Who this can break:** a client that deleted an asset still referenced by one of
those five relations and expected a 204. `?force=true` is unchanged and still
audited as `MediaForceDeleted`. A client reading `/usages` gets more rows, of
shapes it has not seen — `ownerType` was always an open string.

**A client exists? No.** As of 2026-09-19 nothing consumes this API.

### Behaviour change, not a contract change: a refusal's message names the thing it refused (wave 8, #873 · #962 · #974)

| Endpoint                                   | Request                                                                   | Was                                                      | Now                                                                 |
| ------------------------------------------ | ------------------------------------------------------------------------- | -------------------------------------------------------- | ------------------------------------------------------------------- |
| `POST /me/orders/{id}/cancel`              | an order that is already **cancelled**                                    | 409 — _"already been dispatched … use the returns flow"_ | 409 — _"already been cancelled"_                                    |
| `POST /me/orders/{id}/cancel`              | a refunded order · a completed one · any state with no customer route out | the same dispatch sentence                               | 409 — the refunded, completed and "no longer cancellable" sentences |
| `POST /me/orders/{id}/cancel`              | a genuinely dispatched order                                              | 409, that sentence                                       | 409, that sentence — unchanged                                      |
| `GET /content/{typeKey}/filters?surface=…` | a surface nobody declared                                                 | 400 — _`"surface" is not available on the nope list`_    | 400 — _`"nope" is not a list this API describes. Available: …`_     |

**The status codes do not move, and neither does `error.code`.** What changes is the sentence, so
this is a row rather than a break — but it is a row, because a client that matched on the English
text has been matching the wrong sentence for four of those five cases.

**One message standing for five situations.** `cancelMyOrder` derives its refusal from _"no customer
transition reaches a CANCELLED state"_ and rendered every such case as `order.already_dispatched`. A
customer who double-clicked Cancel was told their cancelled order was on its way and pointed at the
returns flow for goods that were never sent. The reason is now derived from the state's own
`category` and `fulfilled` flags — declared on invented states too, so a shop's `awaiting_pickup`
gets a true sentence without anybody adding a row.

**A filter message doing a surface's job.** `content.filter_wrong_surface` says _"{key}" is not
available on the {surface} list_ — written for a filter key. Asked about an unknown surface it named
the query parameter as if it were a filter and the bad value as if it were a list that exists. 🔒 The
two refusals still answer identically, so a public caller cannot tell an admin surface from a
fictional one, and the accepted set named is the one that audience may ask about.

**And a standing pair of rules, because this is a class.** A static rule — every throw of a message
that interpolates binds every placeholder it declares — and a rendered one, inside `expectError`, so
**every refusal the endpoint suite asserts** is checked for a brace that reached the reader. The
static rule found **five** sites nobody had reported, each one a `{placeholder}` an operator would
have been shown: a layout block type, a nesting depth, an upload policy key, an order-desk reference
and an order-state key.

**A client exists? No.** As of 2026-09-19 nothing consumes this API.

### Behaviour changes: the maintainer's decisions on authorization, roles and remarks (#97 · #86 · #4 F-277 · #5 F-303)

| Endpoint                                                         | Request                                                                     | Was                                                                                   | Now                                                                                                                                                                                                                                                                                                             |
| ---------------------------------------------------------------- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /admin/payments/methods/{id}/restore`                      | an operator with `payment_methods.destroy` and not `payment_methods.create` | 403                                                                                   | 200: restoring needs the right that trashing needs (#97)                                                                                                                                                                                                                                                        |
| `POST /admin/tax/zones` · `PATCH /admin/tax/zones/{id}`          | an operator acting for one organisation                                     | 201 · 200                                                                             | 403 `tax.zones_are_the_instances`, as on delete (#97)                                                                                                                                                                                                                                                           |
| capability `stocktake_review:manage`                             | reading a stocktake                                                         | 403 (it expanded to `stocktake.process` alone)                                        | also grants `stocktake.view` (#97)                                                                                                                                                                                                                                                                              |
| `DELETE /admin/users/{id}/second-factor`                         | new route                                                                   | none                                                                                  | 200 `{ user, removed: { authenticator, passkeys, codes }, changed }`: `second_factor_reset:manage`, a fresh step-up, audited `user.second_factor_remove`, the person told by `account.second_factor_removed_by_support`; an operator acting for one organisation, and the caller's own account, are 403 (F-277) |
| `PATCH /admin/roles/{id}` · `PUT /admin/roles/{id}/capabilities` | a system role's `level`, `sortOrder` or grants, to a value it does not have | 200, and written back by the next sync                                                | 409 `role.system_role_edit_would_be_undone`; name and description stay editable (F-303)                                                                                                                                                                                                                         |
| `DELETE /admin/remarks/{id}`                                     | a remark with answers under it                                              | 204, the answers kept pointing at a parent that is gone                               | 204, every answer under it deleted at any depth in one transaction; audit `remark.delete` counts them                                                                                                                                                                                                           |
| `docs/endpoints/openapi.json`                                    | money properties                                                            | (already carries `maximum: 2147483647` on every stored or authored `*Minor` property) | unchanged; the answer to the panel's question is recorded in `docs/admin-panel/foundation.md`: amounts stay JSON numbers when the columns are widened (#86)                                                                                                                                                     |

**Additive, or a refusal that was the intended rule.** The new capability is held by the super-admin
and the developer out of the box and by no other system role, so no existing operator gains it. Nothing
here changes the shape of an existing response.

**A client exists? No.** As of 2026-12-22 nothing consumes this API.

### Behaviour: content model, specs, layouts, sale rules and taxonomy (round 2 of #13)

| Surface                                                                                                          | Change    | Detail                                                                                                                                                                                                                                                                                                     |
| ---------------------------------------------------------------------------------------------------------------- | --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Content field answers (`/admin/content-fields…`, a type's fields)                                                | additive  | `fieldSetKey`: the set a member field belongs to, null otherwise (F-338)                                                                                                                                                                                                                                   |
| `POST/PATCH /admin/content-fields…` `config`                                                                     | behaviour | A `refContentTypeKey`, `taxonomyKey`, or one nested in `subFields` / `itemFields`, that names nothing is `422` `content.field_reference_unknown` (F-339)                                                                                                                                                   |
| `PATCH /admin/content-fields/{id}`                                                                               | behaviour | "Has values" counts only non-null stored values (F-342); a widening is audited as `content.field_widened` with `entriesMigrated` and `versionsMigrated` (F-343); retyping a field away from a set slot type clears its `fieldSetKey` (F-349)                                                               |
| `POST /admin/content-types/{id}/fields`                                                                          | behaviour | The attach position is chosen under the type's position lock; two attaches at once no longer share one (F-345)                                                                                                                                                                                             |
| `DELETE /admin/content-types/{id}/fields/{fieldId}`                                                              | behaviour | A field a computed input, `inheritsFrom`, the breadcrumb parent or another type's reverse relation names is `409` `content.field_referenced_by_type` (F-346)                                                                                                                                               |
| `POST/PATCH /admin/field-sets…`                                                                                  | behaviour | Members are validated like a field (`validateFieldConfig`, and the targets they name); an update refreshes the owners' types, facets and spec forms; forced removals are audited against the new target type `field_set` with the set's id (F-347–F-350)                                                   |
| `PATCH /admin/spec-keys/{id}`                                                                                    | additive  | Takes `fieldSetKey` (a key applies the set, null leaves it and keeps the members); the spec key answers carry it (F-351, F-609)                                                                                                                                                                            |
| `POST/PATCH /admin/spec-groups…`                                                                                 | behaviour | A GROUP key needs at least one member: `400` `spec.group_requires_subfield` (F-363)                                                                                                                                                                                                                        |
| The spec admin writes, the translation writes, `DELETE /admin/spec-forms/{id}`                                   | behaviour | Refresh the cached form and the composed pages that show it (new page dependency `spec_form`); deleting a form clears the pointer on the types that used it; option labels are validated before anything is written (F-358–F-361, F-608)                                                                   |
| `GET /entries/{id}/specs`, the spec sheet                                                                        | behaviour | Values of retired keys are left out; a unit is read in the reader's language like the form's description (F-358, F-362)                                                                                                                                                                                    |
| `POST/PATCH /admin/layout-templates…`                                                                            | behaviour | Every block (also one without default data) is checked at save; a key that is taken is `409` `layout.template_key_taken`; a malformed key is `400`; a template for a type with layouts off is `422` `layout.not_enabled`; the type filter also lists "for any type" templates (F-352, F-354, F-355, F-602) |
| `DELETE /admin/content-types/{id}`                                                                               | behaviour | Layout templates count as dependants: `409` `content.type_in_use` with `templates` (F-353)                                                                                                                                                                                                                 |
| `PUT /admin/content-types/{id}/sale-rules`, `…/preview`                                                          | behaviour | A `null` removes the type's override, so the rule inherits again (F-356); a key a panel withholds from the caller is `403` `sale_rules.panel_forbidden` (F-357); lists compare by content, so an unchanged list is no change (F-604); the audit row targets the type's id (F-606)                          |
| `GET /admin/content-types/{id}/sale-rules`                                                                       | behaviour | The three rules that have no panel are left out of `values` and `source` for a caller without `settings:manage` (F-605)                                                                                                                                                                                    |
| `DELETE /admin/taxonomies/{id}`                                                                                  | behaviour | `409` `taxonomy.in_use` with the counts of fields naming the key and entries holding its terms (F-364)                                                                                                                                                                                                     |
| `PATCH/DELETE /admin/taxonomies/{id}`, term translation and delete, entry publish, unpublish, delete and restore | behaviour | Refresh the cached tree, term pages and composed pages they change (new page dependency `taxonomy`) (F-365, F-367, F-371)                                                                                                                                                                                  |
| `PATCH /admin/taxonomies/{id}/terms/{termId}`                                                                    | behaviour | A move and the other changes are one write under the taxonomy's lock; a `409` leaves the old parent; the answer carries the real `children` (F-368, F-369, F-611)                                                                                                                                          |
| `PUT …/terms/{termId}/translations/{locale}`                                                                     | behaviour | The answer carries the real `children` (F-611)                                                                                                                                                                                                                                                             |
| `GET /taxonomies/{key}/terms/{slug}`                                                                             | behaviour | `404` for a term with an inactive ancestor; the subtree and breadcrumb keep only live chains (F-370)                                                                                                                                                                                                       |

### Behaviour: a bulk rehearsal and the order-number read (F-296, #126)

| Surface                                                           | Change    | Detail                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ----------------------------------------------------------------- | --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /admin/bulk/{resource}` with `dryRun: true`                 | behaviour | Asks each record's own check and writes nothing: `succeeded` and `failed` count what would succeed and fail, and `results` carries every record with `ok` and, for a refusal, the `error` and `errorKey` the real run gives (it was `succeeded: 0, failed: 0, results: []`). Each record is judged alone: a refusal decided under a lock, or caused by an earlier id of the same batch (the second of two administrators, `user.last_admin`), appears only in the real run. No audit row, no summary to the operators, as before |
| A bulk action contributed by a module (`contributes.bulkActions`) | behaviour | Must declare `check(id, params, ctx)`, the read half of `run`; `defineBulkAction` refuses one without it at load                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `POST /checkout`                                                  | behaviour | Eight simultaneous checkouts of one cart answer one `201` and `409` for the rest; a loser could answer `500` when the connection pool was fully held by order transactions (#126). No new status or key                                                                                                                                                                                                                                                                                                                          |

**Additive, no client broken.** The response shape is unchanged; only the numbers and rows a rehearsal
fills in differ. **A client exists? No.** As of 2026-12-22 nothing consumes this API.

## When the gate says "unclassified"

It found a difference it has no rule for, printed it, and passed. That is deliberate: a gate that
fails on things that turn out to be fine gets switched off by someone who is right to be annoyed,
and then it protects nothing. Read the line, and if it describes a real break, treat it as one —
and consider adding the rule.

## Running it yourself

```bash
npm run spec:diff -- --base origin/main
```

The spec it compares is `docs/endpoints/openapi.json`, which is **generated**. If yours is stale the
answer is meaningless, so regenerate first:

```bash
npm run gen:inventory
```

Never hand-edit that file, and never hand-merge it on a rebase — take either side and regenerate.

### Additive, and stated because the absence was the defect: the spec sheet carries the form's name (wave 8, #886)

| Endpoint                                | Was                          | Now                                             |
| --------------------------------------- | ---------------------------- | ----------------------------------------------- |
| `GET /content/{typeKey}/{slug}/specs`   | `{ formKey, groups }`        | `{ formKey, name, description, groups }`        |
| `GET /content/{typeKey}/{slug}/page`    | `specs: { formKey, groups }` | `specs: { formKey, name, description, groups }` |
| `GET /content/{typeKey}/{slug}/preview` | `specs: { formKey, groups }` | `specs: { formKey, name, description, groups }` |

Two properties added to one embedded object, so `spec:diff` reports it as additive and it is. It is
recorded anyway because the missing field **was** the bug: `PUT /admin/spec-forms/{id}/translations/{locale}`
had been storing a form's translated name and description and answering 200, and the sheet carried
the form's name in no language at all — so there was not even a base value for the translation to
fail to override. §6.7 chose to wire the reader over withdrawing the endpoint.

Both are **required and nullable** rather than optional: `null` says "no form resolved for this
entry", which is the same case `formKey: null` already reported, and a key that is sometimes absent
makes a client write two readers for one answer.

**Ops note:** the cached form skeleton moved from `spec:v2:` to `spec:v3:` — it now carries the
form's row id, which is what its translations are keyed on. A `v2` blob has no `formId`, and reading
one would resolve every form's name to the base until the TTL ran out, so the prefix moves rather
than the shape being widened in place. Old blobs are ignored and expire on their own; nothing to run.

**A client exists? No.** As of 2026-09-19 nothing consumes this API.

### A refusal becomes an acceptance: `staleOnly` no longer needs `force` (wave 8, #993)

| Endpoint                             | Request                                       | Was                                                    | Now                                            |
| ------------------------------------ | --------------------------------------------- | ------------------------------------------------------ | ---------------------------------------------- |
| `POST /admin/entries/{id}/translate` | `{ staleOnly: true }` with a stale sister     | 400 — _"every enabled language already has a version"_ | **202**, the job targeting the stale locales   |
| `POST /admin/entries/{id}/translate` | `{ staleOnly: true }` with no sister anywhere | 400 — the same sentence                                | 400 — _"nothing has been translated yet"_      |
| `POST /admin/entries/{id}/translate` | `{ staleOnly: true }` with nothing stale      | 400 — _"nothing has gone stale"_                       | unchanged                                      |
| `POST /admin/entries/{id}/translate` | `{ staleOnly: true, force: true }`            | 202                                                    | 202 — `force` is now accepted and does nothing |

A 400 becomes a 202, which is why this has a row: a client that treated the refusal as "this entry
needs no work" will now see a job queued, and this endpoint is in `METERED_ENDPOINTS` — a queued job
is a spend commitment against the provider's quota. That is the whole risk, and it is the intended
behaviour: `staleOnly` existed to queue exactly this work and could not.

`resolveTargets` skipped any locale that already had a sister unless `force`, and a locale can only
be stale if it HAS one, so the flag was inert on its own. The coupling was also backwards: `force`
guards against overwriting a person's work, while `staleFields` is by construction "what a machine
wrote and no person has touched".

A third answer is new — `translation_job.nothing_translated_yet` — because "no sister exists" and
"nothing is stale" are different facts with different next actions, and they shared one sentence
that described neither.

**A client exists? No.** As of 2026-09-19 nothing consumes this API.

### The hreflang set becomes emittable: self, x-default, and one URL that is not two (wave 8, #948)

| Endpoint                | Case                        | Was                                                                   | Now                                                            |
| ----------------------- | --------------------------- | --------------------------------------------------------------------- | -------------------------------------------------------------- |
| `GET /seo/sitemap*.xml` | sisters with distinct slugs | each names only the OTHERS                                            | each names all versions **including itself**, plus `x-default` |
| `GET /seo/sitemap*.xml` | sisters sharing a slug      | one silently dropped; the survivor's alternate pointed at its own URL | listed **once**, `x-default` only, and the collision is logged |
| `GET /seo/sitemap*.xml` | a page with no sister       | no alternates                                                         | unchanged — no set at all                                      |
| `GET /seo/canonical`    | any entry                   | `{ requestedPath, redirected, canonical, alternates }`                | `+ xDefault`, `+ localeAmbiguous`                              |
| `GET /seo/canonical`    | sisters sharing a slug      | the sister listed as an alternate at the SAME url                     | `alternates: []`, `localeAmbiguous: true`                      |

Additive in shape, and `spec:diff` says so. The row is here for the **behaviour**: a client that read
`alternates` for a colliding group used to get a sister and now gets an empty array. That is the
repair — the two entries were one URL, and annotating it as two languages is the "no return tags"
failure Google documents and discards.

Self-inclusion is the other half and it is not a preference: every page in an hreflang set must list
all versions including itself, and the set must be reciprocal. The sets are now **identical from
every side** rather than mirror images, which is the property the tests assert.

`x-default` points at the default locale's sister (§6.8 A), falling back to the lexicographically
first path so a rebuild that changed nothing produces a byte-identical shard.

**Why collisions are common, not exotic:** a canonical path is `/{slug}` and carries no locale — the
public read negotiates the language — and `createTranslation` defaults a new sister's slug to its
source's. Every machine-translated sister collides unless somebody gives it a slug of its own.

**A client exists? No.** As of 2026-09-19 nothing consumes this API.

### `robots.txt` advertises a sitemap that exists (wave 8, #950)

| Endpoint          | Field        | Was                        | Now                            |
| ----------------- | ------------ | -------------------------- | ------------------------------ |
| `GET /seo/robots` | `sitemapUrl` | `{storefront}/sitemap.xml` | `{storefront}/seo/sitemap.xml` |

The value changes; the shape does not, so `spec:diff` sees nothing. The old value **404s**: the
documents are served under `/seo`, the sitemap index's own `<loc>` entries have always said so, and
`robots.txt` was the one site using the other convention. A crawler that read `robots.txt` never
reached the index, so it never reached a shard — while every part of the sitemap was healthy and
every test green.

A storefront that hard-coded `/sitemap.xml` in its own `robots.txt` should take this value instead.

**A client exists? No.** As of 2026-09-19 nothing consumes this API.

### A field that used to move stops moving: `publishedAt` records FIRST publication (wave 8, #861)

| Endpoint                           | Request                            | Was                             | Now                                     |
| ---------------------------------- | ---------------------------------- | ------------------------------- | --------------------------------------- |
| `POST /admin/entries/{id}/publish` | an entry that is already published | `publishedAt` re-stamped to now | **unchanged**                           |
| `POST /admin/entries/{id}/publish` | after an unpublish                 | re-stamped                      | re-stamped — this IS a new publication  |
| the scheduled publish sweep        | a due draft                        | stamps                          | stamps — unchanged                      |
| `GET /content/{typeKey}/{slug}`    | `publishedAt` on the public body   | moved on every re-publish       | moves only on a real (re-)publication   |
| `GET /seo/sitemap*.xml`            | `<lastmod>`                        | the entry's `updatedAt`         | unchanged — it never read `publishedAt` |

No shape changes, so `spec:diff` is silent. The row exists because a **public** field stops moving:
a client that read `publishedAt` as "when this last changed" was reading the wrong column and will
now see an older value. `updatedAt` is the column that answers that question, and the sitemap's
`lastmod` has always used it — which is why the page does not look frozen to a crawler.

§6.9 chose C: the date does not move on re-publish, but does after an unpublish. That needed neither
the extra column nor the audit read it was budgeted for — `unpublishEntry` already sets the date to
`null`, so "has no date" is exactly "is not currently published".

An entry whose `publishedAt` is null for another reason — published before the column existed — gets
today's date on its next publish. The real one is not recorded anywhere.

**A client exists? No.** As of 2026-09-20 nothing consumes this API.

### A repoint that used to be accepted is refused, and a search that found nothing finds it (wave 8, #1007 · #1008)

| Endpoint                               | Request                                                                  | Was                   | Now                                                   |
| -------------------------------------- | ------------------------------------------------------------------------ | --------------------- | ----------------------------------------------------- |
| `PATCH /admin/links/short-links/{id}`  | repoint a link whose key is shorter than 26 chars at a non-public target | 200                   | **422** `short_link.key_too_short_for_private_target` |
| `PATCH /admin/links/short-links/{id}`  | the same, where the key already has private-grade entropy                | 200                   | 200 — unchanged                                       |
| `GET /admin/links/short-links?search=` | a term in the opposite or mixed case                                     | matched nothing       | matches                                               |
| `GET /admin/links/short-links?search=` | a term containing `%` or `_`                                             | `%` matched every row | matches nothing — they are escaped, not wildcards     |

The 422 is the one to read twice: a repoint that used to succeed now fails, and a client that
expected 200 will see a refusal. That is the repair — the guard was written for exactly this case and
asked `row.isManual`, which is false for every generated key, so it covered only the case the create
already refuses.

Refused rather than re-minted deliberately: a short code may be printed on physical material, and
replacing it silently destroys a URL that is in the world.

The search change is behaviour-only and needs no migration. Measured: `LIKE '%x%'` and `ILIKE '%x%'`
produce the same plan at the same cost, because a leading wildcard cannot use the btree on `key`
either way.

**A client exists? No.** As of 2026-09-20 nothing consumes this API.

### A test send stops sending through a switch that is off (wave 8, #931)

| Endpoint                                      | State                         | Was                    | Now                                          |
| --------------------------------------------- | ----------------------------- | ---------------------- | -------------------------------------------- |
| `POST /admin/notifications/events/{key}/test` | event `isEnabled: false`      | **sends**, `{ok:true}` | sends nothing, `blockedBy: "event_disabled"` |
| `POST /admin/notifications/events/{key}/test` | route step `isEnabled: false` | **sends**, `{ok:true}` | sends nothing, `blockedBy: "route_disabled"` |
| `POST /admin/notifications/events/{key}/test` | channel `isActive: false`     | `{ok:false}` + prose   | `blockedBy: "channel_inactive"`              |
| `POST /admin/notifications/events/{key}/test` | everything on                 | sends, `{ok:true}`     | sends, `{ok:true, blockedBy:null}`           |

`blockedBy` is an added property, so `spec:diff` reports it as additive. The behaviour change is the
row that matters: an endpoint that used to deliver a real message through a disabled event now
withholds it. A client (or an operator) that read `{ok:true}` as "this configuration works" was being
told something false — the configuration said that message must never be sent, and it was sent.

`blockedBy: null` means the provider was actually called, whatever `ok` says. That is the distinction
`ok` alone cannot carry: `{ok:false, blockedBy:"route_disabled"}` means "we refused to try" and
`{ok:false, blockedBy:null}` means "we tried and the provider said no" — different next actions.

Reported rather than refused with a 4xx: testing a channel before enabling it is a legitimate thing
to want, and a refusal would make the endpoint useless at the moment it is most used.

**A client exists? No.** As of 2026-09-20 nothing consumes this API.

### The channel delete guard moves from a flag to reachability (wave 8, #919)

| Endpoint                                    | Case                                                   | Was                                | Now                                         |
| ------------------------------------------- | ------------------------------------------------------ | ---------------------------------- | ------------------------------------------- |
| `DELETE /admin/notifications/channels/{id}` | the last channel an **enabled event** can reach        | **204**, and the event went silent | **409**, naming the events                  |
| `DELETE /admin/notifications/channels/{id}` | `isDefault: true`, nothing enabled needs it            | 409                                | **204**                                     |
| `DELETE /admin/notifications/channels/{id}` | bound by a route, but a spare of the same kind exists  | 204                                | 204 — the FK is `SetNull`, so it falls back |
| `PATCH /admin/notifications/channels/{id}`  | `isActive: false` on the last reachable channel        | 200                                | **409**, naming the events                  |
| `PATCH /admin/notifications/channels/{id}`  | `isDefault: false` on a channel an enabled event needs | 200, then DELETE succeeded         | 200 — but DELETE still refuses              |

Two rows loosen and two tighten, which is the point: the old guard was on `isDefault`, a **flag**,
and `PATCH` clears a flag. Demote then delete — the protection was one request away from being
switched off by somebody who did not know that is what they were doing. The new guard is on
**reachability**, which no endpoint can flip in passing.

The refusal names which events would lose their route. A refusal an operator cannot act on is a wall.

`isDefault` keeps its real job — ordering preference, and the last-resort fallback in
`reachableChannels` — and loses the protective meaning it was never able to carry.

**A client exists? No.** As of 2026-09-20 nothing consumes this API.

### A template's stored pattern survives an edit, and a pattern refusal names its field (wave 8, #934)

| Endpoint                                                        | Request                                   | Was                           | Now                                         |
| --------------------------------------------------------------- | ----------------------------------------- | ----------------------------- | ------------------------------------------- |
| `PUT /admin/notifications/events/{key}/templates/{channelKind}` | `patternRef`/`patternArgs` supplied       | **200**, silently discarded   | stored — or refused, if they fail a guard   |
| `PUT /admin/notifications/events/{key}/templates/{channelKind}` | an edit that does not mention the pattern | the stored pattern **erased** | unchanged                                   |
| `PUT /admin/notifications/events/{key}/templates/{channelKind}` | `patternRef: null`                        | (unreachable)                 | cleared — a different request from omitting |
| `PUT /admin/notifications/events/{key}/templates/{channelKind}` | a pattern on a kind that has none         | 200 (never reached the guard) | **422** `details.fields.patternRef`         |
| `PUT /admin/notifications/events/{key}/templates/{channelKind}` | an argument the event does not declare    | 200 (never reached the guard) | **422** `details.fields.patternArgs`        |

Three layers disagreed: the schema declared the fields under `additionalProperties: false`, the
controller destructured them away, and the write set `patternRef: input.patternRef ?? null` on every
save. So a pattern set through the API was accepted and thrown away, and a pattern already stored was
erased by the next edit — including one that only changed the subject.

The three refusals were `BadRequestError` (400) and are now `ValidationError` (422) naming the field.
That is §1 of the contract standards — a request-body field the caller can correct is a 422 carrying
`details.fields.<field>`, so a form knows which input to put the message under — and it is the same
reconciliation W7.14 applied elsewhere. The route already declared 422.

The guards run only when the request MENTIONS a pattern field. Judging the resolved values instead
refuses a subject-only edit on a row that carries a pattern, about a value the caller never sent.

**A client exists? No.** As of 2026-09-20 nothing consumes this API.

### A provider failure stops quoting the provider, and a reply says whether it arrived (wave 8, #917 · #915)

| Endpoint                                              | Field                     | Was                                        | Now                                                    |
| ----------------------------------------------------- | ------------------------- | ------------------------------------------ | ------------------------------------------------------ |
| `POST /admin/notifications/channels/{id}/verify`      | `error`                   | the provider's exception, cut at 200 chars | a translated sentence for a classified reason          |
| `POST /admin/notifications/channels/{id}/verify`      | `reason`, `correlationId` | absent                                     | **added** — the closed set, and the log handle         |
| `POST /admin/notifications/channels/{id}/test`        | `error`/`reason`          | as above                                   | as above                                               |
| `POST /admin/notifications/events/{key}/test`         | `error`/`reason`          | as above (a third inline copy)             | as above, through the same function                    |
| `GET /admin/submissions/{id}` · `POST …/{id}/replies` | `replies[].emailedAt`     | a timestamp claiming a delivery            | **removed**                                            |
| `GET /admin/submissions/{id}` · `POST …/{id}/replies` | `replies[].queuedAt`      | absent                                     | **added** — the same value, under a name it can keep   |
| `GET /admin/submissions/{id}` · `POST …/{id}/replies` | `replies[].deliveredAt`   | absent                                     | **added** — when a provider actually accepted it       |
| `GET /admin/submissions/{id}` · `POST …/{id}/replies` | `replies[].deliveryState` | absent                                     | **added** — `queued` · `delivered` · `failed` · `null` |
| `GET /admin/submissions/{id}` · `POST …/{id}/replies` | `replies[].deliveryError` | absent                                     | **added** — the redacted reason on a `failed` state    |

🔒 **BREAKING, on the security half.** `error` used to carry the provider's own words. For SMTP that
is a line like `Invalid login: 535 5.7.8 authentication failed for mailer with <secret>` — the
account, the host and the credential, on the endpoint that exists so a stored secret cannot be read
back. Truncating it was never redaction: the first 200 characters of an SMTP rejection **are** the
part that names the account. The response now carries a classification from a closed set
(`auth` · `connection` · `timeout` · `refused` · `unknown`) plus a `correlationId`; the raw message
goes to a `logger.warn` under that same id, so support resolves the exact failure and a caller
cannot mine the body. A client that parsed `error` for provider text gets a sentence instead — which
is the point.

The five `blockedBy` sentences on the same field moved from raw English to message keys at the same
time, because the controller now resolves this field: one surface, one field, one convention. No
caller could have depended on them — nothing asserted them and nothing renders them by value.

**BREAKING, on the rename.** `replies[].emailedAt` is gone. §6.11 weighed three answers and took
**B**: the column records the hand-off to the notifier and always did, `notify()` returns `void` and
swallows by design, so nothing downstream ever corrected it — a reply the provider refused still read
"emailed", and a panel showed a tick over a message the customer never received. A name that lies is
worse than a field that is missing, so the field is renamed rather than reinterpreted, and the
delivery it was pretending to report is read from `NotificationDelivery`, which owns it.

**Could this have been additive?** For the rename, no — keeping `emailedAt` beside `queuedAt` with
the same value would preserve exactly the false claim the issue is about, and a deprecated field a
panel still reads is a defect with a note attached. For the security half, no — `error`'s old content
is the disclosure.

**A client exists? No.** As of 2026-09-20 nothing consumes this API; the admin panel is unbuilt, and
`docs/admin-panel-frontend-spec.md` — the contract it will be built from — is updated in the same
commit, both the example body and the date-field note.

**Migration:** `20260920090000_reply_queued_at` renames `form_submission_replies.emailed_at` to
`queued_at` and adds `notification_deliveries(origin_type, origin_id)`. The rename is a pure
`ALTER TABLE … RENAME COLUMN`: no data is read, written or lost. The index is the reverse lookup the
new fields need — measured, a `dedupe_key` suffix match is a 16 ms parallel sequential scan at
200 000 rows under this database's `en_US.utf8` collation, because the unique btree cannot serve a
leading wildcard.

### A provider is judged against the registry for its own purpose (wave 8, #1002 · #920)

| Endpoint                                 | Request                                                  | Was                                   | Now                                         |
| ---------------------------------------- | -------------------------------------------------------- | ------------------------------------- | ------------------------------------------- |
| `POST /admin/automation/providers`       | a generation-only adapter, `purpose: "assist"`           | **422** `automation.provider_unknown` | accepted                                    |
| `POST /admin/automation/providers`       | a translation adapter, `purpose: "vision"`               | accepted (failed at the first call)   | **422** `automation.provider_wrong_purpose` |
| `PATCH /admin/automation/providers/{id}` | `purpose` changed to one the stored adapter cannot serve | accepted                              | **422** `automation.provider_wrong_purpose` |

**Not breaking.** Every refusal that existed still exists; one of them is now
told apart from a neighbour, and one acceptance that used to fail at the vendor
now fails at configuration, which is where the operator can act on it.

There are three provider registries and the split is deliberate —
`generation-registry.ts` says why in as many words: _"a provider that can
translate is not thereby a provider that can generate, and one registry would
let a configuration name a translator for the assist purpose and fail at the
first invocation instead of at the configuration."_ `provider-config.service.ts`
asked **only the translation registry**, at all four of its lookups, whatever the
row's purpose — so the configuration surface got exactly the failure the split
exists to prevent, with the sign flipped: a real generation adapter was refused
as unknown. `providers/by-purpose.ts` is now the one place that says which
registry a purpose asks.

The defect was invisible in production because both shipped keys (`echo`,
`http_json`) are registered in all three registries, so every real configuration
satisfied the wrong guard by coincidence. It surfaces only with a
purpose-specific adapter, which is how #1002 was found.

**A client exists? No.** As of 2026-09-20 nothing consumes this API, and no
route reaches these functions yet.

### Duplicating an entry with a subtree stops answering 500 (wave 8, #996)

| Endpoint                             | Request                                    | Was                         | Now                |
| ------------------------------------ | ------------------------------------------ | --------------------------- | ------------------ |
| `POST /admin/entries/{id}/duplicate` | an entry with children                     | **500** when two copies met | **201**            |
| `POST /admin/entries/{id}/duplicate` | `count > 1` on an entry with a subtree     | **500**, always             | **201**            |
| `POST /admin/entries/{id}/duplicate` | two duplicates of one source, concurrently | **500** for the loser       | **409**, retryable |

**Not breaking.** A 500 is not a contract; every response this changes was a
failure. The 409 is newly **declared** on the route — it was reachable before
and answered 500, which is the defect rather than the promise.

The root copy and the child copies de-collided from two different sources, and
only one could see what the call had already written: the root loaded the url
keys once before the transaction and appended as it minted, while each child
rebuilt the list from scratch **through the module-level client rather than
`tx`**. The slug on the adjacent line already read through `tx`, so the slug was
right and the url key wrong on the same node — the asymmetry that made this look
like a url-key bug rather than a visibility one.

One taken-set per call now, memoised per (content type, locale) and read inside
the transaction. A subtree of any depth in one namespace costs one query, not
two per node.

**A client exists? No.** As of 2026-09-20 nothing consumes this API. A client
that treated 5xx as retryable already did the right thing for the new 409.

### A soft-deleted entry stops holding its name (wave 8, #858)

| Endpoint                    | Request                                   | Was                             | Now     |
| --------------------------- | ----------------------------------------- | ------------------------------- | ------- |
| `POST /admin/entries`       | a slug a soft-deleted entry holds         | **409** naming an invisible row | **201** |
| `PATCH /admin/entries/{id}` | renaming onto a soft-deleted entry's slug | **409** naming an invisible row | **200** |

**Not breaking.** A refusal became an acceptance; nothing a client could rely on
is gone. Two live rows on one name are still refused — the indexes were
narrowed, not dropped.

Both name constraints — `(content_type_id, locale, slug)` and the same for
`url_encode` — covered live and dead rows alike, so deleting a piece took its
address out of circulation for ever: the row vanished from every admin surface,
and the next editor to want that slug got a 409 naming a row they could not see,
rename or restore. §6.12 took option **A**, a partial index; option B (rename on
delete) destroys the original name at the moment it matters most, which is
somebody deleting a draft by mistake.

**Migration:** `20260920100000_entry_names_live_only` replaces both indexes with
`WHERE deleted_at IS NULL`. Strictly widening, so it carries no refusal path —
every row satisfying the old constraint satisfies the new one, and a branch
nothing can reach reads as a guard while being a decoration.

**The obligation it creates** is at the other end: a restore must re-mint a name
somebody else has taken. There is no restore path today (filed as
#1103),
and `test/endpoint/_meta/soft-delete-name-release.test.ts` is the tripwire that
hands the rule to whoever writes one.

**A client exists? No.** As of 2026-09-20 nothing consumes this API.

### A saved search can hold the filters its surface declares (wave 8, #933)

| Endpoint                          | Request                            | Was                            | Now                           |
| --------------------------------- | ---------------------------------- | ------------------------------ | ----------------------------- |
| `POST /me/saved-searches`         | any `fields` predicate             | **400** `Unknown filter field` | **200**, the tree round-trips |
| `GET /me/saved-searches/{id}/run` | a stored `fields` predicate        | **400** `Unknown filter field` | **200**, narrowed             |
| `GET /me/saved-searches/{id}/run` | a field the type has since dropped | **400** (for the wrong reason) | **400** naming the field      |

**Not breaking.** Two refusals became acceptances, and the third keeps its status
while gaining an accurate message. Nothing a client could rely on is gone.

`compileFilterTree` checked each predicate's key against an allow-list held in
**module-level state**, set by `withAllowedFilterFields()` and restored in a
`finally`. Only the public list path entered that wrapper. `saveSearch` and
`resolveSavedSearch` compiled outside it, so the allow-list was the empty set
every time: every field predicate was refused, at save and at every run, for a
field the content type genuinely declares and the public list filters on
happily. A saved search could not hold a search.

The seam is gone. The keys are now a **required** member of `FilterAudience` for
any content-type surface, so a caller that does not establish them does not
compile — which is why the conversion found **four** call sites rather than the
two the issue named.

**The second half, and the dangerous one.** The run controller forwarded
`filters.fields` only when it was a `string`, because `listPublishedEntries`
declared `filter?: string`. A stored tree — the form the body schema documents —
became `undefined` and the run answered the **unfiltered** list. Repairing only
the compile would have turned a visible 400 into a silent widening, which is
strictly worse: an operator sees a list and no reason to doubt it.

**A client exists? No.** As of 2026-09-20 nothing consumes this API.

### An empty glossary PATCH stops discarding the translation memory (wave 8, #985)

| Endpoint                           | Request                            | Was                        | Now                     |
| ---------------------------------- | ---------------------------------- | -------------------------- | ----------------------- |
| `PATCH /admin/i18n/glossary/{id}`  | `{}`                               | 200, **revision advanced** | 200, revision unchanged |
| `PATCH /admin/i18n/glossary/{id}`  | values equal to the stored ones    | 200, **revision advanced** | 200, revision unchanged |
| `POST /admin/i18n/glossary/import` | a file identical to what is stored | 200, **revision advanced** | 200, revision unchanged |

**Not breaking.** The status, the body and the stored row are all unchanged; what
stops happening is a side effect nobody asked for. An empty PATCH stays a 200
no-op rather than becoming a 400 — retrying a partial form is the ordinary thing
a client does.

`Organization.glossaryRevision` is not a modification counter: it invalidates the
tenant's **entire** translation memory, because a `TranslationUnit` approved
under an older revision is stale and is not served. So a bump that corresponds
to no change discards every translation that organisation has paid a human to
approve — and `PATCH {}` did exactly that, writing nothing and bumping anyway.

**Deliberately unchanged:** `Order.version`. The sweep this task owed (AC4)
covered every revision and cache-generation write in `src/`; that one is an
**optimistic-concurrency token** and must advance on every accepted write,
including one that changes no field, because that is how a second writer learns
their read is stale. §12.21 carries the full table.

**A client exists? No.** As of 2026-09-20 nothing consumes this API.

### A field's position is assigned, and a lossless widening is allowed (wave 8, #1088 · #1089)

| Endpoint                                | Request                                    | Was                      | Now                            |
| --------------------------------------- | ------------------------------------------ | ------------------------ | ------------------------------ |
| `POST /admin/content-types/{id}/fields` | no `sortOrder`, after a detach left a gap  | a **duplicate** position | after the last one             |
| `POST /admin/content-types/{id}/fields` | an explicit `sortOrder` already taken      | a **duplicate** position | after the last one             |
| `PATCH /admin/content-fields/{id}`      | `TEXT → TEXTAREA` with values stored       | **409**                  | **200**, values untouched      |
| `PATCH /admin/content-fields/{id}`      | `SELECT → MULTISELECT` with values stored  | **409**                  | **200**, `"x"` → `["x"]`       |
| `PATCH /admin/content-fields/{id}`      | any other type change with values stored   | **409**                  | **409**, unchanged             |
| `PATCH /admin/content-fields/{id}`      | a widening **and** a rename in one request | 409 (as a rename)        | **409** naming the combination |

**Not breaking.** A free explicit `sortOrder` is still written verbatim, and the
positions were never promised to be contiguous (#843 owns that). Two refusals
became acceptances, and every other refusal is untouched.

`sortOrder: body.sortOrder ?? type.fields.length` looked at neither the stored
positions nor the requested one. The count is the next free position only while
the positions are a gapless `0..n-1`; a detach leaves a gap, so the default
collided with an existing field every time. A colliding value now lands after the
last — not a 409, because attaching a field is an act the operator asked for and
refusing it over an ordinal they cannot see is a wall. `PUT …/fields/order`
remains the way to place a field precisely; it validates a whole permutation,
which is the only context in which a position means anything.

The type change was refused for **every** pair, which was right for all of them
but two. §6.13 took **A**, a declared matrix: `force` (B) hands an operator a
decision they cannot evaluate, and leaving it refused (C) refuses work that loses
nothing. Two rows today, each carrying the sentence a reviewer checks it against;
§12.22 has the table and the deliberate omissions.

**A client exists? No.** As of 2026-09-20 nothing consumes this API.

### An import preview survives one unwritable row (wave 8, #1090)

| Endpoint                           | File                                    | Was                        | Now                                  |
| ---------------------------------- | --------------------------------------- | -------------------------- | ------------------------------------ |
| `POST /admin/imports/{id}/preview` | every row writable                      | the summary                | unchanged                            |
| `POST /admin/imports/{id}/preview` | one row a constraint refuses            | **500**, no summary at all | **200**; that row in `samples.error` |
| `POST /admin/imports/{id}/preview` | one row the definition's `apply` throws | **500**, no summary at all | **200**; `…row.service_failed`       |
| `POST /admin/imports/{id}/apply`   | a row the definition's `apply` throws   | `…row.write_failed`        | `…row.service_failed`                |

**Not breaking.** Two 500s became 200s, and `samples.error` is a field the preview
response already declares and already fills — a row refused by its own validator
has always arrived there. No schema moved; a client that renders the preview
renders the new rows with the code it already has.

The one value change is the fourth row, and it is a **narrowing of a message key,
not of a shape**: a row whose failure came from the application rather than the
database now says `transfer.import.row.service_failed` where it used to say
`write_failed`. Both are rendered through `renderRowReason`, both carry the same
`{column: "", value: <row number>}`, and `write_failed` keeps its own wording, so
reports already on disk still read correctly. A client keyed on the exact string
sees a new member of a set that was never closed — the same set `out_of_scope` and
every validator key already belong to.

Why the preview gained a key the apply had to gain too: the preview classifies by
asking the transaction whether it is still alive, and `applyBestEffort` can ask the
same question at the same cost, so letting only one phase distinguish would have
shown an operator two vocabularies for one row — previewed as one thing, applied
as another. §12.23 has the measurements.

**A client exists? No.** As of 2026-09-20 nothing consumes this API.

### One UGC display switch, one answer — and a spam mask that holds (wave 8, #899 · #901)

| Endpoint                              | State                                 | Was                                | Now                            |
| ------------------------------------- | ------------------------------------- | ---------------------------------- | ------------------------------ |
| `GET /content/{type}/{slug}/reviews`  | `ugc.displayActive: false`            | `items: []` + the **real** summary | `items: []` + an empty summary |
| `GET /content/{type}/{slug}/comments` | `ugc.displayActive: false`            | `items: []`                        | unchanged                      |
| `GET /content/{type}/{slug}` (page)   | `ugc.displayActive: false`            | `ugc` omitted                      | unchanged                      |
| `PATCH /me/ugc/{id}`                  | a `SPAM` post, `moderation: "manual"` | **409**                            | **200**, the post stays `SPAM` |
| `PATCH /me/ugc/{id}`                  | a `SPAM` post, `moderation: "auto"`   | **409**                            | **409**, unchanged             |

**Not breaking, and the first row is a withdrawal rather than a removal.** `summary` keeps its key,
its type and its three fields; what changes is the value an operator who switched the surface **off**
gets — `{average: null, count: 0, breakdown: {}}`, which is byte-for-byte what an entry with no
reviews already answers. A client that renders the summary renders this one. No schema moved.

That the two agree is deliberate: "off" and "none yet" being one answer is what stops the switch
disclosing what is behind it.

The fourth row is a refusal becoming an acceptance, which never breaks a client. It exists because
the refusal was 409-ing on a post's **real** status while the same endpoint reported a masked one —
an author told "pending" was told the post could no longer be edited, which happens only to a post
that is not pending. The mask and the refusal now read one value. The fifth row is there because the
naive version of that repair would have changed it: under `auto` a clean post is `APPROVED` and not
editable, so masking to a hard-coded `PENDING` would have made the spam post the **only** editable
one. §12.24 has the table.

Nothing about a post's stored state changed: an edited `SPAM` post is still `SPAM`, still absent from
every public read, and still `SPAM` in the moderator's queue.

**A client exists? No.** As of 2026-09-20 nothing consumes this API.

### A total that counts what the page shows (wave 8, #900 · #916)

| Endpoint                           | Request                             | Was                        | Now                  |
| ---------------------------------- | ----------------------------------- | -------------------------- | -------------------- |
| `GET /me/ugc`                      | `?createdFrom=…` narrowing 30 to 10 | `total: 30` beside 10 rows | `total: 10`          |
| `GET /admin/entries/{id}/versions` | `?createdFrom=…` narrowing 12 to 4  | `total: 12` beside 4 rows  | `total: 4`           |
| `GET /me/onboarding`               | a tour with 25 authored steps       | 20 steps, `totalCount: 20` | 25, `totalCount: 25` |

**Not breaking.** No schema moved and no field changed type; the numbers in `total` and `totalCount`
stop describing a set the client was not shown. A client that paged on the old `total` walked off the
end and received empty pages — the correction removes those, it does not remove anything a client
could have used.

The second row was **not reported**: it was found by the survey the first row's rule required, and it
is the same defect in the version history. Both now return the page and its total from one call built
from one `where`, so a filter cannot reach one and miss the other.

The third row is a silent truncation rather than a disagreement — the tour's spine was read with the
shared entry lister and no page size, so `take: params.take ?? 20` cut a longer tour and the count
counted the cut list. The read now declares `TOUR_MAX_STEPS = 100`.

**A client exists? No.** As of 2026-09-20 nothing consumes this API.

### An unpublished form is unpublished on every surface (wave 8, #926)

| Endpoint                                  | State                    | Was                       | Now       |
| ----------------------------------------- | ------------------------ | ------------------------- | --------- |
| `GET /content/{type}/{slug}/case-form`    | its form is DRAFT        | **200** with the fields   | **404**   |
| `POST /me/cases`                          | the type's form is DRAFT | **201**, empty `data`     | **409**   |
| `PATCH /me/cases/{id}` · `…/submit`       | the type's form is DRAFT | 200, validated vs nothing | **409**   |
| `GET /forms/{slug}`, `POST /forms/{slug}` | any                      | unchanged                 | unchanged |
| `/admin/field-metadata/form/{slug}`       | a DRAFT form             | 200                       | unchanged |

**Breaking in the direction a leak must be.** The first row served an unpublished form's field set to
anonymous callers through any case type it was attached to, while `/forms/{slug}` refused the same
form — the two surfaces now give one answer. The 409 rows close the other half: a case whose form was
unpublished mid-flight was being created and submitted with **no dynamic data at all**, silently,
which is a worse outcome than a refusal because nobody finds out.

`409` is newly declarable on `POST /me/cases`; the other two already declared it. The message key is
`case.case_form_not_available`.

Admin surfaces are deliberately unchanged: the panel must see a draft to administer it, and the
scenario asserts that on a DRAFT form rather than leaving it to review.

**A client exists? No.** As of 2026-09-20 nothing consumes this API.

### A reply past the configured depth is refused (wave 8, #960)

| Endpoint                     | State                           | Was                                | Now                                  |
| ---------------------------- | ------------------------------- | ---------------------------------- | ------------------------------------ |
| `POST /admin/ugc/{id}/reply` | the parent is at `ugc.maxDepth` | **201**, stored but never rendered | **400** `ugc.reply_too_deep`         |
| `POST /admin/ugc/{id}/reply` | the parent is one level below   | 201                                | unchanged, and now asserted rendered |
| `POST /admin/ugc/{id}/reply` | a type with no `ugc` block      | 201 at any depth                   | **400** past the default depth (3)   |
| `POST /content/…/comments`   | any                             | already refused                    | unchanged                            |

**Breaking, and in the only direction that helps.** The 201 it replaces was not a success: the reply
was stored `APPROVED` and `isOfficial: true` and the public thread never rendered it, so the moderator
believed they had answered a customer who never saw a word. The new refusal is the one the public
authoring path has always given for the identical move, with the same message key and the depth named
in it.

No stored row changes, and nothing already written is removed. Lowering `ugc.maxDepth` after the fact
still stops rendering the deeper levels and still leaves their rows in place, so raising it brings
them back — deleting them would make a configuration change destructive.

**A client exists? No.** As of 2026-09-20 nothing consumes this API.

### An export's columns are the union of what was answered (wave 8, #849)

| Endpoint                                   | State                 | Was                    | Now                                                |
| ------------------------------------------ | --------------------- | ---------------------- | -------------------------------------------------- |
| `GET /admin/forms/{id}/submissions/export` | the form lost a field | the answers **vanish** | a column per removed field, after the current ones |
| `GET /admin/forms/{id}/submissions/export` | the form lost nothing | unchanged              | unchanged, byte for byte                           |

**Additive, and the frozen fixture proves it.** `test/fixtures/exports/form-submissions.csv` is
byte-identical after this change: a union only widens a form that has actually lost a field, so a file
whose form never lost one cannot move. No column was removed, renamed or reordered, and the five
contact columns and the current fields keep their exact positions.

The new columns land **after** the current ones, ordered by field key (codepoint, not locale
collation), so a client reading by header name is unaffected and one reading by index sees only
appended columns.

One header can change, in one situation: a field carrying a per-form **label override** exports under
that override while attached, and under the label stored with the answers once detached — the
override lives on the assignment row, which the detach deletes. The stored label is the only one that
still exists.

**A client exists? No.** As of 2026-09-20 nothing consumes this API.

### A case moved backwards can be answered (wave 8, #888)

| Endpoint                     | State                                     | Was                     | Now                                            |
| ---------------------------- | ----------------------------------------- | ----------------------- | ---------------------------------------------- |
| `PATCH /me/cases/{id}`       | a status in `case.awaitsCustomerStatuses` | **409**                 | **200**                                        |
| `POST /me/cases/{id}/submit` | the same                                  | **409**                 | **200** → the status ahead of _that_ status    |
| `POST /me/cases/{id}/submit` | a case going round a second time          | `submittedAt` rewritten | `submittedAt` **unchanged**                    |
| `GET /me/cases/{id}`         | any                                       | —                       | `editableByCustomer: boolean`                  |
| `GET /admin/cases/{id}`      | any                                       | —                       | `editableByCustomer: boolean`                  |
| content-type config          | `case.awaitsCustomerStatuses`             | rejected as unknown     | accepted; a status outside `statuses` is a 400 |

**Additive.** Two refusals became acceptances, which never breaks a client, and the two new response
fields are additions to schemas that already declared their properties. Nothing was removed, renamed
or retyped. A type that does not configure `awaitsCustomerStatuses` behaves exactly as before — the
list is absent, so no status re-opens a case and `editableByCustomer` is true only for a draft.

The third row is a silent correction rather than an interface change: `submittedAt` is stamped once
and the re-submission is recorded on the timeline as `resubmitted`, distinct from `submitted`. Before
this, a case that went round twice reported its _latest_ submission as its first.

Also corrected: the status a submit moves to is taken from the status the case is in, not always from
the initial one. For a draft that is the same answer it always was; for a case coming back from
`needs_info` it is the status ahead of `needs_info`, rather than one behind where the case already
stood.

**A client exists? No.** As of 2026-09-20 nothing consumes this API.

### A single-use download link survives an unservable file (wave 8, #927)

| Endpoint                                            | State                    | Was                                 | Now                         |
| --------------------------------------------------- | ------------------------ | ----------------------------------- | --------------------------- |
| `GET /content/{type}/{slug}/albums/{field}/{index}` | a missing storage object | the error **and the link is spent** | the error, **link unspent** |
| the same                                            | a refused scan verdict   | 404 **and the link is spent**       | 404, **link unspent**       |
| the same                                            | the asset row is gone    | 404 **and the link is spent**       | 404, **link unspent**       |
| the same                                            | a servable file          | 200, spent once                     | unchanged                   |
| the same                                            | two concurrent requests  | one 200, one 410                    | unchanged                   |

**Not breaking; no status, shape or header changed.** What changed is a side effect that a client
could not observe on the failing request and could only discover afterwards, by finding its link dead.

Every refusal still happens at the same point and answers the same way: a missing, forged, expired,
IP-mismatched or already-used token is refused before anything is read, exactly as before. Only the
destructive step — the conditional UPDATE that burns the use — moved to after the bytes are known to
be obtainable.

A failure _after_ the response begins streaming still spends the grant. That is deliberate and is not
a change: un-spending would require deciding, from the server's side of a broken connection, whether
the customer received the file, and a link that revives after a partial download is an unlimited link
to anyone who can hang up.

**A client exists? No.** As of 2026-09-20 nothing consumes this API.

### The two assist actions that could not be accepted (wave 8, #1000 · #1001)

| Endpoint                                          | State                                            | Was                              | Now                                  |
| ------------------------------------------------- | ------------------------------------------------ | -------------------------------- | ------------------------------------ |
| `POST /admin/assist/actions/propose_seo/accept`   | any entry                                        | 422, or 200 writing `data.seo`   | **200**, writes the `seo` column     |
| `POST /admin/assist/actions/suggest_terms/accept` | the named terms exist                            | 422, or 200 writing `data.terms` | **200**, assigns the terms           |
| `POST /admin/assist/actions/suggest_terms/accept` | a named term does not exist                      | 200, a string in `data.terms`    | **400**, naming it, nothing assigned |
| `GET /admin/assist/actions`                       | an operator without `content.*.view`             | **403**                          | **200**, filtered to their actions   |
| `POST …/actions/{action}/run` · `…/accept`        | an operator holding only the action's capability | **403** from the blanket hook    | **200**                              |
| `POST …/actions/{action}/run` · `…/accept`        | an operator holding neither                      | 403                              | unchanged, from the per-action check |
| `POST /admin/assist/suggestions/discard`          | any                                              | `content.*.edit`                 | unchanged — see #1105                |

**Not breaking.** Three refusals became acceptances and one silent wrong write became a correct one;
no schema, status shape or field was removed or retyped. The fourth row turns a 403 into a 200 whose
body is the same `actions` array the endpoint always returned, filtered by the same per-action
capability it already applied — an operator who could see the catalogue before sees exactly what they
saw.

The third row is the one addition to the refusal surface: a term suggestion naming something that
does not exist is now a 400 rather than a 200 that wrote a string nobody reads. It is all-or-nothing
by design — assigning the terms that matched would leave the entry holding some of what the operator
accepted, with no way to tell which.

The `seo` object is merged rather than replaced, so `ogImage` and anything else already on the entry
survives an accepted suggestion, and the keys written are `metaTitle`/`metaDescription`.

**A client exists? No.** As of 2026-09-20 nothing consumes this API.

### A config rejection carries the field it failed at (wave 8, #1099)

| Endpoint                                   | State                                                          | Was                             | Now                                                                                  |
| ------------------------------------------ | -------------------------------------------------------------- | ------------------------------- | ------------------------------------------------------------------------------------ |
| `POST /admin/content-types`                | a `config` whose shape is wrong                                | **400 `BAD_REQUEST`**, no field | **422 `VALIDATION_FAILED`**, `details.fields` naming the path                        |
| `PATCH /admin/content-types/{id}`          | the same                                                       | **400 `BAD_REQUEST`**, no field | **422 `VALIDATION_FAILED`**, `details.fields` naming the path                        |
| either                                     | a `config` naming a type/field/form/policy that does not exist | **400 `BAD_REQUEST`**, no field | **422**, `config.inheritsFrom.fieldKey`, `config.reverseRelations[0].fromTypeKey`, … |
| either                                     | several offending sections at once                             | the **first** only              | **all of them**, one `details.fields`                                                |
| `POST /admin/content-types/{id}/fields`    | `fieldId` names no field row                                   | **400 `BAD_REQUEST`**, no field | **422**, `details.fields.fieldId`                                                    |
| `POST /admin/notifications/channels`       | a provider config field missing or invalid                     | **400 `BAD_REQUEST`**, no field | **422**, a reason per field                                                          |
| `PATCH /admin/notifications/channels/{id}` | the same                                                       | **400 `BAD_REQUEST`**, no field | **422**, a reason per field                                                          |
| any of them                                | a body AJV rejects                                             | 400 `REQUEST_VALIDATION`        | unchanged                                                                            |

**Correction (2026-09-28, M71 T71.8).** The first row never happened: `POST /admin/content-types`
has no `config` in its body, so a create carrying one is a 400 `REQUEST_VALIDATION` from AJV. Its
422 declaration is removed; see "a 422 no create could answer" at the end of this file.

**BREAKING for a client that switches on the status or the code.** Nothing was removed or retyped and
no request that used to succeed now fails: every one of these was already a refusal, and the rows
above move it from the layer's wrong envelope to its right one. A client that treats any 4xx as "the
write did not happen" is unaffected; one that branches on `400` specifically, or on
`error.code === "BAD_REQUEST"`, sees a status it did not before.

This is the second half of wave 7's **#833**, which moved the four per-FIELD config surfaces to
`422 VALIDATION_FAILED` with `details.fields` and recorded the per-TYPE config as deliberately left.
It is the same request body, the same operator and the same panel; the split was an artefact of which
function caught the mistake. `details.fields` is what an admin panel draws inline errors from, so a
400 with a sentence and no pointer is an unattached banner: the operator is told something about the
form without being told where.

Two behaviours changed beyond the envelope, both narrowing an old vagueness:

- A config with faults in several independent sections now answers with all of them. Within one
  section the first failure still stops that section, because a section's members are usually
  interdependent and continuing reports consequences rather than faults.
- A single offender keeps its own sentence; only a genuine plural falls back to the generic
  "Some fields need your attention". `details.fields` carries the paths either way.

The notification-channel rows are the carried half of **W8.1**: that task put the rebind refusal in
the 422 envelope and left the config refusal beside it answering 400, so one request to one endpoint
answered a bad config two ways depending on which half caught it.

**A client exists? No.** As of 2026-09-20 nothing consumes this API.

Eight refusals elsewhere also changed their **wording**, and only their wording: a `details.fields`
value is localised with the error's own parameters, and eight sites named a message that interpolates
something those parameters never carried — so the panel was shown `Currency "{code}" was not found.`
with the braces intact. Same status, same code, same field; the sentence beside the input is now the
sentence it was meant to be. The affected refusals are an unknown currency on four writes, an unknown
tax class on an entry write, a non-whole ledger quantity, a profile field not usable on its surface,
and an undeclared variant option.

### Two admin exports are neutralised and carry a byte-order mark (wave 9, #955 · #813)

| Endpoint                                   | State                                   | Was                | Now                                        |
| ------------------------------------------ | --------------------------------------- | ------------------ | ------------------------------------------ |
| `GET /admin/users/export`                  | a cell beginning `=` `+` `-` `@` tab CR | emitted verbatim   | prefixed with `'` — reversibly             |
| `GET /admin/newsletter/subscribers/export` | the same                                | emitted verbatim   | the same escape                            |
| both                                       | any download                            | no byte-order mark | **a UTF-8 BOM**, three bytes, at the front |
| both                                       | a cell containing `,` `"` CR LF         | RFC-4180 quoted    | unchanged                                  |
| both                                       | status, headers, columns, row order     | —                  | unchanged                                  |

**Not breaking for a reader; breaking for a byte comparison.** No status, header, column or row
changed. Two things in the file did.

The escape is the **reversible** one `src/lib/spreadsheet/formula-guard.ts` defines, not the usual
one-way apostrophe: `'-5` round-trips to `'-5` and `-5` to `-5`, so an export re-imported unmodified
still changes nothing. That property is why the guard exists in that shape, and it is the reason
these two exports were moved onto it rather than given a prefix of their own.

The BOM comes with the writer. Excel reads a CSV in the system code page unless a byte-order mark
says otherwise, which turns every Persian or accented name into mojibake the moment somebody
double-clicks the download — so the file that used to be unreadable in the common case is now
readable, and a client that compared the first byte will see one it did not expect.

**Why the exports moved rather than being patched.** There were two CSV document builders and only
one neutralised. Calling the guard from the second would have fixed these two endpoints and left the
builder available to the third person who needs a CSV. `toCsv` is gone from `src/utils/csv.ts`;
`lib/spreadsheet` owns both the streaming writer and the in-memory one, and a `_meta` rule fails any
module outside it that imports the raw quoting helper.

**A client exists? No.** As of 2026-09-20 nothing consumes this API.

### Deleting a case document deletes the file (wave 9, #893)

| Endpoint                                  | State                                | Was                                   | Now                                     |
| ----------------------------------------- | ------------------------------------ | ------------------------------------- | --------------------------------------- |
| `DELETE /me/cases/{id}/documents/{docId}` | a pending own document               | 204, the row gone, **the file stays** | 204, the row gone, **the file deleted** |
| the same                                  | another asset shares those bytes     | 204, the file stays                   | 204, the row gone, the file stays       |
| the same                                  | an approved or a stranger's document | refused, nothing touched              | unchanged                               |

**Not breaking; no status, shape or header changed.** What changed is a side effect the caller could
not observe on the response and could only discover from a bucket listing.

The file is an identity document — a passport scan, a birth certificate — and the person deleting it
has every reason to believe it is gone. It was not: `deleteAsset` is `prisma.asset.delete`, so the
row went and the object stayed, and nothing afterwards knew where it was, because the `storageKey`
lived on the row that had just been deleted.

It now goes through the same `deleteMedia` the media library uses, which is what buys the second row
of the table: the bucket is resolved from the **asset's** own storage target rather than from the
policy's, because a policy repointed after the upload would send the delete to a bucket that never
held the object — finding nothing, succeeding, and leaving the file behind for ever. And another
asset sharing the same checksum keeps its bytes.

A third state arrived with it and is worth the extra row: `deleteMedia` REFUSES with 409 when
another record still references the asset. That refusal is right for the media library and wrong
here — the document row is already deleted by that line, so passing it on would leave the document
gone, the bytes kept, and the customer told their own passport scan is "in use". It is caught, the
bytes are kept (which is correct — something needs them), and the audit entry carries
`assetRetained` so the retention is a fact somebody can find rather than one they discover.

**A client exists? No.** As of 2026-09-20 nothing consumes this API.

### The settings an organisation may answer, and the ones the instance keeps (wave 9, #812)

| Endpoint                      | State                                                  | Was                    | Now                                         |
| ----------------------------- | ------------------------------------------------------ | ---------------------- | ------------------------------------------- |
| `PATCH /admin/settings/{key}` | acting in an organisation, one of 14 sign-in-time keys | 200, the override kept | 403, the instance's                         |
| `PATCH /admin/settings/{key}` | acting in an organisation, one of 6 newly classified   | 403                    | 200, the override kept                      |
| `GET /admin/settings/`        | any row                                                | `overridable` per key  | unchanged shape, 20 keys answer differently |

**Not breaking; no status, shape or header changed on any operation's contract.** What changed is
which keys are in which set, and the set was previously not a decision at all.

The pinned overridable set was derived from ONE seed file out of thirty-four, so every key registered
anywhere else — the whole `security` group among them — was invisible to the classification guard. A
setting nobody classified is not "instance-only by default"; it is unreviewed. Walking the seed
directory raised the set from 36 to 42 and put 14 security keys in front of the classifier for the
first time, and those 14 are the ones consulted BEFORE an organisation is known: two-factor policy,
lockout, proof-of-work, CAPTCHA, the WebAuthn relying party. A per-tenant lockout threshold has no
request to apply to.

Denied per KEY rather than by group, because two existing pins said the group decision was wrong:
`security` is deliberately overridable with `security_data_export_ttl_hours` denied inside it, and
the export quota is per-organisation by D56.1/D56.2.

**A client exists? No.** As of 2026-09-20 nothing consumes this API.

### What a tokenless caller may read is a declared list (wave 9, #810)

| Endpoint                         | State                                            | Was                            | Now                                 |
| -------------------------------- | ------------------------------------------------ | ------------------------------ | ----------------------------------- |
| `GET /settings/`, `GET /config/` | a row with `isPublic: true` on the allowlist     | served                         | unchanged                           |
| the same                         | a row with `isPublic: true` NOT on the allowlist | **served**                     | absent                              |
| `PATCH /admin/settings/{key}`    | `{"isPublic": true}` on an allowlisted key       | 200                            | unchanged                           |
| the same                         | `{"isPublic": true}` on any other key            | 200, and the row went public   | 422 `VALIDATION_FAILED`, `isPublic` |
| `POST /admin/settings/`          | a new key with `isPublic: true`                  | 201, and it was public at once | 422 `VALIDATION_FAILED`, `isPublic` |

**Not breaking for any caller that was reading what it was meant to read.** The 34 keys the seed
publishes are served exactly as before; what stopped being served is a row somebody moved across the
boundary with a PATCH.

`isPublic` is an ordinary writable property of the admin body, so the line between the instance's
private configuration and the storefront's boot payload was a column any admin holding
`settings:manage` could move a row across. Measured end to end, one request put an auto-provisioned
instance secret's stored envelope into both anonymous responses. The column is a hint now and
`src/services/settings/public-settings.ts` is the authority; both must agree.

The cost is real and is the last row of the table: an operator can no longer invent a storefront
field from the panel alone. It buys a public payload somebody reviews, and costs nothing they could
use — a key the storefront has never heard of does nothing for it until the frontend changes.

**A client exists? No.** As of 2026-09-20 nothing consumes this API.

### A secret edited in the settings form stays a secret (wave 9, #811)

| Endpoint                      | State                              | Was                                       | Now                                  |
| ----------------------------- | ---------------------------------- | ----------------------------------------- | ------------------------------------ |
| `PATCH /admin/settings/{key}` | `content_preview_secret`, a value  | 200, the plaintext stored, the row wedged | 200, stored encrypted and usable     |
| the same                      | `security_captcha_secret`, a value | 200, the plaintext stored                 | unchanged — it is read back verbatim |
| the same                      | any other key                      | 200                                       | unchanged                            |

**Not breaking; no status, shape or header changed.** What changed is a side effect the caller could
not observe on the response: the value it stored was unreadable by the only code that reads it.

`ensureDbSecret` reads its column expecting a secret-box envelope and the endpoint stored exactly
what it was given, so an operator editing the preview secret in a list beside the site title wedged
it — with no path back, because the generate-if-absent branch is guarded on the value being EMPTY
and the value was not empty, it was wrong. An instance already in that state heals on the next read:
a stored value that is not an envelope is adopted and encrypted in place, keeping the operator's
value rather than rotating it. A well-formed envelope that will not open still throws, loudly, since
that means the key is wrong and healing quietly there would rotate every secret on the instance.

The second row is the narrow half: `security_captcha_secret` is a secret for the public boundary and
is deliberately NOT encrypted, because the CAPTCHA verifier hands it to the provider verbatim.

**A client exists? No.** As of 2026-09-20 nothing consumes this API.

### A file of personal data leaves a record behind (wave 9, #814)

| Endpoint                                   | State               | Was                 | Now                                                        |
| ------------------------------------------ | ------------------- | ------------------- | ---------------------------------------------------------- |
| `GET /admin/users/export`                  | any successful call | no audit row at all | one `bulk_export.taken` row, with the count and the filter |
| `GET /admin/newsletter/subscribers/export` | any successful call | no audit row at all | the same                                                   |
| `GET /admin/audit/`                        | any read            | unchanged shape     | a new `action` value can appear                            |

**Not breaking; no status, shape or header changed on the exports.** The audit list's contract is
unchanged — `action` is a string, not an enum, so a new value is not a response-enum widening.

Every write on the admin user controller recorded an audit row, and so did one READ — somebody's
live sessions, on the stated principle that knowing where a person is signed in should leave a
trace. Taking every account's name, email, role and join date as a file recorded nothing. The entry
carries the row count and the supplied filters and nothing out of the rows: "took 3 of the 3 accounts
in this instance" and "took the two matching a search" are different acts, and an audit log holding
a slice of the export would be a second copy of the thing it audits.

**A client exists? No.** As of 2026-09-20 nothing consumes this API.

### An instance-wide shipping method names instance-owned data (wave 9, #1093)

| Endpoint                               | State                                        | Was                            | Now                               |
| -------------------------------------- | -------------------------------------------- | ------------------------------ | --------------------------------- |
| `POST`/`PATCH /admin/shipping/methods` | `formId` or `mediaAssetId` the instance owns | 200/201                        | unchanged                         |
| the same                               | one belonging to a COMPANY                   | 200/201, and it resolved       | 422 `VALIDATION_FAILED`           |
| `GET /admin/shipping/methods/`         | a stored reference into a company            | `formResolved: true`           | `formResolved: false`             |
| `POST /checkout/`                      | a method whose form belongs to a company     | that company's questions asked | 400, the misconfiguration refused |

**Not breaking on a single-organisation instance, which is every instance today**: every row
defaults to `org_root`, so the narrowed read returns exactly what the unscoped one did.

`Form` and `Asset` carry `organizationId`; a shipping method does not, because shipping is
deliberately instance-wide. So the reference crossed the boundary by construction, and
`formResolved: true` said something that was not true of the checkout — a form the instance may not
read is not a form this method resolves. The rule that generalises: a reference may not point from a
wider scope into a narrower one.

**A client exists? No.** As of 2026-09-20 nothing consumes this API.

### The payment receipt has a door of its own (wave 9, #1091)

| Endpoint                                                  | State                              | Was                                 | Now                      |
| --------------------------------------------------------- | ---------------------------------- | ----------------------------------- | ------------------------ |
| `POST /checkout/{orderId}/offline-payment/receipt/upload` | any                                | **did not exist**                   | 201 `{ assetId }`        |
| `POST /checkout/{orderId}/offline-payment/receipt`        | `receiptAssetId` from that upload  | 200 — but no such id could be made  | 200, and the id is spent |
| the same                                                  | any other asset id in the instance | 200, the file attached to the order | 422 `VALIDATION_FAILED`  |

**The new path is additive.** The refusal is the deliberate change, and it takes away only values no
customer could legitimately have: there was no endpoint accepting receipt bytes at all, so the
field's only reachable values were ids they were never meant to have.

The submit checked that the id named a row and nothing else, so any asset in the instance — a case
document, another customer's receipt, a data export — could be attached to an order as its payment
proof, and the operator who opens the payment to confirm it is shown that file. All four refusal
reasons map to one message: telling them apart would be an oracle for which ids exist, on an endpoint
a guest can reach with nothing but an order's cart token.

Nothing is backfilled. A `receipt_asset_id` already stored keeps pointing where it points, because
unlinking somebody's genuine receipt would destroy evidence of a payment in order to repair a check.

**A client exists? No.** As of 2026-09-20 nothing consumes this API.

### Switching the coupons feature off stops the discounting (wave 9, #839)

| Endpoint                                                   | State                              | Was                        | Now                               |
| ---------------------------------------------------------- | ---------------------------------- | -------------------------- | --------------------------------- |
| `POST`/`DELETE /cart/coupon`, `DELETE /cart/coupon/{code}` | `coupons` enabled                  | 200                        | unchanged                         |
| the same                                                   | `coupons` disabled                 | **200, the code applied**  | 404                               |
| `GET /cart/`                                               | `coupons` disabled, codes attached | the discount still applied | the codes dropped, total restored |

**Not breaking; a feature switch is the operator's own decision and this makes it mean what it
says.** No contract changed — a disabled feature answers 404 on every gated surface already.

Turning "Coupons & discounts" off removed the admin screens and nothing else: the three cart routes
were gated on `cart`, and the discount engine never asked. Every code already in the database kept
discounting baskets and orders on an instance whose operator had switched discounts off and no longer
had a panel to find them in. The engine is where the money stops, because a cart that already carries
codes never comes back through those routes.

**A client exists? No.** As of 2026-09-20 nothing consumes this API.

### An organisation key, once used, belongs to that organisation for ever (wave 9, #971)

| Endpoint                          | State                                      | Was                                 | Now                     |
| --------------------------------- | ------------------------------------------ | ----------------------------------- | ----------------------- |
| `PATCH /admin/organizations/{id}` | a key no organisation has ever held        | 200                                 | unchanged               |
| the same                          | a key THIS organisation held before        | 200                                 | unchanged               |
| the same                          | a key ANOTHER organisation has released    | **200, and its clients redirected** | 409 `CONFLICT`          |
| `POST /admin/organizations/`      | a key a deleted organisation once held     | **201**                             | 409 `CONFLICT`          |
| `PATCH /admin/organizations/{id}` | a rename, from the renamed tenant's client | 403 afterwards                      | unchanged, deliberately |

**Not breaking; 409 is already the documented refusal on both operations** for a key that is taken.
What changed is how many keys count as taken.

`X-Organization` carries the KEY, and `acting-organization.ts` chose it over the id on the stated
ground that a key is stable. It was not. Two ordinary administrative acts — rename B's key away,
then give it to A — silently redirected every client of B into A: same cookie, same header, same
URL, 200 both times, and `GET /admin/me`, whose whole job is to report which organisation the caller
is acting in, reported the new one without a word about the change.

Of the three options, the second: a released key is retired rather than a re-key being refused
outright. A tenant has legitimate reasons to rename, and root's argument — the seed addresses it by
key — does not apply to them. The third, a grace period during which a retired key still resolves to
its previous owner, is the ambiguity that caused the bug with a timer on it, and buys nothing while
no client exists.

The last row is what that leaves: a tenant renaming itself still breaks its own clients, loudly,
with a refusal whose cause is known to the operator who performed the rename. That is an outage
somebody chose; the row above it was a redirection nobody did.

`organization_key_claims.key` is a PRIMARY KEY, so the guarantee is the database's and not a lookup
before a write — two concurrent re-keys cannot both read "free". The holder column is nullable with
`ON DELETE SET NULL`, which is the load-bearing half: deleting an organisation must not release its
keys back into the pool, or the same redirection returns by a different route.

**A client exists? No.** As of 2026-09-20 nothing consumes this API.

### Deleting a tenant is the second of two acts, and the audit log outlives it (wave 9, #970)

| Endpoint                           | State                    | Was                              | Now                                           |
| ---------------------------------- | ------------------------ | -------------------------------- | --------------------------------------------- |
| `DELETE /admin/organizations/{id}` | an ACTIVE organisation   | **200, 35 tables cascaded away** | 409 `CONFLICT`, naming members/orders/entries |
| the same                           | a SUSPENDED organisation | 200                              | unchanged                                     |
| the same                           | the root organisation    | 409                              | unchanged                                     |
| the same                           | any successful delete    | its audit log deleted with it    | its audit rows re-pointed at root             |

**Not breaking; 409 is already the documented refusal on this operation.** What changed is that a
second state now reaches it, and an operator who meant the deletion performs one extra act that was
already available to them.

The endpoint refused exactly one thing — root — and then cascaded. `Organization` declares 35
relations `onDelete: Cascade` and there is no `deletedAt`, so one request removed a tenant's entire
footprint irreversibly: memberships, orders, warranty registrations, carts, cases, entries,
invitations, setting overrides. The sibling resource already refuses this shape and says why —
deleting a ROLE somebody holds is a 409 naming the count, "because the alternative … silently
removes people's access". A membership IS access, and 34 other tables go with it.

The prior suspension is the second of the issue's three options, taken because the state already
exists and is already honoured: `pickActingOrganization` makes a membership in a SUSPENDED
organisation unreachable, so suspending is the reversible half of the same intent. A `confirm: true`
flag is a parameter a script sets once and then always sends; a suspension is a separate act, with
its own audit row, that somebody can see and undo.

The last row is the third option, taken as well. `audit_logs.organization_id` carries its own comment
saying the table belongs to the INSTANCE and is scoped for filtering only, and `legacy-aliases.ts`
singles it out as "the one record whose value is that nobody can edit it" — both were already the
argument against cascading it. `ON DELETE SET DEFAULT` re-points the rows at root, the organisation
that still exists and the one whose operator performed the deletion. Nothing else about a row
changes: the action, the actor, the target and the metadata are what an investigation reads. The
other 34 cascades are untouched, because erasing a tenant should erase its carts and its drafts.

**A client exists? No.** As of 2026-09-20 nothing consumes this API.

### Six routes gate on the permission they compute their reach from (wave 9, #1097)

| Endpoint                                                 | Was                     | Now                 |
| -------------------------------------------------------- | ----------------------- | ------------------- |
| `POST /admin/entries/{id}/blocks`                        | `content_types.create`  | `content.*.edit`    |
| `PATCH /admin/entries/{id}/blocks/reorder`               | `content_types.edit`    | `content.*.edit`    |
| `PATCH /admin/entries/{id}/blocks/{blockId}`             | `content_types.edit`    | `content.*.edit`    |
| `DELETE /admin/entries/{id}/blocks/{blockId}`            | `content_types.destroy` | `content.*.destroy` |
| `GET /admin/entries/{id}/references/incoming`            | `content_types.view`    | `content.*.view`    |
| `POST /admin/entries/{id}/versions/{versionId}/rollback` | `content.*.create`      | `content.*.edit`    |

**Not breaking, and this is the row that has to be argued rather than asserted.** `x-permission`
changed on six operations, which is a contract change. No actor can observe it: a role holds
CAPABILITIES, not raw permissions — `expandAlias` indexes a declared alias map, so `content_types.edit`
is not something a role can be granted on its own — and the one capability that reaches either family,
`content:manage`, expands to `content.*` AND `content_types`. Every possible role holds both families
or neither.

The routes gated on one permission and computed their organisation reach from another, and
`grantCovers("content_types.edit", "content.*.edit")` is false. `adminAccess(admin, permission)` takes
the route's OWN permission precisely because a read and a delete on one resource can have different
reach; four write routes were taking theirs from a permission nobody had gated on. Dormant while no
`:all_orgs` grant exists, and armed for the day one does.

The routes moved rather than the handlers, because a block is a section OF AN ENTRY: adding or
removing one changes what a page says, which is authoring. `content_types.*` is the right to decide
what a content type IS, and a person who may design types is not thereby a person who may rewrite
pages.

**A client exists? No.** As of 2026-09-20 nothing consumes this API.

### A phone number is requested, not written, and taken numbers stop being visible (wave 9, #1086)

| Endpoint                            | Was                                                             | Now                                                                         |
| ----------------------------------- | --------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `PATCH /me/profile` (`phone`)       | wrote `User.phone` immediately, unverified                      | opens a PENDING change; the column moves only on a confirmed code           |
| `PATCH /me/profile` (`phone: null`) | cleared the column                                              | unchanged — clears it, and drops any pending change with it                 |
| `PATCH /me/profile`                 | 400 `account.phone_in_use` when another account held the number | 200, byte-identical to a free number                                        |
| `PATCH /me/profile`                 | —                                                               | 422 `account.phone_verification_unavailable` when no SMS gateway reaches it |
| `GET` / `PATCH /me/profile`         | —                                                               | `profile.pendingPhone`, `profile.pendingPhoneExpiresAt`                     |
| `POST /me/profile/phone/confirm`    | —                                                               | new: 200 with `outcome` of `changed` \| `expired` \| `unavailable`, or 422  |
| `DELETE /me/profile/phone`          | —                                                               | new: cancels a pending change; 200 even when nothing is pending             |

**`spec:diff` says additive, and `spec:diff` is right about the document and wrong about the
change.** Every row above is a new path, a new response property, or a REMOVED error response —
nothing a comparator reads as breaking. The property `phone` is still in the request body with the
same type and the same pattern, and a client that sends one still gets 200. What changed is what
the 200 MEANS, and no schema states that. Recorded here at full length because this is exactly the
shape the ledger exists for: a green comparator is not a green answer.

**So: behaviourally breaking for one reader — a client that writes a phone and expects to read it
back.** It will now read `null` in `phone` and its number in `pendingPhone` until a code is
confirmed. Deliberately not disguised: returning the pending number in the `phone` slot would make
the response a lie and would put an unproved number in the field a UI offers as "the number you
sign in with".

**Why the property stayed rather than moving to an endpoint of its own.** Removing `phone` from the
request body would have been breaking outright, and breaking in the worst available way: an existing
client would have gone on sending it, `additionalProperties: false` would have started rejecting the
whole PATCH, and an edit to somebody's name would fail because of a field they did not change.
Keeping the property and changing its meaning is the additive half of a change that has no
fully-additive form.

**The defect.** `User.phone` is a sign-in identifier — `identifiers.ts` resolves a typed number to an
account through it and `password-login.ts` signs that account in — and the note on `UserPhone` states
the rule in as many words: _"an identifier must be unique and verified"_. The uniqueness was the
column's. The verification was nobody's: `phoneVerifiedAt` was read by the privacy export and the
admin mapper and was set by no flow in the tree. Two costs, the second of which grows — a squatter
takes a number before its owner registers, and the owner is then told `account.phone_in_use` for
their own number; and an instance that switches on an SMS second factor inherits a population of
unproved numbers, a second factor weaker than the password it protects that looks stronger.

**Removing the 400 is what #870 asked for.** That issue could only meter the enumeration oracle and
said so: _"What closes it is the email flow's shape — accept the write, hold the number as pending,
and only commit it when a code sent TO that number comes back — and that flow does not exist."_ The
write no longer carries the phone, so there is no unique violation to surface and no status to read.
The six-changes-an-hour ceiling stays, bounding SMS spend rather than probes.

**The new 422 is a refusal where there used to be a silent success, and it is the one row here that
takes something away.** An instance with no SMS gateway — or none declaring this dialing code —
cannot prove a number, so it cannot accept one. It costs no contact data: `User.phone` is not the
contact number, `UserPhone` (`/me/phones`) and `Address.phone` are, and `user-phone.service.ts` says
so. What such an instance loses is the ability to have phone SIGN-IN identifiers at all, which it
could never have had honestly.

**A client exists? No.** As of 2026-09-20 nothing consumes this API.

### A role can grant a SCOPE, and ten routes stop asking the question in the wrong language (wave 9, #989)

| Endpoint                                                | Was                     | Now                                                                    |
| ------------------------------------------------------- | ----------------------- | ---------------------------------------------------------------------- |
| `POST /admin/roles` (`capabilities[]`)                  | the 58 capability names | those, plus `<capability>@own` and `<capability>@all_orgs`             |
| `PUT /admin/roles/{id}/capabilities` (`capabilities[]`) | the 58 capability names | the same widening                                                      |
| `GET`/`POST`/`PUT` role responses (`capabilities[]`)    | bare names              | the scoped form is read back as written — `users:manage@own`           |
| all three                                               | —                       | 422 `role.capability_granted_twice` when one capability is named twice |

**Additive on the wire, and the ledger row is for what it means rather than for
what it changes.** A request enum gained values, so a client sending only the
old ones is unaffected, and `spec:diff` classifies every line as additive.

**The defect.** Every scope suffix in the authorisation model — `:own`,
`:all_orgs` — was resolved by the read paths and could be held by nobody.
`expandAlias` emits bare `resource.action`, `role_capabilities` stored a
CAPABILITY rather than a permission, and there was no other writer. `scopeFor`
returned `all` and `orgScopeFor` returned `own_org` for every caller who arrived
over HTTP, for every permission, always — while `export/gate.ts`, twenty-odd
`orgScopeFor` call sites and `auditCrossOrganizationRead` all read as live. Two
test comments recorded it as holding "until T33.2c", and T33.2c is #136 and was
already closed, so a reader checking them concluded the limitation had been
lifted.

**🔴 And half the call sites asked in the wrong vocabulary, which no grant layer
would have fixed.** `adminAccess` was `orgScopeFor(admin.capabilities, permission)`:
capability strings where the function expects permission grants.
`parseGrant("users:manage")` reads `manage` as a suffix and discards it, and
`grantCovers("users:manage", "users.view")` is false in any case. A third group
recomputed `permissionsForCapabilities(admin.capabilities)` locally — the right
vocabulary derived the wrong way, which drops the scope the plugin resolved.
None of the three produced a leak; all three produced the NARROW answer, which
is exactly why nothing caught them. `AdminIdentity.grants` now carries the
scoped expansion and the thirty sites read it.

**Why a column on `RoleCapability` and not a `role_permissions` table.** The
vocabulary a role grants stays the capabilities, so seeds, the admin surface and
every test fixture are untouched, and there is no second answer to "what does
this role grant". The suffix is a property OF a grant, not a different kind of
grant. Two values only — `own` narrows the record axis, `all_orgs` widens the
organisation axis, null is the middle — because `parseGrant` resolves `:all` to
the same pair as no suffix at all, and storing it would be two representations
of one state. A CHECK constraint refuses anything else.

**No seeded role was widened.** The issue's own risk is that making suffixes
grantable "turns on twenty-odd untested widenings at once, and the test suite
that greens it has never exercised any of them". So the mechanism ships
selectable and nothing is selected: `SystemRoleSpec.capabilities` is
`readonly Capability[]`, so a scoped grant in a seed does not compile, and
`scoped-grants.test.ts` S5 asserts the same at runtime. An operator opts a role
in deliberately.

**What did NOT become grantable, because it now looks as though it should
have:** the permission STRING. A role still grants capabilities and
`expandAlias` still decides which permissions each covers, so no capability
expands to a wildcard over an install-tier resource and
`developer_tier_not_reachable_by_wildcard` is still unreachable from the
database. That note is now written where the branch is.

**A client exists? No.** As of 2026-09-20 nothing consumes this API.

### The assist discard is gated by the action that produced the answer (wave 9, #1105)

| Endpoint                                 | State                                                                     | Was                                 | Now                                           |
| ---------------------------------------- | ------------------------------------------------------------------------- | ----------------------------------- | --------------------------------------------- |
| `POST /admin/assist/suggestions/discard` | a media operator's own `describe_image` / `propose_alt_text` row          | **403** from the blanket hook       | **200**                                       |
| the same                                 | the caller's own row, for an action whose capability they do not hold     | 200 when they held `content.*.edit` | **403**, the run door's refusal word for word |
| the same                                 | an admin holding no assist right, with no body                            | 403, before validation              | **400**, the body is read first               |
| the same                                 | the caller's own translation row, or one for an action no longer declared | 200 with `content.*.edit`           | **404**, as a made-up id                      |
| the same                                 | another operator's row, a made-up id                                      | 404                                 | unchanged                                     |
| OpenAPI                                  | `x-permission`                                                            | `content.*.edit`                    | absent, as on run and accept since #1001      |

**Not breaking.** No schema, field or status shape moved. The first row turns a refusal into the
acceptance #1001 already gave run and accept. The second can only reach an operator who ran an
action and has since lost its right, which is the refusal run would give them for the same action.
The third is an ordering change on a request that was already refused: the gate needs the row the
body names, so it cannot run first, and the schema it validates against is public. The fourth closes
a door that was never meant to be one — the route records a verdict on an ASSIST answer, and a row
with no action has no capability to ask, so it fails closed as not found rather than open as
ungated.

`spec:diff` reports the `x-permission` change as **unclassified**; this row is the by-hand review.

**A client exists? No.** As of 2026-09-21 nothing consumes this API.

### A caught post reads as a clean one on an auto-moderated surface too (wave 9, #1104)

| Endpoint                                                | State                                                    | Was                 | Now                                   |
| ------------------------------------------------------- | -------------------------------------------------------- | ------------------- | ------------------------------------- |
| `GET /me/ugc/`                                          | a post stored `SPAM` on a type with `moderation: "auto"` | `status: "PENDING"` | `status: "APPROVED"`, as a clean post |
| `POST /content/{typeKey}/{slug}/comments` · `…/reviews` | the same, in the create response                         | `status: "PENDING"` | `status: "APPROVED"`, as a clean post |
| either                                                  | `moderation: "manual"`                                   | `PENDING`           | unchanged                             |
| `GET /admin/ugc`                                        | any                                                      | `SPAM`              | unchanged — the moderator is told     |

**Not breaking.** The field and its enum are unchanged; one value is now reported where another was.
The value that moved was the defect: under `auto` a clean post is `APPROVED` on submit and `PENDING`
never happens legitimately, so the masked status announced the very thing the mask exists to hide.
Each post is masked by the moderation of its own type — the author's list spans many — and a type
that has since stopped accepting posts is still read for the moderation it had.

**A client exists? No.** As of 2026-09-21 nothing consumes this API.

### Nine more doors resolve their record in the acting organisation (wave 9, #1110 · #1111 · #1113 · #1114 · #1115 · #1116 · #1117)

| Endpoint                                                                              | State                                           | Was                                       | Now                                                                     |
| ------------------------------------------------------------------------------------- | ----------------------------------------------- | ----------------------------------------- | ----------------------------------------------------------------------- |
| `POST`/`GET /admin/orders/{id}/payment-links`, `DELETE …/payment-links/{linkId}`      | another organisation's order                    | minted, listed, revoked                   | **404**, as an unknown id                                               |
| `GET /admin/orders/{id}/payment-links`                                                | an unknown order id                             | 200 `[]`                                  | **404** — the route declares it                                         |
| `POST /admin/orders/{id}/payments`, `POST /admin/orders/{id}/coupons/{code}/release`  | another organisation's order                    | recorded, released                        | **404**                                                                 |
| `POST /admin/payments/transactions/{id}/confirm` · `…/reject`                         | a receipt settling another organisation's order | confirmed, rejected                       | **404**; a receipt naming no order also 404 (fails closed)              |
| `GET`/`DELETE /admin/media/{id}`, `GET …/{id}/usages`, `PATCH …/{id}/focal-point`     | another organisation's asset                    | read, deleted, moved                      | **404**                                                                 |
| `GET /admin/audit-logs/`                                                              | an operator acting outside the root             | every organisation's rows                 | the acting organisation's rows (the root still reads every row)         |
| `POST /admin/cases/{id}/documents/{docId}/review` · `…/download-token` · `…/download` | a document of another organisation's case       | reviewed, minted, served                  | **404**; the bulk approve/reject fails that record and reviews the rest |
| `POST /admin/orders/drafts` · `…/drafts/{id}/lines` · `POST /admin/orders/{id}/lines` | a product id from another organisation          | resolved, reserved, sold                  | **422** `order_desk.piece_not_sellable`, as an unknown id               |
| `GET /admin/permissions/explain`                                                      | another organisation's key, not at the root     | that organisation's roles and member name | the `not_a_member` answer an unknown key gets                           |
| the same                                                                              | no key, not at the root                         | the instance                              | the organisation the caller acts in                                     |
| `GET /admin/field-metadata/form/{key}`                                                | another organisation's form slug                | its fields and labels, drafts included    | **404**, as an unknown slug                                             |

**Not breaking on a single-organisation instance, which is every instance today**: every row
defaults to `org_root`, the root operator reaches every row, and each narrowed read returns exactly
what the unscoped one did. Where two organisations exist, every change is the refusal an unknown id
already received, so a client written against the documented responses meets nothing new — except
the payment-links list, whose `[]` for an unknown order becomes the 404 its siblings return; the
route now declares it.

Audit rows are now filed under the organisation the request acted in (`createAuditLog` defaults to
the request context). Rows written before this carry the root and stay in the instance's view only.

**A client exists? No.** As of 2026-09-21 nothing consumes this API.

### Every instance-wide record names the instance's files and forms (wave 9, #1112)

| Endpoint                                                        | State                                      | Was     | Now                              |
| --------------------------------------------------------------- | ------------------------------------------ | ------- | -------------------------------- |
| menu item icon, taxonomy term image                             | an asset belonging to a company            | 200/201 | the refusal a missing asset gets |
| `POST`/`PATCH /admin/settings/…` on an IMAGE setting            | an asset belonging to a company            | 200/201 | **422**, `details.fields.value`  |
| `PATCH /admin/settings/{key}` acting in a company (an override) | the company's own asset, or the instance's | 200     | unchanged                        |
| the same                                                        | ANOTHER company's asset                    | 200     | **422**, `details.fields.value`  |
| a content field's and a content type's form by slug             | a form belonging to a company              | 200/201 | the refusal a missing form gets  |

**Not breaking on a single-organisation instance**, for the reason #1093's row gives: every row is
`org_root`. It is that rule extended to the five sites #1093 did not reach — a reference may not point
from a wider scope into a narrower one — and an override, which belongs to one organisation, may
point to itself or wider, never sideways.

**A client exists? No.** As of 2026-09-21 nothing consumes this API.

### The CAPTCHA secret is encrypted at rest (wave 9, #1108)

| Endpoint                                        | State                                         | Was                     | Now                           |
| ----------------------------------------------- | --------------------------------------------- | ----------------------- | ----------------------------- |
| `PATCH /admin/settings/security_captcha_secret` | a value                                       | stored in the clear     | stored as a `v1:` envelope    |
| the same                                        | `null` or `""`                                | 200, CAPTCHA off        | unchanged — kept deliberately |
| `PATCH` of any secret setting                   | the envelope the row already holds, sent back | encrypted a second time | kept as it is                 |
| a provisioned secret (`content_preview_secret`) | `null` or `""`                                | 422                     | unchanged                     |

**Not breaking.** The response never carried the value and still does not. Encryption would have
made the empty value a 422, as it is for a provisioned secret, so clearing is kept by name: it is
how an operator turns CAPTCHA off. A row written before this stays readable as plaintext until the
next write encrypts it.

**A client exists? No.** As of 2026-09-21 nothing consumes this API.

### Six unread translatable types leave the registry, and an order state is named in the order's language (wave 9, #1101)

| Endpoint                                               | State                                                                           | Was                             | Now                                                  |
| ------------------------------------------------------ | ------------------------------------------------------------------------------- | ------------------------------- | ---------------------------------------------------- |
| `GET`/`PUT /admin/i18n/translatable/{entityType}/{id}` | `shippingZone`, `taxClass`, `taxZone`, `customerGroup`, `priceList`, `campaign` | 200, stored, read by nothing    | **404** `translation.entity_type_not_translatable`   |
| `GET /admin/i18n/coverage`                             | the same six                                                                    | listed                          | absent                                               |
| the `order.state_changed` email                        | `{{stateName}}`                                                                 | the state's base column, always | the state's name in the order's language (see below) |

**BREAKING for a panel that offers those six to translate**, and that is the fix: every one of those
writes answered 200 and changed nothing any reader in any locale could see — the checkout carries a
shipping zone's key, an invoice labels tax from the rate's own component labels, a price carries its
list's id, and the storefront shows a campaign's `badgeLabel` rather than its name. The stored rows
are deleted by migration `20260921120000_drop_unread_translations`, so registering a type again
starts from nothing rather than from translations nobody reviewed. A campaign's `badgeLabel` — the
copy a customer DOES read — becoming translatable is #1118.

`orderState` stays, and gains the reader it lacked: the customer's state-changed email names the
state in the order's language — an operator's translation for that exact locale, else the message
catalogue for a built-in state (what the order tracker already shows), else the default locale's
translation, else the base column. An order that recorded no language is named in the default one.

**A client exists? No.** As of 2026-09-21 nothing consumes this API.

### A fault in the instance's own configuration stops answering as the caller's (wave 9, #1098)

| Endpoint                                                   | State                                                            | Was                   | Now                                     |
| ---------------------------------------------------------- | ---------------------------------------------------------------- | --------------------- | --------------------------------------- |
| `POST /checkout/{orderId}/pay` · `POST /checkout/pay-link` | resuming an attempt begun by a provider this build does not have | **400** `BAD_REQUEST` | **503** `SERVICE_UNAVAILABLE`           |
| `POST /me/wallets/{id}/deposits`                           | the default provider is not in this build                        | **400**               | **503** `SERVICE_UNAVAILABLE`           |
| a stored card charged at renewal                           | its gateway is not registered                                    | **404** `NOT_FOUND`   | **503** `SERVICE_UNAVAILABLE`           |
| any order or claim transition                              | an effect key STORED on the transition that no module registers  | **404** `NOT_FOUND`   | **500** `INTERNAL_SERVER_ERROR`, logged |
| `PUT /admin/order-workflow/transitions`                    | an effect key the operator TYPED                                 | 422, naming the field | unchanged — that is the named side      |

**BREAKING for a client that switches on the status.** Every row was already a refusal and still is;
what moved is whose fault it says. In each, the caller named nothing — the provider is the order's
stored column, the card's, or the configured default, and the effect is written on a transition
row — so a 4xx told a customer they had made a mistake they had not made, and told an operator's
dashboard it was nothing to page about. 503 is the one answer a customer at a payment step can act
on (choose another method); a missing workflow effect is a deploy fault nobody at the request can
fix, so it is a 500 and the error handler now logs a deliberate 5xx like any other. The three
payment routes declare 503. `docs/api-contract-standards.md` §1 records the stored side.

**A client exists? No.** As of 2026-09-21 nothing consumes this API.

### A lead's status audit records where it came from (wave 9, #907)

| Endpoint                               | State                                         | Was            | Now            |
| -------------------------------------- | --------------------------------------------- | -------------- | -------------- |
| `GET /admin/audit-logs/`               | a `submission.status_change` row's `metadata` | `{ status }`   | `{ from, to }` |
| `PATCH /admin/submissions/{id}/status` | the response                                  | the submission | unchanged      |

**BREAKING for a reader of the audit log that picks `metadata.status` out of this action.** The key
is renamed to `to` and joined by `from`, the shape `case.status_changed` and the UGC moderation audit
already use. With `{ status }` alone a re-open and a close were rows that differed only in their
destination, on a pipeline where every status may reach every other — so the direction of travel,
the only thing this row can tell an investigator, was unrecoverable. `from` is the status the write
replaced, read under the row's lock. Rows written before this keep `{ status }`; nothing can
reconstruct their origin.

**A client exists? No.** As of 2026-09-21 nothing consumes this API.

### A dismissal made by redirecting a 404 is filed under the path it removed (wave 9, #1023)

| Endpoint                                           | State                                                           | Was                              | Now                                      |
| -------------------------------------------------- | --------------------------------------------------------------- | -------------------------------- | ---------------------------------------- |
| `GET /admin/audit-logs/?targetType=not_found_path` | a path dismissed by `POST /admin/links/not-found/{id}/redirect` | absent                           | listed, beside every other dismissal     |
| `GET /admin/audit-logs/?targetType=redirect`       | the same `not_found.dismiss` row                                | listed, over a not-found-path id | absent — the `redirect.create` row stays |

**Not breaking for a correct reader; it corrects what a filter returns.** The row's `targetId` was
always a not-found-path id, so a client following it as a redirect was already following nothing.
Rows written before the fix are refiled by migration `20260921130000_refile_redirect_dismissals`,
which changes their `target_type` and nothing else, selected by the exact shape only this code path
wrote (`not_found.dismiss` under `redirect`, carrying `resolvedByRedirect`).

**A client exists? No.** As of 2026-09-21 nothing consumes this API.

### BREAKING: a shipping fee says when its rate was observed, and one that cannot be converted is not offered (wave 9, #1087) 💰

| Endpoint                                          | State                                                  | Was                                                                | Now                                                                             |
| ------------------------------------------------- | ------------------------------------------------------ | ------------------------------------------------------------------ | ------------------------------------------------------------------------------- |
| `GET /shipping/offers` (and every checkout quote) | a fee converted from another currency at a stored rate | `approximate: true`                                                | plus **`rateUsedAt`** — the oldest observation among the fee's converted inputs |
| same                                              | a fee in a currency with **no rate** to the order's    | offered, the raw figure as the order currency, `approximate: true` | **not offered**; the quote's reason is `shipping.rate_not_convertible`          |
| same                                              | a fee in the order's own currency                      | `approximate: false`                                               | unchanged, and no `rateUsedAt`                                                  |

**Additive for the date.** `rateUsedAt` is the field a converted price already carries (#980), and it is
present exactly when `approximate` is. Nothing refuses to quote at an old rate — the staleness sweep
alerts, it does not gate — so the observation's age is the one thing a reader has to judge the figure
by. A fee built from several converted parts (a base rate and a surcharge in two currencies) is as
current as its stalest part, so the OLDEST observation is the one reported.

**💰 BREAKING for the unconvertible fee, and this reverses a decision #851 recorded.** #851 kept the
quote-time fallback on the grounds that "failing the quote would lose the sale". Measured, the fallback
put `5000000` on the wire as `currencyCode: "EUR"` — €50 000 of shipping, in a currency the number was
never denominated in — with the same `approximate: true` the honest conversion carries, so no reader
could tell the two apart. The quote does not fail now either: the one method whose fee cannot be
priced leaves the list, the way a method with no rate for the destination already did, and every other
method is quoted as before. A sale at a figure in the wrong currency is either lost anyway or mispriced
by whatever the two currencies' ratio happens to be; neither is the sale #851 meant to protect.

**Where it is reached.** The write path refuses a rate the shop cannot convert to its DEFAULT currency
(#851), so this is a rate that became unconvertible after it was authored — a currency deactivated, its
rate history removed — or a customer shopping in a third currency with no rate from the fee's. The
operator's signal is `currencyQuotable: false` on the rate list, and since **#1120** also an ops alert:
the commerce sweep raises `commerce.shipping_rate.unquotable` for each rate of an enabled method that
cannot be converted to the default currency, once per rate per day, when
`commerce_shipping_rate_unquotable_alert` is on. The third-currency case has only the flag, because the
alert has no order currency to test against.

**An instance with no currency at all is not a shop with a missing rate.** A CMS-only install has no
currencies, and checkout prices its order in ISO's "no currency" `XXX`, taking prices as entered. There
every fee is taken as entered too (`approximate: false`, no `rateUsedAt`) — otherwise every rate would
read as foreign and unconvertible and no method would be offered, which is the outage #851 decided an
unfinished setup must not suffer.

**A client exists? No.** As of 2026-09-21 nothing consumes this API.

### A retention dry-run row says what an earlier purge's cascade takes (wave 9, #1044)

| Endpoint                       | Field                                  | Was                                                    | Now                                                               |
| ------------------------------ | -------------------------------------- | ------------------------------------------------------ | ----------------------------------------------------------------- |
| `GET /admin/retention/dry-run` | `rows[].count` on a cascading child    | its own predicate, including rows a parent takes first | what its own job will find when the sweep reaches it              |
| same                           | `rows[].cascaded`, `rows[].cascadedBy` | absent                                                 | rows an earlier job's delete takes by foreign key, and which jobs |
| same                           | `totalRows`                            | the sum of `count`                                     | the sum of `count` and `cascaded` — every row that leaves, once   |
| same                           | the `retention.gap.cascades` note      | "rows deleted by cascade are not counted"              | narrowed to a cascade into a table with no purge of its own       |

**Additive in shape; a correction in one number.** For `notification_attempts`,
`notification_tracking_events` and `notification_digest_items` the per-job `count` used to predict rows
their parent's cascade takes first, so the audit trail recorded a different number against the same job
— one overdue delivery with three attempts read "3" in the report and "0" in the trail. The count is now
the one the trail records, and the difference is `cascaded`. `totalRows` also gains the rows a cascade
takes from a child whose own window has not passed, which it never counted.

**A client exists? No.** As of 2026-09-21 nothing consumes this API.

### The retention report says what it cannot see (wave 9, #1045)

| Endpoint                | Field        | Was    | Now                                                                                |
| ----------------------- | ------------ | ------ | ---------------------------------------------------------------------------------- |
| `GET /admin/retention/` | `notCovered` | absent | the deletion paths the report cannot count, each `{ key, title, detail }`          |
| same                    | the language | —      | `title` and `detail` resolved in the negotiated locale, and `content-language` set |

**Additive.** The shape is the dry-run's own `notCovered`. Two of its three entries are the dry-run's
word for word; the third is `retention.gap.cascaded_rows`, because a run's `deleted` leaves out every row
its delete took by cascade — a different blind spot from the dry-run's, which reports the cascade into a
purged table as `cascaded`.

**A client exists? No.** As of 2026-09-21 nothing consumes this API.

### BREAKING: a retention run whose count is not on record reads as unknown, not as zero (wave 9, #1046)

| Endpoint                | Field             | Was                                          | Now                                                                   |
| ----------------------- | ----------------- | -------------------------------------------- | --------------------------------------------------------------------- |
| `GET /admin/retention/` | `lastRun.deleted` | `integer`; **0** when the audit row had none | `integer \| null`; **null** unless it recorded a non-negative integer |
| same                    | `lastRun`         | `at` and `deleted` optional in the schema    | both required when `lastRun` is present                               |

**BREAKING in type for a client that reads `deleted` as a number.** It was always an integer; it may now
be null. That is the point of the change: "the sweep ran and took nothing" and "the sweep ran and we
cannot say what it took" are different answers, and only the first means the sweep is healthy. Every
run written by `runPurgeJob` records an integer, so no row written by this API reads as null today;
the null is for an audit row written any other way.

**A client exists? No.** As of 2026-09-21 nothing consumes this API.

### A remark thread asked with a reply's id answers the whole thread (wave 9, #1056)

| Endpoint                          | Asked with               | Was                  | Now                                 |
| --------------------------------- | ------------------------ | -------------------- | ----------------------------------- |
| `GET /admin/remarks/threads/{id}` | a reply's (or nested) id | 200, that one remark | 200, the whole thread, oldest first |
| same                              | the root's id            | the whole thread     | unchanged                           |

**Not breaking in shape; a correction in content.** The one-remark answer was indistinguishable from a
real thread of one, and a mention notification's `remarkId` is usually a reply's. The target check still
runs on the remark asked for.

**A client exists? No.** As of 2026-09-21 nothing consumes this API.

### BREAKING: a PATCH that names no field is refused (wave 9, #1058)

| Endpoint                         | Request | Was                                               | Now                                           |
| -------------------------------- | ------- | ------------------------------------------------- | --------------------------------------------- |
| 42 `PATCH` routes (listed below) | `{}`    | **200**, and a write that moved `updatedAt`       | **400 `REQUEST_VALIDATION`**, nothing written |
| every other `PATCH` route        | `{}`    | already 400 (`minProperties` or a required field) | unchanged                                     |

**BREAKING for a client that sends an empty patch** — a retry loop, a form submitting an unchanged
edit, a bulk tool patching a selection. Each of those was answered as though something happened: the
handler ran a write with no column in it and Prisma still moved `updatedAt`, which is the timestamp an
operator reads to know whether a record was revised since they last looked.

**It supersedes #985 AC5**, which kept `{}` as a 200 no-op on the glossary; the revision that decision
protected is still asserted unmoved.

**The issue's premise was the other way round.** #1058 reported the remark route as one exception
against twelve siblings that declare `minProperties: 1`. Measured on the published contract, twelve
refused `{}` and forty-three accepted it (one of those, `PATCH /me/notification-preferences`, already
refuses it through an `anyOf` of required fields). So the convention is now enforced rather than
remembered: `spec-empty-patch` in `_conformance` fails on any PATCH body that accepts `{}`, with a floor
on the population and no allowlist. RFC 7396 would treat `{}` as a no-op merge patch; this API's PATCH
bodies are not merge-patch documents (they are validated field lists), and a no-op that writes is the
defect either way.

The 42: `/admin/auth/me`, `/admin/campaigns/{id}`, `/admin/collections/{id}`,
`/admin/commerce/groups/{id}`, `/admin/commerce/price-lists/{id}`, `/admin/content-fields/{id}`,
`/admin/content-types/{id}`, `/admin/coupon-rulebooks/{id}`, `/admin/coupons/{id}`,
`/admin/currencies/{code}`, `/admin/divisions/{id}`, `/admin/entries/{id}`, `/admin/entries/{id}/schedule`,
`/admin/field-sets/{id}`, `/admin/form-fields/{id}`, `/admin/forms/{id}`, `/admin/i18n/glossary/{id}`,
`/admin/layout-templates/{id}`, `/admin/menus/{id}`, `/admin/menus/{id}/items/{itemId}`,
`/admin/payments/methods/{id}`, `/admin/profile-fields/{id}`, `/admin/remarks/{id}`, `/admin/roles/{id}`,
`/admin/saved-views/{id}`, `/admin/settings/{key}`, `/admin/shipping/carriers/{id}`,
`/admin/shipping/methods/{id}`, `/admin/shipping/slots/{slotId}`, `/admin/shipping/zones/{id}`,
`/admin/spec-forms/{id}`, `/admin/spec-forms/{id}/groups/{groupId}`,
`/admin/spec-forms/{id}/groups/{groupId}/keys/{keyId}`, `/admin/tax/classes/{id}`, `/admin/tax/rates/{id}`,
`/admin/tax/zones/{id}`, `/admin/taxonomies/{id}`, `/admin/taxonomies/{id}/terms/{termId}`,
`/admin/upload-policies/{id}`, `/admin/users/{id}`, `/me/preferences`, `/me/profile`.

**A client exists? No.** As of 2026-09-21 nothing consumes this API.

### Another organisation's coupon code is an unknown code (wave 9, #1076)

| Endpoint                                  | Request                            | Was                                                 | Now                                                         |
| ----------------------------------------- | ---------------------------------- | --------------------------------------------------- | ----------------------------------------------------------- |
| `POST /cart/coupon`                       | a code another organisation minted | **200**, the code attached and then dropped on read | **422 `coupon.code_invalid`**, identical to an unknown code |
| `DELETE /cart/coupon/{code}`              | the same code                      | 404 unless attached                                 | 404                                                         |
| the desk's apply/remove, checkout's claim | the same                           | refused by comparison / resolved instance-wide      | resolved in the order's organisation — not found            |

**Not breaking for a correct client; it closes an oracle.** No discount was ever granted — the basket's
discounts were already resolved in its own organisation — but the 200 said the code existed. Every
storefront basket is root's until a public request can name its organisation (#1123), so only root's
codes redeem on the storefront; another organisation's codes redeem on the order desk against its own
orders, as before.

**A client exists? No.** As of 2026-09-21 nothing consumes this API.

### BREAKING: a public profile is moderated by the instance, not by a tenant (wave 9, #957)

| Endpoint                                      | Caller                                              | Was                             | Now                                                  |
| --------------------------------------------- | --------------------------------------------------- | ------------------------------- | ---------------------------------------------------- |
| `GET /admin/ugc/profiles`                     | a moderator acting in a non-root organisation       | **200**, every member's profile | **403** `ugc.profiles_are_moderated_by_the_instance` |
| `PATCH /admin/ugc/profiles/{userId}/moderate` | the same                                            | **200**, the decision applied   | **403**, nothing written                             |
| both                                          | acting in root, or holding `ugc.*` with `:all_orgs` | 200                             | unchanged                                            |

**BREAKING for a tenant moderator's panel.** A `PublicProfile` is one identity per person across every
organisation's storefront, so a tenant rejecting one took that person's handle, bio and avatar off every
other tenant's pages — and any tenant could. The decision (#957): the platform moderates who a person
is, a community moderates what is said in it. A tenant moderator keeps the posts on their organisation's
content, which were narrowed by #957's first half. On a single-organisation instance every operator acts
in root, so nothing changes there.

**A client exists? No.** As of 2026-09-21 nothing consumes this API.

### BREAKING: a short link belongs to an organisation; its key to the instance (wave 9, #1006)

| Endpoint                                              | Caller                                                 | Was                                         | Now                                                                                   |
| ----------------------------------------------------- | ------------------------------------------------------ | ------------------------------------------- | ------------------------------------------------------------------------------------- |
| `GET /admin/links/short-links`                        | an operator acting in B                                | 200 with A's URL-target links               | 200 without them                                                                      |
| `GET /admin/links/short-links/{id}`, `/clicks`, `/qr` | the same, for A's URL-target link                      | **200**                                     | **404** `NOT_FOUND`, as an invented id                                                |
| `PATCH /admin/links/short-links/{id}`                 | the same                                               | **200**, the edit applied                   | **404**, nothing written                                                              |
| `DELETE /admin/links/short-links/{id}`                | the same                                               | **204**, another tenant's printed code gone | **404**, the link kept and no delete audited                                          |
| `POST` / `PATCH` with `targetEntryId`                 | a caller whose `content.view` grant reaches `all_orgs` | 201/200 for any tenant's entry              | **422** `targetEntryId` unless the entry is the link's organisation's                 |
| every by-id verb                                      | a caller whose `links.<verb>` grant reaches `all_orgs` | reach came from `content.view`              | reach comes from the verb's own `links.*` grant                                       |
| report `links.short_link_campaigns`                   | any caller                                             | every organisation's keys and campaigns     | the caller's organisation's; `links.report:all_orgs` for all; an `:own` grant refused |

**BREAKING for a tenant operator's panel.** `ShortLink` gains `organizationId` (migration
`20260921140000_short_link_organization`): an entry-target link takes its entry's organisation, any
other link the organisation its create was audited in (#1113), and the rest the root. Every admin read
and write narrows by it. The first half of #1006 had narrowed ENTRY-target links through their entry; a
URL-target link had no organisation anywhere on it, so an operator in one tenant could still edit — and
delete — the code another tenant printed on a box.

What does **not** change: `key` stays unique across the instance, so `POST` answers 409 for a key another
organisation holds, and `GET /s/{key}` resolves every organisation's links. That is the half of the old
`global_()` reason that was right — one path goes to one place — and it is the split link platforms
make: Bitly keeps a custom back-half unique per domain across every group on it, while each group owns
its own links. The response shape is unchanged; `organizationId` is not in `shortLinkResponseSchema`.
On a single-organisation instance every operator acts in root and every link is root's, so nothing
changes there.

**A client exists? No.** As of 2026-09-21 nothing consumes this API.

### Every unfiltered response node says why, and the fixed ones are declared (wave 9, #1096)

| Where                                                                                                    | Was                                                              | Now                                                                                                     |
| -------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `order.shipTo`, `orders[].shipTo`, `invoice.shipTo` (36 operations)                                      | an open object                                                   | the eleven `AddressSnapshot` members, every one nullable-or-string, none required                       |
| admin `entry.seo`, `version.seo`                                                                         | an open object                                                   | the eight `SeoInput` keys, plus the legacy `title`/`description` an old blob may still hold             |
| menu and taxonomy trees (admin and public)                                                               | first level typed, every nested `children` open                  | the components `MenuItemNode`, `PublicMenuItem`, `TermNode`, `PublicTermNode`, each referring to itself |
| public `layout[].columns[].blocks[]`                                                                     | an open object                                                   | the entry payload's own block (`id`, `type`, `fields`) and its one level of `rows`                      |
| `GET /taxonomies/{key}/terms/{slug}` `entries[]`                                                         | an open object                                                   | `id`, `type`, `slug`, `title`                                                                           |
| `…/case-form` `fields[]`, `requiredDocTypes[]`; `…/ugc-form` `plan`; `POST /admin/imports/{key}` `job`   | open objects                                                     | the shapes their services return                                                                        |
| `contentType.fields[].computed`                                                                          | an open object                                                   | the shared `fieldComputation` the write side already names                                              |
| shipping `methods[].rules[]`; offers `window.remaining`; entry spec view `form`; admin case `statuses[]` | open                                                             | `{type, config}`; date → slot → count; the spec form detail; strings                                    |
| seven file downloads                                                                                     | `200: {}` — published as an `application/json` body of any shape | their real type: `application/pdf`, `application/json` (the data export, as a file), or `*/*`           |
| every node still open (270)                                                                              | no reason                                                        | `description` starts `Open by design — ` and gives it                                                   |

**Not breaking, and `spec:diff` agrees** — 761 additive lines, no breaking one. Declaring a node that
was open filters what its schema does not name, so this is checked as a filter rather than a relabel:
every member declared is what the node's writers produce, and each writer was read to confirm it
refuses anything else — checkout's `addressSchema` and the desk's `draftOrderAddressBodySchema` for
`shipTo`, `validateSeo` for `seo`, the mappers for the trees and the forms. The one place a stored key can
now go unreturned is a shipping rule written with a key beside `type` and `config` — the write side
still accepts one, and nothing has ever read it. The 134 lines `spec:diff` leaves unclassified are the
markers (a `description` on a node whose shape did not change), the downloads' media types, and the
three typed maps, each reviewed by hand.

The 270 that stay open are the few decisions `OPEN_REASON` in `src/models/common.schemas.ts` names
once: author-defined content, a field type's config, a JSON Schema document, filters, report output,
provider settings (whose credentials are refused on write), event payloads, JSON-LD. The conformance
rule `spec-open-response` walks every node now, not only roots, and fails an open node with no reason
and a reason on a node that is not open.

**A client exists? No.** As of 2026-09-21 nothing consumes this API.

### BREAKING (by the comparator): 23 declared responses no route could answer are removed (wave 9, #1095)

| Operations                                               | Removed  | Why nothing produced it                                                                    |
| -------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------ |
| `GET /admin/tax/classes`, `/zones`, `/rates`, `/resolve` | 409, 422 | reads: the chain constructs no `ConflictError` and no `ValidationError`                    |
| `PATCH /admin/tax/zones/{id}`                            | 409, 422 | the zone edit refuses a missing id (404) and nothing else; the body schema validates first |
| `PATCH /admin/tax/classes/{id}`                          | 422      | it refuses the last default class (409, kept) and nothing a 422 describes                  |
| `GET /admin/claims/`, `GET /admin/claims/{id}`           | 409, 422 | reads                                                                                      |
| `POST /admin/claims/{id}/inspect`                        | 422      | it refuses a claim whose decisions are closed (409, kept); the body schema validates first |
| `GET /admin/field-sets/`, `GET /admin/field-sets/{id}`   | 409, 422 | reads                                                                                      |
| `DELETE /admin/field-sets/{id}`                          | 422      | it refuses a set still in use (409, kept) and nothing else                                 |
| `GET /admin/tax/customers/{userId}/tax-profile`          | 422      | a read                                                                                     |
| `POST /admin/tax/vat-id/validate`                        | 422      | a malformed id is answered `200` with `valid: false` and a `reason`, not refused           |

**Breaking to the comparator, not to a caller.** `spec:diff` reads a removed response as a branch taken
away, and for a generated client it is one — but no request to any of these ever received the status:
nothing on the route's handler chain constructs a class that answers it, writes it as a literal, or reads
a multipart body. Every one was a file-level error map spread onto every route in the file, reads
included. The runtime is unchanged.

They were found by `test/endpoint/_meta/declared-status-reach.test.ts`, the inverse of W7.6's
missing-status guard, and each was removed by hand after reading the service — the guard reports and
never deletes. It judges 409, 410, 422 and 503; it over-approximates what a route can answer (`try`
blocks kept, every `AppError` subclass in `src`, a literal status in `reply.code()`), so what it reports
has no producer anywhere on the chain; and it does not reason about request schemas, so a declaration
AJV makes unreachable (`POST /admin/entries/{id}/duplicate`'s 422) is never reported by it.

**A client exists? No.** As of 2026-09-21 nothing consumes this API.

### BREAKING: six lists apply the filters their querystring declares, and the subscriber export takes no page (wave 9, #1127)

| Endpoint                                     | Parameters                                          | Was                                                 | Now                                               |
| -------------------------------------------- | --------------------------------------------------- | --------------------------------------------------- | ------------------------------------------------- |
| `GET /admin/orders/{id}/reopens`             | `sort`, `createdFrom`/`To`, `ids`, `notIds`         | accepted, **ignored** — oldest first, every row     | applied                                           |
| `GET /admin/remarks/{targetType}/{targetId}` | `sort`, `createdFrom`/`To`, `updatedFrom`/`To`, ids | accepted, **ignored** — newest first, every note    | applied; a pinned note stays first under any sort |
| `GET /admin/links/checks/{id}/results`       | `sort`, `checkedFrom`/`To`, `ids`, `notIds`         | accepted, **ignored** — outcome then URL, every row | applied, beside `outcome`                         |
| `GET /me/security/activity`                  | `sort`, `createdFrom`/`To`, `ids`, `notIds`         | accepted, **ignored** — newest first                | applied to both halves of the merged feed         |
| `GET /admin/users/{id}/activity`             | the same                                            | the same                                            | the same                                          |
| `GET /admin/newsletter/subscribers/export`   | `sort`, the four date bounds, `ids`, `notIds`       | accepted, **ignored** — every address of the source | applied; `sort` defaults to `createdAt`           |
| `GET /admin/newsletter/subscribers/export`   | `page`, `pageSize`                                  | accepted, ignored                                   | **400 `REQUEST_VALIDATION`**                      |

**BREAKING in one place: `page` and `pageSize` on the export.** It took the grid's querystring and
applied `source` and `consentStatus` from it; the page parameters did nothing. They are refused now,
because the export is the whole filtered set, and a paged export is a partial file that looks complete.
`spec:diff` prints this as `request-parameter-removed`, which it grades as informational. That is the
same deliberate choice it makes for a withdrawn body property: querystrings here are closed (#530), so
a withdrawn parameter is a 400. The sighting is logged beside that rule in `scripts/spec-diff/lib.ts`.

**Everything else is the contract becoming true.** Each of these routes spread a list contract's
`queryProperties`, so the document already offered these parameters, and nothing read them: the
reopen, remark and link-check services read the page and stopped there, the activity feed did the
same, and the export read two of its nine filters. A client that sent `?sort=-createdAt` got the
default order, and one that sent a date bound got every row. Now they get what they asked for.
On the export this is also a narrowing of personal data. An operator who set a date range or ticked
two rows on the grid, then pressed export, used to receive every address of that source. The
`bulk_export.taken` audit entry now records every filter the file was taken under, where before it
recorded `source` and `consentStatus` only.

The export's `sort` default changes in the document from `-createdAt` to `createdAt`. The file's order
does not change: it was always oldest first, and the old default described a parameter the export never read.

The guard is `test/endpoint/_meta/list-contract-resolved.test.ts`. For every route whose querystring
declares a list contract, directly or through a shared baseline, some function on its handler chain
must call that contract's `.resolve(`. The existing forwarding rule in `list-filter-contract.test.ts`
could not see any of these: the query reached the service, and the service ignored it.

**A client exists? No.** As of 2026-09-22 nothing consumes this API.

### Every date-ranged list takes `dateCalendar` (wave 9, #708)

| Operations                                                                          | Was                               | Now                                                                                                                    |
| ----------------------------------------------------------------------------------- | --------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| 71 list operations with a `…From`/`…To` date range                                  | `?dateCalendar=persian` → **400** | accepted: each `…From`/`…To` is a civil day in that calendar, bounded at midnight in the instance's reporting timezone |
| the 5 wired before (transactions, audit log, support visits, divisions, field sets) | accepted                          | unchanged                                                                                                              |

**Additive.** A new optional parameter on 71 operations. A request without it is untouched, and
builds no calendar context, so it does no settings read. With it, `createdFrom=1405-01-01&dateCalendar=persian`
means the instant 1 Farvardin 1405 begins in the instance's `reports_timezone`, exactly as it already
did on the transactions grid (T62.3). A day that does not exist in the named calendar is a 400
naming the parameter.

**The customer's own lists are included**: orders, phones, addresses, wallets, posts, sessions,
trusted devices and the security activity feed. M54 left `/me/phones` unwired and asked whether
customer-facing lists should follow the instance's calendar at all. They do, for three reasons:

- The parameter costs nothing unless a request names it.
- It is the calendar the customer already reads, because the invoice prints its dates in the
  instance calendar and reporting timezone.
- A client cannot compute where a civil day starts without the instance's timezone, which is server
  state.

The calendar is still only ever the explicit parameter, never inferred from a locale.

The coupon audience is the one reader that does not take it. An audience is a query dereferenced
at publish and frozen, and a civil day would have to be re-read at every redemption against a
timezone that may have moved. So a saved view carrying `dateCalendar` is refused as an audience at
publish, like any other key that is not an audience dimension.

**Held by** `test/unit/list-date-calendar.test.ts` (every contract with `dateRanges` declares the
calendar, and the debt map is empty and may not regrow), `test/endpoint/_meta/list-contract-resolved.test.ts`
(every route declaring such a contract hands `resolve` a context its chain builds), and
`test/integration/list-date-calendar-surfaces.test.ts`. That file sweeps all 61 operations that take no path
parameter with a Persian bound, and bounds five surfaces at Tehran midnight on 1 Farvardin 1405:
a customer's orders, a customer's phones, the orders grid on `paidAt`, collections through their
repository, and the merged activity feed.

**A client exists? No.** As of 2026-09-22 nothing consumes this API.

### BREAKING (by the comparator): a deleted entry can be listed and restored, and a version may be a `RESTORE` (wave 9, #1103)

| Endpoint                                                     | Change                                                                                                                                        |
| ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /admin/entries/{id}/restore`                           | **new.** Brings a soft-deleted entry back as a DRAFT and answers `{ entry, renamed, reparented, translationDetached }`. A live entry is a 409 |
| `GET /admin/entries`                                         | new optional `deleted`: `only` (the trash) or `include`. Needs `content.*.destroy`, otherwise 403                                             |
| every response carrying an admin entry (16 operations)       | new `deletedAt`, null on every live entry                                                                                                     |
| `GET /admin/entries/{id}/versions`, `…/versions/{versionId}` | `event` may now be **`RESTORE`**                                                                                                              |

**Breaking to a strict client in one place.** The version `event` enum gains a value. A generated
client with an exhaustive switch over it has a case it has never seen, and `spec:diff` reports both
operations as `response-property-enum-value-added`. Everything else is additive.

**What a restore does.**

- **Draft, schedule cleared.** The entry comes back as a draft with its schedule cleared, so a
  person decides when it is live again. WordPress has done the same since 5.6.
- **Names.** It takes back its slug and url key if they are free. If somebody took one while it was
  deleted, that column comes back as `<name>-2`, `-3` and so on, independently of the other, and
  `renamed` says which. No redirect is minted from the old name, which may belong to a live entry
  now.
- **Place in the tree.** It hangs from its nearest live ancestor, and `reparented` says when that is
  not the parent it left.
- **Translation group.** It rejoins its group unless a sister took its locale meanwhile, in which
  case it comes back alone (`translationDetached`).
- **What it rebuilds.** Its references, media attachments and terms, from its own data. What the
  delete gave to other records stays with them: its lifted children, and a re-anchored collection
  item.
- **The record.** A `RESTORE` version, a change record, and an `entry.restore` audit row carrying
  the three facts above.

This is §6.12's recommendation built out. #858 took option A (partial name indexes) and left the
restore surface as "a separate product call". The call is yes. A soft delete with no way back is a
hard delete that still pays for the row, and the name-release rule `soft-delete-name-release.test.ts`
held in reserve now has its one declared site.

**A client exists? No.** As of 2026-09-22 nothing consumes this API.

### The stock ledger exports and imports, with a column-level cost permission (wave 9, #758)

| Surface                                                     | Change                                                                                                                                                                                       |
| ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /admin/exports/`, `POST /admin/exports/`               | new exporter `inventory.stock_movements`, gated on the new permission `inventory.export`                                                                                                     |
| `GET /admin/imports/`, the template, upload, preview, apply | new importer `inventory.stock_movements`, gated on `inventory.create`                                                                                                                        |
| both catalogues                                             | a column gated on a permission of its own is listed only to a caller who holds it                                                                                                            |
| `POST /admin/exports/`                                      | naming such a column without its permission is **403** `transfer.column_forbidden`                                                                                                           |
| import preview and apply                                    | a file carrying such a column is refused as a file (`transfer.import.file.column_forbidden`); a row a definition refuses on purpose reports that refusal's own key, not `row.service_failed` |

**Additive.** `spec:diff` finds no contract change: exporter and importer keys, permissions and
column sets are runtime catalogue data, not schema. No existing exporter has a gated column, so no
existing request changes answer.

**The cost columns.** The unit cost, its currency, its rate and its base-currency figure (with the
base currency named beside it) need `inventory_cost.view`. That is the verb the catalogue already
defines as "reads a cost on a movement". Without it the default file does not have them, and the
importer neither requires nor accepts them. A file that carries one is refused rather than ignored,
because an ignored column would leave the operator believing their costs had arrived.

**The ledger decides, not the file.** Every row goes through `recordMovement`, so a cost on stock
going out, a reason filed under another kind, and a quantity whose sign contradicts its kind all
fail with the ledger's own `inventory.*` key, on the column to fix. A movement already recorded
(matched on its id, which the file carries) is skipped when unchanged and refused when changed: the
ledger is append-only. A new movement of a serial-tracked piece was refused, because the piece's
state moves in the same transaction as its movement; #1128 routes it through the piece's lifecycle
instead (below). A blank cost is uncosted, never zero.

**Held by** `test/integration/import-stock-movements.test.ts`: a round trip into an empty instance
with every balance and cost triple equal, re-import as a run of skips, the ledger's keys in the
preview and both apply modes, and the permission in both directions. The gate and the boot guards
are held by the unit tests beside them.

**A client exists? No.** As of 2026-09-22 nothing consumes this API.

### A report's answer promises its "as at", and the rest of its envelope (wave 9, #407)

| Operations                                                                 | Change                                                                                                                                                                                                     |
| -------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /admin/reports/{key}`, the `result` of `GET /admin/reports/runs/{id}` | the thirteen fields every answer already carried are now **required**, and so are all five of `cache`'s. `cache.cachedAt` is declared `format: date-time` and described as the moment the figures are from |

**Not breaking, and reviewed by hand.** `spec:diff` reports both operations as _unclassified_. The
change only narrows what the server promises to fields it already sent on every answer. The service
has always filled them (`RunReportOutput`). A client that treated them as optional keeps working;
one generated from the document now gets them as non-optional.

**Why now.** IDEA-43.10 asked for "as at 09:14" beside every figure in the panel. The backend half
was already there. What was missing was the contract saying so, and the panel is built from a client
generated from this document (M31), where an optional `cachedAt` is one a screen will eventually
leave out. `comparison` and `annotations` stay optional: the live run adds them, and a queued run's
stored result carries neither.

**Held by** `test/endpoint/admin/reports.test.ts`: a fresh answer carries now, a cached one carries
the moment it was computed, and the document requires both.

**A client exists? No.** As of 2026-09-22 nothing consumes this API.

### The document declares OpenAPI 3.1.0, and is valid for it (wave 10, #1131)

| Surface                                                                   | Before                                                             | After                                           |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------ | ----------------------------------------------- |
| `docs/endpoints/openapi.json`, `/docs`                                    | `openapi: "3.0.3"` over 3.1 schemas; 4 296 validation errors       | `openapi: "3.1.0"`; zero errors                 |
| `GET /checkout/return/{providerKey}`                                      | published query parameters named `type` and `additionalProperties` | publishes no query parameter; still accepts any |
| `GET /media/{assetId}`                                                    | declared a `variant` path parameter its template does not have     | declares `assetId` only                         |
| 54 schema nodes (export schedules, link checks, divisions, order address) | `nullable: true`, a 3.0 keyword a 3.1 reader ignores               | `type: [<type>, "null"]`, the same values       |

**No wire change.** Every request the server accepted, it still accepts, and every response is the
same bytes. The two removed query parameters were never parameters: they were the query schema's own
keywords, published because the schema had no `properties`. The endpoint still takes whatever the
gateway puts on the URL. `variant` on `/media/{assetId}` could never be sent, because the path has
no place for it. `nullable: true` and `type: [<type>, "null"]` admit the same values to the
validator and to the serializer.

`spec:diff` reports three `request-parameter-removed` lines as informational, and 13 operations as
_unclassified_, all of them the `nullable` respelling. Each of the 13 was reviewed by hand.

**Why it matters.** The document is what every client is generated from (M31). Under the old header,
three of four generators refused it (#13). Under the new one, openapi-typescript, @hey-api/openapi-ts
and orval each generate from it with no edit, and each output typechecks under `strict` (evidence on
#1131).

**Held by** `test/endpoint/_meta/openapi-document-valid.test.ts`. It validates the committed document
with `@readme/openapi-parser`, forbids `nullable`, and plants each defect the validator was adopted
for into an excerpt, to prove the validator still refuses it.

**A client exists? No.** As of 2026-09-22 nothing consumes this API.

### A public request can say which shop it is for: `x-storefront-key` (wave 10, #1106)

| Surface                                                                                   | Before                                  | After                                                                                           |
| ----------------------------------------------------------------------------------------- | --------------------------------------- | ----------------------------------------------------------------------------------------------- |
| every public route (not `/admin`, `/me`, `/auth`, `/webhooks`)                            | no way to name an organisation          | an optional `x-storefront-key` header, resolved once to the key's organisation                  |
| same, with an unknown, malformed or revoked key, or one whose organisation is not active  | —                                       | **`400 storefront.unknown_key`**, the same body for each; never a fall back to root             |
| `/cart/*`, `/checkout`, the offline-payment routes                                        | the cart was root's, under `cart_token` | the storefront's organisation's, under `cart_token-<organisation key>`; root keeps `cart_token` |
| a signed-in person's cart                                                                 | one per person                          | one per person **per organisation**                                                             |
| every public response                                                                     | `Vary: Accept-Language`                 | also `X-Storefront-Key`                                                                         |
| `GET` · `POST /admin/organizations/{id}/storefront-keys`, `DELETE …/{keyId}`              | —                                       | list, issue and revoke an organisation's keys (`organizations.view` / `organizations.edit`)     |
| the public catalogue, content, page, search, taxonomy, rail and related reads, with a key | the whole instance's rows               | the storefront's organisation's; another shop's row is the same `404` as a missing one          |
| `POST /cart/lines`, with a key                                                            | any published product                   | the storefront's own; another shop's product is `404 cart.product_not_found`                    |
| `storefront_url`                                                                          | the instance's alone                    | overridable per organisation; a storefront's links, search results and short-link QR use it     |

**No change for a client that sends no key.** No key means today's behaviour: the root organisation
for writes, `cart_token` for the guest basket, and no narrowing for reads. An instance that never
issues a key answers every request exactly as before, and the public suites pass unmodified. The
admin and account surfaces never read the header, so a storefront that sends it on every call
cannot break its own sign-in.

**Why a declared key rather than the `Host` header.** The `Host` of an API request is the API's
host. It is the storefront's only when every storefront proxies the API through its own domain, and
a server-rendered storefront sends no `Origin`. Medusa scopes store requests the same way, with a
publishable key the storefront sends and the server validates. The key is public by design and
grants nothing, so it is shown on every read of the list.

**The cart cookie is per shop because the cookie is the API's.** Every storefront calling the API
shares its cookie jar. One name for every shop would let a guest's visit to a second shop overwrite
the first shop's basket token.

**What narrows, and what does not.** Every listing a storefront shows (the catalogue, content,
search, a term's page and its counts, a rail, related entries, the entries that reference one) and
every detail read of an entry or product narrow to the storefront's organisation. A route that
answers about one row its URL names (a form by slug, an asset by id, an entry's comments), or one
found by a secret (an order lookup, a case's tracking code, a preview token), does not. Each of
those is listed, with its reason, in `test/endpoint/_meta/storefront-reads.test.ts`, which fails on
a new public route that reaches an organisation's rows and does neither.

**Held by** `test/endpoint/admin/storefront-keys.test.ts`: the three admin endpoints, and the
resolver's scenarios (no key, a live key, two storefronts for one person, a token from another
shop, the three refused keys, a suspended organisation, a revoke and a suspension reaching the next
request through the cache, and the admin and account routes ignoring a wrong key). And by
`test/endpoint/storefront/storefront-narrowing.test.ts`: every narrowed read with two
organisations and no key, the page cache per storefront, a shop's basket, products and coupons, and
a shop's own address on its links and its QR codes.

**A client exists? No.** As of 2026-09-22 nothing consumes this API.

### A retired short-link key stays retired (wave 10, #1124)

| Surface                                                         | Before                       | After                                                                                      |
| --------------------------------------------------------------- | ---------------------------- | ------------------------------------------------------------------------------------------ |
| `POST /admin/links/short-links { key }`, a key somebody deleted | `201`, from any organisation | **`409 short_link.key_exists`**, the same body as a live key, unless the caller retired it |
| same, from the organisation that deleted it                     | `201`                        | `201`, and the key is its own again                                                        |
| same, once that organisation has been deleted                   | `201`, from anyone           | **`409`**, from everyone                                                                   |
| `GET /s/{key}` for a retired key                                | not found                    | not found, byte for byte the answer an unknown key gets                                    |

**Why.** A short code is printed on boxes, flyers and QR codes that outlive the link. Deleting a
link used to free its key, and the namespace is the instance's (#1006), so the next claimant could
be another organisation, which would then receive every printed code's traffic. Bitly refuses to
reuse a back-half once used, even after the link is gone; organisation keys here follow the same
rule (`OrganizationKeyClaim`, #971).

**Only keys retired from now on.** A link deleted before this change left no record, so those keys
cannot be claimed after the fact and are free as before.

**Held by** `test/endpoint/admin/short-links.test.ts` → "a retired key stays retired" (S9–S13).

**A client exists? No.** As of 2026-09-22 nothing consumes this API.

### No price index refuses a write, and the importer applies the editor's price rule (wave 10, #1130)

| Surface                                                                                                    | Before                                                              | After                                                                                   |
| ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| any write of an entry whose `price_cents` / `compare_at_cents` is not an integer, by a road that admits it | aborted by an index: `invalid input syntax for type integer`, a 500 | stored; every price sort and filter reads it as no price                                |
| the entry import, a row with a decimal, negative, past-nine-digit or text price, or `compare_at` below it  | the file aborted on a database error naming no column               | a cell error on the price column, in the editor's words                                 |
| `POST` / `PATCH /admin/entries` on the product type, a decimal price                                       | `422`, `price_cents: price.not_integer`                             | `422`, `price_cents: field.number.must_be_integer` — the field's own rule answers first |
| same, a price past `999999999`                                                                             | saved, and past `2147483647` a 500                                  | `422`, `price_cents: field.number.too_large`                                            |
| `POST` / `PATCH /admin/content-fields`, a NUMBER field's `config`                                          | `min`, `max`                                                        | also `integer: true`                                                                    |

**Why.** Four indexes keyed a price with `(data->>'price_cents')::int`, and an index expression runs on
every write it admits. Two admitted every write of every entry. The key is now total: an integer of
up to nine digits is itself, anything else is NULL. The migration
(`20260922160000_total_price_keys`) rebuilds the four indexes on it and gives the product type's two
price fields `integer: true, max: 999999999`, keeping an operator's own `max`.

**Held by** `test/integration/price-key-indexes.test.ts`, the `#1130` blocks of
`test/integration/import-entries.test.ts` and `test/endpoint/admin/entries.test.ts`, and the planner
tests in `test/performance/`, which still see every price filter and sort use its index.

**A client exists? No.** As of 2026-09-22 nothing consumes this API.

### A colleague may move a remark's pin, never its words (wave 10, #1121)

| Surface                                                                          | Before | After                                           |
| -------------------------------------------------------------------------------- | ------ | ----------------------------------------------- |
| `PATCH /admin/remarks/{id} { isPinned }` by a non-author who can read the record | `403`  | `200`, audited as `remark.pin` / `remark.unpin` |
| same, with a `body`, alone or beside `isPinned`                                  | `403`  | `403`, unchanged; nothing is written            |

**Why.** A pin is how a record's notes are presented, not the author's words, and a reply cannot move a
pinned note down. An operator who left used to hold the top of the record for good. #1057's rule, that
only the author changes the words, stands.

**Held by** `test/endpoint/admin/remarks.test.ts` → "a colleague may move the pin, never the words".

**A client exists? No.** As of 2026-09-22 nothing consumes this API.

### A campaign's badge is in the reader's language (wave 10, #1118)

| Surface                                                                               | Before                            | After                                                                          |
| ------------------------------------------------------------------------------------- | --------------------------------- | ------------------------------------------------------------------------------ |
| `price.campaign.badgeLabel` on `GET /catalog/products` and `/catalog/products/{slug}` | the text as the operator typed it | in the request's negotiated locale; the typed text where none is translated    |
| the same on `GET /content/{type}/{slug}` and its `/page`                              | as typed                          | in the entry's locale                                                          |
| `campaign` in the translate surface (`/admin/translations`, coverage)                 | not translatable                  | `badgeLabel` translatable, under `coupons:manage`; a campaign's name stays not |

**No change for a single-language instance**, or for a campaign with no translation: the badge is the
text as typed, as before.

**Caches.** The composed page is cached per locale already, and the badge is resolved in the page's
locale. The translation cache holds every locale and the reader's is chosen after the read. No other
cache holds a price. Public responses already `Vary: Accept-Language`.

**Held by** `test/integration/campaigns.test.ts` → "#1118 — the badge in the reader's language" (two
readers, two locales, a warm second round, and one translation read per response).

**A client exists? No.** As of 2026-09-22 nothing consumes this API.

### A serial-tracked piece arrives and leaves by file, through its own lifecycle (wave 10, #1128)

| Surface                                                                         | Before                           | After                                                                                                              |
| ------------------------------------------------------------------------------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| a new `stock_in` row with a `serial`, in the `inventory.stock_movements` import | refused, `serial_not_importable` | the piece is received, with the row's cost as its acquisition cost                                                 |
| a new `sold_out`, `written_off`, `returned_to_supplier` or `returned_in` row    | refused, `serial_not_importable` | the piece moves to `SOLD`, `WITHDRAWN`, `WITHDRAWN` or `AVAILABLE`, with the movement, in one write                |
| a new `adjustment` row with a `serial`                                          | refused, `serial_not_importable` | refused, `transfer.import.stock_movement.serial_no_transition`                                                     |
| a serial row whose quantity is not one piece in its kind's direction            | refused, `serial_not_importable` | refused, `transfer.import.stock_movement.serial_quantity`                                                          |
| a leaving or returning row naming a serial the unit never received              | refused, `serial_not_importable` | refused, `transfer.import.stock_movement.serial_unknown`                                                           |
| a receipt of a serial the shop holds; a move to the state the piece is in       | refused, `serial_not_importable` | refused with the lifecycle's own `inventory.serial_taken` / `inventory.item_state_unchanged`, on the column to fix |

**Additive.** `spec:diff` finds no change: an importer's row outcomes are runtime data. The key
`transfer.import.stock_movement.serial_not_importable` is gone; a row that raised it is now written or
refused under one of the keys above. A recorded serial row still skips, as before.

**Why.** A serial-tracked shop's ledger did not round-trip into an empty instance: every serial row
came back refused. The refusal existed because a movement written on its own would leave the piece's
state behind. The rows now go through `receiveItem` and `moveItem`, which write the state and the
movement together. An `adjustment` moves the count and never the piece, so it is still refused. In the
shop it came from, a stocktake or a cost correction wrote it, and that is where it is made again.

**Held by** `test/integration/import-stock-movements.test.ts` → "a serial-tracked piece moves through
its own lifecycle (#1128)": a round trip into an empty instance with every piece, state, cost and
balance equal, each refusal leaving nothing behind, and another organisation's serial unknown.

**A client exists? No.** As of 2026-09-22 nothing consumes this API.

### A video carries a poster the client supplies (wave 10, #1129)

| Surface                                                                                        | Change                                                                                                              |
| ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `PUT /admin/media/{id}/poster` `{ posterAssetId: string \| null }`                             | **new**: links an IMAGE asset as a VIDEO asset's poster, or clears it; `media.edit`                                 |
| the asset DTO: every `/admin/media` response, the upload confirm, public pages showing a video | new **required** field `poster: { id, url, variants } \| null`; `null` for every asset that is not a video with one |
| `GET /admin/media/{id}/usages` for an image that is a poster                                   | lists `{ ownerType: "asset", ownerId: <video>, group: "poster" }`, so its delete is refused unless forced           |
| `GET /admin/media/orphans`                                                                     | an image in use as a poster is not an orphan                                                                        |

**Additive.** A new operation and a new response field that is always sent. A client that ignores
`poster` is unaffected, and a client generated from the document gets it as non-optional.

**The refusals.** `media.poster_not_video` and `media.poster_not_image` (400) for the wrong kinds.
`media.poster_visibility` (400) when the image and the video differ in privacy. A poster is a
representative frame of the video, so a public poster on a private video would disclose it.
`media.poster_not_found` (404) for an image that does not exist, or is in another organisation. Both
answer byte for byte the same. The database holds the kind, organisation and privacy rules in a
trigger, in both directions, so a later change to either asset's privacy cannot break them.

**No cycle key.** The plan listed `media.poster_cycle`. It is not needed, because only a video carries
a poster and only an image is one, so no chain can form. A video named as its own poster is refused as
`media.poster_not_image`.

**Held by** `test/endpoint/admin/media-poster.test.ts` (S1–S14): two organisations, both privacy
directions and the trigger, the forced delete with `SET NULL` and the page cache, the orphan report,
and a poster uploaded direct-to-bucket beside one uploaded in-process.

**A client exists? No.** As of 2026-09-22 nothing consumes this API.

### Report favourites are saved views of `reports` (wave 10, #406)

| Surface                                                                  | Change                                                                                                                                      |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `resource: "reports"` on `/admin/saved-views`                            | **new resource value**. `query` is `{ reportKey, …the report's own query }`; `isDefault` is the landing report, and `ROLE` / `ALL` share it |
| `GET /admin/saved-views?resource=reports`                                | lists only favourites whose report the caller may run, and `total` counts only those; no report permission at all is an empty list          |
| `POST /admin/saved-views`, `PATCH /admin/saved-views/{id}`               | **422** `VALIDATION_FAILED` on `query.reportKey` for a report that does not exist or that the caller cannot run, one body for both          |
| `PATCH`, `DELETE`, `POST …/default` on a favourite the caller cannot run | **404**, the body of an id that is not a view                                                                                               |
| `POST /admin/exports/` with such a favourite as `savedViewId`            | **404** `transfer.saved_view_not_found`, as for an unknown id                                                                               |

**Additive.** Every existing resource answers exactly as before. The 422 is newly declared on the create
and update operations; nothing but a `reports` view reaches it.

**Why a saved view, not a preference table.** Saved views already have an owner, sharing, a default per
audience, per-resource listing and the #940 reach check. A second table would duplicate all of them.
What a report needed that no other resource did: no single capability gates the reports screen,
because each report has its own permission. So a favourite is checked against its report's permission
on every read. Revoking `inventory_cost.report` hides the margin report's favourite from its owner on
the next read. The favourite is not deleted, and comes back if the permission does.

**The panel half is M32's.** How a favourite is shown — a pinned row on the reports index, a dashboard
tile, or a landing report — is decided with that screen. The contract here is what the screen reads.

**Held by** `test/endpoint/admin/saved-views.test.ts` → "resource `reports`" (R1–R6: the round trip,
the 422 with one body, revocation with two actors, sharing, no report at all, re-pointing) and
`test/integration/export-saved-view.test.ts` → "a report favourite whose report the requester cannot
run does not exist".

**A client exists? No.** As of 2026-09-22 nothing consumes this API.

### The repeated shapes are named components (wave 10, #1133)

| Surface                                                              | Change                                                                                                                                                                                                                                                    |
| -------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `components.schemas`                                                 | 18 new: `Actor`, `Order`, `AdminOrder`, `CustomerOrder`, `OrderLine`, `OrderEvent`, `OrderAddress`, `Entry`, `EntryBlock`, `EntrySeo`, `EntryReference`, `MachineWrittenField`, `PublicEntry`, `Price`, `MoneyCurrency`, `PriceCampaign`, `Cart`, `Asset` |
| every operation that returned one of them                            | references the component by `$ref` instead of carrying its own copy. The bytes on the wire do not change                                                                                                                                                  |
| `price` on a product card (`/catalog/products`, collections, brands) | also carries `price.onSale`. The card already had `onSale` at its top level; its price schema had stripped the copy the service always builds                                                                                                             |
| `price.currency` on every public entry and card                      | `code`, `minorUnit`, `symbol` and `symbolPosition` are **required**, and `symbolPosition` is `BEFORE` or `AFTER`, as they already were for a cart                                                                                                         |

**Not breaking.** `spec:diff` reports no breaking change: 40-odd `response-property-became-required` lines for the currency, and one `response-property-added` per card list for `onSale`. A `$ref` to an identical schema is not a change, and spec:diff resolves every reference against its document (#1109).

**Why.** A generated client names what the document names. The order alone was written into 28 operations, so a client got 28 structurally identical order types and no `Order`. After the change both generators in the #13 harness export the named types (`openapi-typescript` as `components["schemas"]["Order"]`, `@hey-api/openapi-ts` as `export type Order`). The generated type files shrink from 3.29 MB to 2.93 MB and from 1.66 MB to 1.41 MB.

**Measured by** `scripts/openapi/census.ts`: object shapes of three or more properties, before → after. The document went from 5.36 MB to 4.33 MB, and components from 6 to 24. Repeated shapes fell from 246 to 213, their occurrences from 1 253 to 715, and the bytes in the copies from 789 kB to 357 kB. What still repeats is at most nine copies of a shape.

**Where two copies differed, the true one won.** The price's currency said less than the cart's, although one mapper builds both. So `MoneyCurrency` carries the cart's `required` and enum. The card's price lacked `onSale`, which the service's one `PricePayload` always carries, so `Price` includes it.

**A client exists? No.** As of 2026-09-22 nothing consumes this API.

### Every operation has an `operationId` (wave 10, #1132)

**Additive by the comparator, a rename for a generated client.** All 763 operations gained an
`operationId`. `spec:diff` reports 763 `api-operation-id-added` lines at `info`, and nothing else.

What a generator emits changes, once. A client generated before this named its functions after the
URL; one generated after names them after the operation. orval's `useGetAdminCasesIdDocumentsDocIdDownload`
becomes `useDownloadCaseDocument`, and hey-api's `getAdminCasesByIdDocumentsByDocIdDownload` becomes
`downloadCaseDocument`. That is why this landed before the panel was written.

**From here on a name is contract.** A renamed or removed `operationId` is breaking (the table above),
and a new route without one fails `test/endpoint/_meta/operation-ids.test.ts`.

**A client exists? No.** As of 2026-09-22 nothing consumes this API.

### Reserving a basket the cart already holds keeps the hold (wave 10, #1137)

| Surface                                                     | Before                                       | After                                             |
| ----------------------------------------------------------- | -------------------------------------------- | ------------------------------------------------- |
| `POST /cart/reserve`, every piece already held by this cart | **`409 cart.pieces_unavailable_to_reserve`** | `200`, the cart. Each hold unchanged, its end too |
| same, one piece held by this cart and one free              | `409`, and nothing is held                   | `200`: the held piece kept, the free one held     |
| same, two requests at once from one cart (a double click)   | one `200`, one `409`                         | `200` and `200`, one hold per piece               |
| same, a piece held by **another** cart                      | `409`, and nothing is held                   | unchanged                                         |

**No specification changed.** `200` and `409` were both declared.

**Why.** The `409` told a buyer that a piece they held was "no longer available to reserve". A
second press of Reserve, a client's retry and a return to the basket all met it. On a one-of-one
piece the buyer believes they have lost it. The move from `in_stock` to `reserved` failed because the
unit was already `reserved`, by this cart. `holdCartForCheckout` in the same file has always kept a
hold the cart already has, so the two doors disagreed about the same piece.

**Kept, not extended.** A repeat does not move `expiresAt`. Extending a hold is the operator's action
(`POST /admin/reservations/{id}/extend`). A button that extended on every press would hold a
one-of-one piece for ever, which the Reserve-48h rule forbids.

**Not listed as a break.** A client handling the `409` still works, and now meets it only when it is
true.

**Held by** `test/endpoint/cart/reserve.test.ts`: S7, S11 and S12. S3 and S4 are unchanged.

**A client exists? No.** As of 2026-09-22 nothing consumes this API.

### An export URL that answers with a file answers 202 only while the job runs (wave 10, #1143)

| Surface                                    | Job settled as | Before            | After                                                     |
| ------------------------------------------ | -------------- | ----------------- | --------------------------------------------------------- |
| `GET /admin/forms/{id}/submissions/export` | still running  | `202`, undeclared | `202`, **declared** (`{ job: { id, status, progress } }`) |
| same                                       | `FAILED`       | `202`             | **`500 INTERNAL_SERVER_ERROR`**, `details.jobId` names it |
| same                                       | `CANCELLED`    | `202`             | **`409 CONFLICT`**, the message names it                  |
| `GET /admin/reports/{key}?format=csv`      | `FAILED`       | `202`             | **`500`**, as above                                       |
| same                                       | `CANCELLED`    | `202`             | **`409`**, as above                                       |

**By the comparator: additive.** `spec:diff` reports `response-status-added` for the 202 and the two
409s, and nothing breaking. The 500 is not declared, like every 500 (`error-reach.ts`).

**What it does not see is the behaviour.** 202 means "accepted, still working" (RFC 9110 §15.3.3).
A job that has failed or been cancelled is finished, and a caller sent to poll for it polls for a
file that will never exist. #1134's benchmark received 202 twenty times out of twenty from an export
that failed every time, and counted them as successes.

**Declared along the way: ten statuses that handlers were already sending.** The new guard,
`test/endpoint/_meta/sent-status-declarations.test.ts`, demands that a status a handler sends by
literal is declared. Its first run found, besides the export's 202:

| Surface                                                                                                                                                                                      | Now declared |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| `DELETE /me/addresses/{id}`, `DELETE /me/phones/{id}` (no success status was declared at all)                                                                                                | `204`        |
| `GET /content/{typeKey}/{slug}/page`, `…/{slug}/specs`, `…/specs/compare`, `GET /menus/`, `GET /menus/{slug}`, `GET /search/`, `GET /taxonomies/{key}`, `GET /taxonomies/{key}/terms/{slug}` | `304`        |

Each already answered that status. Five other conditional reads already declared their `304`.

**A client exists? No.** As of 2026-09-22 nothing consumes this API.

### A content type's key may use `_` as well as `-` (wave 10, #1144)

| Surface                                                                                   | Before              | After                               |
| ----------------------------------------------------------------------------------------- | ------------------- | ----------------------------------- |
| `POST /admin/content-types/ { key }`                                                      | `^[a-z][a-z0-9-]*$` | `^[a-z][a-z0-9_-]*$`                |
| `GET /content/{typeKey}`, `…/filters`, `…/specs/compare`, a type seeded as `demo_program` | **`400`**           | `200`, the type's published entries |

**By the comparator: unclassified**, four times, one per operation, because `spec:diff` does not
classify a changed `pattern`. Reviewed by hand: each pattern admits everything it admitted before,
plus `_`. A request that admits more is not a break (the table above).

**Why.** The write has taken `-` only since content types could be created (2026-08-05). Every seed
wrote `_`: nineteen types, nine of them blocks. Nothing public checked until W7.21 (#961,
2026-09-19) copied the write's pattern onto `GET /content/{typeKey}`, to bound what `/filters`
echoes back. From then on every routable seeded type answered 400 to its own list, and still
answered 200 one entry at a time. Renaming nineteen keys would move every reference to them, and
would need a migration on every instance that ran the seed. Instead the grammar widened, in one
constant the write and the public routes now share (`TYPE_KEY_PATTERN`,
`src/models/content/type-key.ts`).

**Held by** `test/integration/demo-instance.test.ts`, which runs the full functional seed, checks
every key it writes against the grammar, and lists every routable type.

**Not changed: the routes under an entry** (`/content/{typeKey}/{slug}…`). They keep `minLength: 1`,
resolve the type first and 404 a key that names none. The reason is in `type-key.ts`.

**A client exists? No.** As of 2026-09-22 nothing consumes this API.

### The storefront's sitemap data is paged, and served from the store (wave 10, #1139)

| Surface            | Before                                   | After                                                                  |
| ------------------ | ---------------------------------------- | ---------------------------------------------------------------------- |
| `GET /seo/sitemap` | `{ urls }`, every URL the site publishes | `{ urls, total, page, pageSize }`, one page of at most 50,000 URLs     |
| same               | no querystring                           | `?page=` (1-based, default 1); any other key is refused, as everywhere |
| same               | assembled per request — 594 ms p95       | one indexed read of a stored page, rebuilt on the XML's own debounce   |

**By the comparator: additive.** Three response properties added and one optional query parameter;
`spec:diff` reports nothing breaking.

**What it does not see is the behaviour, in two places.**

1. **A site with more than 50,000 URLs** used to receive all of them in one body and now receives
   the first 50,000, with `total` and `pageSize` saying so. That is not a truncation a caller
   cannot detect — which is what #531 made the rule about — and the cap is not ours: the sitemap
   protocol rejects a file over 50,000 URLs or 50 MB **wholesale rather than truncating it**
   ([sitemaps.org](https://www.sitemaps.org/protocol.html)), so a storefront rendering one document
   out of an unpaged answer was building a file crawlers would discard. Every instance today is far
   under the cap and receives exactly what it did before, plus the three fields.
2. **Freshness.** The JSON was live and is now as fresh as the XML: a publish reaches all three
   formats through the same debounced regeneration, so it can be up to 30 s behind
   (`REGENERATION_DEBOUNCE_MS`). Being the only live surface was not a feature — it was the reason
   this one endpoint could disagree with `sitemap.xml` about what the site publishes, and the reason
   it cost a full content walk per request.

**Not changed:** each URL is still exactly `{ loc, lastmod }`, with an absolute address built from
the instance's storefront setting at read time.

**A client exists? No.** As of 2026-09-22 nothing consumes this API.

### BREAKING (by the comparator): a 422 no create could answer is removed (M71 T71.8)

| Operation                   | Removed | Why nothing produced it                                                                                                               |
| --------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /admin/content-types` | 422     | the body schema has no `config` and refuses unknown properties, so AJV answers 400 first; the service constructs only `ConflictError` |

**Breaking to the comparator, not to a caller**, as with #1095's 23. Wave 8 (#1099) declared the 422
believing the create reached the PATCH's config normaliser. It does not: `createContentTypeDef` writes
the scalar columns and nothing else.

`declared-status-reach` missed it for two waves because of how the walk sliced functions. A function's
text ran to the next function's start, so it took in the docblock above `refuse`, and a call written in
that prose counted as a call. `error-reach.ts` now blanks comments before slicing. The same repair
retired one exemption in `thrown-status-declarations`: its "409" came from comment text, not from the
code the exemption described.

**A client exists? No.** As of 2026-09-28 nothing consumes this API.

### A password somebody else set is changed at its first use (M71 IDEA-71.1, #1184)

| Surface                                                          | Before                                       | After                                                                      |
| ---------------------------------------------------------------- | -------------------------------------------- | -------------------------------------------------------------------------- |
| every `/admin` route but `/admin/auth/me`                        | `200` for such an admin                      | `403 PASSWORD_CHANGE_REQUIRED` until the password is changed               |
| `POST /admin/auth/login`, `/admin/auth/me`                       | —                                            | `admin.passwordChangeRequired` (additive)                                  |
| `PATCH /admin/auth/me`                                           | the current password accepted as the new one | `422` naming `password`: the password the account holds is never a new one |
| `POST /admin/auth/password-reset/complete`                       | the same                                     | the same `422`                                                             |
| ten `/admin/export-presets` and `/admin/export-schedules` routes | no `403` declared                            | `403` declared (additive): `authenticateAdmin` always answered it          |

**Which accounts.** A password bootstrap generated (printed once, to a terminal or a deploy log), and
a password the administrator who promoted the account chose for it. Either signs in once, and that
session may only read its own account and change the password. A password the holder chose, and
every account that exists today, is unaffected.

**Why.** ASVS 5.0 requirement 6.4.1, Level 1: system-generated initial passwords "expire after a
short period of time or after they are initially used. These initial secrets must not be permitted
to become the long term password."
([OWASP ASVS 5.0, V6](https://github.com/OWASP/ASVS/blob/master/5.0/en/0x15-V6-Authentication.md)).
GitLab does the same for a user an administrator creates.

**Why a restricted session and not the expiry path.** An expired password is refused at sign-in and
recovered by email (M34 T34.4c). A fresh install may have no mail configured, so that path would lock
out the only owner. Here the first sign-in succeeds and says what to do next.

**BREAKING for a panel that does not know the code:** a promoted administrator's first session sees
403 on every screen. The fix on the client is to route `PASSWORD_CHANGE_REQUIRED` to the password
screen, which `passwordChangeRequired` on the login response already announces.

**A client exists? No.** As of 2026-09-28 nothing consumes this API.

### The back office holds what its modules bring (M72 T72.2, #1190)

| Surface                                                                                                                                                                               | Before                                                            | After                                                                                    |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `GET /admin/navigation`, `/admin/dashboard/widgets`, `/admin/reports`, `/admin/exports`, `/admin/imports`, `/admin/assist/actions`, `/admin/bulk/{resource}/actions`, `/admin/search` | every entry the core has, whatever ran                            | the entries of the kernel and of the modules this instance runs; byte-identical with all |
| `GET /admin/dashboard`                                                                                                                                                                | a saved tile of a missing widget dropped, silently                | `unavailable`: each such tile's key and title (additive, always present)                 |
| `GET /admin/export-schedules`                                                                                                                                                         | `404` for the whole list when one schedule's exporter was missing | that schedule left out; the rest listed                                                  |
| a scheduled export of an exporter the instance does not run                                                                                                                           | the firing failed, every time it came due                         | the run `SKIPPED`, with the reason; the schedule stays enabled                           |

**Nothing changes on an instance running every module.** Seventeen responses of the surfaces above were
captured before and after, and are byte for byte the same.

**What a disabled module's surfaces answer.** Its entries are absent, as a switched-off feature's
are (#807): a report or an exporter it owns answers as an unknown key does. A saved dashboard tile is
the exception, because the operator placed it: it is reported, and left saved, so re-enabling the
module brings it back where it was. Saving a layout replaces the saved tiles, as it always has.

**A client exists? No.** As of 2026-09-28 nothing consumes this API.

### Data a disabled module stored is kept, and reads degrade (M72 T72.3, #1191)

| Surface                                                 | Before                                                              | After                                                                                              |
| ------------------------------------------------------- | ------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `GET /admin/notifications/events`                       | every row in the table                                              | the rows of the events this instance sends, and retired ones; a disabled module's kept, not listed |
| `GET /admin/notifications/events/{key}` and its writes  | `200` for any stored row                                            | `404` for a disabled module's event, as for a key that does not exist                              |
| `GET /me/profile-fields`, `GET /admin/field-metadata/*` | a field of an unregistered type as `kind: "string"`                 | every field carries `unavailable` (additive): `true`, with `readOnly: true`, for such a field      |
| `PATCH /me/profile`, `PATCH /admin/users/{id}`          | `422` for every save while any such field existed                   | `422` only for a write to that field (`field.type_unavailable`); other writes go ahead             |
| `PATCH /me/preferences`                                 | a disabled module's answer pruned by any edit (since T72.1)         | kept                                                                                               |
| the server and the worker, at boot                      | a stored transition naming an unknown effect failed its first order | the boot refused, naming each transition and key                                                   |

**Nothing changes on an instance running every module**, except that the boot now also checks the
stored order and claim workflows. The shipped ones pass, and the admin write path already refused
an unknown key.

**Why the catalogue hides rather than lists.** A disabled module's events are not this instance's to
configure: its routes and workers are gone, and a route edited while it is off would change nothing
anybody sees. The rows are kept, so re-enabling the module finds each where the operator left it.
A retired event, one no unit defines, is still listed, as before: that is the stale row an operator
most needs to see.

**A client exists? No.** As of 2026-09-28 nothing consumes this API.

### Capabilities are the modules' too, and the role editor offers what the instance has (M72 T72.5, #1193)

| Surface                                                                      | Before                                                         | After                                                                                                                                                                            |
| ---------------------------------------------------------------------------- | -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /admin/roles/capabilities`                                              | —                                                              | **New.** The role editor's catalogue: every capability of the kernel and the enabled modules, sorted by key, with `owner`, `grantedTo` and `developerOnly`. Behind `roles.view`. |
| `GET /admin/roles`, `GET /admin/roles/{id}`, and every role write's response | every stored grant                                             | a grant of a disabled module's capability is not listed                                                                                                                          |
| `PUT /admin/roles/{id}/capabilities`                                         | the body replaced every grant                                  | the body replaces the grants this instance can list; a disabled module's are kept                                                                                                |
| `POST /admin/roles`, `PUT /admin/roles/{id}/capabilities`                    | `422 role.unknown_capability` for a key outside the vocabulary | the same, also for a capability whose module is not enabled here                                                                                                                 |
| the server, at boot                                                          | refused a route permission missing from the catalog            | also refuses a guard no capability this instance has could satisfy, naming the route and the key                                                                                 |

**Nothing changes on an instance running every module.** The catalogue lists all 57 capabilities,
every grant is listed, and every guard is reachable. The request schemas keep their enum of the
core's capabilities. An outside module's capability can be held and checked, but cannot be granted
through the API until the enum becomes the instance's (M77, when outside modules become real).

**A client exists? No.** As of 2026-09-28 nothing consumes this API.

### Each retention row names the unit that owns its table (M72 T72.7, #1195)

| Surface                                                           | Before                | After                                                                           |
| ----------------------------------------------------------------- | --------------------- | ------------------------------------------------------------------------------- |
| `GET /admin/retention`, `POST /admin/retention/dry-run`: each row | the model and its job | `owner` (additive, always present): the module that owns the table, or `kernel` |

**Additive.** A table's registries are the kernel's list and each module's declarations, and a
row now says which of them classified it, so an operator reading a purge report can tell a
module's data from the kernel's.

**A client exists? No.** As of 2026-09-29 nothing consumes this API.

### A feature switched off stops what it names, and only that (M72 T72.9, #1197)

| Surface                                                                                                                     | Before                                                   | After                                                                                                           |
| --------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `POST /me/security/2fa/setup`, `/2fa/enable`, `/webauthn/register/options`, `/webauthn/register/verify`                     | answered whatever `two_factor` said                      | `404 feature.not_found` while it is off (declared); every other 2FA route, and the sign-in challenge, unchanged |
| `GET /me/profile`, the admin sign-in response: `twoFactor.policy`                                                           | the resolved policy                                      | `off` for an account with no factor while `two_factor` is off; unchanged otherwise                              |
| `POST /me/push-devices`                                                                                                     | answered whatever `web_push_notifications` said          | `404 feature.not_found` while it is off (declared); the list and the delete unchanged                           |
| `POST /admin/notifications/channels`                                                                                        | an SMS or push channel created whatever its feature said | `400 notification.channel_kind_feature_off`, naming the kind and the feature, while it is off                   |
| `POST /admin/notifications/channels/{id}/test`, `POST /admin/notifications/events/{key}/test`                               | sent past the kill switch and every feature              | `ok: false` with `blockedBy` `feature_off` or `kill_switch` (two new values in the closed set)                  |
| `POST /admin/notifications/events/{key}/templates/{channelKind}/test-send`                                                  | sent while the event's feature was off                   | `SKIPPED`, naming the feature the event belongs to                                                              |
| `PATCH /me/profile` with `phone`                                                                                            | a change opened while SMS could not be sent              | `422 account.phone_verification_unavailable` while SMS is off or the kill switch is thrown                      |
| a notification of an event whose feature is off                                                                             | sent                                                     | dropped before a delivery is written, and logged with the event's key                                           |
| an SMS or push whose feature is off                                                                                         | sent                                                     | the delivery `SKIPPED`, `the <feature> feature is off`, as the kill switch records its own                      |
| a scheduled run whose feature is off (`exchange-rate`, `price-sample`, `watchlist-alerts`, `commerce-ops-alert`, `order-*`) | ran                                                      | returns before a query, logged; the next run after the feature is back does the work                            |

**Nothing changes on an instance with every feature on**, except the channel and event test sends,
which now honour the kill switch as an ordinary send always did (#343 AC6).

**Why 2FA off does not strip 2FA.** A switch that removed every account's second factor at once is
the first switch an attacker holding the panel would throw. Off stops new enrolment; a factor
somebody already has goes on protecting them, and stays theirs to replace and remove.

**Why a stored browser stays listed.** A push registration is data held about a person. With web
push off nothing is pushed to it, and its owner can still see it and remove it.

**`POST /admin/notifications/channels/{id}/verify` is reported too, and does not change.** It
shares the test result's schema, so `spec:diff` lists the two new `blockedBy` values against it as
well. A verify proves the credentials and sends nothing, so neither switch stops it and it never
returns either value.

**A client exists? No.** As of 2026-09-29 nothing consumes this API.

### The back-in-stock waitlist tells the people on it (#1278)

| Surface                                      | Before                                                 | After                                                                                                      |
| -------------------------------------------- | ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------- |
| `POST /inventory/waitlist`                   | `productUnitId` required; a join nothing ever honoured | `productUnitId` **or** `productEntryId`, exactly one (additive); the waiter is told when stock is for sale |
| `POST /inventory/waitlist`, 404              | "That unit of measure does not exist."                 | "That product or product unit does not exist." A draft product is answered as no product                   |
| `inventory.back_in_stock`                    | never sent                                             | sent by commerce's `waitlist-sweep`, every minute, to as many waiters as there is stock for sale           |
| a paid order for a piece somebody waited for | its buyer stayed on the list                           | the buyer (by address, or by account) leaves that unit's list in the sale's transaction                    |

**Why the product's id.** No public response carries a unit's id, so a storefront could not name
one. Until a product can have variants (#1281), a product's own unit is its only one.

**"For sale", not "in the stockroom".** A piece a cart holds, and stock at or below a unit's
stop-sell threshold, is not announced: the waiter would find a product they cannot buy.

**A client exists? No.** As of 2026-09-29 nothing consumes this API.

### An operator grants and revokes a membership (#1279)

| Surface                                                                       | Before | After                                                                             |
| ----------------------------------------------------------------------------- | ------ | --------------------------------------------------------------------------------- |
| `GET /admin/commerce/customers/{userId}/memberships`                          | none   | a customer's memberships, each with its `source` (`subscriptions.list`)           |
| `POST /admin/commerce/customers/{userId}/memberships`                         | none   | grants a plan with a required reason, optional `endsAt` (`subscriptions.process`) |
| `POST /admin/commerce/customers/{userId}/memberships/{subscriptionId}/revoke` | none   | cancels it with a required reason; the entitlements stop at once                  |

**Additive.** The service shipped with M48 and no route reached it.

**Why not `/admin/users/...`.** A module's operator surface is its own: the customer's memberships
sit beside their customer groups, under commerce's `/admin/commerce/customers/{userId}`.

**Why a POST to `/revoke`, not a DELETE.** The revoke carries a required reason, and "a client
SHOULD NOT generate content in a DELETE request" unless the origin has said it is supported
([RFC 9110 §9.3.5](https://www.rfc-editor.org/rfc/rfc9110#section-9.3.5)). The membership is not
deleted either: it is `CANCELLED` and kept as the record.

**A client exists? No.** As of 2026-09-29 nothing consumes this API.

### A unit's stock thresholds can be set, and arm what reads them (#1280)

| Surface                                         | Before | After                                                                                    |
| ----------------------------------------------- | ------ | ---------------------------------------------------------------------------------------- |
| `GET /admin/inventory/products/{entryId}/units` | none   | a product's units with their stock and thresholds (`inventory.view`)                     |
| `PATCH /admin/inventory/units/{id}/thresholds`  | none   | sets or clears `lowStockThreshold` and `stopSellThreshold` (`inventory.config`), audited |

**Additive.** The two columns were read by the low-stock alert and the stop-sell rule from M38 and
written by nothing. A stop-sell threshold above the low-stock one is a 422: the sale would stop
before anybody was warned. The list materialises the product's own unit when no sale has yet, so a
new product has a unit to set thresholds on before it is first sold; it answers 409 or 422 where
adding the product to a cart would (no default stock location, no opening-balance reason), and 404
for an entry that is not a product.

**A client exists? No.** As of 2026-09-29 nothing consumes this API.

### BREAKING: the catalogue filters on the product type's own fields, not on four it named (#1286)

| Surface                                                 | Before                                         | After                                                                                                           |
| ------------------------------------------------------- | ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `GET /catalog/products`, `GET /catalog/facets` (query)  | `color`, `material`, `condition`, and a fourth | removed, so each is a 400 as an unknown parameter; `attribute=key:value` instead, repeatable                    |
| `GET /catalog/facets` (response)                        | the same four arrays                           | removed; `attributes: [{ key, label, options: [{ value, label, count }] }]`, one per field marked `facet: true` |
| `POST` / `PATCH /admin/content-fields` (`config.facet`) | accepted and dropped in silence                | stored on a SELECT; a 422 on a MULTISELECT, inside a GROUP, or when it is not a boolean                         |

**Breaking.** The four names were one former client's catalogue written into the public contract,
the fourth an attribute of that client's alone (`neutrality:check` now refuses its name); a
shop built from the first-party recipes had a filter for a field it did not have, and a
shop with another catalogue could not filter on its own fields without a code change. A field is now
a filter because its definition says `facet: true`, the declaration Magento makes with "Use in
Layered Navigation" and a hosted commerce platform's storefront filter makes in its admin. Saleor's changelog removes
its equivalent flag (`filterableInStorefront`) in 3.24, unreleased as of this writing, because
"Saleor never read them"; this one is the filter's allow-list and the facet's dimension, so it is
read on every filtered request.

**The rules a client needs.** Two values of one key match either and different keys must all match,
which is the rule a hosted commerce platform documents for its filters: `attribute=color:black&attribute=color:brown`
is black or brown. A key the product type does not mark, or that the public may not read, is a 400
naming it, never ignored. Labels come in the reader's language (`Accept-Language`), the values never
change, and every marked field is listed even when nothing matches.

**Moving a client over:** `?color=black` becomes `?attribute=color:black`, and `facets.color` becomes
the `options` of the `attributes` entry whose `key` is `color`.

**Moving an instance over:** the `shop` recipe marks `color`, `material` and `condition`, so a shop
installed from it keeps them. An instance whose product fields were written before this change has
no field marked, and its catalogue offers no attribute filter until an operator marks each one with
`PATCH /admin/content-fields/{id}` (`config.facet: true`). There is no data migration: a migration
that marked fields by name would put the names back in the core.

**A client exists? No.** As of 2026-09-29 nothing consumes this API.

### BREAKING: the cart names the removal reason it has sent since M55 (#1302)

| Surface                                                                                                                                                                                                                                      | Before                       | After                                         |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- | --------------------------------------------- |
| `cart.removed[].reason` on the eight operations returning a cart (`GET /cart/`, `POST /cart/lines`, `DELETE /cart/lines/{productId}`, `POST` / `DELETE /cart/coupon`, `DELETE /cart/coupon/{code}`, `POST /cart/gift`, `POST /cart/reserve`) | documented `sold`, `removed` | documented `sold`, `removed`, `out_of_season` |

**Breaking on paper; nothing changes on the wire.** M55 T55.8 AC6 made the cart drop a line whose
piece is outside its sale window with the reason `out_of_season`, a word apart from `sold` because
one is gone and the other is back in June, and `sale-period.test.ts` holds it. The response schema
was never told. Fastify's serializer does not check an enum, so every response since M55 has been
able to carry `out_of_season` while the document said it never would. `spec:diff` classes the
correction `response-property-enum-value-added`: a client switching exhaustively over the
documented values breaks, and that client was already broken by what it received.

**Step 2 was tried and rejected.** The additive route keeps the two documented words and carries the
season in a new optional field. That changes what a client receives today (`sold` or `removed` where
`out_of_season` arrives now) and undoes AC6's reason for a separate word.

**What stops the next drift.** The reasons are one list, `CART_REMOVED_REASONS` in
`src/models/cart/cart.schemas.ts`, which the schema reads and the cart service's `removed` is typed
from, so a reason cannot reach the wire without reaching the document: the typecheck refuses it.

**A client exists? No.** As of 2026-09-30 nothing consumes this API.

### An entry's read on the translation surface answers its group, not a 500 (#1328)

| Surface                                                | Before                                         | After                                                                                                      |
| ------------------------------------------------------ | ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `GET /admin/i18n/translatable/entry/{id}`              | **500**: the answer was not the shape declared | 200: `enabledLocales`, `defaultLocale`, `fields: []`, and the entry's translation group under `sisterhood` |
| `GET`/`PUT /admin/i18n/translatable/{entityType}/{id}` | 200 declares no `sisterhood`                   | 200 declares an optional `sisterhood` (additive). Absent for every type translated field by field          |
| `PUT /admin/i18n/translatable/entry/{id}`              | 422 `translation.entity_type_not_translatable` | unchanged: an entry's translations are written through `/admin/content/entries/{id}/translations`          |

**Why declare it and not retire it.** The surface lists `entry` among its types (T28.9) so one client
walks every translatable type the same way, and the coverage report already answers for it. The
group is the one `GET /admin/content/entries/{id}/translations` answers, read under the same
authorisation.

**A client exists? No.** As of 2026-10-06 nothing consumes this API.

### Checkout collects where the customer is, and asks when a download has no evidence (#1324)

| Surface                                          | Before                                                     | After                                                                                                                         |
| ------------------------------------------------ | ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `POST /checkout/` body                           | no billing country                                         | optional `billingCountry`, two letters (additive)                                                                             |
| `POST /checkout/`, a basket that ships nothing   | 201, taxed at the shop's establishment (`fallback_origin`) | 201 taxed in the customer's country; **422** naming `billingCountry` when no `billingCountry`, `address` or edge country came |
| a download or service line's tax, on a new order | the shop's own rate, whatever the customer's country       | the rate of the country the evidence settles on                                                                               |

**A behaviour change the document cannot show.** The 422 arrives on a request that was accepted
before, only for a shop that has declared `tax_origin_country` and charges tax, and only when the
basket holds a download or a service and nothing says where the customer is. Step 2 (accept and tax
at the establishment) is the defect being fixed: above the Art. 59c threshold that VAT is owed in
the customer's state.

**Moving a client over:** send `billingCountry` with every checkout of a basket that ships nothing.
See `docs/upgrade-notes/released/1.0.0/downloads-taxed-where-the-customer-is.md`.

**A client exists? No.** As of 2026-10-06 nothing consumes this API.

### The tax preview counts its one address once, and shows the evidence it weighed (#1317)

| Surface                                                    | Before                                                  | After                                                                                                    |
| ---------------------------------------------------------- | ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `GET /admin/tax/resolve`, `supplyKind` `DIGITAL`/`SERVICE` | `place.reason: "digital_evidence"` on the one `country` | `digital_evidence_fallback`: one address is one item, as an order with that one address records it       |
| `GET /admin/tax/resolve` query                             | no second item                                          | optional `ipCountry`, two letters (additive): the item an edge would report                              |
| `GET /admin/tax/resolve` 200                               | no `evidence`                                           | `evidence` (additive): the items, how many agreed, `conflict`, and `satisfied`, in the order's own shape |

**No rate or treatment changes.** The country, the basis and the components are what they were; the
account of why is now the one an order gives.

**A client exists? No.** As of 2026-10-06 nothing consumes this API.

### A service supplied in person has its own place-of-supply rule (#1322)

| Surface                                 | Before                           | After                                                                                                       |
| --------------------------------------- | -------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `GET /admin/tax/resolve`, `supplyKind`  | `PHYSICAL`, `DIGITAL`, `SERVICE` | also `SERVICE_IN_PERSON` (additive)                                                                         |
| `GET /admin/tax/resolve` query          | no place of performance          | optional `performedIn`, two letters (additive), read for `SERVICE_IN_PERSON` alone                          |
| `place.reason`, there and on an order   | five values                      | also `service_supplier_establishment`, `service_customer_establishment`, `service_performed`                |
| a line kind's `supply` (the module API) | three rules                      | four: a kind a module declares `SERVICE_IN_PERSON` is taxed by Directive 2006/112/EC Art. 44, 45, 53 and 54 |

**Nothing first-party moves.** Goods, downloads and memberships name the supplies they named, and
`SERVICE` stays the rule for a service supplied at a distance (the customer's location, on evidence).
Only a kind that declares the new supply is taxed by the new rule.

**What an order passes today.** The supplier's establishment for a consumer, the customer's for a
business whose VAT id is confirmed. Where a service is performed is asked of the preview and of
`resolveTaxContext`; an order does not carry it per line yet, so a module selling admissions abroad
is taxed by the general rule until it does.

**A client exists? No.** As of 2026-10-06 nothing consumes this API.

### An invoice carries the note of each treatment it was given, citing the right provision (#1326)

| Surface                                                | Before                                                     | After                                                     |
| ------------------------------------------------------ | ---------------------------------------------------------- | --------------------------------------------------------- |
| an invoice's `taxNoteKey`, goods to an EU business     | `tax.note.reverse_charge` (Art. 196, the services article) | `tax.note.reverse_charge_goods` (the Art. 138 exemption)  |
| an invoice's `taxNoteKey`, goods leaving the union     | `tax.note.export`, stored and never printed                | `tax.note.export_goods` (the Art. 146 exemption), printed |
| an invoice's `taxNoteKey`, a service leaving the union | `tax.note.export` ("import duties…")                       | `tax.note.outside_scope`, printed                         |
| an invoice's `taxNoteKey`, an order of mixed supplies  | the goods' note only                                       | every supply's key, separated by a space                  |
| the invoice view (`GET …/invoice`)                     | `taxNoteKey`                                               | also `taxNoteKeys`, the same keys as a list (additive)    |
| the rendered invoice                                   | a note only on a reverse charge                            | every note the document stores                            |

**A client reading `taxNoteKey` as one message key** keeps working for every order of one supply.
For an order of mixed supplies read `taxNoteKeys`.

**Issued documents are not rewritten.** A document stores its key and prints that key's words, and
the words of the keys that existed (`tax.note.reverse_charge`, `tax.note.export`) have not changed.
An export invoice issued earlier now prints the note it always stored.

**A client exists? No.** As of 2026-10-06 nothing consumes this API.

### A product's units say whether they are retired (M79 T79.2)

| Endpoint                                        | Change   | Detail                                                               |
| ----------------------------------------------- | -------- | -------------------------------------------------------------------- |
| `GET /admin/inventory/products/{entryId}/units` | additive | each unit carries `retiredAt` (ISO date-time, `null` while it sells) |
| `PATCH /admin/inventory/units/{id}/thresholds`  | additive | the returned unit carries `retiredAt`                                |

A variant is retired, never deleted, so what was sold under it keeps its row. Nothing retires a unit
until the variants routes of T79.3; until then the field is `null` on every unit.

**A client exists? No.** As of 2026-10-06 nothing consumes this API.

### A product's variants are made by an operator (M79 T79.3)

| Endpoint                                         | Change   | Detail                                                                                            |
| ------------------------------------------------ | -------- | ------------------------------------------------------------------------------------------------- |
| `POST /admin/inventory/products/{entryId}/units` | new      | creates a variant; the first is the product's own unit, promoted (`inventory.config`)             |
| `PATCH /admin/inventory/units/{id}`              | new      | code, position, dimensions, sale window, counting; option values while no line names the unit     |
| `POST /admin/inventory/units/{id}/retire`        | new      | retires a variant, with a reason                                                                  |
| `GET /admin/inventory/products/{entryId}/units`  | additive | each unit carries `optionValues`, `saleFrom`, `saleTo` and its four dimensions                    |
| `GET /admin/inventory/products/{entryId}/units`  | behavior | mints the product's own unit only when the product has no unit at all                             |
| `PATCH /admin/inventory/units/{id}/thresholds`   | additive | the returned unit carries the same new fields                                                     |
| `PUT /admin/entries/{id}/prices`                 | additive | accepts `productUnitId`, one of the product's units on sale: the price is written as its override |
| `GET`, `PUT /admin/entries/{id}/prices`          | additive | each price carries `productUnitId`, `null` on the product's own                                   |

A product with a variant has no unit of its own. Until the purchase path takes a variant (T79.5), a
storefront that adds such a product to a cart is answered 409 `inventory.variant_required`; a product
without variants is sold as before.

**A client exists? No.** As of 2026-10-06 nothing consumes this API.

### An operator records stock for a unit (M79 T79.4)

| Endpoint                                     | Change   | Detail                                                                                          |
| -------------------------------------------- | -------- | ----------------------------------------------------------------------------------------------- |
| `POST /admin/inventory/units/{id}/movements` | new      | one stock movement for one unit, by a declared reason (`inventory.config`)                      |
| `PUT /admin/entries/{id}`                    | behavior | editing `availability` on a product with variants changes no unit; the product reads its units' |

A product without variants behaves as before: its edited `availability` is its unit's. The low-stock
alert no longer counts a retired unit.

**A client exists? No.** As of 2026-10-06 nothing consumes this API.

### The purchase path acts on the variant a line names (M79 T79.5)

| Endpoint                         | Change   | Detail                                                                                                       |
| -------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------ |
| `POST /cart/lines`               | additive | accepts `productUnitId`; a product sold by variant answers 422 `cart.variant_required` without it            |
| `DELETE /cart/lines/{productId}` | additive | accepts `?productUnitId=`, removing that variant's line alone                                                |
| every route returning a `Cart`   | additive | a variant's line carries `variant` (`productUnitId`, `optionValues`); `removed` and `repriced` name its unit |
| every route returning a `Cart`   | behavior | a cart may hold several lines of one product, one per variant                                                |
| `POST /checkout`                 | behavior | holds, sells and restocks each line's own unit; 409 `cart.variant_retired` for a retired variant             |
| `PUT /admin/entries/{id}/prices` | behavior | `productUnitId` names a variant; a product's own unit is a 404, since it is priced by the product            |

A product without variants is added, held and sold as before: its cart has one line, and the request
that named only the product still does, and its line reads exactly as it did. A client that keys a
cart's lines by `productId` alone must key them by `variant.productUnitId` once a shop sells by
variant.

**A client exists? No.** As of 2026-10-06 nothing consumes this API.

### The storefront reads a product's options and variants (M79 T79.6)

| Endpoint                                                     | Change   | Detail                                                                                       |
| ------------------------------------------------------------ | -------- | -------------------------------------------------------------------------------------------- |
| `GET /catalog/products/{slug}`, `GET /content/{type}/{slug}` | additive | `options` and `variants`, on a product with variants on sale; both absent otherwise          |
| `GET /catalog/products/{slug}`, `GET /content/{type}/{slug}` | behavior | `seo.jsonLd` describes a product with variants as a `ProductGroup`, each variant a `Product` |
| `GET /catalog/products`                                      | additive | a card carries `priceRange` (`minMinor`, `maxMinor`) where its variants' prices differ       |

A product without variants reads as before, key for key.

**A client exists? No.** As of 2026-10-06 nothing consumes this API.

### Variants are exported and imported (M79 T79.7)

| Endpoint                                  | Change   | Detail                                                                                            |
| ----------------------------------------- | -------- | ------------------------------------------------------------------------------------------------- |
| `POST /admin/exports/`                    | additive | the definition `catalog.units`: one row per variant (`inventory.export`)                          |
| `POST /admin/imports/` and its preview    | additive | the definition `catalog.units`: creates variants, sets position and counting (`inventory.create`) |
| `GET /admin/exports/definitions`, imports | additive | list the new definition                                                                           |

The file has one `options` column for a variant's combination, written `colour=black; size=m`, and
not a column per option: an exporter's columns are declared once, for every product type.

**A client exists? No.** As of 2026-10-06 nothing consumes this API.

### The order desk sells a product by variant (M79 IDEA-79.4, #1350)

| Endpoint                                                             | Change   | Detail                                                                                                        |
| -------------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------- |
| `POST /admin/orders/drafts` · `POST /admin/orders/drafts/{id}/lines` | additive | a line takes an optional `productUnitId`: the variant, for a product sold in several                          |
| `POST /admin/orders/drafts` · `POST /admin/orders/drafts/{id}/lines` | behavior | a product sold by variant, named without one: **422** `cart.variant_required` on `productUnitId` (it was 409) |
| `POST /admin/orders/{id}/lines`                                      | additive | takes an optional `productUnitId`                                                                             |
| `POST /admin/orders/{id}/lines`                                      | behavior | a product sold by variant, named without one: **422** before anything is written (it was 409 after the write) |
| `GET /admin/orders/drafts/lookup/pieces`                             | additive | a piece sold by variant carries `variants`: each on sale, with its code, options, availability and price      |

| `DELETE /admin/orders/{id}/lines/{lineId}` | behavior | the removed line's **sold** piece returns to stock, with its movement (it stayed sold); a service line returns none |

A unit that is another product's, unknown or retired is refused **422**
`order_desk.piece_not_sellable` on `productUnitId`. A draft is re-priced by the unit each line names,
and a line whose variant was retired or sold since is flagged `unavailableAt`, as a piece that has
gone is. A product without variants is added as before.

**A client exists? No.** As of 2026-10-07 nothing consumes this API.

### A storefront asks which variant the chosen options are (M79 IDEA-79.3, #1348)

| Endpoint                               | Change   | Detail                                                                                                 |
| -------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------ |
| `GET /catalog/products/{slug}/variant` | additive | `?option=key:value` per option → `{ variant }`: the one on sale with exactly that combination, or null |

Never a substitute: an unknown value, a retired variant or an incomplete choice answers `null`.

**A client exists? No.** As of 2026-10-07 nothing consumes this API.

### A variant option is a catalogue facet (M79 IDEA-79.1, #1346)

| Endpoint                                        | Change   | Detail                                                                                                                     |
| ----------------------------------------------- | -------- | -------------------------------------------------------------------------------------------------------------------------- |
| `POST` · `PATCH /admin/content-fields`          | behavior | a SELECT may carry `variantOption: true` and `facet: true` together (it was **422** `content.field_variant_not_facet`)     |
| `GET /catalog/products` · `GET /catalog/facets` | behavior | `attribute=<option>:<value>` matches, and counts, a product sold by variant on a variant in stock with every chosen option |

A product without variants, and a facet that is not a variant option, read as before.

**A client exists? No.** As of 2026-10-07 nothing consumes this API.

### Sixteen operations are marked experimental before 1.0 promises them (M75 T75.1, #1229)

| Endpoint                                                               | Change   | Detail                                                  |
| ---------------------------------------------------------------------- | -------- | ------------------------------------------------------- |
| `/admin/assist/*` (4 operations)                                       | breaking | `x-stability: experimental` (`api-stability-decreased`) |
| `/admin/i18n/bulk-translate/*`, `review/*`, `translation-memory/*` (9) | breaking | the same                                                |
| `GET /admin/system/extension-points`                                   | breaking | the same                                                |
| `POST /webhooks/carrier/{providerKey}`                                 | breaking | the same                                                |
| `GET /catalog/products/{slug}/variant`                                 | breaking | the same                                                |

No request or response changed. The mark is new with this change, and the base had no way to carry
it, so the gate reads each of the sixteen as a stable operation taken back to experimental, which
is the rule working as written: withdrawing a promise is a break. It is taken here, once, while
breaks are still free, so that 1.0.0 promises 765 operations and not 781. The reason for each mark
is in [`releases/1.0-surface-review.md`](releases/1.0-surface-review.md), which the owner signs.

**A client exists? No.** As of 2026-10-07 nothing consumes this API.

### A write with a cookie from a foreign origin is refused (the 1.0 security review, #1354)

| Endpoint                               | Change   | Detail                                                                                                                           |
| -------------------------------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------- |
| every `POST`, `PUT`, `PATCH`, `DELETE` | behavior | **403** `FORBIDDEN` when the request carries a cookie and an `Origin` that is neither in `CORS_ORIGIN` nor the API's own address |

CORS guards who may read an answer, and a form on another site can still post
`multipart/form-data` with the cookie when `COOKIE_SAMESITE=none`. A request with no `Origin` (a
webhook, a server, a script) or with no cookie is answered as before, and so is every read. A
browser client served from an origin `CORS_ORIGIN` lists sees no change.

**A client exists? No.** As of 2026-10-07 nothing consumes this API.

### A user's email may be null (M80 T80.16, #1382)

| Endpoint                                                                                    | Change   | Detail                              |
| ------------------------------------------------------------------------------------------- | -------- | ----------------------------------- |
| `POST /auth/otp/verify`, `POST /auth/google`, `POST /auth/password`, `GET /auth/me`         | response | `user.email` is a string or null    |
| `GET`, `PATCH /me/profile`                                                                  | response | `profile.email` is a string or null |
| `POST /admin/auth/login`, `GET`, `PATCH /admin/auth/me`                                     | response | `admin.email` is a string or null   |
| `GET /admin/me`                                                                             | response | `email` is a string or null         |
| `GET`, `POST /admin/users/`, and every `/admin/users/{id}` route that answers the user      | response | `user.email` is a string or null    |
| `GET /admin/organizations/{id}/members`, `PATCH /admin/organizations/{id}/members/{userId}` | response | the member's `email`, the same      |
| `POST /admin/orders/drafts/customers`, `GET /admin/orders/drafts/lookup/customers`          | response | the customer's `email`, the same    |

Which identifier an account must have is now the instance's setting,
`auth_required_identifiers`: `email` (the default), `phone`, or both. An instance that requires
only a phone number holds accounts with no email, so every response that carries a user's email
declares it nullable. On an instance left at the default no account lacks one and no response
changes; a typed client generated from this document has to admit the null all the same, which is
why the change is recorded as breaking.

Added beside it, and breaking nothing: `GET /auth/config` answers `requiredIdentifiers`, the
profile answers `missingIdentifiers`, `POST /admin/users/` accepts an account without an email
where the instance allows one, and `PATCH /admin/users/{id}/email` accepts `null` to remove the
address. Three keys are new: `account.email_required`, `account.phone_required` and
`account.identifier_required`.

**A client exists? No.** As of 2026-10-11 nothing consumes this API.

### A sign-in code is answered with a challenge, and registration is enforced (M80 T80.9, #1365)

| Endpoint                 | Change   | Detail                                                                                                                                                                                   |
| ------------------------ | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /auth/otp/request` | additive | accepts `{ identifier }` (an email address or a phone number); answers `challengeId`, `channel`, `codeLength`, `validForSeconds`, `resendAfterSeconds` beside `message`; new 422 and 503 |
| `POST /auth/otp/verify`  | additive | accepts `{ challengeId, code }`; `code` is four to eight digits                                                                                                                          |
| `POST /auth/otp/request` | behavior | with `auth_registration_open` off, an identifier with no account is answered as any other and sent no code                                                                               |
| `POST /auth/otp/verify`  | behavior | with `auth_registration_open` off, a first sign-in makes no account                                                                                                                      |
| `GET /auth/config`       | additive | the `otp` method names its `identifiers` and `codeLength`; its `channels` follow the instance's setting                                                                                  |

Nothing is removed: `{ email }` and `{ email, code }` are accepted as before and answer as before.
`auth_registration_open` has been described by `GET /auth/config` since 1.0 and enforced by
nothing; it is on by default, so an instance that never touched it sees no change. An instance that
turned it off was told registration was closed while it stayed open, and is now closed.

**A client exists? No.** As of 2026-10-11 nothing consumes this API.

### A channel's type is an open set, and a channel sends approved patterns (M80 T80.10, #1366)

| Endpoint                                                           | Change   | Detail                                                                                       |
| ------------------------------------------------------------------ | -------- | -------------------------------------------------------------------------------------------- |
| `GET`, `POST /admin/notifications/channels/`, `GET`, `PATCH /{id}` | response | `type` is a string, no longer one of four listed values                                      |
| `POST /admin/notifications/channels/`                              | additive | `type` may be `SMS_IPPANEL`                                                                  |
| `GET`, `PUT /admin/notifications/channels/{id}/patterns`           | additive | new: the approved patterns bound on a channel                                                |
| `DELETE /admin/notifications/channels/{id}/patterns/{patternId}`   | additive | new                                                                                          |
| `PATCH /admin/notifications/events/{key}`                          | additive | accepts `smsForm`; `isEnabled` is no longer required, and a body naming neither is still 400 |
| every response that carries an event                               | additive | `smsForm`                                                                                    |

A gateway is added by adding a provider. While the response declared `type` as a closed list, every
new gateway was a breaking change for a typed client; the second one is the last. The request still
lists the types this build has. A client shows a type it does not know by its name.

`spec:diff` also reports `minProperties` on the event's `PATCH` as newly set. Nothing a client
sends is answered differently: an empty body was refused because `isEnabled` was required, and is
refused now because one property is.

**A client exists? No.** As of 2026-10-11 nothing consumes this API.

### `payments:review` is added to the capability enums (M81 T81.8)

| Surface                                                                  | Enum                   | Rule                                 |
| ------------------------------------------------------------------------ | ---------------------- | ------------------------------------ |
| `POST /admin/auth/login` · `GET /admin/auth/me` · `PATCH /admin/auth/me` | `admin.capabilities[]` | `response-property-enum-value-added` |

One value, `payments:review`: the payments queue for a payment that is not an order's. The domain of
`admin.capabilities[]` widens by it, and a client with an exhaustive switch over that list is handed
a value it has no branch for.

**It is received from the first request after deploy.** The capability is not registered
unassigned. The system roles that hold `orders.create` hold it, because until this release
`orders.create` guarded the whole queue: `fulfillment` by its spec, and `super_admin` and
`developer`, which hold everything granted by default. The reference-data sync writes the grant on
install and on upgrade, so every holder of one of the three sees the new value at once. A custom
role is written by no upgrade and sees nothing until an operator grants it.

**The grant is correct behaviour and the label is disclosure.** A capability no role holds is a gate
nobody can pass, and here that would mean nobody could confirm a wallet top-up's receipt. The break
is in the enum's domain and in what those three roles' sessions carry; nothing a client sends is
answered differently.

The same value on the REQUEST enums of `POST /admin/roles` and `PUT /admin/roles/{id}/capabilities`
is not breaking, and is what lets an operator grant it to a custom role.

**Why it could not be made additive.** The reasoning of the earlier capability rows holds:
`capabilities[]` is the one answer to "what may this operator do", and a second field beside it would
be two sources for one fact. It was first written as a capability the payments module declares for
itself, outside this enum, which kept `spec:diff` quiet and was worse: the role editor listed it and
could not grant it, and a holder's session carried a value the published enum did not name.

**A client exists? No.** As of 2026-10-12 nothing consumes this API.

### `wallet_deposits:view` is added to the capability enums (M81 T81.10)

| Surface                                                                  | Enum                   | Rule                                 |
| ------------------------------------------------------------------------ | ---------------------- | ------------------------------------ |
| `POST /admin/auth/login` · `GET /admin/auth/me` · `PATCH /admin/auth/me` | `admin.capabilities[]` | `response-property-enum-value-added` |

One value, `wallet_deposits:view`: reading the deposits of every wallet
(`GET /admin/wallet/deposits`, `GET /admin/wallet/deposits/{id}`). The domain of
`admin.capabilities[]` widens by it, and a client with an exhaustive switch over that list could be
handed a value it has no branch for.

**Nobody receives it by the upgrade.** It is registered unassigned (`UNASSIGNED_BY_DEFAULT`), as
the narrow tier is: no system role holds it, no migration and no reference data grants it, and so
no session carries the new value until an operator grants it to a role. What changes on deploy is
the enum's domain, and nothing any deployed client is answered.

**The list is reachable all the same.** The permissions behind the capability, `wallet_deposits.list`
and `wallet_deposits.view`, are also named read-only by `users:manage` and `users:read`, the two
capabilities that hold `users.view`: whoever could read a wallet one at a time can read the list.
Those sessions carry the capabilities they carried before; their `capabilities[]` does not change.
The capability exists to be the whole grant of a role that reads deposits and may not open the
accounts behind them.

The same value on the REQUEST enums of `POST /admin/roles` and `PUT /admin/roles/{id}/capabilities`
(with its `@own` and `@all_orgs` forms, and `maxItems` one higher) is not breaking, and is what lets
an operator grant it.

**Why it could not be made additive.** The reasoning of the earlier capability rows holds:
`capabilities[]` is the one answer to "what may this operator do", and a second field beside it
would be two sources for one fact. Leaving the capability out and guarding the list by `users.view`
alone was the other way to keep `spec:diff` quiet, and was refused for what it costs: a desk that
answers "where is my top-up" would have to hold the right to read every account.

**A client exists? No.** As of 2026-10-12 nothing consumes this API.

### `users:merge` is added to the capability enums (M81 T81.12)

| Surface                                                                  | Enum                   | Rule                                 |
| ------------------------------------------------------------------------ | ---------------------- | ------------------------------------ |
| `POST /admin/auth/login` · `GET /admin/auth/me` · `PATCH /admin/auth/me` | `admin.capabilities[]` | `response-property-enum-value-added` |

One value, `users:merge`: merging two accounts into one (`POST /admin/users/{id}/absorb`). The
domain of `admin.capabilities[]` widens by it, and a client with an exhaustive switch over that list
could be handed a value it has no branch for.

**Nobody receives it by the upgrade.** It is registered unassigned (`UNASSIGNED_BY_DEFAULT`): no
system role holds it, no migration and no reference data grants it, and so no session carries the
new value until an operator grants it to a role. What changes on deploy is the enum's domain, and
nothing any deployed client is answered.

**Nothing else reaches it.** The permission behind the capability, `user_merges.create`, is named by
no other capability. `users:manage` covers `users.*` by its shape, which is why the merge is a
resource of its own and not an action of `users`: as one, every holder of `users:manage` would have
been handed an act that moves a person's orders and balance and is never undone.

The same value on the REQUEST enums of `POST /admin/roles` and `PUT /admin/roles/{id}/capabilities`
(with its `@own` and `@all_orgs` forms, and `maxItems` one higher) is not breaking, and is what lets
an operator grant it.

**Why it could not be made additive.** The reasoning of the earlier capability rows holds:
`capabilities[]` is the one answer to "what may this operator do", and a second field beside it
would be two sources for one fact. Guarding the route by `users.edit` or `users.destroy` was the way
to keep `spec:diff` quiet, and was refused for what it costs: the specification gives the act to the
super-admin alone, and an irreversible merge would have been everybody's who may deactivate an
account.

**A client exists? No.** As of 2026-10-13 nothing consumes this API.

### A gateway's confirmation says how much (M81 T81.8)

| Endpoint                               | Change   | Detail                                                                                                                                            |
| -------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /webhooks/payment/{providerKey}` | behavior | a confirmation (`status` `confirmed`, `succeeded` or `paid`) settles only when it carries `amountMinor` and `currencyCode` equal to the attempt's |
| `POST /webhooks/stripe`                | behavior | `payment_intent.succeeded` settles only when `amount_received` and `currency` are the attempt's, or what the order still owes                     |

**`spec:diff` cannot see this one.** The generic webhook's body was never described field by field,
and the answer is `202` in both cases: the signature verified. What changes is what happens next.
Until this release a signed `{ providerRef, status: "confirmed" }` settled the payment whatever it
was for. Now a confirmation without an amount, or naming another amount or currency, settles
nothing: the attempt keeps its status, is marked `payments.amount_mismatch`, and the operators are
told once. `failed` and `cancelled` need no amount.

A gateway integration that posts to the generic webhook must send both fields before the upgrade;
the upgrade note `payable-kinds` says so with `action: required`. Stripe sends its amount in every
event, and ZarinPal is verified for the payment's own amount, so neither is affected.

**Why it could not be made additive.** Accepting a confirmation that says nothing about the amount
is the defect: a gateway that confirms one unit of a currency against an attempt for ten million has
not confirmed the attempt. A switch that kept the old behaviour would keep the defect behind a
setting.

**A client exists? No.** As of 2026-10-12 no gateway integration posts to the generic webhook: no
built-in provider uses it.

### `service_clients:manage` is added to the capability enums (M81 T81.13)

| Surface                                                                  | Enum                   | Rule                                 |
| ------------------------------------------------------------------------ | ---------------------- | ------------------------------------ |
| `POST /admin/auth/login` · `GET /admin/auth/me` · `PATCH /admin/auth/me` | `admin.capabilities[]` | `response-property-enum-value-added` |

One value, `service_clients:manage`: the outside services that call with a key of their own, their
scopes and their keys (`/admin/service-clients`). The domain of `admin.capabilities[]` widens by it,
and a client with an exhaustive switch over that list is handed a value it has no branch for.

**It is received from the first request after deploy, by two roles.** The capability is not
registered unassigned: the specification gives it to `developer` and `super_admin`, and those are
the two system roles that hold everything granted by default. The reference-data sync writes the
grant on install and on upgrade, so a holder of either sees the new value at once. No operational
role (`editor`, `fulfillment`, `support`) holds it, and a custom role is written by no upgrade.

**Nothing else reaches it.** The permissions behind it, `service_clients.view`, `.list`, `.create`
and `.edit`, are named by no other capability. It is not `settings:manage`, which would hand whoever
edits a footer the means to mint a credential, and not `users:manage`: a client is not an account.

**The grant is correct behaviour and the label is disclosure.** A capability no role holds is a gate
nobody can pass, and here that would mean nobody could issue or revoke a key. Holding it is not
enough to change anything: every write also asks for a fresh step-up.

The same value on the REQUEST enums of `POST /admin/roles` and `PUT /admin/roles/{id}/capabilities`
(with its `@own` and `@all_orgs` forms, and `maxItems` one higher) is not breaking, and is what lets
an operator grant it to a custom role.

**Why it could not be made additive.** The reasoning of the earlier capability rows holds:
`capabilities[]` is the one answer to "what may this operator do", and a second field beside it
would be two sources for one fact. Guarding the routes by an existing permission was the way to keep
`spec:diff` quiet, and was refused for what it costs: there is no existing permission whose holders
should all be able to issue a credential for this API.

**A client exists? No.** As of 2026-10-13 nothing consumes this API.

### `broadcasts:manage` is added to the capability enums (M81 T81.17)

| Surface                                                                  | Enum                   | Rule                                 |
| ------------------------------------------------------------------------ | ---------------------- | ------------------------------------ |
| `POST /admin/auth/login` · `GET /admin/auth/me` · `PATCH /admin/auth/me` | `admin.capabilities[]` | `response-property-enum-value-added` |

One value, `broadcasts:manage`: one message an operator sends to an audience of accounts
(`/admin/broadcasts`). The domain of `admin.capabilities[]` widens by it, and a client with an
exhaustive switch over that list is handed a value it has no branch for.

**It is received from the first request after deploy, by two roles.** The specification gives it to
the super-admin, and `super_admin` and `developer` are the two system roles that hold everything
granted by default. The reference-data sync writes the grant on install and on upgrade. No
operational role (`editor`, `fulfillment`, `support`) holds it, and a custom role is written by no
upgrade.

**Nothing else reaches it.** The permissions behind it, `broadcasts.view`, `.list`, `.create`,
`.edit` and `.process`, are named by no other capability. It is not `notifications:manage`, which
configures how the instance speaks when something happens, nor `notifications:author`, which writes
that copy: neither is the decision to address every account, through a channel that may bill for
each.

**The grant is correct behaviour and the label is disclosure.** A capability no role holds is a gate
nobody can pass. Holding it is not enough to send: a send also asks for a fresh step-up.

The same value on the REQUEST enums of `POST /admin/roles` and `PUT /admin/roles/{id}/capabilities`
(with its `@own` and `@all_orgs` forms, and `maxItems` one higher) is not breaking, and is what lets
an operator grant it to a custom role.

**Why it could not be made additive.** The reasoning of the earlier capability rows holds:
`capabilities[]` is the one answer to "what may this operator do". Guarding the routes by
`notifications:manage` would have kept `spec:diff` quiet, and was refused for what it costs: every
operator who may edit a template would be able to write to every account.

**A client exists? No.** As of 2026-10-13 nothing consumes this API.

### `realtime:view` is added to the capability enums (M81 T81.4)

| Surface                                                                  | Enum                   | Rule                                 |
| ------------------------------------------------------------------------ | ---------------------- | ------------------------------------ |
| `POST /admin/auth/login` · `GET /admin/auth/me` · `PATCH /admin/auth/me` | `admin.capabilities[]` | `response-property-enum-value-added` |

One value, `realtime:view`: what the live connections are doing, per process (`GET
/admin/realtime`, and the dashboard tile `kernel.realtime`). The domain of `admin.capabilities[]`
widens by it, and a client with an exhaustive switch over that list is handed a value it has no
branch for.

**It is received from the first request after deploy, by two roles.** The specification gives it to
`developer` and `super_admin`, the two system roles that hold everything granted by default. The
reference-data sync writes the grant on install and on upgrade. No operational role (`editor`,
`fulfillment`, `support`) holds it, and a custom role is written by no upgrade.

**Nothing else reaches it.** The one permission behind it, `realtime.view`, is named by no other
capability. It is not `settings:manage`: the answer names the hosts and process ids of the
deployment, which whoever edits a footer has no business with. It is not `instance:manage` either,
which the super-admin is denied: the person who runs the instance is the one asked why the streams
are slow.

**The grant is correct behaviour and the label is disclosure.** A capability no role holds is a gate
nobody can pass. It reads counts and settings and changes nothing: the ceilings themselves are
settings, behind `settings:manage` as every setting is.

The same value on the REQUEST enums of `POST /admin/roles` and `PUT /admin/roles/{id}/capabilities`
(with its `@own` and `@all_orgs` forms, and `maxItems` one higher) is not breaking, and is what lets
an operator grant it to a custom role.

**Why it could not be made additive.** The reasoning of the earlier capability rows holds:
`capabilities[]` is the one answer to "what may this operator do". Guarding the route by an existing
permission would have kept `spec:diff` quiet, and there is none whose holders are exactly the people
who should read the deployment's shape.

**A client exists? No.** As of 2026-10-13 nothing consumes this API.

### `chat` is added to the channel-kind enums (M81 T81.15)

| Surface                                                                                                                   | Enum                              | Rule                                 |
| ------------------------------------------------------------------------------------------------------------------------- | --------------------------------- | ------------------------------------ |
| `GET` · `POST /admin/notifications/channels/` · `GET` · `PATCH /admin/notifications/channels/{id}`                        | `kind`                            | `response-property-enum-value-added` |
| `GET /admin/notifications/events/` · every route under `/admin/notifications/events/{key}` that answers the event (seven) | `channels[].channelKind`          | `response-property-enum-value-added` |
| `GET` · `PUT /admin/notifications/events/{key}/templates/{channelKind}` · `POST …/reset`                                  | `channelKind`                     | `response-property-enum-value-added` |
| `GET` · `PATCH /me/notification-preferences`                                                                              | `groups[].channels[].channelKind` | `response-property-enum-value-added` |
| `POST /admin/notifications/events/{key}/templates/{channelKind}/preview`                                                  | `shape`                           | `response-property-enum-value-added` |

One value, `chat`: a message in a conversation with a bot
([`notification-channel-providers.md`](notification-channel-providers.md)). Seventeen lines of
`spec:diff`, one cause: sixteen name the kind, and the preview names the shape a chat template renders
to. The kinds are a closed list on purpose (templates, consent, preferences and
reports are total over it), so a fifth kind widens every response that names one, and a client with
an exhaustive switch over a kind could be handed a value it has no branch for.

**Who is answered it on deploy.** `GET /me/notification-preferences` lists a kind for a group only
where an event of the group declares the kind, and no event the core ships declares `chat`; the
other surfaces answer it for a channel, a route or a template of the kind, which exist only after an
operator makes one, and a channel of the kind can be made only where a module that brings a chat
provider is composed and the feature `chat_notifications` (off by default) is on. So an instance
that composes no such module is answered what it was answered before.

The same value on the REQUEST side (the `channelKind` path parameter of the route and template
endpoints, `preferences[].channelKind`) is not breaking.

**Why it could not be made additive.** The kind is the one field that says what a message is, and
it is the same field on every surface. A second field for "kinds added later" would be two sources
for one fact; an open string would give up the exhaustive check the list exists for. Kinds are
added rarely (this is the first since M41), and each is an owner decision recorded here.

**A client exists? No.** As of 2026-10-12 nothing consumes this API.

The request body of `POST /admin/notifications/channels/` no longer limits `type` to the six types
the kernel ships: a type is held to the providers composed on the instance, a module's among them,
and one that no unit declares is still answered `400 notification.channel_type_unregistered`. That
loosens a request and breaks nobody.

### A payment that arrived is confirmed, or kept for an operator (M81 review P1 to P6)

| Endpoint                                                                                             | Change   | Detail                                                                                                                                                                                                            |
| ---------------------------------------------------------------------------------------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /webhooks/stripe`                                                                              | behavior | `payment_intent.payment_failed` no longer closes the payment: it stays `PENDING`. `payment_intent.canceled`, ignored until now, closes it (`CANCELLED`) (review P1)                                               |
| `GET /payments/return/{providerKey}` · `GET /checkout/return/{providerKey}`                          | behavior | a gateway's confirmation for an attempt that was `FAILED` or `CANCELLED` confirms it (`status=paid`); a confirmation that was not applied answers `status=failed`, where it answered `paid` (review P2)           |
| `POST /webhooks/payment/{providerKey}` · `POST /webhooks/stripe` · `POST /webhooks/chat/{channelId}` | behavior | the same confirmation, on a closed attempt, confirms it; for a record already paid it leaves the attempt `CONFIRMED` with `opsFlag: payments.not_applied` (review P2)                                             |
| `GET /admin/payments/transactions` · `GET /me/payments`                                              | behavior | an attempt can be read `CONFIRMED` after it was read `FAILED` or `CANCELLED`; `opsFlag` has a new value, `payments.not_applied` (an open string, not an enum) (review P2)                                         |
| `POST /webhooks/payment/{providerKey}`                                                               | behavior | a callback naming an attempt that was started through another provider settles nothing; it settled it (review P5)                                                                                                 |
| `POST /admin/payments/transactions/{id}/confirm`                                                     | behavior | confirming an attempt that is already `CONFIRMED` still answers `200`; where the order's move to paid had failed it now makes it (review P6)                                                                      |
| `GET /admin/notifications/events/`                                                                   | additive | a new event, `payments.needs_review`, for the operators (review P2)                                                                                                                                               |
| `GET /payments/return/{providerKey}` · `GET /checkout/return/{providerKey}`                          | behavior | a confirmation the record's own rule refuses (a wallet at its ceiling) answers the return's `failed`, where it answered `422 wallet.amount_too_large`; the attempt is marked `payments.apply_refused` (review P4) |
| `POST /webhooks/chat/{channelId}`                                                                    | behavior | a paid notice whose charge id already paid another attempt settles nothing; the attempt is marked `payments.charge_reused` (review P3)                                                                            |

**`spec:diff` cannot see these.** No schema changes: the answers are the statuses they were, and what
changes is which status a payment is left in, read afterwards on `GET /admin/payments/transactions`
and `GET /me/payments`.

**The decline (P1).** A Stripe PaymentIntent survives a declined card and is paid with another one.
Marking the payment `FAILED` on the decline made the confirmation that followed settle nothing: the
card was charged and the order stayed unpaid. A client that listed payments by `status=FAILED` to
find declined cards finds them `PENDING` now, and the decline in the order's history
(`payment_failed`), where it was already written. The Stripe endpoint must be subscribed to
`payment_intent.canceled` (the upgrade note `stripe-decline-leaves-a-payment-open`, `action:
required`).

**A closed payment that is paid (P2).** A terminal status was final for every reader. It is final
for `CONFIRMED` only: a gateway's (or a relay's) confirmation for the attempt's own amount moves a
`FAILED` or `CANCELLED` attempt to `CONFIRMED`, because the gateway holding the money is a fact no
earlier closure undoes. A client that cached "this payment is cancelled" and offered the payer a new
payment must read the payment again before it does. An operator's confirmation of a refused attempt
is still `409 payment.not_confirmable`.

**Confirmed and not applied (P2).** A confirmation for a record that another payment had already
paid used to answer the browser `status=paid`, and nothing recorded that the money bought nothing.
It answers `status=failed`, the attempt is `CONFIRMED` with `opsFlag: payments.not_applied`, and the
operators are sent `payments.needs_review`. `status` on the return is the enum it was
(`paid`, `failed`, `cancelled`).

**A refusal at the ledger (P4).** A browser was handed the ledger's `422` as JSON at the end of a
payment. It is sent on like every other return (`303` with `status=failed` on
`/payments/return`, `{ status: "failed" }` on `/checkout/return`), and the attempt is marked and
the operators told. The webhooks still answer the refusal's own status, on purpose: that is what
makes the gateway deliver again.

**One charge, one payment (P3).** A messenger's notice names its charge, and one charge now
confirms one attempt per provider (a unique index on a new column,
`payment_transactions.provider_charge_id`; the upgrade note `payment-charge-ids`). The webhook's
answer is the 200 it was; the update is kept with the reason, as a notice for another amount is.
`opsFlag` gains `payments.charge_reused` and `payments.second_charge`.

**Whose attempt (P5).** The generic webhook found an attempt by its reference alone, so a callback
signed for one provider settled an attempt of another. The answer is still `202`. A gateway
integration that posted its callbacks to another provider's URL must post them to its own.

**A confirmation delivered again (P6).** A redelivered confirmation, and a second press of confirm at
the queue, changed nothing. They still change nothing for a payment whose order moved; for one
whose order's move to paid threw after the payment was confirmed
(`opsFlag: payments.follow_up_failed`) they make that move, once. The webhook that first met the
failure answered `5xx` and still does.

**Why it could not be made additive.** The old answer is the defect: there is no reading of "this
payment failed" that is true while the gateway can still collect it, and none of "paid" that is true
for money that bought nothing.

**A client exists? No.** As of 2026-10-13 nothing consumes this API.

### Engagement: forms, newsletter, moderation, leads' files and the language a read assumes (#15 F-087, F-191–F-193, F-220–F-223; #17 F-257)

Additive unless stated. As of this change nothing consumes this API.

**A form that names its trap after a question is refused (F-191).** `POST /admin/forms/` and
`PATCH /admin/forms/{id}` answer `422 VALIDATION_FAILED` naming `honeypotKey`
(`form.honeypot_is_a_question`) when the trap has the key of one of the form's questions, counted over the
resulting set of questions. A form stored with the clash before cannot be saved again until the trap or the
question changes. Clients that sent such a pair now get the `422` where they got a `201`.

**A question that a form has keeps its key (F-193).** `PATCH /admin/form-fields/{id}` with another `key`
answers `409 CONFLICT` (`form.field_key_in_use`) while any form has the question. A client that renamed
questions in place must change the `label`, or take the question off its forms first. A request that
repeats the current key is unchanged.

**A form is deleted only while it has no lead (F-192).** `DELETE /admin/forms/{id}` still answers `409`
(`form.form_has_submissions`) for a form with leads; the check and the delete now happen under a lock on the
form, so a lead being written at that moment is refused for rather than deleted with the form.

**A lead's files can be opened (F-222).** `GET /admin/submissions/{id}` gains `file` on every FILE answer
(`assetId`, `name`, `mimeType`, `sizeBytes`, `downloadUrl`; `null` when the asset is gone) and
`GET /admin/submissions/{id}/files/{assetId}` streams the file as an attachment (`submissions.view`, the lead's
organisation, the asset must be one of the lead's own answers, the scan verdict applies, `404` otherwise).
The seeded upload policy `form_file` is now **private**: the public `/media/{id}` answers `404` for files
visitors attach. The response of the visitor's upload (`POST /forms/{slug}/upload/{fieldKey}`) still carries
`url`; for a private file it is not served. Existing instances keep their stored policy and their files.

**Answers to a review are shown (F-220).** `GET /content/{typeKey}/{slug}/reviews` gains `replies` on a
review that has approved, public answers, shaped as a comment's replies. A client that renders only
`items` ignores it.

**An organisation's moderation limits apply (F-221).** The report threshold, banned words and link limit
resolve with the organisation of the post or entry. An instance that had set an organisation override sees it
take effect.

**Newsletter (F-087, F-223).** Subscribing again keeps the unsubscribe link of earlier mails working, and the
confirmation mail is sent for every request that issues a link. The address-only delivery key was also the only
per-address throttle on this mail: the IP limiter on `POST /newsletter/subscribe` is now what stops repeated mail
to an address.

**The language a read assumes (F-257).** Where a read, a search or a write took no `locale`, it assumed `en`;
it now assumes the instance's default language. On an instance whose default is `en` nothing changes. The
sweep covers the page, specs, compare, breadcrumb, reverse, preview, case form and case opening, the comment,
review and attachment calls, the lead album request and download, the unified search, the catalogue's product,
brand and collection pages, the panel's entry list `q`, the panel's global search (now every enabled language),
the entry create default and the entries importer's default. Left as they were, on purpose: display
fallbacks (translated names and labels, notification copy, currency and settings reads), the cart's and shipping's
locale (#12), `inventory/waitlist` and the repository's create default.

**Why it could not be made additive.** The old answers are the defects: a `201` for a form that threw its answers
away, and a `404` for every read of an instance without English.

**A client exists? No.** As of 2026-12-21 nothing consumes this API.

### Acting on an operator's account takes rank (M81 T81.20, M81 review A1, #1418)

| Endpoint                                                                                       | Change   | Detail                                                                                                                                                    |
| ---------------------------------------------------------------------------------------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PATCH /admin/users/{id}/email`                                                                | behavior | **403** `role.cannot_act_on_role_at_or_above_your_level` when the account holds a role the caller does not outrank; it answered 200 and moved the address |
| `PATCH /admin/users/{id}`                                                                      | behavior | the same 403 when the request changes the phone of such an account; a request that leaves the phone as it is answers as before                            |
| `POST /admin/users/{id}/sessions/revoke-all` · `DELETE /admin/users/{id}/sessions/{sessionId}` | behavior | the same 403 for such an account; it answered 200 and ended the sessions                                                                                  |
| `DELETE /admin/users/{id}`                                                                     | behavior | the same 403 for such an account; it answered 204 and erased it                                                                                           |
| `POST /admin/bulk/users` (`delete`)                                                            | behavior | the row of such an account fails with `errorKey: role.cannot_act_on_role_at_or_above_your_level`; the batch still answers 200 and the other rows run      |

**`spec:diff` cannot see these.** Every one of the routes already declared a 403 (the permission
gate's); only the descriptions change. The rule is the one `POST /admin/users/{id}/deactivate` and
`/activate` took in T81.20: strict, by `Role.level`, over every live role the account holds.

**Who is refused.** An operator acting on an account that holds a role at or above their own level.
An account that holds no role is anybody's who holds the permission, as before; the caller's own
account is not compared on the email, the phone and the sessions; `409 user.no_self_delete`,
`409 user.last_admin` and `409 user.last_instance_admin` answer as they did.

**Why it could not be made additive.** The old answer is the defect: a support operator moved the
owner's address to their own with `markVerified` and signed in as the owner.

**A client exists? No.** As of 2026-10-13 nothing consumes this API. The upgrade note is
`acting-on-an-operators-account-takes-rank`.

### A bot channel's webhook secret is the system's to write (M81 review A2)

| Endpoint                                                                                                           | Change   | Detail                                                                                                                                                               |
| ------------------------------------------------------------------------------------------------------------------ | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /admin/notifications/channels` · `PATCH /admin/notifications/channels/{id}`                                  | behavior | **422** `VALIDATION_FAILED`, `details.fields.<name>` = `validation.system_owned`, when `config` would change a field its provider marks `systemOwned`; it was stored |
| `PATCH /admin/notifications/channels/{id}`                                                                         | behavior | changing `dialect` of a `CHAT_BOT_API` channel no longer asks for `webhookSecret` again: it and `webhookUrl` are dropped                                             |
| `GET /admin/notifications/channels` · `GET /admin/notifications/channels/{id}` (and the answers of the two writes) | additive | `configFields[].systemOwned`, a boolean, present where true                                                                                                          |
| `POST /webhooks/chat/{channelId}` · `POST /webhooks/chat/{channelId}/{proof}`                                      | behavior | an update whose `chat.type` is `private` and whose `chat.id` is not the sender's id is no longer handled as the sender's own chat                                    |

**Which fields.** `webhookSecret` and `webhookUrl` of a `CHAT_BOT_API` channel, and nothing else as
shipped (Twilio's `webhookSecret` is the operator's to type and stays so). They are written by
`quarkino chat:webhook:set`.

**What is still accepted.** A request that leaves the fields out, and one that sends back what the
masked read gave (`webhookUrl` as stored; `webhookSecret: ""`, which has always meant "leave the
stored one alone").

**Why it could not be made additive.** Accepting the value is the defect: whoever chooses the secret
a messenger must return can return it themselves, with any sender's id in the update.

**A client exists? No.** As of 2026-10-13 nothing consumes this API, and the `chat_bots` module is
new in this release: no released version accepted the field.

### A merge tells the surviving account (M81 review A3)

| Endpoint                           | Change   | Detail                                                                                                                               |
| ---------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /admin/notifications/events/` | additive | a new event, `account.absorbed_another`, in the group `account_security`                                                             |
| `POST /admin/users/{id}/absorb`    | behavior | the answer is the one it was; the surviving account is now sent `account.absorbed_another` when the merge commits (`absorbed: true`) |
| `GET /me/notification-preferences` | additive | the mandatory group `account_security` counts one more event; nothing a person can switch                                            |

No answer of an HTTP route changes shape or status. What changes without a route is
`identityApi.attachVerifiedPhone(…, { absorb: true })`, a module's call: where the account holding
the number has a second factor it answers `held_by_other` and merges nothing, where it merged.

**A client exists? No.** As of 2026-10-13 nothing consumes this API.

### A session hand-off is not exchanged for an account that holds a role (M81 review A5)

| Endpoint             | Change   | Detail                                                                                                                                                      |
| -------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /auth/handoff` | behavior | **401** `auth.handoff_invalid` for a code of an account whose `role` is not `CUSTOMER` or that has a role assignment; it answered 200, or the 2FA challenge |

**`spec:diff` cannot see this.** The 401 was declared; no schema changes. A module is refused
earlier, at `identityApi.createSessionHandoff` (`identity.handoff_role_holder`, 403), so a code of
such an account exists only where the role was granted after the code was issued.

**Why it could not be made additive.** The old answer is the defect put to the owner: a link in a
chat history opened the back office.

**A client exists? No.** As of 2026-10-13 nothing consumes this API, and the route is new in this
release (`experimental`): no released version answered otherwise.

### An outside identity makes no account while registration is closed (M81 review Q1)

| Surface               | Change   | Detail                                                                                                                                                                                |
| --------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `identityApi.signIn`  | behavior | with `auth_registration_open` off, a new subject of a listed provider is refused 403 `identity.account_creation_closed` and no account is made; it made one. A known subject signs in |
| the chat-bots webhook | none     | `POST /webhooks/chat/{channelId}` and `/webhooks/chat/{channelId}/{secret}` answer the messenger as before; what a stranger is told is the composed handler's                         |

**`spec:diff` cannot see this.** No HTTP route calls `identityApi.signIn`; it is the module API,
and the caller it changes an answer for is a module's handler. The key is one that handler already
had to read (a provider an operator did not list).

**Why it could not be made additive.** The old answer is the defect put to the owner: an operator
who closed registration and listed a messenger had an open door. `auth_registration_open` is on by
default, so an instance that never touched it sees no change.

**A client exists? No.** As of 2026-10-14 nothing consumes this API, and `identityApi` is new in
this release.

### Removing a password tells the account (M81 review Q4)

| Endpoint                           | Change   | Detail                                                                                                                  |
| ---------------------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------- |
| `GET /admin/notifications/events/` | additive | a new event, `account.password_removed`, in the group `account_security`                                                |
| `DELETE /me/security/password`     | behavior | the answer is the one it was; a removal that happened now sends the account `account.password_removed`. No session ends |
| `GET /me/notification-preferences` | additive | the mandatory group `account_security` counts one more event; nothing a person can switch                               |

No answer of an HTTP route changes shape or status. The built-in copy is English; a template in
another language is the instance's to write, as for every event.

**A client exists? No.** As of 2026-10-14 nothing consumes this API, and the route is new in this
release.

### The minimum length of a password can only be raised (M81 review Q5)

| Endpoint                                              | Change   | Detail                                                                                                                               |
| ----------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `POST /admin/settings`, `PATCH /admin/settings/{key}` | behavior | `auth_password_min_length` under 8 or over 256, or above the saved `auth_password_max_length`, is 422 `settings.value_out_of_bounds` |
| `GET /auth/config`                                    | behavior | `passwordPolicy.minLength` is never below 8, whatever the row holds; it answered a row's value from 1                                |

**Why it could not be made additive.** A minimum below eight was accepted and enforced: the owner's
answer is that the default of eight stays and is a floor. A row already below eight is read as
eight from the first request after deploy, so a password of fewer than eight characters is refused
where it was accepted. One already set still signs in: the policy holds a password where it is
written, not where it is used.

**A client exists? No.** As of 2026-10-14 nothing reads the setting but the back office's own
settings page.

### A broadcast to every account is a broadcast to every customer (M81 review Q7)

| Endpoint                                                                      | Change   | Detail                                                                                                                                         |
| ----------------------------------------------------------------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /admin/broadcasts/{id}/send`                                            | behavior | the audiences `all_users` and `with_identity` leave out every account that holds a role (a role other than `CUSTOMER`, or any role assignment) |
| `POST /admin/broadcasts/{id}/preview`                                         | behavior | `estimate.recipients` of those two audiences counts no operator's account                                                                      |
| `GET /admin/broadcasts/`, `GET /admin/broadcasts/{id}`, and every draft write | behavior | `all_users` is labelled `Every customer` where it was `Every account`; both audiences' descriptions say who is left out                        |

**Why it could not be made additive.** Who an audience reaches is its meaning, and the old meaning
is what the owner changed: an announcement to everybody reached the operators too. A second key
beside `all_users` would have left the old one in every operator's list, doing the thing the owner
ruled out. `with_identity` follows it so that it stays a narrowing of `all_users`, which the owner
did not name and is decided here.

**`spec:diff` cannot see this.** No path, field or enum moves: a label is a value.

**A client exists? No.** As of 2026-10-14 nothing consumes this API, and the routes are new in
this release.

### A broadcast keeps the counts it ended with (M81 review Q8)

| Endpoint                                                                                                                                                                                    | Change   | Detail                                                                                                        |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------- |
| `GET /admin/broadcasts/`, `GET /admin/broadcasts/{id}`, `POST /admin/broadcasts/`, `PATCH /admin/broadcasts/{id}`, `POST /admin/broadcasts/{id}/send`, `POST /admin/broadcasts/{id}/cancel` | additive | `broadcast.counts.final`, required: `true` where the counts are the ones the broadcast ended with, kept on it |
| `GET /admin/broadcasts/`, `GET /admin/broadcasts/{id}`                                                                                                                                      | behavior | a broadcast that ended reads the counts it ended with after its deliveries are purged; it read as five zeroes |

A required field added to an answer breaks no reader, and the counts of a broadcast that has not
ended are read as they were. The meaning that changes is the one the owner asked for: the counts
of an old broadcast no longer go with its deliveries.

**A client exists? No.** As of 2026-10-14 nothing consumes this API, and the routes are new in
this release.

### A customers file names an account by its phone, and the users CSV carries it (#1383)

| Endpoint                                       | Change    | Detail                                                                                     |
| ---------------------------------------------- | --------- | ------------------------------------------------------------------------------------------ |
| `GET /admin/users/export`                      | additive  | a last column, `phone`; every earlier column is where it was                               |
| `GET /admin/imports/`                          | behaviour | `people.customers` answers `matchColumns: ["email", "phone"]`                              |
| a `people.customers` import, preview and apply | behaviour | a row with no email is matched, and created, by its phone                                  |
| the same                                       | behaviour | a phone is stored as E.164; one that is not a complete number is refused (`invalid_phone`) |

No shape changes, so `spec:diff` is silent. A row that has an email is read as it was. A row that
has none was refused (`invalid_email`) and is now the account holding its phone number, or a new
account where the instance requires no email of one; with neither it is refused as
`transfer.import.customer.identifier_missing`, and a new account lacking a required email as
`transfer.import.customer.email_required`.

The phone is the one change a file of an instance that requires an email can meet. The import was
the only door that stored `users.phone` as it was typed; it now holds it to E.164 as the others do,
completes a national number with `auth_default_calling_code`, and refuses a number it cannot
complete, which it used to store. A number already stored that way and exported unchanged is left
alone.

A customers file carries the Email column, the Phone column or both, where it had to carry both.
With neither it is refused before a row is read, as
`transfer.import.file.missing_any_match_column`, naming the two. Every other import still owes each
of its match columns.

**A client exists? No.** As of 2026-10-13 nothing consumes this API.

### A product option's value carries its images (#1347)

| Endpoint                                                       | Change   | Detail                                                                         |
| -------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------ |
| every response that carries an entry's `options`               | additive | each `options[].values[]` carries `images`, an array of assets, `[]` when none |
| the same                                                       | additive | in JSON-LD, a `hasVariant` product carries `image` where its value has images  |
| `GET`, `PUT /admin/inventory/products/{entryId}/option-images` | additive | new: the images of each value of a product's options                           |

`spec:diff` names eleven reads because they share the entry view's schema; `images` is filled
wherever `options` already was, which is a product's own page, and nowhere else. Additive only: no property is removed or narrowed, and a product without variants
serves what it served, key for key. A storefront that does not read `images` sees nothing else
change. `inventory.option_not_declared`, until now only a field's message, is also the key of the
refusal of an option a variant may not vary by.

**A client exists? No.** As of 2026-10-14 nothing consumes this API.

### BREAKING: a content field definition is changed only by the instance (#1448) 🔒

| Endpoint                                     | Change   | Detail                                                                                                                    |
| -------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------- |
| `PATCH /admin/content-fields/{id}`           | behavior | `403` `content.field_definitions_are_the_instances` for an operator acting in a tenant without the permission `:all_orgs` |
| `POST /admin/content-fields/{id}/deactivate` | behavior | the same                                                                                                                  |
| `DELETE /admin/content-fields/{id}`          | behavior | the same                                                                                                                  |

A field definition has no organisation. Every organisation's content types attach the same ones, and
a widening or a forced rename rewrites the values of every entry that answers it, in every
organisation, so a tenant's operator holding `content_types.edit` changed other organisations'
entries. Changing, retiring and deleting one now asks what a public profile's moderation asks
(#957): acting in the root organisation, or holding the permission with `:all_orgs`
(`speaksForTheInstance`). The 403 comes before the definition is read; a definition is no secret,
and the answer is about the caller's standing.

What a tenant's operator keeps: listing and reading the definitions, and creating one. Every route
already documented `403`, so `spec:diff` is silent; the new key is added to the published list.

**A client exists? No.** As of 2026-10-14 nothing consumes this API.

### BREAKING: content types, field sets and new field definitions are the instance's too (#1449) 🔒

| Endpoint                                            | Change   | Detail                                                                                                        |
| --------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------- |
| `POST /admin/content-types`                         | behavior | `403` `content.types_are_the_instances` for an operator acting in a tenant without the permission `:all_orgs` |
| `PATCH /admin/content-types/{id}`                   | behavior | the same                                                                                                      |
| `POST /admin/content-types/{id}/fields`             | behavior | the same                                                                                                      |
| `PATCH /admin/content-types/{id}/fields/reorder`    | behavior | the same                                                                                                      |
| `DELETE /admin/content-types/{id}/fields/{fieldId}` | behavior | the same                                                                                                      |
| `POST /admin/field-sets`                            | behavior | `403` `field_set.sets_are_the_instances` for the same operator                                                |
| `PATCH /admin/field-sets/{id}`                      | behavior | the same                                                                                                      |
| `DELETE /admin/field-sets/{id}`                     | behavior | the same                                                                                                      |
| `POST /admin/content-fields`                        | behavior | `403` `content.field_definitions_are_the_instances` for the same operator, as its other writes since #1448    |

The rule of #1448, on the rows beside a field definition. A content type has no organisation:
every organisation's entries are of the same types, and its fields, their order, its sale rules and
its layout decide how each is written and composed. A field set has none either, and an edit
re-applies it to every definition and spec key that uses it, so it was a second way to the rows
#1448 closed. Creating a field definition changes nobody's entries but claims a key every
organisation shares. Each now asks acting in the root organisation, or holding the permission with
`:all_orgs` (`speaksForTheInstance`), and refuses before the row is read.

A tenant's operator keeps every read: the lists and the records of types, sets and definitions.
There is no route that deletes a content type; the recipe removal that does acts as the instance.
Every route already documented `403`, so `spec:diff` reports only the two new keys.

**A client exists? No.** As of 2026-10-14 nothing consumes this API.

### Additive: a document can be required when an account is created (#1377)

| Endpoint                                                                                 | Change   | Detail                                                                                                                                                                            |
| ---------------------------------------------------------------------------------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /auth/otp/verify`, `POST /auth/google`                                             | additive | an optional body field, `acceptedDocuments: [{ key, version }]`, read only when the sign-in creates the account                                                                   |
| the same                                                                                 | behavior | where a document is required at registration, a first sign-in without its current version is 422 `documents.acceptance_required_at_registration`, the owed in `details.documents` |
| `GET /auth/config`                                                                       | additive | `documentsAtRegistration: [{ key, title, version }]`                                                                                                                              |
| `POST`, `PATCH /admin/documents`, `GET /admin/documents[/{key}]`, `GET /documents/{key}` | additive | `requiredAtRegistration`, false unless an operator sets it                                                                                                                        |

Nothing is refused that was answered before until an operator sets `requiredAtRegistration` on a
document: every existing document has it false. An existing account is never refused at sign-in
for a document. Both doors already documented 422.

**A client exists? No.** As of 2026-10-14 nothing consumes this API.

### Additive: a broadcast's estimate counts the parts of a text message (#1385)

| Endpoint                              | Change   | Detail                                                                                                                         |
| ------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `POST /admin/broadcasts/{id}/preview` | additive | `estimate.unitsPerMessage`: the parts the default locale's text is sent as on a text-message gateway; null for any other kind  |
| the same                              | behavior | on a channel whose unit is a part, `estimate.costMinor` is multiplied by `unitsPerMessage`, where it counted one part a person |

The figure was one part a person, and said it was a floor. It now counts the default locale's text
as a delivery renders it; what it still does not know (another locale's text, each person's own
opt-out link, a person passed over) is in the response's description and in `docs/broadcasts.md`.

**A client exists? No.** As of 2026-10-14 nothing consumes this API, and the route is new in this
release.

### Additive: outbound webhooks (#1246)

| Endpoint                                                                                                                                                                       | Change   | Detail                                                                                                                                                       |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET`, `POST /admin/webhooks/`, `GET`, `PATCH`, `DELETE /admin/webhooks/{id}`                                                                                                  | additive | new, `experimental`, behind the `webhooks` feature (off by default) and the new capability `webhooks:manage`                                                 |
| `GET /admin/features/`                                                                                                                                                         | additive | a feature `webhooks`, off by default                                                                                                                         |
| `GET /admin/webhooks/{id}/deliveries`, `POST /admin/webhooks/{id}/deliveries/{deliveryId}/resend`, `POST /admin/webhooks/{id}/rotate-secret`, `POST /admin/webhooks/{id}/test` | additive | new (T6), `experimental`, behind the same feature and capability: a subscription's log, a re-send, a rotation that answers the new secret once, a test event |

Every route is the instance's: an operator acting in an organisation without the permission
`:all_orgs` is 403 `webhook.subscriptions_are_the_instances`. A subscription's signing secret is in
the answer that made it or rotated it and in no other. What a receiver is sent is in
`docs/webhooks.md`.

**A client exists? No.** As of 2026-10-14 nothing consumes this API, and the routes are new.

### Additive: what a webhook receiver is sent is in the document (#1246 T7)

| Surface                      | Change   | Detail                                                                                                                           |
| ---------------------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `GET /admin/webhooks/events` | additive | new, `experimental`: every event a receiver can be sent, with its `since`, stability and payload schema, and `webhook.test`      |
| the document's `webhooks`    | additive | new: OpenAPI 3.1's own `webhooks`, one `post` per event, the three Standard Webhooks headers and the envelope around its payload |

**An event's payload is contract (W3).** From the release an event is first sent in, its payload
is held by `spec:diff` as a response is, under the operation `WEBHOOK` and the event's key: an event
no longer sent (`webhook-removed`), a property gone (`response-property-removed`) or no longer always
sent (`response-property-became-optional`), or a new value in an enum
(`response-property-enum-value-added`) breaks a receiver. A new event (`webhook-added`) or a new
property breaks nobody. An event that is not marked `stability: "stable"` carries `x-stability:
experimental` there, and may change in a minor release, as an experimental operation may: every
event composed today is.

### `webhooks:manage` is added to the capability enums (#1246)

| Surface                                                                  | Enum                   | Rule                                 |
| ------------------------------------------------------------------------ | ---------------------- | ------------------------------------ |
| `POST /admin/auth/login` · `GET /admin/auth/me` · `PATCH /admin/auth/me` | `admin.capabilities[]` | `response-property-enum-value-added` |

One value, `webhooks:manage`: the URLs this server tells of the instance's events, and the secrets
they verify it by (`/admin/webhooks`). The domain of `admin.capabilities[]` widens by it, and a
client with an exhaustive switch over that list is handed a value it has no branch for.

**It is received from the first request after deploy, by two roles.** `super_admin` and `developer`
hold everything granted by default; no operational role holds it, and a custom role is written by
no upgrade.

**Nothing else reaches it.** The permissions behind it, `webhooks.view`, `.list`, `.create`,
`.edit` and `.destroy`, are named by no other capability. It is not `settings:manage`: whoever edits
a footer has no business opening a channel out of the instance. Holding it is not enough to write:
each write also asks for a fresh step-up, and the operator must act for the instance.

The same value on the REQUEST enums of `POST /admin/roles` and `PUT /admin/roles/{id}/capabilities`
(with its `@own` and `@all_orgs` forms) is not breaking, and is what lets an operator grant it to a
custom role.

**Why it could not be made additive.** As for the earlier capability rows: `capabilities[]` is the
one answer to "what may this operator do", and guarding the routes by an existing capability would
have handed the channel out to every holder of it.

**A client exists? No.** As of 2026-10-14 nothing consumes this API.

### Additive: an operator's permissions, and how each admin operation decides (#1465 A3)

| Surface                                  | Change   | Detail                                                                                                                                                                               |
| ---------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /admin/me`                          | additive | `permissions`: the capabilities expanded as the guards read them, with their scope suffixes                                                                                          |
| every `/admin` operation of the document | additive | `x-authorization`: `permission`, `capability`, `target`, `session` or `public`; `x-capability` where a capability is asked by name                                                   |
| `/admin/export-destinations`             | additive | `x-permission` on the five operations. The same permission was asked after the body was read; it is now asked first, so a refused caller with an invalid body is 403 rather than 400 |

### Additive: the sidebar holds every screen, in the operator's language (#1465 A2)

| Surface                 | Change    | Detail                                                                                                                                                                                        |
| ----------------------- | --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /admin/navigation` | additive  | An item for each screen that had none (roles, inventory, claims, payments, reports and the others), and a `data` group                                                                        |
| `GET /admin/navigation` | behaviour | An item is returned to whoever its screen's read serves, so a custom role with a list permission sees it without the capability. `creatable` and `quickCreate` then ask the create permission |
| `GET /admin/navigation` | behaviour | `label` of a group and an item is in the language of the request. `key`, `path` and the order are what they were                                                                              |

### Additive: a text search on the lists (#1470 D4)

| Surface                       | Change   | Detail                                                                                             |
| ----------------------------- | -------- | -------------------------------------------------------------------------------------------------- |
| 37 lists under `/admin`       | additive | `q`, on the columns each one's parameter names ([list-contract.md](list-contract.md#q))            |
| `GET /admin/refund-attempts/` | fix      | `ids`, `notIds`, `claimedFrom` and `claimedTo` were declared and ignored. They narrow the list now |

### Behaviour: an amount past the 32-bit column is a 422, not a 500 (#1467 B2)

| Surface                                                              | Change    | Detail                                                                                                                                                      |
| -------------------------------------------------------------------- | --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PUT /admin/entries/{id}/prices`                                     | behaviour | `amountMinor` or `compareAtMinor` above 2,147,483,647 answers `422 money.amount_too_large` on the field; the same for the price importer                    |
| `POST /admin/shipping/rates` · `PATCH /admin/shipping/rates/{id}`    | behaviour | `amountMinor` above 2,147,483,647 answers `422 money.amount_too_large` on `amountMinor`                                                                     |
| `POST /cart/lines`                                                   | behaviour | a piece that takes the cart's total above 2,147,483,647 answers `422 money.amount_too_large` on `productEntryId`, and is not added                          |
| `POST /checkout`                                                     | behaviour | an order whose subtotal, shipping, tax or total would pass 2,147,483,647 answers `422 money.amount_too_large`, where it answered `500`; no order is written |
| `POST /admin/orders/drafts` · `POST /admin/orders/drafts/{id}/lines` | behaviour | the same `422` for a draft; a line that would pass it is taken off again and its piece released                                                             |

**`spec:diff` cannot see these.** No schema changes: the statuses were 422 for a validation and 500 for this, and the message key is data.

### Additive: `GET /metrics`, off unless `METRICS_TOKEN` is set (#1467 B7)

| Surface        | Change   | Detail                                                                                                                                                                     |
| -------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /metrics` | additive | Prometheus text format behind `Authorization: Bearer <METRICS_TOKEN>`; `404` while the variable is unset, which is the default. `METRICS_TOKEN` is a new optional variable |

### Additive: an asset's alt text, title, caption and folder, and a searchable library (#1470 D3)

| Surface                    | Change   | Detail                                                                                                                                                       |
| -------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `Asset` component          | additive | `altText`, `title` and `caption`, each a map of locale to text, empty when nobody has written one. `folder` (text or null) is answered by the admin API only |
| `PATCH /admin/media/{id}`  | additive | New, experimental: edits the four. A map that is sent replaces the stored one; a locale the instance has not enabled is a 422                                |
| `GET /admin/media/folders` | additive | New, experimental: the folders in use, with their asset counts, paged                                                                                        |
| `GET /admin/media/`        | additive | Optional `q`, `folder`, `unfiled` and `mimeFamily`. Every request that was valid is answered as before                                                       |

### Additive: invoices and credit notes across orders (#1470 D1)

| Surface                                    | Change   | Detail                                                                                                                                             |
| ------------------------------------------ | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /admin/fiscal-documents/`             | additive | New, experimental: invoices and credit notes of the acting organisation, by kind, order, issue date and number. Guarded by `orders.list`           |
| `GET /admin/fiscal-documents/{id}`         | additive | New, experimental: one document with its lines, parties, credit notes and rendered pages. Guarded by `orders.view`                                 |
| `GET /admin/fiscal-documents/{id}/pdf`     | additive | New, experimental: the PDF through the API (202 and the render's state while it is made). Guarded by `orders.view`                                 |
| `POST /admin/fiscal-documents/{id}/render` | additive | New, experimental: queues a page, or a failed one again. Guarded by `orders.edit`; recorded as `fiscal_document.render_requested` in the audit log |

### Additive: the notification delivery log (#1470 D2)

| Surface                                    | Change   | Detail                                                                                                                                                                                                                         |
| ------------------------------------------ | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /admin/notifications/deliveries/`     | additive | New, experimental: what the instance sent, by event, channel kind, status, account and date. The address is masked and there is no message. Guarded by `notifications.list`; 403 to an operator acting in another organisation |
| `GET /admin/notifications/deliveries/{id}` | additive | New, experimental: one delivery with each try at it and its failure reason, addresses in it masked. Guarded by `notifications.view`                                                                                            |

### Additive: one audit entry, and the audit log as an export (#1470 D15)

| Surface                      | Change   | Detail                                                                                                                                                                                                                                          |
| ---------------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /admin/audit-logs/{id}` | additive | New, experimental: one entry in the list's reach, with `organizationId` and `impersonatorId`. Guarded by `audit.view`; another organisation's entry is a 404                                                                                    |
| export `system.audit_logs`   | additive | New exporter in `GET /admin/exports/` and `POST /admin/exports/`, guarded by `audit.export`, in the list's reach, and first in the exporters' answer. `actorId`, `impersonatorId` and `metadata` are personal columns (`users.personal.export`) |

### Additive: every customer's memberships in one list (#1470 D8)

| Surface                   | Change   | Detail                                                                                                                                                                                             |
| ------------------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /admin/memberships/` | additive | New, experimental: the memberships of the acting organisation's plans, by plan, status, source, customer and `expiringBefore`, paged. Guarded by `subscriptions.list`; names a customer by id only |

### Additive: the privacy requests list (#1470 D10)

| Surface                       | Change   | Detail                                                                                                                                                                                                                          |
| ----------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /admin/privacy/requests` | additive | New, experimental: data exports and postponed erasures, newest first, by kind, status, person and `dueBefore`, paged, with `overdue`. Guarded by `users.list`; the instance's, so another organisation is a 403; subject masked |

### Additive: tax rows by id, and a tax zone deleted (#1470 D7)

| Surface                        | Change   | Detail                                                                                                                        |
| ------------------------------ | -------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `GET /admin/tax/classes/{id}`  | additive | New, experimental: one class in its list row's shape. Guarded by `tax.list`; an unknown id is a 404                           |
| `GET /admin/tax/zones/{id}`    | additive | New, experimental: one zone in its list row's shape                                                                           |
| `GET /admin/tax/rates/{id}`    | additive | New, experimental: one rate in its list row's shape, with its class and zone keys                                             |
| `DELETE /admin/tax/zones/{id}` | additive | New, experimental: 204; a zone a rate names or the default zone is a 409. Guarded by `tax.edit`; audited as `tax_zone.delete` |

### Additive: a save over somebody else's is refused (#95)

| Surface                                                         | Change   | Detail                                                                                                              |
| --------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------- |
| `PATCH /admin/settings/{key}`                                   | additive | Answers `version`, of the override where there is one; takes it back, 409 `common.changed_since_read` when it moved |
| `PATCH /admin/roles/{id}`, `PUT /admin/roles/{id}/capabilities` | additive | The same; a change of the grants moves the role's version                                                           |
| `PATCH /admin/entries/{id}`                                     | additive | The same; a sale that changes the entry's availability and a renamed field move it too                              |
| `PATCH /admin/content-types/{id}`                               | additive | The same                                                                                                            |
| `PUT /admin/entries/{id}/specs`                                 | additive | The sheet's own `version`, null before its first save                                                               |
| Without `version`                                               | none     | The last save wins, as before                                                                                       |

### Additive: the rest of what the panel lacked (#1470 D5, D6, D9, D11, D12, D13)

| Surface                                          | Change   | Detail                                                                                           |
| ------------------------------------------------ | -------- | ------------------------------------------------------------------------------------------------ |
| `GET /admin/inventory/units`                     | additive | New, experimental: stock across every product                                                    |
| `/admin/inventory/stocktakes` and below          | additive | New, experimental: a stocktake opened, counted, closed or abandoned                              |
| Return reasons and a claim opened at the desk    | additive | New, experimental: the reasons are the instance's, so another organisation's operator is refused |
| `/admin/system/queues` and below                 | additive | New, experimental: the background queues, a queue's failed jobs and the retry of one             |
| `/admin/chat-bots` (opt-in module)               | additive | New, experimental: the updates a messenger posted and the webhook it posts to                    |
| bulk action `media:delete`                       | additive | New bulk action, never forced                                                                    |
| `DELETE /admin/users/{id}/identities/{provider}` | additive | New, experimental: an operator unlinks an outside identity and can never link one                |
| `PUT` from another allowlisted origin            | fix      | The preflight allows `PUT` (#1473)                                                               |

### Jobs, settings, labels and timeline: the fixes of the jobs-and-settings lane (#3, #16)

Additive unless a row says fix. A fix changes an answer that was a defect; nothing here is a breaking change.

| Surface                                                                                                                      | Change   | Detail                                                                                                                                                                                                                                                                                        |
| ---------------------------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| expiry of stale order drafts (worker) (F-202)                                                                                | fix      | One draft that cannot be abandoned is logged and skipped; the others are still released. No request changes                                                                                                                                                                                   |
| `PUT /admin/order-workflow/transitions` (F-201)                                                                              | fix      | A transition naming an effect event the instance does not know is a 422 `order_workflow.unknown_event` on the column, as the boot check already refused it; it was saved and failed at the next start                                                                                         |
| `GET /admin/settings`, `PATCH /admin/settings/{key}` (F-217)                                                                 | additive | About seventy keys the code reads and nothing offered (sign-in, automation, notifications, 404 tracking, visits, exports, inventory checks, membership, order number prefix) are listed and editable, with their limits enforced                                                              |
| `membership_dunning_spacing_days` (F-217)                                                                                    | fix      | Read as text (`2,4,7`) as well as a list, so the settings screen can write it                                                                                                                                                                                                                 |
| `GET /reference/countries/{code}/provinces` (F-227)                                                                          | fix      | `name` is in the request's language (`Accept-Language`, `?locale`), else the default language, else the base name; order and codes do not change. The admin division reads still answer the base name                                                                                         |
| `GET /admin/navigation`, `PUT /admin/navigation/preferences` (F-228)                                                         | additive | `hidden`: the items the operator hid, each with key, label, icon, path and group, so a panel can offer them again. Only items the operator may reach                                                                                                                                          |
| `GET`, `PATCH /me/notification-preferences` (F-240)                                                                          | additive | A marketing group carries `consent` (`granted`, `pending`, `none`). Switching marketing on for somebody with no recorded consent starts the newsletter's double opt-in; the send path still honours only the consent                                                                          |
| `GET /admin/cases/documents` (F-246)                                                                                         | additive | New, experimental: the case documents waiting for review in the acting organisation, oldest first, paged, with the case's number and the customer's e-mail. Guarded by `cases.list`; takes `?label=`                                                                                          |
| admin details of users, orders, entries, submissions, coupons, taxonomies, media, forms, spec forms, cases and posts (F-230) | additive | `labels` beside the record: key, name, colour and when, for the labels the operator may use                                                                                                                                                                                                   |
| the admin lists of the same kinds (F-230)                                                                                    | additive | `?label=<key>`: only the records carrying that label, inside what the operator already sees; an unknown label, or one kept for other operators, matches nothing                                                                                                                               |
| `POST /admin/timeline/{targetType}/{targetId}/nodes` (F-231)                                                                 | additive | New, experimental: records a declared step (`kind`, `type`, optional `note` up to 1000 characters) for whoever may confirm on that kind of record; 403, 404 outside the acting organisation, 409 for an undeclared kind; audited as `timeline_node.record`; the note never reaches a customer |

### Behaviour: memberships and their renewals (#11)

| Surface                                                                             | Change                              | Detail                                                                                                                                                                                                                                                                                                                                                                                                         |
| ----------------------------------------------------------------------------------- | ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A renewal of a plan with no term                                                    | behaviour                           | Nothing is claimed or charged and the row is logged. It charged and gave nothing (F-156)                                                                                                                                                                                                                                                                                                                       |
| The default dunning spacing                                                         | behaviour                           | `membership_dunning_spacing_days` defaults to `[2, 4, 7]` (was `[3, 5, 7]`), so the last try falls inside the default 14-day grace; a longer configured schedule extends the grace (F-157)                                                                                                                                                                                                                     |
| A renewal charge that was answered and not applied                                  | behaviour                           | The sweep applies it without charging; an unanswered attempt older than 30 minutes is asked again with its own key; an `ERROR` is asked again on the same row, with the same key, an hour later and without telling the member, while the row is under 20 hours old; past that it is a new attempt with a key of its own, and an unanswered row is closed with an error logged (F-155)                         |
| The allowance of a plan with a term and a quota                                     | behaviour                           | A renewal sets it back to the plan's amount and writes the difference as one adjustment row (F-160)                                                                                                                                                                                                                                                                                                            |
| The amount of a renewal and `GET /me/memberships/{id}/next-charge`                  | behaviour                           | Priced as checkout prices: the member's group and price list, the currency of the first order (else the instance's default), with tax. Unresolvable: nothing is charged. `chargeAt` is never in the past (F-158)                                                                                                                                                                                               |
| `GET /me/memberships/{id}` and `GET /admin/commerce/customers/{userId}/memberships` | additive                            | A membership carries `renewals`: one entry per renewal cycle with its number, period, amount, status, invoice number and each attempt's state and date (F-159)                                                                                                                                                                                                                                                 |
| A paid renewal                                                                      | additive                            | An invoice is issued for it, with no order; the lists of invoices show it with a null order (F-159)                                                                                                                                                                                                                                                                                                            |
| A plan with a trial bought a second time                                            | behaviour                           | An ordinary purchase: the trial is recorded the first time only and a second purchase is never refused with `membership.trial_already_taken` after the money; the error key is removed (F-152)                                                                                                                                                                                                                 |
| Buying a membership again                                                           | behaviour                           | The same plan extends the term from its end (lapse threshold as a renewal), refills the allowance and records a paid cycle with the order; another plan of the category is refused 409 `membership.already_active_in_category` at the cart add and at checkout, before money; a paid race is never refused (an order event and `membership.not_activated.ops`); a membership line must have quantity 1 (F-153) |
| The product of an inactive plan                                                     | behaviour                           | Refused 409 `membership.plan_not_on_sale` at the cart add and at checkout, where it used to be paid and give nothing (F-161)                                                                                                                                                                                                                                                                                   |
| `POST /me/memberships/{id}/card`                                                    | behaviour (new route)               | Puts an own ACTIVE card on an own ACTIVE membership; renewal stays a separate consent. Removing a card no longer switches off a membership that was moved to a newer card first (F-154)                                                                                                                                                                                                                        |
| `POST /admin/commerce/customers/{userId}/memberships/{subscriptionId}/usage`        | behaviour (new route, experimental) | An operator records use of a member's allowance through the usage ledger, with a reason and an idempotency key; audited as `subscription.usage`. Crossing `membership_allowance_low_percent` (default 20) sends `membership.allowance_low` once per period (F-151)                                                                                                                                             |
| `POST /me/memberships/{id}/auto-renew` with `autoRenew: true`                       | behaviour                           | 409 `membership.not_active` for a membership that is not ACTIVE; switching it off is allowed on any status (F-526)                                                                                                                                                                                                                                                                                             |
| Entitlement access right after a term ends                                          | behaviour                           | The grace is derived from the end when the sweep has not yet written it, so access does not stop for up to an hour at a renewal (F-524)                                                                                                                                                                                                                                                                        |
| The notices of a membership                                                         | behaviour                           | New sends: `membership.charge_upcoming` (lead time `membership_charge_notice_days`, default 3), `membership.mandate_changed` (card attached, replaced or unusable; its wording is now neutral) and `membership.new_member.ops` (a purchase); the failed-charge message's `amount` is formatted money in the member's language, no longer raw minor units (F-234, F-525)                                        |
| `GET /admin/membership-plans/entitlements` `surface`                                | spec only                           | The enum lists `fulfilment`, which the registry already returned (F-644)                                                                                                                                                                                                                                                                                                                                       |

### Additive: what a shipping form and a stock or tax label are built from (#94)

| Surface                                        | Change   | Detail                                                                                                                                                                                                 |
| ---------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /admin/shipping/descriptors`              | additive | New, experimental: every shipping rule type with the keys of its `config`, and every carrier provider with the credentials it asks for, labelled in the request's language. Guarded by `shipping.view` |
| `state` of a serialised item, in two responses | additive | Now an enum of `AVAILABLE`, `RESERVED`, `SOLD`, `WITHDRAWN`: the values the database holds, so nothing a client reads changes                                                                          |
| `treatment.kind` of `GET /admin/tax/resolve`   | additive | Now an enum of `standard`, `reverse_charge`, `export`, `exempt_customer`, `domestic`: the values the engine produces                                                                                   |

### Behaviour: sign-in, second factor, sessions and abuse blocks, round 2 (#4)

| Surface                                                                              | Change | Detail                                                                                                                                                                                                                                                                 |
| ------------------------------------------------------------------------------------ | ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Automatic abuse blocks (F-264)                                                       | fix    | A second automatic block for one address inside 24 hours, and a cross-action trip that coincides with a single-action trip, are a block on every action (`*`); the first block stays on its action                                                                     |
| `POST /admin/security/ip-blocks/{id}/lift`                                           | fix    | Conditional on the block not being lifted: two lifts at once are one 200 and one 409. The note is added after the earlier note. The counters the block was earned from are reset, and so are they when a block is earned (F-265)                                       |
| `POST /admin/security/ip-blocks`                                                     | fix    | `address` must be an IPv4 or IPv6 address, else a 422 on `address` (`ip_block.address_invalid`) (F-266)                                                                                                                                                                |
| `GET /me/security/activity` and the operator's view of it                            | fix    | An operator's act on somebody (`user.*`, `impersonation.*`) is in the feed of the person it was done to, not in the operator's own; the person's own `account.*` acts are unchanged (F-267)                                                                            |
| `POST`, `PATCH /me/phones`                                                           | fix    | A number in national form is completed with `auth_default_calling_code`, as at sign-in; two adds of one number at once are one 201 and one 400 `contact.phone_duplicate` (F-269, F-270)                                                                                |
| `DELETE /me/phones/{id}`                                                             | fix    | Two deletes at once are one 204 and one 404, not a 500 (F-269)                                                                                                                                                                                                         |
| `DELETE /me/identities/{provider}`, `DELETE /admin/users/{id}/identities/{provider}` | fix    | An email address or phone number counts as another way in only where its sign-in door is switched on, so a disconnect that would leave an account nobody can open is a 409 `identity.last_identifier` (F-271)                                                          |
| `POST /me/security/webauthn/register/verify`                                         | fix    | A library throw is `400 security.webauthn_verify_failed` (F-272); the registration token is single-use, a replay is `400 security.webauthn_challenge_used` (F-273); a first passkey beside only stale recovery codes is given a fresh set (F-274)                      |
| `POST /me/security/step-up`                                                          | fix    | The refusal for an account with nothing to give is `400 security.step_up_nothing_to_prove` (no password, no second step) or `400 security.step_up_passkey_only` (a passkey alone, with a wrong or missing code), no longer a wrong password or an invalid code (F-275) |
| `POST /auth/password`                                                                | fix    | A risk challenge whose code could not be sent, or whose account has no email to send to, is `503 auth.otp.channel_unavailable`, not a prompt for a code that was not sent (F-276)                                                                                      |
| `GET /me/security/2fa`                                                               | fix    | `recoveryCodesRemaining` is the true count of unused codes also for an account whose second step is a passkey alone, not 0 (F-574)                                                                                                                                     |
| `GET /auth/verify-email/{token}`                                                     | fix    | The published description lists all five statuses of the redirect (`verified`, `changed`, `unavailable`, `invalid`, `expired`); no behaviour changed (F-579)                                                                                                           |

### Behaviour: roles, organisations, labels, views and the timeline (#5, round 2)

| Surface                                                            | Change    | Detail                                                                                                                                                                                                   |
| ------------------------------------------------------------------ | --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /admin/bulk/{resource}/actions` (F-588)                       | behaviour | `label` is in the request's language, from `admin.bulk_label.<resource>.<action>`; an action a module adds without an entry keeps its declared label                                                     |
| `DELETE /admin/labels/{id}` (F-297)                                | behaviour | The audit row's `assignmentsRemoved` counts the marks of the whole tree, and `childrenRemoved` counts the labels that went with it                                                                       |
| `GET /admin/labels/` (F-298)                                       | behaviour | Allowed to any operator holding a capability that guards a desk labels go on (the owner types), not only `content:manage`                                                                                |
| `POST /admin/labels/` (F-589)                                      | spec only | Declares the 404 `label.parent_not_found` it already answered                                                                                                                                            |
| `PATCH /admin/organizations/{id}/members/{userId}` (F-299)         | behaviour | `status`, `expiresAt` and `roleId` are decided together and written in one statement: a refusal of any leaves none written, and no audit row                                                             |
| `POST /admin/organizations/{id}/invitations` (F-300)               | behaviour | Only a unique violation answers `invitation_already_pending`; other failures surface. An expired pending invitation no longer blocks a new one: it is closed (`revokedAt`) in the same transaction       |
| `DELETE /admin/organizations/{id}` (F-301)                         | behaviour | An `ARCHIVED` organisation is deleted directly, as a `SUSPENDED` one is                                                                                                                                  |
| `DELETE /admin/roles/{id}` (F-302)                                 | behaviour | `role.still_assigned` counts the members of organisations who hold the role; with `reassignTo` they move to the target in the same transaction                                                           |
| `PUT /admin/roles/{id}/capabilities`, `POST /admin/roles` (F-304)  | behaviour | Only the capabilities being added, and a scope widened on one, are judged against what the operator holds; what the role keeps is not. Authority stays about the capability's name, not its scope (#989) |
| change history of `role_capability` (F-305)                        | behaviour | `scope` is a tracked field, so a scope change leaves both values                                                                                                                                         |
| `PATCH`, `DELETE /admin/saved-views/{id}` (F-306)                  | behaviour | A shared view whose owner is gone may be changed or removed by a holder of `settings:manage` (the capability that carries `saved_views.*`)                                                               |
| `PATCH /admin/saved-views/{id}` with `scope` (F-307)               | behaviour | A default view moving to another audience clears that audience's other defaults in the same transaction                                                                                                  |
| `PATCH /admin/service-clients/{id}` (F-309)                        | behaviour | Only the scopes being added are checked against the declared ones; a scope already on the client stays and is not a reason to refuse                                                                     |
| `DELETE /admin/organizations/{id}/storefront-keys/{keyId}` (F-310) | behaviour | Revoking a revoked key writes no second audit row                                                                                                                                                        |
| `POST /admin/timeline/nodes/{id}/confirm` (F-311, F-312, F-592)    | behaviour | The second of two confirmations at once is refused 409 `timeline.already_confirmed`; the customer message's dedupe key names the node; a guest is told in the instance's default language                |
| `GET /me/organizations` (F-590)                                    | spec only | The description and schema say `status` is the effective status                                                                                                                                          |

### Behaviour: imports, exports, reports, bulk and audit (#7, round 2)

| Surface                                                                  | Change    | Detail                                                                                                                                                                                                                                                                                                                 |
| ------------------------------------------------------------------------ | --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /admin/export-schedules` with `cadence` `WEEKLY` or `MONTHLY`      | behaviour | `dayOfWeek` (WEEKLY) or `dayOfMonth` (MONTHLY) is required: a body without it is a 400 naming the field, where it was a 500 (F-564)                                                                                                                                                                                    |
| The scheduled-export sweep (worker)                                      | behaviour | A firing whose job cannot be queued is put back: its claim row is deleted and `nextRunAt` returns to the owed instant, so the next sweep tries again. It stayed `PENDING` for ever and the firing was lost (F-565)                                                                                                     |
| `GET /admin/export-schedules/{id}` and its `PATCH`, `DELETE` and `/runs` | behaviour | A caller with the cross-organisation grant `export_destinations.list:all_orgs` opens a schedule of another organisation, as the list already showed it; it was a 404 (F-566)                                                                                                                                           |
| A transfer (export or import) left `RUNNING`                             | behaviour | The hourly transfer sweep ends a job `RUNNING` for more than two hours as `FAILED` with `errorKey` `transfer.failed_stalled`; it stayed `RUNNING` for ever when its worker died (F-567)                                                                                                                                |
| `GET /admin/reports/{key}` and the report exports, with no `to`          | behaviour | The window ends on today in `reports_timezone`, not on the UTC day; near midnight the two differ (F-568)                                                                                                                                                                                                               |
| `GET /admin/reports/{key}/drill-through` with `cell.<key>=`              | behaviour | An empty value is the null bucket: it opens the row whose key is null; it found no row and answered 404 (F-569)                                                                                                                                                                                                        |
| `POST /admin/reports/{key}/annotations`                                  | behaviour | The period is checked: both days must exist, `periodEnd` may not be before `periodStart`, and `periodStart` must be the first day of a day, month, quarter or year in the report's calendar. A failure is a 422 naming `periodStart` or `periodEnd`; the note used to be stored under a period no window reads (F-570) |
| `DELETE /admin/reports/annotations/{id}`                                 | behaviour | Deletes the note and every answer under it, at any depth, in one transaction, and audits `report_annotation.delete` with the number of answers removed; the answers stayed with a parent that was gone (F-572)                                                                                                         |
| Scheduled report anomaly alert, on `RECOVERED`                           | behaviour | A new notification event `report_schedule.recovered` (English and Persian copy) is sent once, on the firing that sees the figure back inside its band, to the people the alert reached; the alert promised it and nothing was sent (F-573)                                                                             |

### Behaviour: people, personal data and public reads, round 2 (#6)

| Surface                                                                              | Change    | Detail                                                                                                                                                                                                                                                                                                    |
| ------------------------------------------------------------------------------------ | --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PATCH /me/addresses/{id}` with `isDefault: false`                                   | behaviour | On the default, the most recently updated other address becomes the default (as after a delete); the only address of a book stays the default (F-278)                                                                                                                                                     |
| Address book writes                                                                  | behaviour | One default per person is held by a partial unique index (existing duplicates repaired, the latest kept) and by a lock on the person's row; two writes at once wait (F-279)                                                                                                                               |
| Change history of an address                                                         | additive  | `address` is a tracked target: create, edit, default moves and delete are recorded with the actor, naming the fields that changed and not their values (F-280)                                                                                                                                            |
| `POST /me/profile/phone/confirm`                                                     | fix       | Two open phone changes holding the same six digits both complete (the second used to fail with a 500); the code is compared with the caller's own stored hash, and the column is no longer unique (F-286)                                                                                                 |
| `PATCH /me/profile`, `PATCH /admin/users/{id}` with a unique profile field           | fix       | A value somebody else holds is `409 profile_field.value_taken` for every unique field, active or not (a deactivated one keeps its index), and also when two requests race; the operator's edit no longer answers `account.phone_in_use` for it, and the person no longer gets a 500 (F-281, F-287, F-290) |
| `PATCH /admin/profile-fields/{id}` `isUnique: true`                                  | fix       | Only a real collision of existing answers is `409 profile_field.existing_values_collide`; any other failure of the index is an error, not a collision (F-586)                                                                                                                                             |
| `GET /admin/profile-fields`                                                          | behaviour | Default order is `sortOrder`, then `key` (was the day of creation); `?sort=sortOrder,key,createdAt` is accepted (F-291)                                                                                                                                                                                   |
| `DELETE /admin/profile-fields/{id}`                                                  | fix       | Answers that were cleared (stored as null) no longer block the delete (F-292)                                                                                                                                                                                                                             |
| `PATCH /admin/users/{id}/email`                                                      | behaviour | The notice to the old address is sent after the write has succeeded (and after the audit row), so a request that loses the race for the new address announces nothing (F-282)                                                                                                                             |
| `PATCH /admin/users/{id}`, `POST /admin/users`                                       | behaviour | A language the instance has not enabled is `422 locale.not_enabled`, as for the person's own edit; an absent `preferredLocale` leaves the language unchanged and an absent `locale` on create takes the instance's default language, not `en` (F-283)                                                     |
| `GET /admin/users/{id}` of an absorbed account                                       | behaviour | `410 user.merged` with `error.details.mergedIntoId` (the survivor), where it was a plain 404. An unknown or erased id stays 404 (F-284)                                                                                                                                                                   |
| `GET /admin/users/export`                                                            | behaviour | Takes every filter the list takes (`label` and the date ranges as well); `page`, `pageSize` and `sort` are accepted and ignored; the audit row names the filters used (F-285)                                                                                                                             |
| `PATCH /admin/users/{id}/role`                                                       | behaviour | Asking for the role the account already has writes no audit row; a change records `previousRoleKeys` beside `roleKeys` (F-293)                                                                                                                                                                            |
| `GET /me/data-export/{token}/download` after the sweep                               | fix       | The link of a copy that was collected stays `410 account.export_already_collected` once the sweep has removed the file (it became a 404), and the copy is no longer recorded as one that was not collected (F-288)                                                                                        |
| `GET /admin/privacy/requests`                                                        | behaviour | An export is shown by the clock: READY whose `expiresAt` has passed reads EXPIRED, and `?status=READY` / `?status=EXPIRED` filter the same way (F-289)                                                                                                                                                    |
| `GET /admin/support-visits`, `GET /admin/support-visits/{visitId}` `live`, `endedAt` | fix       | A visit with no stop row whose `expiresAt` has passed is `live: false` and `endedAt` is that expiry; before it passed, or with no expiry recorded, nothing changes (F-294)                                                                                                                                |
| `GET /admin/support-visits`, `GET /admin/support-visits/{visitId}` `recording`       | behaviour | `reads` is true where the visit's reads were counted (records and models, never content) and the note says so; false, with its own note, where nothing was counted. The note comes from the message catalogue, in the request's language (F-587)                                                          |
| `POST /admin/users/{id}/impersonate`, `POST /admin/users/{id}/impersonate/readonly`  | behaviour | A disabled account is refused with `409 impersonation.subject_disabled`, before anything is issued, sent or audited (F-295)                                                                                                                                                                               |
| `PATCH /me/profile`                                                                  | spec only | The description names the unique-profile-field 409 and says a taken phone is not told (F-585)                                                                                                                                                                                                             |
| `GET /auth/verify-email/{token}`, `POST /auth/otp/verify`, `POST /auth/google`       | behaviour | When an address is proved (the confirm link, a sign-in code sent to it, Google with a verified email) the guest orders placed with that exact address and owned by nobody become the account's, with the guest's deliveries and consent. An order that already has an owner is never moved (F-262, F-263) |

### Behaviour: the waitlist, the shop pages and currencies (#8, round 2)

| Surface                                                                                                        | Change                     | Detail                                                                                                                                                                                                                                                                                                                                                                  |
| -------------------------------------------------------------------------------------------------------------- | -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The waitlist sweep and the unit's pass                                                                         | behaviour                  | A retired unit and a product that is not published are skipped, so nobody is mailed about a piece that cannot be bought (F-451)                                                                                                                                                                                                                                         |
| `POST /inventory/waitlist`                                                                                     | behaviour                  | A double press answers `202` both times and leaves one row; a published product with no unit minted yet is joined, and its implicit unit is minted by the first join. A product sold by variant still answers `404` (F-452, F-453)                                                                                                                                      |
| `POST /inventory/waitlist/unsubscribe/{token}`                                                                 | behaviour (new route)      | The same unsubscribe as the mail's `GET` link, for a page or a one-click `List-Unsubscribe-Post` header: `200 { ok: true }`, the same for a token never issued. The `GET` still unsubscribes, as the newsletter's link does; whether both links should stop writing on a `GET` waits for the maintainer (F-454)                                                         |
| `GET /catalog/facets`                                                                                          | behaviour                  | Counted for the signed-in caller, as the grid is listed: a member's counts include the members-only products their grid shows (F-455)                                                                                                                                                                                                                                   |
| `GET /catalog/brands/{slug}`, `GET /catalog/collections/{slug}`                                                | behaviour (additive query) | Cards are priced for the signed-in caller (price list, language) and take the grid's optional `currency` query. A signed-in caller's answer is `private, no-store`, a guest's `public, max-age=60` (F-456)                                                                                                                                                              |
| Every price on a card, a page, a cart and checkout                                                             | behaviour                  | Every price list a buyer has (their group's and the ones that belong to everybody, in the display currency) is asked in priority order and the first that prices the item wins; a short list no longer hides the prices of the one beneath it. `priceListId` on a price is the list that won (F-470)                                                                    |
| `GET /catalog/products?priceMin` / `priceMax` / `sort=price_*` / `onSale`                                      | unchanged, documented      | They still read the shop's base price, not the effective one (F-457, left): the effective price depends on the buyer's list, the campaigns in force and the rate of the day, which a bounded query cannot hold without a precomputed price table                                                                                                                        |
| Stop-sell threshold on `GET /catalog/products`, `GET /catalog/products/{slug}`, `…/variant` and the size facet | behaviour                  | A unit at or under its `stopSellThreshold` reads `sold` (`availability`, `available`) and is not matched by the size filter or counted in its facet; the product's `availability` follows its units (F-458)                                                                                                                                                             |
| `POST /admin/currencies`, `PATCH /admin/currencies/{code}`                                                     | behaviour                  | The default must be active: `422` with `isDefault: currency.default_must_be_active` for a create or an update that makes an inactive currency the default. A create of an existing code, also under a race, is `409 currency.already_exists` and overwrites nothing. The audit row `currency.update` carries `{from, to}` for every changed field (F-459, F-460, F-629) |

### Behaviour: groups, grants, stock and variants, round 2 (#8)

| Surface                                                                | Change    | Detail                                                                                                                                                                                                                                                                              |
| ---------------------------------------------------------------------- | --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PUT /admin/commerce/customers/{userId}/groups`                        | behaviour | A hand-add of a person a membership put in the group makes the row the operator's own; a hand-removal while an active membership gives the group keeps the person. A membership's end or revoke takes the group only when no other active membership gives it (F-461, F-462, F-466) |
| `POST /admin/commerce/groups`, `PATCH /admin/commerce/groups/{id}`     | behaviour | A create never overwrites: a key that exists is `409` `customer_group.exists`, also for the loser of a race. One default is held by an index; the loser of two is `409` `customer_group.default_conflict`, a new key (F-463)                                                        |
| `DELETE /admin/commerce/groups/{id}`                                   | behaviour | Refused `409` `customer_group.in_use` while a membership plan gives the group; the message and `params` now count `plans` (F-464)                                                                                                                                                   |
| `POST …/memberships/{subscriptionId}/revoke`                           | behaviour | An expired or revoked membership is answered `200` as it stands: no new date, audit row or letter (F-465)                                                                                                                                                                           |
| `POST /admin/commerce/customers/{userId}/memberships`                  | behaviour | A deleted customer is `422` `membership.grant_user_deleted`, an `endsAt` not in the future `422` `membership.grant_ends_in_past`; a concurrent write of the group row no longer fails the grant (F-467, F-468)                                                                      |
| `PATCH /admin/commerce/price-lists/{id}`                               | behaviour | An unknown `groupId` is `404` (was `500`); a new `validFrom` or `validTo` is checked against the stored other end (F-469)                                                                                                                                                           |
| The audit rows of a price list                                         | behaviour | Target type `price_list` (was `customer_group`); a deletion's row holds the list's `key` (F-631)                                                                                                                                                                                    |
| `POST /inventory/warranty/register`                                    | behaviour | A double submit answers the first's cover, not `500` (F-471)                                                                                                                                                                                                                        |
| The low-stock warning                                                  | behaviour | Skips units that do not track a quantity (F-472)                                                                                                                                                                                                                                    |
| `POST /admin/inventory/units/{id}/movements`                           | behaviour | The reasons `stocktake`, `opening_balance`, `reconciliation` and `cost_correction` are `422` `inventory.reason_written_by_documents`; a seeded reason `correction` is the operator's adjustment. The below-zero refusal names the unit in `details.units` (F-473, F-475)            |
| `POST/DELETE /admin/inventory/reasons`                                 | behaviour | The loser of a race is `409` `inventory.reason_key_taken` or `inventory.reason_in_use`, or `404` (was `500`) (F-474)                                                                                                                                                                |
| `POST /admin/inventory/stocktakes`                                     | behaviour | Ids that cannot be counted are `422` `inventory.stocktake_units_not_countable` with `details.productUnitIds`, where they were dropped (F-476)                                                                                                                                       |
| `PUT /admin/inventory/stocktakes/{id}/counts`                          | additive  | A count may carry `countedAt` (not in the future, not before the opening; `422` `inventory.stocktake_counted_at_out_of_range`) (F-477)                                                                                                                                              |
| `POST /admin/inventory/stocktakes/{id}/complete`                       | behaviour | The below-zero refusal is `422` with every line named in `details.lines` (F-475)                                                                                                                                                                                                    |
| `POST /admin/inventory/products/{entryId}/units`, `PATCH …/units/{id}` | behaviour | The loser of two first variants is checked against the winner's options (`422`); an edit of a combination checks carts, orders and a retire in one transaction that locks the unit (F-479, F-480)                                                                                   |

### Behaviour: assist, glossary and translation review (#3, automation lane)

| Surface                                                                     | Change    | Detail                                                                                                                                                                                                                                                                        |
| --------------------------------------------------------------------------- | --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A model provider's failure on any route                                     | behaviour | Answers 502 `BAD_GATEWAY`, key `automation.provider_failed`, with `details.errorClass` (never the vendor's words). It was a bare 500 (F-313)                                                                                                                                  |
| `POST /admin/assist/actions/{action}/accept` `value`, `suggestion`          | behaviour | An empty `value` is accepted for the alt-text actions ("decorative") and written as an empty field; any other action answers 422 on `value` with `assist.value_required`. `suggestion` may be empty too (F-314)                                                               |
| `POST`, `PATCH`, `DELETE /admin/i18n/glossary` and `POST .../import`        | behaviour | Every write records an audit row (`glossary_term.create`, `.update`, `.delete`, `.import`) whose metadata shows the revision it moved from and to, and how many approved memory units that stopped serving. A write that changes nothing records nothing (F-319)              |
| `targets` of a glossary term, in the same four writes                       | behaviour | A target's language must be an enabled locale: 422 naming `targets.<code>` (`rows.<n>.targets.<code>` in an import), key `glossary.target_locale_not_enabled`. Nothing is stored and the revision does not move (F-320)                                                       |
| `POST /admin/entries/{id}/translate`, `POST /admin/i18n/bulk-translate/`    | behaviour | With `content_automation` off a start answers 400 `automation.disabled` at once and creates no job or run; it used to answer 202 and end FAILED (F-333)                                                                                                                       |
| the same two starts                                                         | behaviour | A run needing more provider calls (one per entry per target language) than the operator, or the instance, has left in the hour is refused 422 `automation.run_exceeds_hourly_limit`, with `details.needed` and `details.remaining`, and creates nothing (F-334)               |
| `POST /admin/i18n/bulk-translate/estimate` and the `estimate` of the start  | additive  | A `calls` field: the provider calls the run needs (F-334)                                                                                                                                                                                                                     |
| `POST /admin/i18n/review/{id}/approve`                                      | additive  | An optional body `{ version }`: the draft's `updatedAt` as the sheet returned it. A draft rewritten since answers 409 `common.changed_since_read` and releases nothing. Without `version` the last approval wins (F-335)                                                      |
| `GET /admin/i18n/review/{id}`                                               | additive  | Carries `version`, `rejectedAt` and `rejectionReason` (F-335, F-336)                                                                                                                                                                                                          |
| `POST /admin/i18n/review/{id}/reject` and `GET /admin/i18n/review/`         | additive  | The rejection takes an optional `reason` (up to 500 characters), is recorded on the machine marks (new columns `rejected_at`, `rejected_by_id`, `rejection_reason`) and shown as `rejectedAt` / `rejectionReason` on every queue row; a fresh machine write clears it (F-336) |
| `PATCH /admin/entries/{id}` with `seo`, and `PUT /admin/entries/{id}/terms` | behaviour | A person's change of the search strings clears the entry's `seo` machine mark, and a change of the term assignment clears its `terms` mark, as an edit of a field has always cleared its own. A write that changes nothing leaves the mark (F-337)                            |

### Behaviour: the platform, round 2 (#3)

| Surface                                                               | Change    | Detail                                                                                                                                                                                                                                                                                |
| --------------------------------------------------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PUT /admin/dashboard/layout`                                         | behaviour | Saving no tiles keeps an empty dashboard (it read back as the role's default). A save leaves the stored tiles of a widget whose feature is off, so switching the feature back on restores them (F-315, F-316)                                                                         |
| `GET /admin/search` (cases)                                           | behaviour | The subtitle of a case whose owner has no email is the status alone, not `null · status` (F-597)                                                                                                                                                                                      |
| `GET /admin/dashboard` `range`                                        | spec only | Described as the shop's days and as refused outside 7, 30 and 90 (F-594)                                                                                                                                                                                                              |
| `PUT /admin/features/` result rows                                    | additive  | A refused row carries `errorKey` and `details` (`key`, `dependents` or `dependencies`), and `error` is in the caller's language (F-317)                                                                                                                                               |
| `PATCH /admin/features/{key}`, `PUT /admin/features/`                 | behaviour | The check and the write run under one lock on the stored rows, not the cache, so two operators cannot both pass a dependency check (F-318)                                                                                                                                            |
| `PATCH /admin/divisions/{id}/move`                                    | behaviour | A name already taken at the new parent is 409 `geo.sibling_name_taken` (was 500); the subtree is read under the tree lock (F-321, F-324)                                                                                                                                              |
| `PATCH /admin/divisions/reorder`                                      | behaviour | `orderedIds` may list some of the siblings: those come first and the rest follow in their order; the answer is the whole set. 400 still for a place of another set or a repeat (F-322)                                                                                                |
| `DELETE /admin/divisions/{id}`                                        | behaviour | 409 `geo.named_by_shipping_zone`, naming the zones, while a shipping zone lists the place; the place's translations are deleted with it (F-323, F-325)                                                                                                                                |
| `GET /admin/system/queues/{queue}/failed`, `POST …/failed/{id}/retry` | behaviour | 503 `system.queues_unavailable` after 3 s when Redis does not answer, as the list of queues already did (F-329)                                                                                                                                                                       |
| Every route (limiter, `Content-Language`)                             | behaviour | A Redis that accepts the connection and never answers no longer holds requests: both give up after 1 s. The limiter fails closed: a limited route answers 503 `common.temporarily_unavailable`; `/health/ready` is exempt from it and `/health` skips it when the store fails (F-326) |
| `GET /realtime/sse`                                                   | behaviour | A public topic asked for with a private one by nobody signed in is served and the private one is told `rt.denied`; 401 only when nothing is allowed (F-327)                                                                                                                           |
| `PATCH /admin/settings/{key}`                                         | behaviour | 422 naming `group` when the body names another group than the row's; a new `type` or `config` is validated against the stored value (422 naming `value`) and a new type passes the allowed-types check (F-330, F-331)                                                                 |
| `PATCH` and `POST /admin/settings` for `i18n_active_locales`          | behaviour | 422 unless the value is a JSON list of known language codes, at least one, holding the default (F-332)                                                                                                                                                                                |

### Additions: records the admin panel could not open or read (#129, #130, #131, #133)

| Surface                                                                                                | Change   | Detail                                                                                                                                                                                            |
| ------------------------------------------------------------------------------------------------------ | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /admin/campaigns/{id}`, `GET /admin/commerce/groups/{id}`, `GET /admin/commerce/price-lists/{id}` | additive | One record by id, in the item shape of its list (`{ campaign }`, `{ group }` with `memberCount`, `{ priceList }`), behind the list's own permission; `404` for an unknown id. Experimental (#129) |
| `GET /admin/cases/documents`                                                                           | additive | A `status` query: `pending` (the default, so nothing changes for a caller that sends none), `approved`, `rejected` or `any`. Every value but `pending` lists newest first (#129)                  |

| `GET /admin/orders/{id}` | additive | `customerUserId`: the id of the customer's account, null for a guest (#130) |
| `GET /admin/cases/{id}` | additive | `ownerUserId`: the applicant's account id, beside `ownerEmail` (#130) |
| `GET /admin/claims/{id}`, `GET /admin/claims/` and the claim reads of the customer | additive | `currency` (the order's) and `customerUserId` (the customer's account, null for a guest) (#130) |
| `GET /admin/payments/transactions` | additive | Two filters: `orderId` (one order's payments) and `relatedId` (one payable's, with `kind`) (#131) |
| `GET /admin/labels/records/{ownerType}/{ownerId}` | additive | The labels on one record, each with `key`, `name`, `displayName`, `colour`, `assignedAt` and `canApply`. Experimental (#133) |
| `PATCH /admin/labels/{id}` | additive | Renames a label and names it in other languages (`name`, `translations`: locale → `{ name }`); the key never changes; audited. Experimental (#133) |
| `GET /admin/labels/` | behaviour | Every label is listed, also one kept for other operators, which carries `canApply: false`; the rows gain `displayName`, `translations` and `canApply`. Applying or removing a label kept for others is refused as before (`403 label.not_yours_to_use`) (#133) |
| The labels the list answers with | additive | A label's name is translatable (`label` / `name` in the translation store) (#133) |

### Behaviour: exports, reports and the notification catalogue (#128, #134, #135, panel lane)

| Surface                                                                               | Change    | Detail                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ------------------------------------------------------------------------------------- | --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /admin/newsletter/subscribers/export`                                            | behaviour | The document declares the 200 as `text/csv` (it was `application/json`); the body was always the CSV file (#128)                                                                                                                                                                                                                                                                                                                 |
| `GET /admin/reports/{key}`, `POST …/export`, the heavy run                            | behaviour | A `from` after `to` is `422` `VALIDATION_FAILED` on `from` (key `report.window_reversed`, `fieldParams.from` holds both days); it was an empty `200` (#134)                                                                                                                                                                                                                                                                      |
| `GET /admin/report-schedules/`, `…/{id}`, and the three writes that return a schedule | additive  | A `lastRun` object (`status`, `finishedAt`, `errorKey`, `reason`, `delivered`, `refused`), or `null` before the first firing: the newest finished run row, so a skipped or failed firing shows where `lastRunAt` did not move. `errorKey` is `report_schedule.run_failed`, `…run_partial` or `…run_skipped`, null for a clean delivery. No migration (#134)                                                                      |
| `GET /admin/dashboard/widgets/orders.recent`                                          | additive  | Each item carries the order's `currency` (#134)                                                                                                                                                                                                                                                                                                                                                                                  |
| `GET /admin/dashboard/widgets/sales.timeseries`, `…/sales.revenue`                    | behaviour | The payload says `unit: "minor_units"` and `currency` (the instance default; null when none is set). `sales.revenue`'s `unit` was `EUR_cents` whatever the shop sold in. Both now count only orders in that currency, so a total no longer adds euros to dollars (#134)                                                                                                                                                          |
| `POST /admin/retention/purge`                                                         | additive  | New: runs every registered purge now, as the schedule does. Needs `settings:manage` and a fresh step-up; the instance's operator only; `409` `retention.purge_running` while a purge is running (the scheduled sweep takes the same lock `retention:purge` and skips when it is held). Audited as `retention.purge_now`; the response lists `rows` (`key`, `model`, `windowDays`, `cutoff`, `deleted`) and `totalDeleted` (#134) |
| `GET /admin/notifications/providers/`                                                 | additive  | New: per channel kind, the providers with typed `configFields` (`kind`, `required`, `secret`, `min`, `max`, `options`, `pattern`, `labelKey`) (#135)                                                                                                                                                                                                                                                                             |
| `configFields` of a channel (`GET/POST/PATCH /admin/notifications/channels…`)         | additive  | Each field also says `kind`, `min`, `max`, `options` and `pattern` (the source); `secret` was already declared on every secret                                                                                                                                                                                                                                                                                                   |
| `POST/PATCH /admin/notifications/channels…` `config`                                  | behaviour | A number outside its field's `min`/`max`, and a string outside its `options`, is `422` on that field (`validation.invalid`). SMTP `port` is 1–65535; a gateway's `pricePerMessageMinor` is at least 0 (#135)                                                                                                                                                                                                                     |
| `GET /admin/form-fields/{id}/forms`                                                   | additive  | New: the forms of the caller's organisation that carry a question, with `status`, `required` and `sortOrder`, and the real `total` (#135)                                                                                                                                                                                                                                                                                        |
| `GET /admin/spec-forms/{id}`                                                          | additive  | The form, each group and each key carry `translations` (field → locale → text), and each key `optionLabels` (locale → option value → label): what the three `…/translations/{locale}` writes stored (#135)                                                                                                                                                                                                                       |

### Additive and behaviour: the panel's sign-in, retried writes and stock transfers (#127, #132)

| Surface                                                                                                                  | Change    | Detail                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ------------------------------------------------------------------------------------------------------------------------ | --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TRUST_PROXY` (configuration)                                                                                            | additive  | Besides `true` and `false`, a comma-separated list of addresses or CIDRs: `X-Forwarded-For` is believed only from a peer in the list, and the per-IP limits, the lockout and the sign-in log then see the forwarded address (#127)                                                                                                                                                                                                                    |
| `ADMIN_APP_URL` (configuration)                                                                                          | additive  | Optional. The admin password-reset link is built from it when it is set, and from `PUBLIC_APP_URL` otherwise (#127)                                                                                                                                                                                                                                                                                                                                   |
| `twoFactor.enabled` on the admin and `/me` objects                                                                       | behaviour | `true` for an account whose only second factor is a passkey, as sign-in already treats it. It was `false` (#127)                                                                                                                                                                                                                                                                                                                                      |
| `POST /me/security/step-up/options`                                                                                      | additive  | New. The WebAuthn assertion options and a `token` for an account with a passkey; 400 for one with none (#127)                                                                                                                                                                                                                                                                                                                                         |
| `POST /me/security/step-up`                                                                                              | additive  | The body may carry `webauthn: { authToken, response }` instead of a code or a password. An assertion that does not verify, or one already used, is 400 `security.webauthn_verification_failed` and counts as a failed attempt (#127)                                                                                                                                                                                                                  |
| The passkey assertion challenge (`/auth/2fa/webauthn/options`, step-up options)                                          | behaviour | The challenge token carries an id and is spent by the first verified assertion, so an authenticator that does not count cannot replay it (#127)                                                                                                                                                                                                                                                                                                       |
| `POST /admin/orders/drafts`, `…/drafts/{id}/lines`, `…/drafts/{id}/free-lines`, `PUT …/drafts/{id}/lines/{lineId}/price` | additive  | Take an optional `Idempotency-Key`: a repeat with the same key is answered with the first attempt's status and body and does nothing (#132)                                                                                                                                                                                                                                                                                                           |
| `POST /admin/reservations/{id}/extend`, `…/convert`                                                                      | additive  | Take an optional `Idempotency-Key` (#132)                                                                                                                                                                                                                                                                                                                                                                                                             |
| `POST /admin/wallets/{id}/adjust`                                                                                        | additive  | Takes an optional `Idempotency-Key` header beside the body's `idempotencyKey`. When both are sent and differ: 422 `wallet.idempotency_key_mismatch`. Either alone is the ledger's key (#132)                                                                                                                                                                                                                                                          |
| `POST /admin/inventory/units/{id}/movements`                                                                             | none      | Already took the key (#95); #132 asked for it and it is covered by a test of its own                                                                                                                                                                                                                                                                                                                                                                  |
| `PATCH /admin/orders/{id}/status`                                                                                        | additive  | An optional `expectedState`. An order no longer in that state, at the read or when the move claims the row, answers 409 `common.changed_since_read` and nothing is written. Without it the move is judged as before (#132)                                                                                                                                                                                                                            |
| `POST /admin/inventory/transfers`                                                                                        | additive  | New. `{ productUnitId, fromLocationId, toLocationId, quantity, note? }`: one transaction writes the movement out and the movement in (reason `transfer`, one `documentId`), refuses 422 `inventory.stock_below_zero` below the source location's balance, `422` for the same location twice, `404` for a unit or location of another organisation. Audited as `stock.transfer`, takes the optional `Idempotency-Key`, needs `inventory.config` (#132) |
| The stock reason `transfer`                                                                                              | additive  | A system reason under `adjustment`, written by a transfer. A hand-written movement that names it is 422 `inventory.reason_written_by_documents` (#132)                                                                                                                                                                                                                                                                                                |

### Behaviour: payments, orders and wallets, round 2 (#9, #10, #11)

| Surface                                                                                                                                                                                   | Change    | Detail                                                                                                                                                                                                                                                                                                                                                                               |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `POST /admin/payments/methods`, `PATCH /admin/payments/methods/{id}`                                                                                                                      | behaviour | A provider and `isOffline` that disagree are `422` naming `isOffline` (`payment.offline_provider_mismatch`): only the offline provider is offline. A create without `isOffline` follows the provider (it was `false`). Currency codes are upper-cased and de-duplicated on write, and one that is not among the instance's currencies is `422` naming `currencyCodes` (F-528, F-529) |
| `GET /admin/payments/methods`, `…/{id}` `transactionCount`                                                                                                                                | fix       | Counted by the method's own key, so two methods of one provider show their own numbers (F-530)                                                                                                                                                                                                                                                                                       |
| `POST /admin/payments/transactions/{id}/confirm`, `…/reject`                                                                                                                              | behaviour | The audit rows `payment_transaction.confirmed` and `.rejected` are written by the call that settled the attempt only, not on a repeat and not by the loser of a race; the answer is unchanged (F-531)                                                                                                                                                                                |
| The confirmation that settles a payment                                                                                                                                                   | behaviour | Clears `payments.amount_mismatch` as it clears `payments.apply_refused`; an attempt settled after a refused amount no longer keeps the mark (F-532)                                                                                                                                                                                                                                  |
| Delivery receipts of a notification provider                                                                                                                                              | behaviour | A receipt older (by the provider's own time) than the state the attempt already holds is recorded as resolved and does not replace it (F-527)                                                                                                                                                                                                                                        |
| `POST /admin/orders/{id}/close`                                                                                                                                                           | behaviour | The close is claimed: of two at once one stamps the order and the other is `409 order_close.already_closed`; the first one's name and time are never overwritten (F-510)                                                                                                                                                                                                             |
| The automatic close sweep                                                                                                                                                                 | behaviour | Selects the due orders by their due date in the query and pages on past those the exact test refuses, so orders due behind 200 not yet due are closed on the setting's schedule (F-509)                                                                                                                                                                                              |
| The timed order sweep (`autoAfterMinutes`)                                                                                                                                                | behaviour | Reads on past the orders whose guard refuses, up to 2000 per move, until it has moved 50, so fifty refusing orders no longer hide the rest (F-512)                                                                                                                                                                                                                                   |
| `POST /admin/orders/drafts`, `GET /admin/orders?createdBy=`                                                                                                                               | behaviour | A draft records the operator who opened it (`createdByAdminId`), so `?status=draft&createdBy=<me>` lists "my open drafts"; finalising keeps that author and takes the finaliser only for a draft opened before authors were recorded. The first prices are resolved for the draft's customer, as every later read (F-514, F-515)                                                     |
| `GET /admin/orders/drafts/{id}`                                                                                                                                                           | additive  | `problems`: why the draft could not be re-priced (`key`, `fields`, `message`), empty when nothing stops it. A draft whose shipping no longer prices is answered `200` as stored with the problem listed, where it was `400` or `422`, so `PUT …/shipping` stays reachable. The same field is on every draft answer (always `[]` there) (F-513)                                       |
| `POST /admin/orders/drafts/{id}/finalise`                                                                                                                                                 | behaviour | Asks the workflow whether the move is allowed (existence, the actor's right, every guard) before the number, the slot and the codes are written, so a refused move leaves none of them (F-511)                                                                                                                                                                                       |
| `GET /admin/orders/{id}`                                                                                                                                                                  | additive  | `availableMoves` (the workflow's moves from the order's state that the reader's capabilities allow, each `{ status, label, key }`; none on a closed order) and `payment` (the paid attempt, else the latest, else `null`) (F-516)                                                                                                                                                    |
| `GET /admin/orders` `ownerId`                                                                                                                                                             | behaviour | The customer filter is open to whoever may list orders; only `createdBy` (a colleague) needs `supervision.list` to name anybody but yourself. The parameter keeps its name and its description says which is which (F-517)                                                                                                                                                           |
| `POST /admin/orders/{id}/payments`                                                                                                                                                        | behaviour | An order with nothing owed is `409 checkout.order_not_payable`; `422 order_desk.payment_exceeds_owed` is for an amount over a positive balance (F-639)                                                                                                                                                                                                                               |
| `PATCH /admin/orders/{id}/status`, `POST /admin/orders/{id}/close`, `POST /admin/orders/{id}/handover`, `GET` and `POST /admin/orders/drafts/{id}…`, `GET /admin/orders/{id}/edit-policy` | behaviour | Each handler asks the reach of the permission its own route declares (`orders.edit`, `orders.process`, `order_desk.view`, `order_desk.process`, `orders.view`); the close asked `orders.close.create`, which is not a permission. A grant that is narrow under the door's permission and wide under another no longer reaches another organisation's order (F-641)                   |
| Scenario document of `PATCH /admin/orders/{id}/status`                                                                                                                                    | spec only | Says the move runs as the named operator behind `orders.edit` (F-640)                                                                                                                                                                                                                                                                                                                |
| `POST /admin/wallets`                                                                                                                                                                     | behaviour | An owner that is nobody is `404 user.not_found`. An existing owner and code answers `200` with that wallet and no creation audit when the currency matches, and `409 wallet.code_taken_other_currency` when it does not; `201` is for a wallet this call made (F-534, F-535)                                                                                                         |
| `GET /admin/wallets?userId=`                                                                                                                                                              | behaviour | Reading a customer's wallets does not provision the default: a customer with none has an empty list. The customer's own `GET /me/wallets` still provisions (F-536)                                                                                                                                                                                                                   |
| `POST /admin/wallet/top-up-products`, `PATCH …/{key}`                                                                                                                                     | behaviour | `currencyCode` and `priceCurrencyCode` must be among the instance's currencies (`422` naming the field, `currency.not_found`). The credit currency stays fixed after creation: a deposit opened with it keeps it (F-533)                                                                                                                                                             |
| The audit row `membership_plan.update`                                                                                                                                                    | behaviour | `metadata.changes` holds every field that changed as `{ from, to }` (key, name, description, category, term, quota, benefits, product, customer group, visibility, active, grace days, trial) beside the key (F-523)                                                                                                                                                                 |

### Behaviour: checkout, promotions, shipping and tax, round 2 (#12)

| Surface                                                                                                                           | Change    | Detail                                                                                                                                                                                                                                                                                                                                     |
| --------------------------------------------------------------------------------------------------------------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Every price a campaign reaches                                                                                                    | behaviour | A `PRICE_OVERRIDE` at or above the price, and a `FIXED` sum larger than the price, leave the price alone and wear no sale badge (they used to raise a price or make it free); only a sale landing exactly on zero is free. Stacked per-cent campaigns combine multiplicatively, never past 100% off (F-481, F-482)                         |
| `POST` and `PATCH /admin/campaigns`                                                                                               | behaviour | A per-cent campaign that names a currency has it looked up: an unknown code is 422 `campaign.currency_unknown` (was 500 later) (F-483)                                                                                                                                                                                                     |
| `PATCH /admin/shipping/carriers/{id}`                                                                                             | behaviour | The merge of the carrier's secrets runs under a lock on its row, so two saves of different secrets at once keep both (F-484)                                                                                                                                                                                                               |
| A code's refusal that names an amount (`coupon.min_subtotal`)                                                                     | behaviour | The amount is written in the cart's currency (its symbol and decimals) and the shop's language; it was always a euro sign and two decimals. Applies to the cart refusal, the dropped-code list and the rulebook preview (F-635)                                                                                                            |
| Coupon rules `COUNTRY` and `WINDOW`                                                                                               | behaviour | `COUNTRY` compares country codes upper-cased on both sides (a rule typed `it` refused a destination `IT`). `WINDOW` excludes its end: at `endsAt` the code is expired, as a campaign is (F-488)                                                                                                                                            |
| `PATCH /admin/coupons/{id}` with `rules`                                                                                          | behaviour | Editing the rules of a code whose rulebook has no published version also writes the rulebook's draft, in one transaction, so a publish after the edit no longer freezes the old rules (F-486)                                                                                                                                              |
| `PATCH /admin/coupons/{id}`                                                                                                       | behaviour | A code whose row goes between the read and the write answers 404 `coupon.not_found` (was 500) (F-487)                                                                                                                                                                                                                                      |
| Coupons on a basket (`GET /cart`, apply, checkout)                                                                                | behaviour | The rulebook version recorded when a code was applied is honoured for `reserve_ttl_hours` (the time a basket holds its pieces, 48 by default) and no longer; after that the current published version applies and the code's `rulesBasis` reads `fallback`. A desk draft has no end (F-485)                                                |
| Amounts in order, claim, invoice and reminder messages (`formattedTotal`, `formattedRefund`, the discretionary-discount `amount`) | behaviour | Written in the currency's own decimals (`JPY 12200`, not `JPY 122.00`); a currency the shop does not list keeps two (F-518)                                                                                                                                                                                                                |
| `GET /cart/shipping-quote?country=&region=&postcode=&divisionId=`                                                                 | additive  | New. The shipping methods that serve the destination, priced for the current cart (its lines, subtotal, currency, the buyer's group and benefits), in the shape of `GET /shipping/offers`; `private, no-store`. The offers route answers a destination alone and is unchanged (F-494)                                                      |
| `GET /shipping/offers`, `GET /cart/shipping-quote`, checkout (`shipping_allowed_methods`)                                         | behaviour | An id in the shop's allow-list of a method that no longer exists is ignored; a list left with no live id narrows nothing. It used to refuse every method that still existed. Checkout reads the list the same way (F-495)                                                                                                                  |
| `POST` and `PATCH /admin/shipping/methods` (`rules`)                                                                              | behaviour | A rule config is checked against the fields the rule declares: an integer field is a whole number, zero or more (422 `shipping.rule_field_not_whole`, naming the field, tier items as `tiers[0].amountMinor`), and a key the rule does not read is refused (422 `shipping.rule_field_unknown`) instead of being stored and ignored (F-497) |
| `GET /admin/shipping/methods/{id}`                                                                                                | additive  | A `rulesPreview`: the fee after each rule of the method for a fixed sample parcel (one 1 kg piece worth 100.00), and `replacesRunningFee` on a rate rule that follows another and does not build on its fee. Chosen as a flag on the read, not a refusal at write, so stored lists stay valid (F-496)                                      |
| `GET /shipping/offers`, `GET /cart/shipping-quote`, checkout                                                                      | behaviour | A destination in several zones is priced by the best zone that holds a rate for the method, then the next one: a postcode zone made for one island no longer hides the methods only its country zone prices. An offer's `zoneKey` names the zone that priced it (F-498)                                                                    |
| `PUT /admin/orders/drafts/{id}/address`, `POST …/address` correction                                                              | additive  | The address takes an optional `divisionId`, stored with it, so a shipping zone made of divisions matches at the desk (F-499)                                                                                                                                                                                                               |
| `POST /admin/tax/classes`, `POST` and `PATCH /admin/tax/zones`                                                                    | behaviour | Two creates of one key: the winner is created and the other is 409 (`tax.class_exists`, `tax.zone_exists`); the later no longer rewrites the earlier class's row and a zone race is no longer 500. An edit that clashes on the key is 409 too (F-500, F-502)                                                                               |
| `POST` and `PATCH /admin/tax/zones` (`isDefault`)                                                                                 | behaviour | At most one default zone, by the partial unique index `tax_zones_one_default` (the migration keeps the highest-priority default and clears the rest). Making a zone the default demotes the previous one in the same transaction; two requests doing it at once leave one and the other is 409 `tax.default_zone_changed` (F-501)          |
| `POST` and `PATCH /admin/tax/rates`                                                                                               | behaviour | The overlap look-up and the write run under an advisory lock on the (class, zone) pair, so two creates of overlapping rates no longer both pass: the second is 409 `tax.rate_overlap` (F-505)                                                                                                                                              |
| The expiring-rate alert (`commerce.tax_rate.expiring`)                                                                            | behaviour | A successor is a rate that starts no later than the expiring one ends and is still in force after it. A rate starting a year later no longer counts, so the gap raises the alert (F-503)                                                                                                                                                   |
| `GET /admin/tax/rates?classKey=&zoneKey=`                                                                                         | behaviour | A key that names no class or zone is 422 naming the field (it was dropped from the question and every rate was answered) (F-504)                                                                                                                                                                                                           |
| `GET /admin/tax/resolve`                                                                                                          | behaviour | An `at` that is not a date is 400 (it was passed on and failed later); a `userId` that names no customer is 404 `user.not_found` instead of being previewed as a private customer (F-506, F-507)                                                                                                                                           |
| `PUT /admin/tax/customers/{userId}/tax-profile` (exemption fields)                                                                | behaviour | Setting or changing `taxExempt`, `exemptionReference`, `exemptionValidUntil` or `exemptionNote` needs `users.tax_confirm.create` as well as `users.edit`; without it the write is 403 `tax.exemption_needs_confirm_capability` and nothing is stored (F-490)                                                                               |
| Tax treatment (`reverseChargeDenied`, `GET /admin/tax/resolve`, order tax snapshot)                                               | behaviour | A reverse charge needs the buyer's confirmed VAT id to belong to the destination state and not to the seller's. Otherwise the sale is taxed and `reverseChargeDenied` is the new value `vat_id_country_mismatch` (a record with no country fails closed) (F-491)                                                                           |
| `POST /checkout/pay-link`                                                                                                         | behaviour | A link on an order that has ended (cancelled, refunded, delivered: a terminal state) is refused at the link check itself, with the same 404 as any unusable link, and the audit row `payment_link.used` records `reason: order_ended` (F-519)                                                                                              |
| `POST /admin/claims/{id}/transition` (and the customer withdrawal)                                                                | additive  | Every claim move writes an audit row `claim.moved` with the actor, the transition, both states and the note given (F-520)                                                                                                                                                                                                                  |
| `POST /admin/claims/{id}/transition` to `rejected`                                                                                | behaviour | A rejection needs a reason: the move's `note`, or a rejected item that carries one; otherwise 422 `claim.move_rejection_reason_required`. The customer's message leads with the note (F-521). Applies to the seeded process; a shop that edited its own rejection moves adds the guard `guard.rejection_reason_given` to them              |
| `POST /orders/{id}/withdraw` (`withdrawal.notes`)                                                                                 | behaviour | The three notes come from the message catalogue (`withdrawal.note_*`, en and fa) in the order's language and are worded for any shop; the old text about a provenance seal and an authenticity guarantee is gone (F-642)                                                                                                                   |

### Behaviour: forms, collections, user posts, newsletter and saved items, round 2 (#15)

| Surface                                                                         | Change    | Detail                                                                                                                                                                                                                                   |
| ------------------------------------------------------------------------------- | --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /forms/{slug}`                                                             | behaviour | A field's `label`, `helpText` and its choice labels are the requested language's translation (requested, default, base); a choice's `value` and a per-form label override are unchanged (F-431)                                          |
| `POST /forms/{slug}/submissions`                                                | behaviour | The 422 field messages are worded in the request's language (F-623); the honeypot's 201 carries a random string `id` of a real one's shape and still stores and mails nothing, so `id` is never null (F-624)                             |
| `POST /forms/{slug}/submissions`, `POST /admin/submissions/{id}/replies`        | additive  | A submission stores the language it was written in (`form_submissions.locale`, null on older rows), and the reply mail is sent in it (F-448)                                                                                             |
| `GET /admin/submissions` `formSlug`                                             | behaviour | Resolved inside the acting organisation first: an unknown slug and another organisation's form are `404 form.form_not_found`; a form of the caller's own with no leads is the only empty page (F-449)                                    |
| `GET /admin/submissions` `ownerId`                                              | behaviour | The sender filter is open to whoever may list leads; no supervisory permission is needed. The parameter keeps its name and its description says it is the sender; leads have no assignee (F-450)                                         |
| `GET /collections/{key}`                                                        | additive  | An `entry` member carries `typeKey`, `path` (its canonical path, else `/{slug}`) and `image` (its social image as an asset, or null) (F-432)                                                                                             |
| `GET /collections/{key}`                                                        | behaviour | `collection.purpose`, the editor's note, is no longer in the public answer; the admin read keeps it (F-433). Sisters of one piece show once, at the first place, in the reader's language (F-434)                                        |
| `POST /admin/collections/{id}/items`                                            | behaviour | Adding an entry whose sister is already a member is `409 collection.member_exists` (F-434)                                                                                                                                               |
| `DELETE /admin/collections/{id}/items/{itemId}`                                 | fix       | The gap is closed at the position read under the collection's row lock, so a removal beside a reorder renumbers the right rows (F-435)                                                                                                   |
| `PATCH /admin/ugc/{id}/moderate`, `PATCH /admin/ugc/profiles/{userId}/moderate` | behaviour | The author is told each decision that changes the status, once: approve, reject, approve is three notices; a repeat of the status already held sends none (F-436)                                                                        |
| `PATCH /admin/ugc/{id}/moderate`, `GET /admin/ugc/{id}`                         | behaviour | An approval settles the post's open reports: they stay as history with `reports[].resolvedAt` (additive), `reportCount` goes back to zero and counts open reports only (F-437)                                                           |
| `GET /admin/ugc/{id}`                                                           | fix       | An operator who reaches every organisation gets the thread of the post's own organisation, not an empty one (F-438)                                                                                                                      |
| `POST /ugc/{id}/report`                                                         | behaviour | Holding a post at the report threshold refreshes the entry's composed pages (F-439)                                                                                                                                                      |
| `PATCH /me/ugc/{id}`                                                            | behaviour | An edit is screened for spam as a new post is (a hit is SPAM, answered to the author as pending); the write repeats the status, the window and the undeleted row, and a lost race is `409 ugc.this_post_can_no_longer_be` (F-440, F-441) |
| `GET /content/{typeKey}/{slug}/page` `ugc.comments.count`                       | fix       | Counts what the thread shows: answers under a withdrawn comment, and below the type's depth, are not counted (F-442)                                                                                                                     |
| `GET /newsletter/unsubscribe/{token}`                                           | behaviour | Works with the newsletter feature switched off. The method is unchanged; subscribe and confirm stay behind the feature (F-443)                                                                                                           |
| `GET`, `POST`, `DELETE /me/saved-articles`                                      | behaviour | Depend on the engagement module only, no longer on the `cases` feature (so not on `forms` either) (F-447)                                                                                                                                |
| `GET /me/saved-searches/{id}/run`                                               | behaviour | Passes the storefront (`x-storefront-key` is consulted on this one `/me` read) and the negotiated language: the run lists that organisation's entries, in that language, with that site's links (F-445, F-446)                           |

### Behaviour: notifications, reminders, push, chat bots and cases, round 2 (#16)

| Surface                                                                       | Change    | Detail                                                                                                                                                                                                                                                                                                                     |
| ----------------------------------------------------------------------------- | --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PATCH /admin/notifications/events/{key}`, `PATCH …/{key}/channels/{kind}`    | behaviour | An event of a mandatory group cannot be switched off, and the last enabled route of one cannot be switched off: `409` `notification.event_mandatory_cannot_switch_off` / `notification.event_last_route_cannot_switch_off` (F-537, F-552). The audit row of a patch now carries `{ field: { before, after } }` (F-649)     |
| `DELETE /admin/notifications/channels/{id}/patterns/{patternId}`              | behaviour | Removing the last pattern of an event whose SMS form is `pattern` is `409` `notification.pattern_last_of_pattern_event` (F-537)                                                                                                                                                                                            |
| `PUT /admin/notifications/events/{key}/channels/{kind}/order`, `POST …/steps` | behaviour | A repeated step id is `422` `notification.route_order_duplicate_step`; two concurrent appends: the second is `409` `notification.route_changed_concurrently` (F-550)                                                                                                                                                       |
| `POST /admin/notifications/events/{key}/test`                                 | behaviour | The render is inside the guarded block: a template the contract refuses is `422` `notification.test_template_refused`; a disabled event answers with the key `notification.test_event_disabled`; an SMS test uses the event's pattern and `smsForm`; the skipped row names the real transport (F-538, F-551, F-648, F-651) |
| `PUT /admin/notifications/events/{key}/templates/{kind}`                      | behaviour | An audience the event is not sent to is `422` `notification.template_audience_not_of_event` (F-560); a text of a consent-gated event without its unsubscribe variable is `422` `notification.template_needs_unsubscribe` (F-559)                                                                                           |
| `POST …/templates/{kind}/reset`                                               | behaviour | Restores the copy of the kind (`defaultsByKind`), not the event's default text (F-558)                                                                                                                                                                                                                                     |
| `POST /admin/broadcasts/` and `PATCH …/{id}`                                  | behaviour | `class` is optional and defaults to `marketing`; `service` needs `confirmService: true`, else `422` `broadcast.service_needs_confirmation`. `confirmService` is a new optional boolean. A `service` broadcast respects only transactional rules (F-540)                                                                    |
| `POST /admin/broadcasts/{id}/preview`, `…/cancel`                             | behaviour | The preview carries the same way-out link recipients get (the consent record's sample link); a broadcast whose fan-out gave up (`FAILED`) can be cancelled, which cancels its queued deliveries (F-539, F-541)                                                                                                             |
| Event `broadcasts.failed`                                                     | additive  | New event (admin audience; email and inbox): the sender is told when the fan-out gives up (F-539)                                                                                                                                                                                                                          |
| Settings `notifications_channel_*_<kind>`                                     | additive  | Fifteen new number settings: the channel limits can be overridden per channel kind; the bare key still applies to a kind with no override (F-543)                                                                                                                                                                          |
| `GET /admin/notifications/channels…` `health.lastError`                       | behaviour | A message key (`notification.provider_failed_*`) or a sanitised code, never the raw provider text (F-544)                                                                                                                                                                                                                  |
| Delivery rows skipped before any provider ran                                 | behaviour | Record the account and the real transport kind (F-548); a receipt awaited from a gateway callback is aged to `unknown` after the same horizon as a polled one (F-549)                                                                                                                                                      |
| `GET /admin/chat-bots/updates`, the update status                             | additive  | New statuses `UNHANDLED` (no handler composed for the messenger) and `SETTLED` (an operator closed it) (F-546). Migration `20270104090000_chat_bot_update_states`                                                                                                                                                          |
| `POST /admin/chat-bots/updates/{id}/retry`, `…/{id}/settle`                   | additive  | New: retry re-queues a `FAILED` or `KEPT` update as new, settle closes one as looked at; both audited (`chat_bot.update_retried`, `chat_bot.update_settled`); `409` `chat_bots.update.not_retryable` / `not_settleable`, `404` `chat_bots.update.not_found` (F-545)                                                        |
| `POST /admin/chat-bots/channels/{channelId}/webhook`                          | behaviour | The secret is stored first, then the messenger is told; when the messenger refuses, the old secret is restored and the answer is `502` `chat_bots.webhook.refused` (it was `409`) (F-547)                                                                                                                                  |
| `POST /me/notifications/read`                                                 | behaviour | `ids: []` marks nothing and returns the same unread count; only an omitted `ids` means all (F-553)                                                                                                                                                                                                                         |
| `PATCH /me/notification-preferences`                                          | behaviour | The list is validated, then saved together with `tracking` in one transaction: a `422` leaves the tracking choice unchanged (F-554). `GET` also reads the older preference bag the send reads, so a muted switch no longer reads as on (F-556)                                                                             |
| `POST /me/push-devices`                                                       | behaviour | A repeat registration without `label` keeps the stored label (F-557)                                                                                                                                                                                                                                                       |
| Case status event (`case.status_changed`)                                     | behaviour | `note` is a variable of the event and appears in the message (F-561)                                                                                                                                                                                                                                                       |
| `GET …/documents/{docId}/download` (admin and member)                         | behaviour | The scan verdict is checked before the single-use token is spent and before the `case_document.downloaded` audit row; an infected file is `404` and nothing is recorded (F-562)                                                                                                                                            |
| `POST /admin/cases/{id}/documents/{docId}/download-token`                     | behaviour | Needs `cases.edit` (the permission that reviews a document) instead of `cases.process`; `cases:author` can now open what it can decide on. Status moves and assignment stay `cases.process` (F-563)                                                                                                                        |
| Reminder scanner `membership_expiring`                                        | behaviour | Implements `uselessAfter`: quiet hours or the frequency cap drop the warning rather than defer it past the membership's end (F-650)                                                                                                                                                                                        |
| `DELETE /admin/notifications/channels/{id}`                                   | behaviour | Summary reworded: blocked while the channel is the only route of an event (F-647). Behaviour unchanged                                                                                                                                                                                                                     |

### Behaviour: media, menus, redirects, sitemap, short links and link checks, round 2 (#17)

| Surface                                                         | Change    | Detail                                                                                                                                                                                                                                                                                                                                                           |
| --------------------------------------------------------------- | --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /admin/links/checks`, `…/{id}`, `…/{id}/results`, `POST …` | behaviour | Each asks the reach of the permission its own route declares (`links.list`, `links.view`, `links.create`), not `content.view` (F-404). The coverage sentence is localised (F-619)                                                                                                                                                                                |
| Link-check runs                                                 | behaviour | A run still `RUNNING` two hours after it started is closed as `FAILED` (`link_check.stalled`) by a sweep in the worker and on the next start (F-405)                                                                                                                                                                                                             |
| Admin search, bulk actions, `GET /admin/resources/media`        | behaviour | A provider, action or resource may carry the permission it needs; media search needs `media.list`, media bulk needs `media.destroy` (F-408)                                                                                                                                                                                                                      |
| `DELETE /admin/media/{id}`                                      | behaviour | Every delete is audited as `media.deleted` with `forced`; the refusal counts the same usages it lists, text references included, in the caller's organisation, trashed entries excluded (F-406, F-407). The audit action `media.force_deleted` is not written                                                                                                    |
| `PUT /admin/media/{id}/focal-point`, `…/poster`                 | behaviour | Audited (`media.focal_point_set`, `media.poster_set`); a focal change drops the cached variants (F-412, F-428)                                                                                                                                                                                                                                                   |
| Image variants                                                  | behaviour | Stored per organisation and upload policy (`media/<checksum>/<org>/<policy>/<name>.webp`); a regeneration compares widths and heights, not names only (F-413)                                                                                                                                                                                                    |
| `GET /media/{id}/{variant}`                                     | behaviour | `Cache-Control: public, max-age=0, must-revalidate` and an `ETag`; `304` on a match. The original keeps its immutable year. Chosen over a versioned address so existing URLs keep working (F-410)                                                                                                                                                                |
| `GET /media/{id}` download names                                | behaviour | A non-ASCII name is sent as `filename*=UTF-8''…` (RFC 6266) beside an ASCII `filename` (F-411)                                                                                                                                                                                                                                                                   |
| Upload policies                                                 | behaviour | Deleting a policy removes its pending grants (`ON DELETE CASCADE`); their staging objects are no longer swept (F-427)                                                                                                                                                                                                                                            |
| Upload grants                                                   | behaviour | A confirmed grant that never became an asset is reclaimed (object deleted, grant `REJECTED`) and answers `410 upload_grant.content_rejected` (F-429, F-430)                                                                                                                                                                                                      |
| `PATCH /admin/menus/{id}/items/{itemId}`                        | behaviour | A move and its field changes are one write (F-409). Reorder and menu delete are audited with their order and `{slug, name}` (F-620, F-621)                                                                                                                                                                                                                       |
| Redirect hits                                                   | behaviour | Counted on cache answers too, batched (F-414). A disabled rule is treated as absent, exact and pattern (F-416)                                                                                                                                                                                                                                                   |
| A slug change or move onto a path an enabled manual rule holds  | behaviour | `409 redirect.path_taken_by_rule`; only automatic rules at the target are removed (F-415)                                                                                                                                                                                                                                                                        |
| Short links                                                     | behaviour | A trashed target does not follow (404); a past `expiresAt` is `422 short_link.expiry_in_past`; the QR needs a live target; the QR's ETag includes the storefront address; a non-ASCII target is percent-encoded (F-424, F-425, F-426)                                                                                                                            |
| `GET /seo/sitemap-{locale}-{n}.xml` on an empty store           | behaviour | Builds the whole site, so the index lists every locale (F-418)                                                                                                                                                                                                                                                                                                   |
| The sitemap                                                     | behaviour | Publish, unpublish, trash, restore, term writes and `robots_disallow` ask for a rebuild (F-417); `<loc>` and hrefs are percent-encoded (F-422); a composed address is listed (F-419)                                                                                                                                                                             |
| `GET /seo/canonical`                                            | behaviour | The canonical of a page in a type with `composedUrls` is its composed address, which is what a move redirects to (F-419)                                                                                                                                                                                                                                         |
| `GET /seo/sitemap.html`                                         | behaviour | The canonical is `/seo/sitemap.html`; `lang` and `dir` follow the request's locale (F-622)                                                                                                                                                                                                                                                                       |
| Setting `term_path_pattern` (default `/{key}/{slug}`)           | additive  | Where a taxonomy term's page lives. `{slug}` is required, `{key}` optional; anything else, or a value that is not a path, is `422`. The sitemap and `GET /search` both build a term's path from it, so the sitemap's term URLs move from `/taxonomies/{key}/{slug}` to `/{key}/{slug}` by default, and a change of the setting rebuilds the sitemap (F-625, #15) |

### Additive and behaviour: the panel's forms, coupon and shipping descriptors, renditions and saved views (#144, #145, #146, #147)

| Surface                                                                                               | Change    | Detail                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ----------------------------------------------------------------------------------------------------- | --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /admin/coupons/rule-types`                                                                       | additive  | New (`coupons.list`). Every rule type with its label, description, kind (gate or effect), `legacy` flag and settings: each with its type, `unit` (`minor`, `percent`, `count`, `datetime`), what it `refersTo`, its bounds and whether it is required. Labels and descriptions come from the catalogue under `coupon.rule_type.*` and `coupon.rule_setting.*`; a module's own rule ships its keys (#144)                                                                                                         |
| `GET /admin/coupons` rule `config` schema                                                             | spec only | The description now says what a scope rule's ids are (a brand scope holds the brand ENTRY id, not its name), that amounts are minor units, how free shipping is applied (by checkout and the order desk) and that the gift rule is legacy (#144)                                                                                                                                                                                                                                                                 |
| `PATCH /admin/coupons/{id}` with `rules`, rulebook publish                                            | behaviour | A rule stored before a refusal existed and sent back unchanged is no longer refused by it (a `GIFT_WITH_PURCHASE` rule saved earlier can be kept while another field changes); a new or edited rule is still refused, and the shape check still runs on every rule. It used to refuse the whole edit (#144)                                                                                                                                                                                                      |
| `GET /admin/users?ids=`                                                                               | spec only | Nothing changed: the list contract already takes `ids` (comma-separated, at most 100, `list.id_set_too_large`; repeated `ids=a&ids=b` is refused by design). The route description now says so and a test pins it (#144)                                                                                                                                                                                                                                                                                         |
| `POST` and `PATCH /admin/shipping/slots` (`weekdays`), `GET …/slots`, `GET /shipping/delivery-window` | additive  | A slot takes `weekdays` (ISO, 1 Monday to 7 Sunday; empty is every day, the default). A slot booked on another day is `400 checkout.delivery_slot_not_that_day`. Note the window's `closedWeekdays` stays 0 Sunday to 6 Saturday (#145)                                                                                                                                                                                                                                                                          |
| `GET /shipping/delivery-window`, `GET /admin/shipping/methods/{id}/availability` (`remaining`)        | behaviour | A date's `remaining` leaves out the slots that do not run that weekday. It used to list every slot, and a slot missing from a date was documented as having full capacity, which was never true (#145). Migration `20270107090000_shipping_slot_weekdays`                                                                                                                                                                                                                                                        |
| `GET /admin/shipping/descriptors` (`carrierProviders[].configFields`)                                 | additive  | Each carrier provider lists the settings it takes in the shape of the notification providers' `configFields`; `null` for a provider that declares none, `[]` for the manual one (#145)                                                                                                                                                                                                                                                                                                                           |
| `POST` and `PATCH /admin/shipping/carriers` (`settings`)                                              | behaviour | For a provider that declares `configFields`, `settings` is an allow-list: an unknown key is `422 validation.additionalProperties`, a value of the wrong type, out of its pattern or missing is `validation.invalid`, `validation.pattern` or `validation.required`, at `settings.<name>`. A provider that declares none is unchanged (#145)                                                                                                                                                                      |
| `GET /admin/shipping/descriptors` (`lists`, rule fields `currency` and `list`)                        | additive  | `lists.productKinds` (the kinds this instance sells) and `lists.timeZones` (IANA names, with `UTC`). A rule field says `currency: "order"` when it is an amount, and `list` (`productKinds` or `entries`) when its values come from a list. The schema descriptions of `thresholdMinor`, `minMinor`, `maxMinor` and the method `rules` and window `timezone` say the same; a shipping rule's `collections` are entry ids (a product's collection and brand entries), not the curated `/admin/collections` (#145) |
| `POST` and `PATCH /admin/upload-policies` (`renditionSet.<name>`)                                     | additive  | A rendition takes `fit` (`cover`, the default and the old behaviour, or `contain`: the whole image inside the box) and `format` (`webp`, the default, `avif`, `jpeg` or `png`). `format` is refused with `fromVideoAtSec`. No migration: the set is stored as JSON (#145)                                                                                                                                                                                                                                        |
| `GET /admin/media…`, `GET /media/{id}/{variant}`                                                      | additive  | A variant carries `format` when it is not webp, is stored under its own extension and served with its own content type. A regeneration pass treats a rendition declared in another format as out of date and deletes the object it replaces (#145)                                                                                                                                                                                                                                                               |
| `GET /admin/notifications/channels/providers`, bot dialects (`configFields[].patternMessageKey`)      | additive  | A field with a `pattern` names the catalogue key of the message to show when a value does not match it. A provider that declares a pattern without one fails at boot (#146)                                                                                                                                                                                                                                                                                                                                      |
| `POST` and `PATCH /admin/notifications/channels` (`config`)                                           | behaviour | A `null` (or an empty string for a text field) clears an optional non-secret field and removes its key; for a required field it is `422 validation.required`. It used to be refused as an invalid value (#146)                                                                                                                                                                                                                                                                                                   |
| `POST` and `PATCH /admin/profile-fields` (`config.pattern` of `text` and `textarea`)                  | additive  | A text field takes a `pattern` (unanchored, at most 200 characters). A value that does not match is `422 field.text.pattern`; a pattern that does not compile, or sent for a type without one, is `422 profile_field.pattern_invalid` at `config.pattern`. The pattern applies on every surface that uses the text type; only profile definitions check it when written (#146)                                                                                                                                   |
| `GET /admin/field-metadata/option-sources`                                                            | additive  | New (any signed-in operator). The registered option sources with `key`, `labelKey` (null when none), description and `since`, so a form can offer them by name (#146)                                                                                                                                                                                                                                                                                                                                            |
| `GET /admin/saved-views/?withCounts=true`                                                             | additive  | Each view carries `count`: its list's total for its filters, got by running the list as the caller. At most 20 views of a page are counted, each with a two-second limit; `count` is `null` for the rest, on failure, for a report favourite and for a query not in the named shape (#147)                                                                                                                                                                                                                       |
| `POST` and `PATCH /admin/saved-views` (`query`)                                                       | behaviour | A query in the named shape `{ filters, sort, columns }` is checked: a filter the target list does not take, one of paging, or a value its schema refuses is `422 saved_view.filter_unknown` or `saved_view.filter_invalid` at `query.filters.<name>`; bad `sort`, `columns` or `filters` types are 422 at `query.<key>`. A query with none of the three keys is stored as before (#147)                                                                                                                          |

### Behaviour: entries, blocks, layouts, albums, user posts, prices and reads, round 2 (#14)

| Surface                                                                                   | Change    | Detail                                                                                                                                                                                                                                                                                                                                        |
| ----------------------------------------------------------------------------------------- | --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /albums/{id}/download`                                                              | behaviour | A grant that was withdrawn is refused with 410 `album.link_revoked` before any file is fetched; the route declares 403 and 429 (F-372, F-613)                                                                                                                                                                                                 |
| `POST` and `PATCH /admin/entries/{id}/blocks`                                             | behaviour | The visibility period is judged on the dates the block will have after the save (the stored ones merged with the body), so a change of one end cannot cross the other (F-373)                                                                                                                                                                 |
| Block add, change, remove and reorder                                                     | additive  | Each writes the audit row `entry_block.write` (operation, block, before, after). Blocks carry no version history, so there is no rollback of a block (F-374)                                                                                                                                                                                  |
| `POST /entries/{id}/posts`                                                                | behaviour | A rating on a comment, or on a review when `rating.enabled` is off, is 422 `ugc.rating_not_accepted`. A second live review by one account of one entry is 409 (a partial unique index `ugc_posts_one_review_per_user`; the migration soft-deletes the later duplicates). The page is refreshed (F-375, F-376, F-377)                          |
| User-post spam word list                                                                  | behaviour | A word matches on Unicode word boundaries, so a word of the list inside a longer word (or a letter of another script) no longer matches (F-378)                                                                                                                                                                                               |
| `PUT` and `DELETE /admin/entries/{id}/prices/{currency}`, layout rows and templates       | behaviour | Gated by `content.*` view, edit and destroy grants, as the entry's own writes are (they asked for `content_types.*`); a price write or delete audits `entry_price.write` with before and after and refreshes the page; a row delete audits `entry_row.write`, drops its references and refreshes the page (F-379, F-380, F-381, F-398, F-399) |
| `GET /admin/entries/{id}/specs`, `PUT` of the same and the public specs and compare reads | behaviour | Answer 404 when the `specs` feature is off (F-400)                                                                                                                                                                                                                                                                                            |
| `GET /admin/entries?isTemplate=`                                                          | behaviour | Filters on templates; it was a 500 (F-382)                                                                                                                                                                                                                                                                                                    |
| `POST /admin/entries` (`locale`)                                                          | behaviour | A language the instance has not enabled is 422 (`locale.not_enabled`); no `locale` takes the instance's default (F-383). `PATCH` already refused a stale `version` with 409 `common.changed_since_read` (F-384, checked, unchanged)                                                                                                           |
| `DELETE /admin/entries/{id}`                                                              | behaviour | Lifting the children to the grandparent writes the redirects of a composed address and refreshes every page below, as a move does; the entry's group releases its shared-field codes when no live sister remains (F-385, F-403). A renamed entry refreshes the pages below it (F-379)                                                         |
| `POST /admin/entries/{id}/restore`                                                        | behaviour | The restored entry claims its shared-field codes again: if another product holds one now it is 409 `entry.shared_field_value_taken` and nothing is restored (F-403)                                                                                                                                                                           |
| `POST` and `DELETE /admin/entries/{id}/translations/link`                                 | behaviour | A link moves the claimed codes of the group that joins to the merged group; an unlink moves them with the entry only when no live sister is left in the old group (F-401)                                                                                                                                                                     |
| Every write that puts an entry in a translation group                                     | behaviour | One live entry per group and language, by the partial unique index `entries_translation_group_locale_live` (the migration detaches the later duplicates into groups of their own). A race is 409 `entry.translation_locale_exists` (F-402)                                                                                                    |
| Schedule sweep and `PUT /admin/entries/{id}/schedule`                                     | behaviour | A refusal mails once per entry, time and reason; an unknown error is logged and notified once; refused entries are passed over, so one cannot starve the rest of a batch. Scheduling a published entry is 409 `entry.schedule_already_published`, a template 422 `entry.schedule_template` (F-386, F-387, F-388, F-390)                       |
| `GET /content/{type}/{slug}/preview`                                                      | behaviour | Read with the operator's entitlements and, with `?at=`, at that time (F-389)                                                                                                                                                                                                                                                                  |
| Public reads of entries                                                                   | behaviour | A page read counts a view; the singleton honours `locale` and the teaser rule; a list filtered by language lists that language only; related entries are the reader's language and gated rows are shown (F-391, F-392, F-393, F-394, F-395, F-397)                                                                                            |

### Documentation: the published description of `isRequired` (#18, stale documents)

| Surface                                                                                                                                               | Change      | Detail                                                                                                                                                                                                                                                                                                                                         |
| ----------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST` and `PATCH /admin/documents`, `GET /admin/documents`, `GET /admin/documents/{key}`, `GET /documents/{key}`, `GET /me/documents` (`isRequired`) | description | The field's description now says what the flag does: it blocks nothing by itself, only routes that opt in with `requiresAcceptance` refuse a person who has not accepted the current version, and turning it off opens all of them at once; registration has its own flag, `requiredAtRegistration`. No shape and no behaviour changes (F-208) |

### Panel: channel limits, variable labels, `tel:` in email, the editor upload (#155)

| Surface                                                                                                   | Change      | Detail                                                                                                                                                                                                                                                                                                                               |
| --------------------------------------------------------------------------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /admin/notifications/providers`                                                                      | additive    | Each channel carries `limits`: `bodyMaxChars` (SMS: 480, a longer body is cut and ends in `…`), `smsParts` (what one part holds in GSM-7 and UCS-2), `buttonsMax` and `buttonDataMaxBytes` (chat). Each is `null` where nothing is enforced: push and inbox have no limit of their own. Read from the constants the render path uses |
| `GET /admin/notifications/events`, `GET /admin/notifications/events/{key}`, the template reads and writes | additive    | A `variableInfo` list beside `variables`, in the same order: `{ name, labelKey, example }`. `labelKey` is `notification.variable.<name>` (one label per name across events, in the catalogue in en and fa); `example` is `null` where no honest example exists                                                                       |
| Email template bodies (`PUT /admin/notifications/events/{key}/templates/…`)                               | behaviour   | `tel:` links are kept when a template is saved, as the rich-text sanitiser keeps them. They were stripped to a bare `<a>`                                                                                                                                                                                                            |
| `POST /admin/media/editor`                                                                                | description | The description says what it is: the ordinary upload with a smaller answer (`{ assetId, kind, url }`, 200), the same permission, organisation and pipeline. No shape and no behaviour changes                                                                                                                                        |
| `GET /admin/media/orphans`, `DELETE /admin/media/{id}`                                                    | description | No change: an image embedded in a rich-text body is matched by the asset id its URL carries, so it is not reported and its delete is refused. Pinned by a test                                                                                                                                                                       |

### Behaviour: an order records the version of the terms it was placed under (#12, F-522)

| Surface                                                                                                                  | Change    | Detail                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------------------------------------------------------------------------------------------------------------------ | --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Setting `checkout_terms_document` (group `legal`, instance-only)                                                         | additive  | Names the document a checkout agrees to, by key. `terms` by default; empty means none (F-522)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `POST /checkout` (an order's `termsVersionId`)                                                                           | behaviour | When that document has a current published version, the order records it (`orders.terms_version_id`, nullable, restricting foreign key to the version). A signed-in buyer's acceptance of the same version is written in the same transaction (address and device as `POST /me/documents/{key}/accept` does; not written when an operator acts as the buyer); a guest's order carries the version only. `consentAccepted: true` is still required, and `consent_doc_version` is still frozen, so an instance that configures no document, or has none published, sees no change (F-522) |
| `GET /me/orders`, `GET /me/orders/{id}`, `POST /checkout`, `GET /admin/orders` and the other order reads (`agreedTerms`) | additive  | `agreedTerms: { key, version, versionId, effectiveAt } \| null`: the document and the version the order was placed under; null when none, and on every order placed before (F-522)                                                                                                                                                                                                                                                                                                                                                                                                      |
| `GET /admin/documents/{key}` and the version reads and writes (`id`)                                                     | additive  | A version carries its `id`, which is what `agreedTerms.versionId` names, so the panel opens the text an order was placed under from the document it already reads (F-522)                                                                                                                                                                                                                                                                                                                                                                                                               |

## The panel's owed items: form audit rows, tax class lifecycle, a subscriber read and named schemas (#20)

| Surface                                                                                                                               | Change    | Detail                                                                                                                                                                                                                                                                                                                                                                                       |
| ------------------------------------------------------------------------------------------------------------------------------------- | --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST`, `PATCH` and `DELETE /admin/forms`, and the same on `/admin/form-fields`                                                       | additive  | Each write leaves an audit row: `form.create`, `form.update`, `form.publish` (a status change to PUBLISHED, with `from` and `to`), `form.delete`, `form_field.create`, `form_field.update` and `form_field.delete`, with the actor. The audit action list gains the seven values (1470)                                                                                                      |
| `GET /admin/tax/classes`, `GET /admin/tax/classes/{id}`                                                                               | additive  | A class carries `isActive` (default true). The column is new (`20270108110002_commerce__tax_class_is_active`)                                                                                                                                                                                                                                                                                |
| `PATCH /admin/tax/classes/{id}` (`isActive`)                                                                                          | behaviour | A class can be retired. The default class cannot (409 `tax.default_class_required`). A retired class stays on every product, rate and method that names it                                                                                                                                                                                                                                   |
| `POST` and `PATCH /admin/entries` (`data.tax_class`)                                                                                  | behaviour | A retired class is refused to a product that does not already name it (422 on `tax_class`, `tax.class_inactive`); a product that already names it saves unchanged                                                                                                                                                                                                                            |
| `DELETE /admin/tax/classes/{id}`                                                                                                      | additive  | New, experimental. 204 for a class nothing names, with the audit row `tax_class.delete`. 409 `tax.class_in_use` while a rate, a shipping method, a product or a content type's sale config names it (the message says which and how many); 409 for the default class; 403 to a company's own operator                                                                                        |
| `GET /admin/newsletter/subscribers/{id}`                                                                                              | additive  | New, experimental. One subscriber in the shape of its list row, never a token hash, under the list's permission. The newsletter list is the instance's, so there is no organisation to narrow by                                                                                                                                                                                             |
| Eight objects in the OpenAPI document (`User`, `Role`, `Organisation`, `Setting`, `Currency`, `ProductUnit`, `Wallet`, `Transaction`) | additive  | Each is a named component, and the operations that returned the object written out inline now `$ref` it (`Order`, `Entry` and `Asset` were already). No property, type or `required` entry changes; `npm run spec:diff` reports no break. One documentation effect: the three `Currency` operations carried the schema's example on the media type, and it is now on the component (1465 A5) |

### Payments: Iranian gateways, their descriptors and the POST return (#157)

| Surface                                                                    | Change    | Detail                                                                                                                                                                                                                                                                                                 |
| -------------------------------------------------------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Payment providers `saman`, `zibal`, `payping`                              | additive  | New gateways, declared in every instance and connected only where a payment method holds their credentials. All three answer `redirect` and finish on a return. None refunds through the gateway: a refund is refused with `payment_gateway.refund_not_supported`, as ZarinPal's is                    |
| `GET /admin/payments/methods` (`providers[]`)                              | additive  | Each provider carries `labelKey`, `localizedLabel` (in the request's language), `credentialFields` and `settingFields`: the fields a method of it holds, each with `key`, `labelKey`, `label`, `required` and `type` (`text`, `multiline`, `url`, `boolean`); `null` for a provider that declares none |
| `GET /checkout/payment-methods`, `GET /payments/methods`                   | behaviour | A method whose provider declares a required credential or setting the method does not hold is no longer listed. Stripe and the offline provider declare none and are unaffected; a ZarinPal method without its merchant id or callback address, which failed at the start, is no longer offered        |
| `POST /payments/return/{providerKey}`                                      | additive  | New. The return for a gateway that posts the payer back with a form: the form's fields and the query are read together and the route answers as the GET does (303 to the result page). The cross-site write guard does not refuse it: it reads no cookie                                               |
| `GET /payments/redirect/{providerKey}?ref=`                                | additive  | New. An HTML page that posts the payer to a gateway that accepts no link; such a gateway's start answers a `redirectUrl` here. 404 for a reference the provider did not start or that is no longer pending                                                                                             |
| `GET /payments/return/{providerKey}`, `GET /checkout/return/{providerKey}` | behaviour | A reference that names an attempt another provider started settles nothing and answers as an unknown reference does (`cancelled`, naming no payment); it used to be settled by the provider whose route was called                                                                                     |
| A confirmed gateway return                                                 | behaviour | A gateway that names its charge (a bank receipt, a tracking number) has it recorded as the attempt's charge id, unique per provider: a receipt that already confirmed one attempt confirms no other, and the attempt is marked `payments.charge_reused`                                                |

### Payments: Vandar, Aqayepardakht, BitPay and NextPay (#157)

| Surface                                                             | Change   | Detail                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Payment providers `vandar`, `aqayepardakht`, `bitpay_ir`, `nextpay` | additive | New gateways on the Iranian gateway kit, declared in every instance and connected only where a payment method holds their credentials. All four answer `redirect` and finish on the GET return; none refunds through the gateway (`payment_gateway.refund_not_supported`). Aqayepardakht counts in tomans: a rial amount that is no whole toman is refused before the gateway is called. NextPay is built from archived documentation and its live service is unconfirmed |

### Payments: Mellat, Sadad and Parsian (#157)

| Surface                                                              | Change    | Detail                                                                                                                                                                                                                                                                                                                                                                                                               |
| -------------------------------------------------------------------- | --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Payment providers `mellat`, `sadad`, `parsian`                       | additive  | New bank gateways on the Iranian gateway kit, declared in every instance and connected only where a payment method holds their credentials. Each bank posts the payer back to `POST /payments/return/{providerKey}`. Mellat's start answers a `redirectUrl` on `GET /payments/redirect/mellat`, the page that posts the payer to the bank. None refunds through the gateway (`payment_gateway.refund_not_supported`) |
| A Sadad return the bank answers with a refusal not known to be final | behaviour | Answered 502 and the attempt left pending for reconciliation, as a transport failure is: Sadad documents no "already verified" code, so a refusal after a verify that timed out cannot be told from a real one                                                                                                                                                                                                       |

### Payments: Pasargad, Iran Kish and Asan Pardakht (#157)

| Surface                                                     | Change    | Detail                                                                                                                                                                                                                                                                                                                                                                                    |
| ----------------------------------------------------------- | --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Payment providers `pasargad`, `irankish`, `asanpardakht`    | additive  | New bank gateways on the Iranian gateway kit, declared in every instance and connected only where a payment method holds their credentials. Pasargad's payer comes back by GET; Iran Kish and Asan Pardakht answer a `redirectUrl` on `GET /payments/redirect/{providerKey}` and the bank posts the payer back. None refunds through the gateway (`payment_gateway.refund_not_supported`) |
| `GET /admin/payments/methods` (`providers[].settingFields`) | additive  | Pasargad declares a setting of its own, `service_url` (`url`, optional): the service address issued with the terminal, defaulting to `https://pep.shaparak.ir/dorsa1`                                                                                                                                                                                                                     |
| `POST` and `GET /payments/return/asanpardakht`              | behaviour | The return names its attempt by the `attempt` query parameter the start put in the return address, since Asan Pardakht's own return is undocumented. An id that names another provider's attempt settles nothing and answers as an unknown reference does                                                                                                                                 |

### Behaviour and additive: storage locations, part 1 (#158, D-010)

| Surface                                                     | Change    | Detail                                                                                                                                                                                                                                                                                                 |
| ----------------------------------------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /health/ready` (`storage`)                             | additive  | A boolean: the active and private storage locations answered a cached check (at most a minute old). It does not decide `ok` or the status code                                                                                                                                                         |
| `POST /forms/{slug}/upload/{fieldKey}` (201)                | behaviour | `url` is left out for a private file, which the public route refuses. The answer is `assetId`, `kind`, `isPrivate` and, for a public file, `url`. It used to answer a URL that answered 404                                                                                                            |
| `POST /media/uploads`, `POST /media/upload-grants`, confirm | behaviour | A private upload whose location is public (a public named target, a public panel location, or the environment's bucket with `S3_PUBLIC=true`) is refused with 409 `media.private_on_public_location`. A private upload with no target goes to the private location, which is the active one unless set |
| `POST` and `PATCH /admin/upload-policies`                   | behaviour | A private policy is refused (`upload_policy.private_on_public_target`) when the location its files would go to is public, including the default one; it used to look at named targets only. `storageTarget` may name `local` and `s3`, and an unknown name is refused by name                          |
| `DELETE /admin/media/{id}`                                  | behaviour | The objects are kept when another asset holds the same bytes in the SAME location; a twin in another location no longer keeps them                                                                                                                                                                     |
| Invoices, exports, imports, data-export bundles             | behaviour | Written to the private location and read from the location their row records, instead of from whatever the instance pointed at                                                                                                                                                                         |
| Setting `media_orphan_purge_enabled` (default off)          | additive  | When on, a daily job deletes at most 100 old, unreferenced public assets, each through the ordinary delete and its audit row (`reason: orphan_purge`)                                                                                                                                                  |

### Additive: storage locations, part 2 — the panel (#158, D-010)

| Surface                                            | Change   | Detail                                                                                                                                                                                               |
| -------------------------------------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /admin/storage/status`                        | additive | New (`storage.view`, instance operators only). Active and private locations, every location with reachability and object counts per kind, unrecorded rows, fallback, mirror, migration               |
| `GET`, `POST /admin/storage/locations`             | additive | New. S3-compatible locations configured in the panel; the credential is sealed and never returned (`credentialsSet`, `credentialsFingerprint`). A name objects live at keeps its endpoint and bucket |
| `PATCH`, `DELETE /admin/storage/locations/{name}`  | additive | New (`storage.config`). A change carries `revision` (stale: 409 `common.changed_since_read`); a location that holds objects keeps its bucket and is not removed; one in use is not removed           |
| `POST /admin/storage/locations/{name}/test`        | additive | New. Writes, looks up and deletes a canary object; answers which step failed. Audited                                                                                                                |
| `PUT /admin/storage/private-location`              | additive | New. Where private uploads with no target and every generated document go; a public location is 409 `storage.private_location_public`                                                                |
| Capabilities `storage:status`, `storage:configure` | additive | Held by `super_admin` and `developer`; resource `storage` (`view`, `config`); nav item `system.storage`                                                                                              |

### Additive: storage locations, part 3 — signed links to private files (#158, D-010)

| Surface                                         | Change    | Detail                                                                                                                                                                                                                                      |
| ----------------------------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /admin/media/{id}/private-link`           | additive  | New. Asks for `private_links.create` and the file's content permission, in its organisation. A file the caller may not open is 404. A public file, a case document, a submission's file or a payment receipt is 409 (each has its own door) |
| `GET /media/private/{token}`                    | additive  | New, no session. Streams one variant of one private file, `private, no-store`, `Referrer-Policy: no-referrer`, audited. Every failure is the same 404 `media.private_link_invalid`                                                          |
| `GET /admin/payments/transactions/{id}/receipt` | behaviour | Now writes an audit row `payment_receipt.opened` per read                                                                                                                                                                                   |
| Capability `media:private_link`                 | additive  | Held by `super_admin` and `developer`; resource `private_links` (`create`)                                                                                                                                                                  |
| Setting `media_private_link_ttl_seconds`        | additive  | 120 by default, 30 to 600                                                                                                                                                                                                                   |

### Additive: storage locations, part 4 — migrations, the fallback and the mirror (#158, D-010)

| Surface                                             | Change    | Detail                                                                                                                                                                                                                                                                                                                                                      |
| --------------------------------------------------- | --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /admin/storage/migrations`                    | additive  | New, `storage.process`. 202 with the migration; the worker copies, verifies by SHA-256 and moves each row. `dryRun` and `activate`. 409 for one in flight, one store under two names, a public target for private files, rows with no recorded location, and an `activate` that is not from the active location or would send private files to a public one |
| `GET /admin/storage/migrations`                     | additive  | New, `storage.view`. Cursor page, newest first                                                                                                                                                                                                                                                                                                              |
| `GET /admin/storage/migrations/{id}`                | additive  | New, `storage.view`. Progress counters, per kind for a dry run                                                                                                                                                                                                                                                                                              |
| `POST /admin/storage/migrations/{id}/cancel`        | additive  | New, `storage.process`. 409 unless queued or running                                                                                                                                                                                                                                                                                                        |
| `POST /admin/storage/migrations/{id}/delete-source` | additive  | New, `storage.destroy`. 202; removes only keys the migration moved, that no row at the source names and the target holds. 409 until the migration ended (completed, failed or cancelled), while rows record no location, and while anything points at the source                                                                                            |
| `PUT /admin/storage/fallback`                       | additive  | New, `storage.config`. Reads missing at their location are answered from it, counted, logged and notified (`admin.storage_window_alert`, hourly)                                                                                                                                                                                                            |
| `PUT /admin/storage/mirror`                         | additive  | New, `storage.config`. Every write and delete is repeated there; never a public location                                                                                                                                                                                                                                                                    |
| `GET /admin/storage/status` `migration`             | behaviour | Was always null; now the latest migration, in the shape the migration routes answer                                                                                                                                                                                                                                                                         |
| Capability `storage:migrate`                        | additive  | Held by `super_admin` and `developer`; resource `storage` gains `process` and `destroy`                                                                                                                                                                                                                                                                     |
| `PUT /admin/media/{id}/focal-point`                 | additive  | Declares 409 `media.asset_moving`: the asset moved twice while its crops were cut. A single move is redone where it went                                                                                                                                                                                                                                    |
| Event `admin.storage_window_alert`                  | additive  | An ops notification when the fallback answers a read or the mirror refuses a write; at most once an hour per location and kind                                                                                                                                                                                                                              |
| Metrics                                             | additive  | `quarkino_storage_fallback_reads_total{location,fallback}`, `quarkino_storage_mirror_failures_total{mirror,operation}`                                                                                                                                                                                                                                      |

### Additive: what the panel found missing after #151 (#172)

| Surface                                                                                                                                                                      | Change    | Detail                                                                                                                                                                                                    |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /admin/orders/{id}/lines`, `POST /admin/orders/{id}/refund`, `PATCH /admin/orders/{id}/status`, `POST /admin/claims/{id}/decide`, `POST /admin/claims/{id}/transition` | additive  | Take an optional `Idempotency-Key`: a repeat with the same key answers the first answer (`Idempotent-Replayed: true`) and writes nothing                                                                  |
| `If-Match` on the desk writes and `convertReservation`                                                                                                                       | additive  | Described: the draft's `version` as last read; stale is 409 `order_desk.version_stale`; missing is 400 `validation.failed` on a draft write and 422 `order_desk.version_required` on `convertReservation` |
| `twoFactor.hasPasskey` on `/admin/auth/me`, the admin sign-in answer and `/me/profile`                                                                                       | additive  | Whether a passkey is enrolled                                                                                                                                                                             |
| `configFields[].scopesSecret` on `GET /admin/notifications/providers` and a channel's read                                                                                   | additive  | Whether the field decides where a stored secret is sent                                                                                                                                                   |
| `PATCH /admin/shipping/carriers/{id}` `settings`                                                                                                                             | behaviour | A key the carrier already held before its provider declared settings is accepted and dropped, no longer 422; a new undeclared key is still 422                                                            |
| `GET /admin/inventory/locations`                                                                                                                                             | additive  | New, `inventory.view`. The operator's organisations' stock locations, the default first                                                                                                                   |

### Payments: the scheduled re-check of pending gateway payments (#174)

| Surface                                                                                                        | Change    | Detail                                                                                                                                                                                                                                                                                                                                                                                |
| -------------------------------------------------------------------------------------------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A gateway attempt left `PENDING`                                                                               | behaviour | A worker job asks the gateway again every 3 minutes, for `payments_recheck_window_minutes` (30) from the start, or a gateway's own longer window (Asan Pardakht: 24 hours). A payment the gateway confirms is confirmed and applied as a return would; when the window ends without one the attempt becomes `FAILED`. Before, it stayed `PENDING` until the payer's browser came back |
| `GET /me/payments`, `GET /me/payments/{id}` (`rejectionReason`); `GET /admin/payments/transactions` (`reason`) | behaviour | An attempt the re-check failed carries a reason in the reader's language: the bank did not confirm in time, or could not be reached. An operator's own reason is shown as it was written                                                                                                                                                                                              |
| `opsFlag` `payments.recheck_unresolved`                                                                        | additive  | A new mark: the gateway never answered within the window; the operators are told (`payments.needs_review`)                                                                                                                                                                                                                                                                            |
| Setting `payments_recheck_window_minutes`                                                                      | additive  | Group `payments`, a number of minutes, 30 by default                                                                                                                                                                                                                                                                                                                                  |
| `PaymentProvider.recheck`, `recheckWindowMs`, `recheckEveryMs`                                                 | additive  | Optional members of the provider port; a provider without `recheck` is never re-checked                                                                                                                                                                                                                                                                                               |

### Behaviour and additive: private files after #158 (#178)

| Surface                                                                                                                  | Change    | Detail                                                                                                                                                                                                                                                                                                                              |
| ------------------------------------------------------------------------------------------------------------------------ | --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Asset` (every media read, upload, confirm, and every response embedding an asset) `url`, `variants.*.url`, `poster.url` | behaviour | Null when the file is private. It was `/media/{id}`, an address the proxy refuses; a private file is opened through a signed link                                                                                                                                                                                                   |
| `Asset` `isPrivate`, `poster.isPrivate`                                                                                  | additive  | Whether the file is private, and so why `url` is null                                                                                                                                                                                                                                                                               |
| `POST /admin/media/editor` `url`, `isPrivate`                                                                            | behaviour | `url` is null, and `isPrivate` true, when the library's rule keeps files private                                                                                                                                                                                                                                                    |
| `POST /forms/{slug}/upload/{fieldKey}` `url`                                                                             | behaviour | Always present, and null when the file is private (the `form_file` rule's default). It was left out for a private file                                                                                                                                                                                                              |
| `POST /me/media/{id}/private-link`                                                                                       | additive  | New, signed in. A short-lived signed link to a private file the caller owns: uploaded by them through an upload door, and used by no record of anybody else's. 404 otherwise; 409 for a public file and for a file opened from its own record. `metered`. Neither end is audited                                                    |
| `GET /media/private/{token}`                                                                                             | behaviour | A link minted through `/me` writes no audit row, and stops opening once the file is attached to somebody else's record                                                                                                                                                                                                              |
| `POST /admin/storage/migrations/{id}/delete-source`                                                                      | behaviour | Before deciding the keys of a completed migration, moves the rows written to the source after its last sweep. Also removes the copies a race left at the source, and the source copy of a file deleted after its row moved. Keeps a key written there in the last hour and finishes later (`sourceDeletedAt` stays null until then) |
| Job `reconcile-writes` on `storage-migration`                                                                            | additive  | Hourly. Removes journaled objects no row names, keeps for the source clearing a copy left at a location its row has left, and resumes a clearing that waited                                                                                                                                                                        |

### Additive and behaviour: the instance's languages (#20 D14, D-012 D)

| Surface                                     | Change    | Detail                                                                                                                                                                                                                                  |
| ------------------------------------------- | --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /admin/i18n/locales`                   | additive  | New, `locales:manage`, the instance only (`locale.instance_only`). Every known language with `source`, `direction`, `enabled`, `default` and `catalogueCoverage`; `fallback` is `en`                                                    |
| `PUT /admin/i18n/locales`                   | additive  | New. `{enabled, default}` in one transaction, held to each other (422 `locale.default_not_enabled`, `settings.locales_unknown`). Moves the instance's brand `default_locale` with the default. One `setting.update` row per key changed |
| `GET /admin/i18n/locales/impact?default=`   | additive  | New. Per type translated as rows, the live groups with no record in the language. Advisory                                                                                                                                              |
| `PATCH /admin/settings/i18n_default_locale` | behaviour | A language that is not enabled is refused with 422 `locale.default_not_enabled`. It used to be stored with a 200, and the reader then answered with the first enabled language                                                          |
| Nav item `system.languages`                 | additive  | `locales:manage`, in the `system` group                                                                                                                                                                                                 |
| Translatable surface `countWithout`         | additive  | An optional method of a type translated as rows, so its owner counts what a new default leaves without a sister; content's `entry` contributes it                                                                                       |

### Behaviour: realtime principals (#181 B3, D-011 K3)

| Surface                                                                                             | Change    | Detail                                                                                                                                                                                                                                                                                                                                                              |
| --------------------------------------------------------------------------------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /realtime/ws` with `?ticket=` from an `Origin` not allowed                                     | behaviour | Decided after the ticket is spent, not before. A person's ticket from such a page is still 403 `auth.origin_not_allowed` (the ticket is then used up); a principal's ticket is accepted from exactly the origin it was issued to. A handshake without a ticket is refused as before                                                                                 |
| `GET /realtime/ws`, `GET /realtime/sse` with a principal's ticket                                   | additive  | A ticket a module issued (`issuePrincipalTicket`) admits somebody without an account: its topics fixed, its `Origin` required to equal the one it was issued to (else 403 `auth.origin_not_allowed`), counted under its type's ceiling (429 `realtime.too_many_connections`). The stream answers `Access-Control-Allow-Origin` for that origin, without credentials |
| `StreamSubject.principal`, slot `realtimePrincipals`, `definePrincipalType`, `issuePrincipalTicket` | additive  | The module contract (`src/modules/kernel/public/realtime.ts`). `owner` and `capability` audiences refuse a principal; `principal` is null for a person and for nobody                                                                                                                                                                                               |
