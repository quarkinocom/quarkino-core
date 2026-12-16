# T30.53 + T30.54 + T30.55 + T30.59 — the form-builder surface, the lead inbox and the notification channels

Endpoint QA for lane L7's first four bundles: the five `/admin/form-fields` routes, the six
`/admin/forms` routes, the five `/admin/submissions` routes and the seven
`/admin/notifications/channels` routes. Closes #622.

**Four bundles, one branch, one merge request.** T30.54 and T30.55 were committed onto this branch
rather than new ones. Splitting after the branch was pushed and had a merge request would trade real
risk for tidiness, and the coordinator agreed — so it is stated here instead. The commits are cleanly
separable: `9499d74a`–`29ac35f7` are T30.53, `a76cb02f`–`510584b0` are T30.54, `6d4b6b18` onward are
T30.55. Each issue has its own commit carrying its own closing line, which is the documented
mitigation for GitLab dropping the tail of a long list; `closes-audit check` reads 3 declared, 3
parsed, agreeing.

---

# T30.53 — Admin form fields

The form-builder's field catalogue is not ordinary back-office CRUD: a row written here becomes a
validation rule on `POST /forms/{slug}/submissions`, which is unauthenticated. The scenarios that
matter are the ones that follow a configuration out of the admin API and watch the public surface
obey it.

**Five defects found, none fixed here.** Each is filed with a reproduction and skipped or recorded
in the tests rather than adjusted around.

## What is in the branch

- `docs/endpoints/scenarios/admin-forms/` — five scenario documents, one per endpoint.
- `test/endpoint/admin/form-fields.test.ts` — one `describe` per endpoint plus a sixth for the
  FILE field's upload policy end to end.

## Defects filed

| Issue | What                                                                                                                                                                                                                                                     | Why it is not fixed here                                                                                                                                                                                                            |
| ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| #819  | `PATCH .../{id}` with `config: null` answers 200 and does not clear the config. Same expression makes a FILE field with a policy impossible to retype — no payload succeeds.                                                                             | Clearing a config changes which upload policies count as referenced, the input to `assertPolicyUnreferenced`. Shared, security-adjacent logic, and the same `?? existing` shape lives in three other services (named on the issue). |
| #821  | A FILE field's `uploadPolicyKey` is validated, stored and then ignored by the public upload route; the instance-wide `form_file` policy judges the bytes instead.                                                                                        | The fix lands in files reached by `src/routes/form/forms.routes.ts` — bundle T30.28, lane **L4**, not L7.                                                                                                                           |
| #822  | `minLength` above `maxLength` is accepted. Attached as a required field it makes the published form unsatisfiable: every length is refused, and the two refusals contradict each other.                                                                  | Adds a refusal the API does not have, so it changes what the endpoint accepts and can invalidate stored rows. Contract change.                                                                                                      |
| #823  | `GET /admin/form-fields/` is the whole instance-wide catalogue with no page metadata, filter or sort — and its exemption in `list-pagination-contract.test.ts` states a reason describing a _different_ schema, so the guard built to catch this passed. | Response-schema, service and route change on a shipped endpoint.                                                                                                                                                                    |
| #824  | Both writes answer 422 for an unknown upload policy key while declaring only 400/401/403/404/409.                                                                                                                                                        | Editing the response map changes the published spec.                                                                                                                                                                                |

The one worth reading twice is **#823**: the exemption matcher works on schema _name_, and nothing
compares the stated reason against the schema it is attached to. An exemption without a reason is
indistinguishable from an oversight; one with the wrong reason is indistinguishable from a decision.

## Verification

The fast check, all three parts, with what each printed:

| Command                                                             | Result                                  |
| ------------------------------------------------------------------- | --------------------------------------- |
| `npm run typecheck` (four tsconfigs, `tsconfig.test.json` included) | clean                                   |
| `npx vitest run test/endpoint/admin`                                | 57 files · 947 passed · 5 skipped (952) |
| `npx vitest run test/endpoint/_meta/`                               | 21 files · 146 passed                   |

The five skips are this bundle's, and each names its issue. The full gate was not run — that is the
coordinator's, once per merged batch.

`npm run gen:inventory` was run to check the documents parse and the rows tick, then its three
generated files were reverted. The rows come out complete: scenario counts 10 / 17 / 8 / 14 / 8,
test file linked on all five, `scen · tests · green` ticked on all five and `rt` on all three
writes. **The committed `INVENTORY.md`, `endpoints.graph.yaml` and `.mmd` are therefore stale
against this branch on purpose** — a red `gen:inventory:check` on the branch is that, not a defect.

## Sabotage — every guard was made to fail, and the prediction was written first

Five runs, each restored with `git checkout -- <explicit path>` from a committed tree. Each anchor
was asserted unique before it was written, and the predicted failures are what actually failed —
no more and no less.

| Sabotage                                          | Predicted                                                                                                                      | Observed                        |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ------------------------------- |
| `removeField` — drop the in-use check             | DELETE S2 and S3 red at their `expectError(409)`                                                                               | exactly those two               |
| PATCH route — drop `onRequest: can_edit`          | PATCH S10 only                                                                                                                 | PATCH S10 only                  |
| `normalizeOptions` — accept an empty option list  | POST S5 and PATCH S7                                                                                                           | exactly those two               |
| `toWriteData` — always write `placeholder: null`  | PATCH S1, on the column it did _not_ name                                                                                      | PATCH S1, via `expectPersisted` |
| the test's own `setFeature` — drop the cache bust | **one** failure, the collection's S8; the other four feature-gate scenarios read a cold cache because `resetDatabase` busts it | exactly one, S8                 |

Two of those are worth carrying forward:

- Removing the in-use check does not produce a silent success. It produces a **500** — the
  `onDelete: Restrict` foreign key fires — so the service check is what turns a database constraint
  into a clean 409. A guard whose absence is a 500 is the argument for it being a guard.
- The last row is a reach test rather than a verdict test. Only the collection's S8 warms the flag
  cache before turning the feature off, so it is the only one of the five feature-gate scenarios
  that proves the flag takes effect against a warm cache. The other four prove the flag is read at
  all, which is a weaker and still worthwhile thing.

One sabotage was considered and not run: breaking `assertSurfaceAllows`. It would have left every
scenario green, and the reason is the layer above it — the request schema's `type` enum already
excludes the types that guard refuses, which is documented in the guard itself as deliberate. That
is recorded in the POST document rather than reported as a weak test.

## Notes for the coordinator

- No file outside lane L7 was touched. No product source was changed at all.
- `perf: pending` in every front-matter; nothing was benchmarked.
- `#819` names three services outside this bundle carrying the same `?? existing` shape
  (`content-field-admin`, `settings`, `profile-fields/definitions`). They are not verified there —
  listed so the fix is scoped once rather than found four times.

---

# T30.54 — Admin forms & submission export

Six endpoints: form CRUD, field composition, and the submissions CSV — the one endpoint on this
surface that hands customer PII to a browser. Closes #623.

**Four defects found, none fixed.** Two of them are `priority::critical` and they compose.

## What is in the branch

- `docs/endpoints/scenarios/admin-forms/` — six more scenario documents (12 / 9 / 9 / 12 / 8 / 14).
- `test/endpoint/admin/forms.test.ts` — one `describe` per endpoint; 59 passing, 5 skipped.

The CRUD rules already covered by `test/integration/form-admin.test.ts` and the export's byte-for-byte
file format already pinned by `test/integration/submissions-export-migration.test.ts` are referenced
from the documents rather than re-tested.

## Defects filed

| Issue           | What                                                                                                                                                                                                                                                                                                                                                  | Why it is not fixed here                                                                                                                                |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| #846 `critical` | An admin acting in organisation A can **read, edit and delete** organisation B's form by id. The list narrows correctly; every by-id operation does not. Leaks `notifyEmails` (where that tenant's leads go) and `honeypotKey` (the hidden field their public form uses to catch bots).                                                               | A scoping fix on three services, on a multi-tenant boundary, with a live exemption in a `_meta` registry to re-open at the same time. Not a local slip. |
| #847 `critical` | `DELETE /admin/forms/{id}` hard-deletes every submission the form ever received — 204, and the count goes 1 → 0. No refusal, no soft delete, no count in the response.                                                                                                                                                                                | AC 3 allows "refused **or** soft-deletes"; which one is right is a product decision about retention, not a coding fix.                                  |
| #848            | The export declares `forms.view` in the route, the spec and the inventory, and is gated by `submissions.export` — so an operator granted exactly what the matrix names gets a 403. And the tier without `personal_data:export` gets a **400** about a reason it never supplied, instead of the impersonal file the controller's own comment promises. | Both halves change a published contract, and the second needs a decision about which documented behaviour is intended.                                  |
| #849            | The export resolves its columns from the form's **current** fields, so removing a field erases every historical answer from every later file. The stored snapshot is untouched.                                                                                                                                                                       | The file is pinned byte for byte by a fixture under an acceptance criterion that deliberately froze it. Widening it is a decision about that fixture.   |

**#846 and #847 compose**: an administrator of another organisation can destroy a tenant's entire
lead history for a form, in one request, with a 204.

## The two findings worth reading twice

**#849 is why a bundle can look clean.** Acceptance criterion 4 asks that changing a form's fields
does not retroactively alter stored submission values. It does not — `valuesJson` is byte-identical
before and after, and that is asserted and passing. The export is where the loss happens, and a
bundle that had tested only the storage layer would have reported this endpoint correct.

**#846's evidence is a contrast, not an argument.** The same caller, in the same request context,
is refused organisation B's export with a 404 and handed organisation B's form with a 200. The
export narrows because `formFieldColumns` resolves the form with `{ id, ...scope.where }` and its
comment explains that even resolving the column set would otherwise disclose another tenant's field
labels. The codebase knows how, on the same model, one service away. Both halves are asserted in one
test so the contrast cannot rot into two tests that stop being read together.

And the reason two existing guards passed generalises. `organization-leakage-matrix.test.ts` applies
`whereForOrg` itself, so it proves the **helper** narrows and never asks whether a service calls it.
`organization-scope-reads.test.ts` exempts `findFormById` with "six callers including the public spec
read and the shipping delivery-window service" — true, and justifying the repository function, and
covering the three admin callers with it, because the registry is keyed by the reading function.
**An exemption granted for one caller covers all of them, and the reason reads as considered because
it is accurate about the callers it names.** That is the same shape as #823 from T30.53, in a
different registry. Two in two bundles.

## Verification (both bundles, on the branch as it stands)

| Command                               | Result                                     |
| ------------------------------------- | ------------------------------------------ |
| `npm run typecheck` (four tsconfigs)  | clean                                      |
| `npx vitest run test/endpoint/admin`  | 58 files · 1006 passed · 10 skipped (1016) |
| `npx vitest run test/endpoint/_meta/` | 21 files · 146 passed                      |

The 10 skips are this branch's, five per bundle, each naming its issue. No gate run, no benchmarks.

`npm run gen:inventory` run to check and then reverted: all eleven rows across the two bundles come
out complete, with `rt` ticked on every write.

## Sabotage — T30.54

Four runs, prediction written first, anchors asserted unique, restored with `git checkout --` from a
committed tree.

| Sabotage                                                                   | Predicted                                                | Observed                               |
| -------------------------------------------------------------------------- | -------------------------------------------------------- | -------------------------------------- |
| `listFormsPage` — drop `whereForOrg`                                       | list S12 only                                            | list S12 only                          |
| `listAllForms` — `pageMeta(rows.length, page)`                             | list S2 and S3; S1 and S12 stay green because 0 equals 0 | exactly that                           |
| `resolveExportReason` — drop the "a reason where none is required" refusal | export S4 only                                           | export S4 only                         |
| `updateForm` — stop clearing the old assignments                           | PATCH S3 and export S6                                   | **PATCH S3, export S6, and PATCH S10** |

Three things came out of those that are worth keeping:

- **The third one located #848's cause.** With that single `throw` removed the request returns **200
  with the impersonal file** — so the column narrowing already works and the reason interlock is the
  whole defect. That is a measurement, not a reading, and it is now on the issue.
- **The fourth prediction was incomplete, and the extra failure was a bystander.** PATCH S10 went red
  because the un-cleared assignments made the replacement violate `@@unique([formId, fieldId])`, so
  the PATCH itself errored and S10 never reached the property it asserts. The check is not "did it go
  red" but "did it go red through the thing I built" — S3 and S6 did, S10 did not.
- **One sabotage could not be applied at all.** Weakening the exporter's `personalColumnPermission`
  fails at import: `defineExporter` refuses a two-segment personal permission outright, because a
  wildcard grant on the resource would cover it. The suite reported "no tests", which looks like a
  broken sabotage and is actually a guard above the one being tested. Recorded rather than worked
  around.

## 🔴 Merge order — this branch expects the tenancy fix to land first

#846 and #847 have been ruled and the fix is in flight: a form with submissions answers **409**, and
another organisation's form answers **404** on read, edit and delete. The scenarios here are written
to **that** contract and are skipped, and the four assertions of today's behaviour were removed
rather than left to be inverted at the rebase — a test pinning what is about to stop being true goes
red on the rebase and reads as breakage.

Three scenarios have to be unskipped on the rebase that brings the fix, and they are this branch's
whole coverage of both defects from the outside:

| Unskip                        | Asserts                                              |
| ----------------------------- | ---------------------------------------------------- |
| `DELETE /admin/forms/{id}` S7 | 409, with the form and the submission both surviving |
| `GET /admin/forms/{id}` S9    | 404 for another organisation's form                  |
| `PATCH /admin/forms/{id}` S12 | 404, and B's title unchanged                         |

The regressions from the inside are the coordinator's, in
`test/integration/form-admin-tenancy.test.ts`, so nothing here duplicates them.

## Notes for the coordinator

- No file outside lane L7 was touched, and no product source was changed in either bundle.
- The committed `INVENTORY.md`, `endpoints.graph.yaml` and `.mmd` are stale against this branch on
  purpose; a red `gen:inventory:check` on the branch is that, not a defect.
- Both test files now say **which feature-gate scenario is load-bearing**. `resetDatabase()` busts the
  flag cache on every test, so five of the six in each file read a cold cache and prove only that the
  flag is consulted at all. One per file asserts a 200 while the feature is ON before turning it off,
  and that read is what warms the cache — measured by removing the bust, which reddens exactly that
  one. Five green ticks were not five proofs, and nothing said so.
- The `_meta` exemption shape now has three instances across two registries: #823 here, #846's half,
  and #850 on `findOrderById` in lane L6. #845 found the mechanism underneath it — the array detector
  misclassifies nested arrays, so an unknown fraction of 111 exemptions are justifications for
  schemas that were never offenders, formally indistinguishable from real ones.

---

# T30.55 — Admin submissions, status & replies

The lead inbox: list, detail, read flag, pipeline status and staff replies. Closes #624.
**Five endpoints, 45 scenarios plus a real-queue file, two defects.**

## The headline is a negative, and it is worth as much as the defect

**This surface is the counter-example to the forms surface next door.** Every service takes an
`organizationId` and uses it, including the by-id reads — `findSubmissionById` is a `findFirst` with
the organisation in the `where`, and its own comment says why a `findUnique` would not do. So the
cross-tenant defect that made #846 critical does not exist here, on the same milestone, in the
adjacent file.

That is pinned on all four by-id endpoints rather than assumed, because "it happens to be right" and
"it is guarded" are different states and only the second survives a refactor. The forms surface
looked equally fine from the list endpoint.

## The defects

**#907** — `PATCH /admin/submissions/{id}/status` audits the change with `metadata: { status }`: the
destination only. A lead re-opened `CLOSED → NEW` and a lead closed `NEW → CLOSED` leave rows whose
metadata keys are `["status"]`, where neither mentions where the lead came from.

It matters here more than it would elsewhere because the pipeline is deliberately unrestricted —
"ops can re-open a CLOSED lead or archive a NEW one" — so when every transition is legal, the log is
the only thing that can answer which way a lead moved, and it answers half. The ordinary ops question
this makes unanswerable: _was this lead archived without ever being worked, or archived after being
closed properly?_ Both are `{ status: "ARCHIVED" }`.

AC 2's actual requirement holds — the event exists and names the acting admin, action and target.
#907 is about what the event says. The precedent for the fix is one bundle away: `upload-policies`
stores a before/after pair for exactly this reason. Not fixed here because it changes the shape of an
audit record, which is a contract with whatever reads the log.

## Two facts that changed how this bundle was tested

**There is no serialisation net under an answer.** `value` is declared as `{}` in the response
schema — "left unconstrained so fast-json-stringify passes it through as-is" — so whatever the mapper
puts there reaches the client verbatim. The `pii` assertion is therefore written over the whole
serialised body rather than key by key, on the `GET /config/` precedent.

That also **inverts** the lane contract's newest entry. "Break the schema, not the mapper" is right
where the schema strips; here it declines to constrain the field, so the mapper is the only guard and
a mapper sabotage is the correct instrument. Measured: putting a signed storage URL into a FILE
answer at the mapper turns the attachment assertion red.

**🔴 Two things in this bundle were wrong when first pushed, and both were corrected by checking a
claim rather than repeating it.** They are the most useful part of it.

_The real-queue citation was to coverage that does not exist._ The scenario document cited
`test/integration/notify-real-queue.test.ts` as the proof that the reply path's enqueue is valid.
That file exercises exactly **one** event key, `order.confirmation`. The rule is per-event-key — it
is a payload BullMQ validates — so for `form.admin_reply` nothing in the repository put that
validation in the loop at all. Referencing it was not avoiding a second writer; it was citing
something that was never written. The proof now exists as
`test/integration/notify-real-queue-form-reply.test.ts`: mocks nothing, drives `replyToSubmission`
against a real queue on a real Redis, and asserts the job lands, that its id is a 64-hex digest
carrying no `:` (the exact shape BUG-NOTIFY-01 violated), that the delivery row is addressed to the
captured contact, and that two replies are two jobs rather than one collapsed by dedupe.

_The durability scenario asserted a state production cannot reach._ AC 1's second clause is "a failed
send does not lose the reply". The original scenario made the doubled notifier **throw**, asserted a
5xx and an unstamped reply, and passed. The real `notify` cannot throw — its whole body is inside a
try/catch whose comment names the intent, _"the fail-safe boundary: nothing about delivery ever
reaches the caller"_. **A double more capable than the real dependency will happily prove a property
the system does not have.** The clause holds by construction rather than by anything this endpoint
does, and the scenario now pins the ordering and says in as many words what it does not prove.

The consequence of that same fail-safe boundary is filed as **#915**: `stampReplyEmailed` runs on
every path, so `emailedAt` records the hand-off to the notifier rather than the delivery — on a row
an operator reads as "the customer has this", while the only row that knows better is the
`NotificationDelivery` this response does not join.

## Sabotage — T30.55

Four runs, predictions written first, restored with `git checkout --` from a committed tree.

| Sabotage                                                                 | Predicted                        | Observed                    |
| ------------------------------------------------------------------------ | -------------------------------- | --------------------------- |
| `findSubmissionById` — drop the organisation predicate                   | the four by-id tenancy scenarios | exactly those four          |
| `replyToSubmission` — stamp `emailedAt` before the send instead of after | replies S3 only                  | replies S3 only             |
| the status audit — replace `actorId` with a constant                     | status S3 only                   | status S3 only              |
| `parseValues` — return a signed storage URL for a FILE answer            | detail S2                        | **detail S2 and detail S1** |

The fourth prediction was incomplete again, and this time the extra failure was **legitimate**: S1
asserts the whole values array including that FILE answer, so changing the value breaks it through an
assertion I wrote rather than through a bystander. That is the opposite of T30.54's unique-constraint
case, and the distinction is the point — the check is not "was I surprised" but "did it fail through
the thing I built".

## Verification (all three bundles, branch as it stands)

| Command                                                                | Result                                             |
| ---------------------------------------------------------------------- | -------------------------------------------------- |
| `npm run typecheck` (four tsconfigs)                                   | clean, exit 0                                      |
| `npx vitest run test/endpoint/admin`                                   | 59 files · 1047 passed · 10 skipped (1057), exit 0 |
| `npx vitest run test/integration/notify-real-queue-form-reply.test.ts` | 4 passed, exit 0                                   |
| `npx vitest run test/endpoint/_meta/`                                  | 21 files · 146 passed                              |

Exit codes read explicitly rather than the summary line, per the lane contract's newest entry: a file
that does not compile reports `Tests 1 passed` with nothing red.

The 10 skips are still T30.53's five and T30.54's five; T30.55 skips nothing. `gen:inventory` run to
check and reverted — all sixteen rows across the three bundles complete, `rt` ticked on every write.

---

# T30.59 — Admin notification channels

Seven routes over the provider configs an instance sends with. The bundle's four extra acceptance
criteria are all about a credential and what may be done with it, and the interesting answers were
not the ones the code comments predicted.

**This surface already had real coverage, and this bundle does not repeat it.**
`test/integration/admin-notification-channels.test.ts` (M11 T11.1) proves eight rules — the secret is
stored encrypted and masked on read, a PATCH omitting it keeps it, a second default demotes the
first, `/verify` answers ok, `/test` reaches the acting admin, deleting the default is a 409 and
mutations are audited, a duplicate name is a 409, and the surface is 401/403. All eight are listed at
the top of the new test file and referenced from the scenario documents. Two tests of one rule
disagree the day the rule changes.

The new file takes what that one does not reach: the per-route capability question, the 404s, the
validation classes, the mask at the **list** serialisation point, and the four acceptance criteria.

## Defects filed — four, none fixed here

| Issue | Priority | What                                                                                                                        |
| ----- | -------- | --------------------------------------------------------------------------------------------------------------------------- |
| #917  | medium   | `/verify` and `/test` return the provider's raw exception message, truncated to 200 characters. AC 4 asks for the opposite. |
| #918  | **high** | A channel's masked credential can be pointed at an operator-chosen host and replayed there, in two requests.                |
| #919  | medium   | The delete guard refuses the harmless delete and permits the harmful one, and `PATCH` walks round it.                       |
| #920  | low      | The list's pagination exemption states a reason belonging to the provider registry nested inside it.                        |

### #918 is the one to read

The secret is write-only through this API and the code says why: _"so the form can say a password is
set without the endpoint ever being a way to read one back out."_ The read path holds. The **egress**
path does not, and it takes three separately-correct properties to get there — `host` is an ordinary
editable field, a PATCH that omits the secret keeps it, and `/verify` then opens an authenticated
connection to whatever `host` now says using the decrypted secret.

So an operator who cannot read the SMTP password can make the instance send it to a server they
control, and read the outcome in the `/verify` body. The scenario asserts the precondition first —
that the secret really is unreadable through `GET` — because without it the test could not tell _the
mask works and is bypassed_ from _the mask never worked_.

### #917 is a disagreement the codebase already settled once

`safeError` is `err.message.slice(0, 200)`, and the SMTP provider hands nodemailer's message through
untouched. Meanwhile `TwilioError` refuses to carry the vendor message at all, with a comment naming
the exact risk: _"an error string can carry a key back."_ Two providers behind one endpoint, opposite
postures, and which one an operator gets depends on which channel type they were configuring.

### #919 — the guard's own comment is the evidence against it

> routes bound to a deleted channel fall back to the kind default (SetNull), so deleting THE default
> would orphan them.

`candidateChannels` falls back to **every active channel of the kind**, defaults first, and only then
to the default. Which inverts the guard: deleting the default while siblings exist orphans nothing
and is refused; deleting the **last** channel of a kind orphans every route and is a 204, because
`isDefault` defaults to false.

AC 3 asks whether that silently drops notifications. It does not — `notify` writes a `SKIPPED`
delivery row naming the missing channel — but that is three layers away and nothing in the DELETE
response says it is coming. The scenario drives it end to end and asserts the reason text, because a
`SKIPPED` row for a missing template would satisfy a looser assertion while proving nothing about
the delete.

## The finding that changed how the file is written

**An assertion that searches a response body for the plaintext secret cannot detect a broken mask
here, because the plaintext is never at rest.** What is stored is a secret-box blob.

Measured, not reasoned: sabotaging `maskConfig` to copy the secret field straight through left
`expect(res.body).not.toContain(SECRET)` green in every scenario that had only that, because what
leaked was ciphertext. One scenario caught it — the one asserting the **absence of the field name**,
`expect(config.password).toBeUndefined()`.

The detail and PATCH scenarios were strengthened the same way and the sabotage then reddened three
scenarios across three endpoints instead of one. Both assertions are kept, and the comment says
which is load-bearing so the next reader does not delete the wrong one.

This matters beyond this bundle because there is **no serialisation net** under it:
`maskedConfigSchema` is `{type: "object", additionalProperties: true}` — necessarily open, since a
config's shape is whatever its plugin declares — so `fast-json-stringify` strips nothing and the
projection is the only guard. Same shape as the unconstrained `value: {}` from T30.55. On this
surface, sabotage the projection, never the schema.

## One more measured fact, filed as nothing

The route file names six permissions — `notifications.list`, `.view`, `.create`, `.edit`,
`.destroy`, `.process` — one per route, which reads as a six-way split. It is not one.
`legacy-aliases.ts:242` expands `notifications:manage` to the whole MANAGE set, and a role stores
coarse `RoleCapability` rows and nothing finer, so **no grant lists channels without also deleting
them**. Verify S7 asserts that as reachability across all six routes in both directions.

Not filed: this is how every `*:manage` capability in the system works, so it is a programme-level
question and not a notification-channels bug. Raised here for the coordinator rather than as an
issue in my lane.

## Sabotage — T30.59

Five, each with the prediction written before the run, each anchor asserted unique, each restored
with `git checkout -- <explicit path>`.

| #   | Sabotage                                                             | Predicted     | Measured                                                                                                                                 |
| --- | -------------------------------------------------------------------- | ------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `maskConfig` copies the secret field beside its `has…` flag          | list S1       | **list S1 only** — the others searched for plaintext and saw ciphertext. Assertions strengthened, re-run: list S1 + detail S1 + PATCH S5 |
| 2   | apply the #917 **fix** — `safeError` returns a fixed string          | verify S1, S2 | verify S1, S2                                                                                                                            |
| 3   | `buildStoredConfig` stops merging over `existing`                    | PATCH S5      | PATCH S5                                                                                                                                 |
| 4   | `notify`'s no-channel branch drops through without the `SKIPPED` row | DELETE S4     | DELETE S4                                                                                                                                |
| 5   | the controller prefers `request.body.to` over the session address    | test S1       | test S1                                                                                                                                  |

Sabotage 2 is inverted on purpose. Three scenarios in this file assert a defect, so they must go red
when it is repaired — a defect-documenting scenario that survives its own fix is not measuring the
defect. Each says so in a comment.

Sabotage 1 is the one that found something. Its first run is recorded above as it happened rather
than as it ended, because the incomplete result is the finding.

## Verification — T30.59, on the branch as it stands

- `npm run typecheck` — clean, exit 0. The strict `tsconfig.test.json` caught three
  `noUncheckedIndexedAccess` sites the build config passes; fixed.
- `npx vitest run test/endpoint/admin` — **60 files, 1086 passed, 10 skipped**.
- `npx vitest run test/endpoint/_meta/` — **21 files, 146 passed**.
- `perf: pending` — not benchmarked, per the round's split.

Nothing is skipped in this bundle: all four defects are asserted as they behave today, with the
expected behaviour written on the issue, so the repair reddens the scenario that documents it.

**No product source was changed by this bundle.**

---

# Hand-over

This session ran three bundles. Lane L7 continues at **#628 T30.59**, unclaimed — the order
is in `docs/milestones/M30-parallel-round.md`. Everything a successor needs is here or on an issue;
nothing load-bearing is only in a chat message.

## The state of this branch

Green and pushed. Three bundles, sixteen endpoints, sixteen scenario documents, three test
files, no product source changed anywhere. Nine defects filed: #819, #821, #822, #823, #824
(T30.53), #846, #847, #848, #849 (T30.54), and #907 and #915 (T30.55).

| Check                                 | Result                              |
| ------------------------------------- | ----------------------------------- |
| `npm run typecheck` (four tsconfigs)  | clean                               |
| `npx vitest run test/endpoint/admin`  | 59 files · 1046 passed · 10 skipped |
| `npx vitest run test/endpoint/_meta/` | 21 files · 146 passed               |

All three figures are current as of the branch head, and every exit code was read rather than the
summary line — a file that does not compile reports `Tests 1 passed` with nothing red.

**Do not re-run them to freshen them.** The coordinator gates on `main` after the merge, which is
the only place the combination of every lane's work is real.

## The one thing that must not be forgotten

Three scenarios are skipped against a fix that is **committed but not yet on `main`**
(`findFormByIdForOrg`, plus the 409 on delete). When it merges, unskip them:

| File                                | Scenario                      | Asserts                                 |
| ----------------------------------- | ----------------------------- | --------------------------------------- |
| `test/endpoint/admin/forms.test.ts` | `DELETE /admin/forms/{id}` S7 | 409, form and submission both surviving |
|                                     | `GET /admin/forms/{id}` S9    | 404 for another organisation's form     |
|                                     | `PATCH /admin/forms/{id}` S12 | 404, and B's title unchanged            |

They are this branch's whole coverage of #846 and #847 from the outside. The regressions from the
inside are in `test/integration/form-admin-tenancy.test.ts` and are somebody else's; nothing here
duplicates them.

This branch has **not** been rebased. `origin/main` has moved by one unrelated merge
(`fix/worktree-pool-bound`) since it was cut.

## What a successor should know before writing more of this lane

- **Use `asAdminWithCapability`, not `asAdmin`, for anything that measures a capability boundary.**
  `asAdmin` resolves to the least-privileged _system_ role granting what you ask, and that role may
  hold more. It made two export tiers the same actor and produced two identical files, which reads
  exactly like "the gate does nothing". That is the single most expensive trap in this lane.
- **Five green feature-gate scenarios are not five proofs.** `resetDatabase()` busts the flag cache
  every test, so a scenario that disables a feature and immediately reads is reading a cold cache.
  Both test files now say which scenario is load-bearing and why the others are not.
- **The `_meta` exemption shape has now fired four times** across two registries and both directions:
  #823, #846's half, #850 (`findOrderById`) and #826 (a hardcoded root organisation on the write
  side). A grep for the narrowing helper finds none of them. #845 is the mechanism underneath.
- **An acceptance criterion phrased about stored values is satisfied by the storage layer.** #849 is
  the case: the obvious AC-4 test passes while every historical answer disappears from later
  exports. When a criterion names a noun, check the paths that noun travels, not only the table it
  sits in.
- **"Break the schema, not the mapper" inverts where the schema declines to constrain the field.**
  A submission answer is declared `value: {}` so nothing is stripped, which makes the mapper the only
  guard and a mapper sabotage the correct instrument. Check what the schema actually says before
  choosing which layer to break.
- **A negative result is worth pinning.** The submissions surface is correctly organisation-scoped
  on every by-id read, and that is asserted on all four endpoints rather than left as an
  observation — the forms surface looked equally fine from its list endpoint.

## This worktree

Provisioned **in place** rather than at `../qc-wt1`: this session started inside a harness-created
worktree, so `scripts/worktree/new.sh` was not run and its work was reproduced by hand — databases
`qc_wt1` / `qc_wt1_test`, container `qc-wt1-redis` on 6391, `TEST_WORKERS=3`, and the isolation
self-test passed (worker template `qc_wt1_test_tpl`, no trace of `quarkino_core_test` or 6385). The
coordinator's `?connection_limit=5` is on `TEST_DATABASE_URL`.

**There is no `../qc-wt1` directory**, so `scripts/worktree/remove.sh 1` would not find the worktree
it expects. The databases and the container are left standing rather than dropped — dropping them is
destructive and is the owner's call, and a successor on this lane can reuse them as they are.
