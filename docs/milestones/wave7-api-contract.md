# Wave 7 — C · API contract (task breakdown)

> **Status:** ✅ **complete 2026-09-19 — 27 tasks, 51 issues, 30 commits on `wave7/api-contract`,
> merge request !285.** The 30 counts against `origin/main` (`2473fce0`) and so includes
> `8cf20e43`, the breakdown commit, which sits on the local `main` and has never been pushed —
> merging !285 is what carries it. The MR body is `docs/mr/wave7-api-contract.md`.
> **Source:** family **C** of `docs/milestones/issue-triage-2026-09-14.md`.
>
> 🔴 **Twelve decisions in §6 were the owner's and were delegated.** Each states the options, the cost
> of each, and my recommendation. §12 records what was actually decided and the option that lost —
> including the three where reading the code changed the recommendation written above it (§6.12, whose
> option A is unbuildable as scoped; §6.9, whose obvious derivation reserves words that collide with
> nothing; §6.4, whose envelope was right and whose status was not), and the two conclusions already
> recorded in this repository that turned out to be false (#1009's "the inference cannot be made
> correct", measured one layer too late, and wave 6's "every `?? existing.<column>` in `src/`", which
> was not every).

## 1. Recap

**What an endpoint declares versus what it answers.** The triage's family C, and the first wave whose
defects are almost all invisible from inside the process: the handler runs, the service is right, the
database is right, and the thing that reaches the client is not what the contract says it is.

Base: `main` at **`2473fce0`** (the wave-6 merge).

### The population is 50 at the start, and 51 by the second task

> **Update, 2026-09-18 (W7.2):** it is **51**. **#945** — the admin half of #894, `priority::high`,
> `area::security` — was not in the triage's family C and was found when its two recording scenarios
> turned red under #894's fix. One `redeemDownloadToken` serves both routes. The lesson is the one
> below, one level further: the label is not the family, and neither is the family. A defect reported
> twice from two surfaces is counted twice by any population built from issue text.

### The population is 50, not 44

The triage's table says 44, and the triage is a **2026-09-14 snapshot**. Verified live on 2026-09-18:
all 44 are still `opened`, none has been fixed since. Then the live label was swept as a cross-check —
`area::api-contract`, `state=opened`, 100 per page — and it returns **59**, of which **19** are not in
the family and **4 of the family do not carry the label** (#831, #894, #941, #947 carry
`area::commerce`, `area::media` and `area::admin-panel` instead).

**The label is not the family**, so neither number is the population on its own. Reading the 19:
eleven belong to other families or are epics, ideas and a spike. **Six are family C and are in this
wave**, each for a stated reason:

| added     | why it belongs here                                                                                                                                                                                                                                              |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **#897**  | 🔴 **The instrument.** The conformance rule cannot tell a response _documented_ from one _documented as nothing_. #876 and #922 are both measured by that sweep; fixing them first would be measuring 425 endpoints with a ruler that is known to be blind.      |
| **#845**  | The pagination sweep counts a **nested** array as a top-level one, so its 111-entry exemption map holds entries that were never offenders. #823 — in the family — is the defect that survived because of it. Same instrument, same task.                         |
| **#969**  | Two POSTs answer an undeclared 422. Identical in kind to #914, #973, #992 and #994, all of which are in the family. It is in the sweep's population whether or not it is in the table.                                                                           |
| **#1012** | `GET /admin/entries/filters` can only ever answer empty — the surface it defaults to is declared by no filter. #961, in the family, is the **same route**, and no sane task fixes one half of a route.                                                           |
| **#1015** | `priority::high`, `area::api-contract`. A contract document (field metadata) serves presentation keys it declares it never carries, **and the guard that forbids it is vacuous**. A vacuous guard is this repository's recurring defect, not a content question. |
| **#923**  | A truncated-but-genuine image answers **500** where its sibling answers 422, and leaves an unreferenced object in storage. "Answers a status it does not declare, and the wrong one" is the family's own sentence.                                               |

Excluded on purpose, with the reason, so the next reader does not re-derive it: #970 and #971
(tenancy wearing an ops label — the triage already says #970 belongs in wave 1), #807 (authorisation),
#985, #935, #849, #1023 (content/SEO behaviour, family S), #29, #120, #13, #406, #407, #801 (epics,
a spike and ideas).

### Three numbers, re-measured today rather than quoted

The three issues that carry a census were re-run against the current `docs/endpoints/openapi.json`,
which is generated from the booted app:

| claim                                                                | issue's figure | measured 2026-09-18 | population today            |
| -------------------------------------------------------------------- | -------------- | ------------------- | --------------------------- |
| operations with an input schema and no documented `400`              | 425            | **425**             | 677 with an input (was 672) |
| 2xx JSON responses with `additionalProperties: true` at the **root** | 43             | **43**              | 690 2xx JSON (was 691)      |
| 2xx object schemas through which no property can survive             | 3              | **3**               | the same three DELETEs      |

🔴 **The interesting part is that 425 did not move while the surface grew by five.** Some were fixed
and others were added: the omission is not a historical backlog draining, it is the **default**. That
is the argument for §6.1's helper over 425 hand edits, and it is a measurement rather than an opinion.

## 2. What this family actually is

Four shapes. Every one of the 50 is in exactly one of them, and the shape decides who fixes it and how.

| shape                                                            | what goes wrong                                                                        |   n | how it is attacked                                                   |
| ---------------------------------------------------------------- | -------------------------------------------------------------------------------------- | --: | -------------------------------------------------------------------- |
| **A — the declaration is short**                                 | the endpoint really answers a status its response map omits                            |  12 | one sweep, one helper, one fail-closed guard                         |
| **B — the declaration cannot be true**                           | a status, a parameter or a prose description the code cannot produce                   |   6 | the reverse direction of the same guard, plus deletions              |
| **C — the schema destroys or exposes the payload**               | fast-json-stringify strips, empties or lets everything through                         |  12 | the serialiser cluster — and the one that answers **500 on success** |
| **D — the refusal is the wrong kind, or carries the wrong data** | 404 where the form needs a field, a rounded limit, a catch-all over a specific message |  20 | one decision (§6.3) and its instances                                |

**The failure mode of the family is a response that validates.** Wave 6's was a `200` that did
nothing; this one's is a body that serialises perfectly and says something false — or a status a
generated client has no branch for.

### 🔴 The fact that decides the wave's order

**Fastify's response serialisation is the only guard for an omission in this codebase.** It is written
down three times in `docs/milestones/lane-contract.md` §4i-bis, each time by a lane whose leak
sabotage came back green: `passwordHash` never reaches a client because the _schema_ does not name it,
not because the mapper is careful. #922 is the statement that on **43 operations that guard is absent
at the root**, and #949 is the statement that on three more it is inverted — a union `type` array
declares everything and serialises **nothing**, so the audit log's `metadata` is `{}` on the wire for
every row.

So the same mechanism produces both a leak risk and a silent emptying, and **no existing rule can see
either**. The request half of this question was settled by #530 in
`test/endpoint/_meta/request-schema-strictness.test.ts`, which makes `additionalProperties` mandatory
on every request schema and says in its own header that silence is what is refused. **The response
half was never written.** That symmetry is this wave's centre of gravity.

## 3. Where the wave starts, and the position it starts from

**43 of the 50 already have scenarios in `test/`** — the same starting position as wave 6, and the
same trap with it. Twelve of those scenarios **record the defect** (`🔴 records #1042: the plan is
created and the operator is told it failed`) or sit behind `it.skip` with the issue linked.

> 🔴 **A scenario that records a defect owes its rewrite the day the defect is fixed.** Wave 6 hit
> this six times. Un-skipping is not the same act as rewriting: a recording scenario asserts the
> broken behaviour, so un-skipping it makes the suite green **against the old contract**. Every task
> below states which of its scenarios are recordings.

The seven with no scenario are the six sweeps (#876, #887, #897, #922, #845, #973) and #1015 — which
is the point: a sweep has no endpoint to write a scenario against, which is exactly why each one owes
a **guard** instead.

## 4. The shape of the wave

```
phase 0  the two that are not contract questions        W7.1 – W7.2     (2 tasks, 2 issues)
phase 1  the instruments                                W7.3 – W7.4     (2 tasks, 4 issues)
phase 2  the declaration is short, or cannot be true    W7.5 – W7.8     (4 tasks, 11 issues)
phase 3  the schema and the payload                     W7.9 – W7.13    (5 tasks,  8 issues)
phase 4  the refusal vocabulary                         W7.14 – W7.19   (6 tasks, 12 issues)
phase 5  the rest, by surface                           W7.20 – W7.26   (7 tasks, 13 issues)
```

**Phase 0 goes first because neither of its two is a documentation question.** #939 is a stored
cross-site script served from the public navigation bar of every site on the instance; #894 hands one
signed-in account another's case documents. Putting a live 🔒 defect behind a 425-endpoint sweep
because the sweep has more leverage is the wrong trade, and it is the trade this ordering refuses.

**Phase 1 goes before phase 2 for one reason:** #876 and #922 are _measured by_ the conformance sweep,
and #897 says that sweep cannot tell a documented response from one documented as nothing. A wave that
repairs 425 declarations and then discovers its instrument was blind has repaired nothing it can
prove. The same argument makes #845 a phase-1 task rather than a footnote to #823.

## 5. The plan

### W7.1 — a menu item's href is a URL, not a string · #939 `effort:S` · deps: none

**Goal / why:** A menu item's `href` accepts `javascript:` and `data:` and the **public,
unauthenticated** menu read serves it verbatim. A front end that renders `<a href={item.href}>` — the
implementation the contract invites, since `href`, `target` and `rel` are handed over as separate
fields to put on the anchor — gives a visitor one-click script execution in the site's own origin,
from the site's own navigation bar.

**Personas:** 🔒 security · 🧑‍💻 API consumer · ✍️ content editor

**Current state:** `assertLinkShape` checks whether an href is **present** for the link type and never
what it is. The rule exists four times elsewhere in this repository — the URL _field type_ refuses
anything that is not `isHttpUrl`, with the comment _"a `javascript:` or `data:` link in content is a
stored cross-site script with a friendly name."_

**Target state:** One shared predicate, used by the menu-item write and by the four sites that already
have their own copy, so the fifth surface cannot be written without it.

**Affected files (likely):** `src/services/menu/menu-item-admin.service.ts`,
`src/models/menu/menu.schemas.ts`, wherever `isHttpUrl` lives, `test/endpoint/admin/menus*.test.ts`,
`test/endpoint/public/menus.test.ts`.

**Sub-tasks:**

- [ ] Census: every field in `src/` that stores an operator-authored URL and is served to a client.
- [ ] Lift the predicate to one place; make the four existing sites call it.
- [ ] Refuse at the WRITE (`INTERNAL` → same-origin path or http(s); `EXTERNAL` → http(s) absolute).
- [ ] Decide and record what happens to rows already stored — see AC6.

**Acceptance Criteria:**

1. `POST`/`PATCH` of a menu item with `javascript:`, `data:`, `vbscript:` or `file:` in `href` is
   refused with `422 VALIDATION_FAILED` and `details.fields.href`, and nothing is written.
2. An `INTERNAL` item accepts a root-relative path (`/about`) and refuses an absolute foreign origin;
   an `EXTERNAL` item accepts `https://…` and refuses a bare path. Both directions asserted.
3. A scheme comparison is **case- and whitespace-insensitive** (`JaVaScRiPt:`, `  javascript:`,
   `java\tscript:`) — asserted, because a naive `startsWith("javascript:")` passes AC1 and fails this.
4. The public `GET /menus/{slug}` read is asserted to serve nothing that fails the predicate.
5. A `_meta` registry names every operator-authored URL field and whether it is scheme-checked, with a
   prose reason per row, failing in **both** directions (a new field with no row; a row whose field is
   gone).
6. Rows stored before this change: the read **reports** rather than refuses (the wave-6 precedent from
   #851/#904 — taking a live site's menu away with no warning is worse), and the admin read carries a
   flag saying which items would now be refused.

**DoD:** all ACs covered by tests · the registry is non-vacuous (asserts it found ≥ 5 fields) ·
`docs/api-versioning.md` row · scenario document updated · sabotages: remove the predicate, remove one
caller, pass a mixed-case scheme, remove the registry's non-vacuity check.

**Test notes:** the discriminating case is AC3 — every naive implementation passes AC1.
**Risks:** an instance that legitimately stores a `mailto:` or `tel:` menu item. The census answers it;
if any exists, the allowed set is data, not a hard-coded pair.

---

### W7.2 — a download token belongs to its caller · #894 `effort:S` · deps: none · §6.7

**Goal / why:** A case-document download token is bound to the minting **address** and to nothing
else, so a second signed-in account on the same address redeems it and gets the bytes. The existing
scenario `S7` asserts this **as measured**, not as intended — so the suite is green over it today.

**Personas:** 🔒 security · 🧑‍⚖️ case officer · 🧑‍💻 API consumer

**Current state:** `redeemDownloadToken(token, ip)` in `src/services/case/case-document.service.ts:180`
checks existence, `usedAt`, `expiresAt` and `requestIp` — the caller is not among them.

**Target state:** the grant records who minted it and the redemption requires the same subject. §6.7
decides what happens to a token minted by a guest, and whether the address check stays.

**Affected files:** `src/services/case/case-document.service.ts`, the grant model,
`test/endpoint/cases/case-documents.test.ts` (**S7 is a recording — it must be rewritten, not
un-skipped**).

**Acceptance Criteria:**

1. A token minted by user A and presented by user B from the same address is refused, and the refusal
   does not say the token exists (the same 403/404 an unknown token gets).
2. A token minted by A and presented by A from a **different** address behaves as §6.7 decides, and
   that decision is stated in the route description as well as in the code.
3. A token is still single-use, still expires, and the existing four checks still hold — asserted, so
   the new check cannot be what replaces one of them.
4. S7 is rewritten to assert the repaired behaviour and its issue reference is removed.
5. A `_meta` row for every download/redemption grant in the repository saying what each binds to
   (there is more than one: media, invoices, album downloads).

**DoD:** as above · 🔒 reviewed · a scenario that fails if the subject check is removed alone.
**Risks:** a legitimate flow where the redeemer is not the minter (an emailed link). §6.7.

---

### W7.3 — the sweep learns "documented as nothing", and the third shape · #897 · #949 `effort:M` · deps: none

**Goal / why:** `specResponseSchemaFindings` asks one question — _does this response declare any
content?_ — and a schema declaring `{"type":"object"}` with no properties passes, because content is
declared. **Documented and documented-as-nothing are opposite conditions and only one is
intentional.** #949 then adds a _third_ shape the sweep also cannot see: a union `type` array
(`type: ["object","array","string","number","boolean","null"]`) declares everything and serialises
**nothing**, so `AuditLog.metadata` reaches every reader as `{}`.

**Personas:** 🧪 QA · 🧑‍💻 API consumer · 🔎 auditor

**Current state:** `test/endpoint/_conformance/rules.ts:316`. Three operations match the empty-object
shape today (both membership-plan DELETEs and `DELETE /me/payment-cards/{id}` — all three are #895).
Two schemas match the union shape (`audit-log.schemas.ts:19`, `support-visit.schemas.ts:93`).

**Target state:** one rule that finds a 2xx JSON schema through which **no property can survive**,
whatever spelling produces it; the three known instances carried in the allowlist with
`kind: "debt"` and a reference to #895, and the two union schemas fixed outright.

**Acceptance Criteria:**

1. The rule flags: an object with no `properties`/`additionalProperties`/`$ref`/`allOf`/`oneOf`/
   `anyOf`/`patternProperties`; **and** a property whose `type` is an array including `"object"` with
   no `properties` and no `additionalProperties`.
2. It does **not** flag: `204`, a non-JSON content type, a `$ref`, `additionalProperties: true`, or a
   scalar union that genuinely serialises (`type: ["string","null"]`).
3. Both directions: a new offender fails; an allowlist entry whose operation no longer offends fails.
4. `AuditLog.metadata` and `SupportVisit.actions[].metadata` reach the client with their contents, and
   the two endpoint suites assert the **contents**, not the key's presence.
5. The audit-log scenario that records #949 is rewritten, not un-skipped.
6. A unit test of the rule against stub specs covering all five spellings — the rules module is pure
   for exactly this reason.

**DoD:** as above · the gate's `_conformance` step green · sabotage: reintroduce each spelling.
**Test notes:** 🔴 `_conformance` reads the **built** app, not the tree (wave 5) — `npm run build`
before the sweep or the finding is a stale one.
**Risks:** widening the rule reddens branches on rebase. Nothing else is in flight; this is the moment.

---

### W7.4 — the pagination sweep stops counting nested arrays · #845 · #823 `effort:M` · deps: none

**Goal / why:** `isArrayProperty` blanks a nested `items` and does nothing about a nested
`properties`, so any schema with an array **anywhere beneath a top-level object** is classified as a
list response. `EXEMPT` holds **111 entries**, an unknown fraction of which are not exemptions from a
rule at all but hand-written justifications for schemas that were never offenders — indistinguishable
in form from a real one. That is the condition under which #823's wrong reason survived beside a right
one: `fieldListResponseSchema` is exempted with a sentence that belongs to the two entries below it.

**Personas:** 🧪 QA · 🧑‍💻 API consumer · 🧑‍🔧 operator

**Current state:** `test/endpoint/_meta/list-pagination-contract.test.ts`; the non-vacuity check
asserts `schemas.length > 60`, a number currently satisfied partly by schemas that do not belong.

**Target state:** the matcher decides on the property's **own** type; every exemption re-derived
against the corrected corpus; `GET /admin/form-fields/` paginated like its siblings.

**Acceptance Criteria:**

1. `isArrayProperty` is true only for a property whose own `type` is `"array"`, proved on
   `rulebookPreviewResponseSchema` (nested array, object top level → not a list) and on a real list.
2. The greedy-regex direction is tested too: a schema with two sibling `items:` blocks.
3. Every exemption that no longer matches an offender is **deleted**, and the count is reported in
   the commit message — a sweep that only grows is a list, not a rule.
4. The non-vacuity floor is re-derived from the corrected corpus and stated as a number with its date.
5. `GET /admin/form-fields/` takes `page`/`pageSize`, answers `total`, and its exemption is removed.
6. The contract-columns and filter-contract sweeps are checked for the same matcher bug (they share
   the idiom) — either they are clean, or they are fixed here, and the answer is written down.

**DoD:** as above · sabotage: restore the old regex (AC1 must redden), delete one live exemption.
**Risks:** AC3 may delete an exemption that was load-bearing for a different reason than it states.

> **AC1 was refused on execution** — narrowing the matcher to depth one would drop every wrapped list
> out of the corpus, and the complaint the issue actually makes is answered by classifying instead.
> AC3 found nothing stale to delete. See §12.4 for both, with the measurement.
> Each deletion is justified individually in the commit body.

---

### W7.5 — every operation with an input declares its 400 · #876 `effort:L` · deps: W7.3 · §6.1

**Goal / why:** **425 of 677** operations that declare a body, querystring or params do not document
`400`, and the figure has not moved while the surface grew — so this is the default, not a backlog. A
client generated from this spec has no branch for the most common failure it will meet, and the panel
renders inline field errors from a `details.fields` contract the spec never mentions.

**Personas:** 🧑‍💻 API consumer · 🧪 QA · 🧑‍🎨 panel developer

**Current state:** 746 `response: {` maps across 142 route files. `errorRef` is written per status per
route and **no helper exists** — `grep` for `errorResponses|standardErrors|withErrors` returns
nothing. The ones a route's author is thinking about are the ones they wire up.

**Target state:** §6.1's answer, plus a fail-closed guard so the 426th cannot be written.

**Acceptance Criteria:**

1. Every operation in the generated spec declaring a `body`, `querystring` or `params` schema declares
   `400` — measured on `docs/endpoints/openapi.json`, which is generated from the booted app.
2. The guard is fail-closed and lives beside the other conformance rules; a new route missing its
   `400` fails the gate with the operation id in the message.
3. An operation that genuinely cannot answer 400 is expressible, through an allowlist entry carrying
   a prose reason — and the test asserts that no allowlist entry is redundant (the offender it covers
   still offends).
4. `spec:diff` reports every change as `response-status-added` and **nothing as breaking**; a row is
   written in `docs/api-versioning.md` first, saying that a documented status is not a new status.
5. The `400` body is the shared `ErrorResponse` envelope on every one of them — `specErrorEnvelope`
   already asserts this and must stay green, which is the check that the change used `errorRef` and
   not a hand-written object.
6. 🔴 A **behavioural** spot-check: ten of the 425, chosen across surfaces, are asserted to really
   answer 400 for a malformed request. Declaring a status the endpoint cannot produce is shape B, and
   this task must not create six of them while fixing 425.

**DoD:** as above · gate green · the guard's message names what to do, not just what is wrong.
**Test notes:** AC6 is the discriminator. A sweep that adds `400: errorRef` everywhere satisfies AC1–5
and is wrong.
**Risks:** the helper (§6.1) changes 746 call sites mechanically. It must be one commit, reviewable as
a diff shape rather than read line by line, with AC1 as the proof.

---

### W7.6 — the statuses the guard layer produces · #914 · #969 · #973 · #994 `effort:M` · deps: W7.5

**Goal / why:** The other half of #876. `422` comes from the domain `ValidationError` (
`src/utils/app-error.ts:200`) and `409` from `ConflictError` — statuses produced _below_ the route,
which is exactly why a route author does not think of them. Four issues name the same omission on
four surfaces: shipping method writes (409 + 422), bulk translation (422), reports (400), and **ten of
the order desk's twenty-one routes** (400), the last derived from `app.swagger()` rather than spotted.

**Current state:** 172 operations already declare 422, so this is an omission inside an established
vocabulary, not a decision.

**Acceptance Criteria:**

1. Each of the four surfaces declares every status it can produce, and each is asserted behaviourally
   (the request that produces it, and the declared envelope).
2. The guard from W7.5 is extended: a route whose handler chain can throw `ConflictError`,
   `ValidationError`, `UnsupportedMediaError` or `MediaTooLargeError` declares the matching status —
   or carries an allowlist row.
3. 🔴 AC2's derivation is stated and its **bound** with it: a static reach from a route to the error
   classes its handler can throw is approximate. Whatever it cannot see is named in the header, not
   discovered later.
4. #994's ten are enumerated by id in the commit body, from the same `app.swagger()` derivation the
   issue used — not by eye.
5. Where wave 6 already declared a 422 on a sibling (the shipping **rate** and **zone** writes), the
   method writes match it, and #914's comment recording that half is resolved.

**DoD:** as above · `docs/api-versioning.md` · four scenario documents updated.
**Risks:** AC2 is the ambitious half. If the static reach proves unreliable, it degrades to an
explicit per-surface list **with the degradation recorded**, rather than a guard that looks stronger
than it is.

---

### W7.7 — the two refusals written outside the handler · #924 · #1038 `effort:M` · deps: W7.5

**Goal / why:** Two statuses are produced by plugins before any handler runs, so nothing in the route
file can see them and everything about them is wrong at once. An upload over the outer ceiling answers
**413** carrying the code `BAD_REQUEST` and an **untranslated** `@fastify/multipart` string; a
non-multipart POST answers **406** with the same borrowed code and string. Neither is declared.

**Current state:** the per-kind cap is the contrast and is correct — `422 MEDIA_TOO_LARGE`, naming the
policy's own limit, after the content sniff.

**Acceptance Criteria:**

1. Both answer the M25 envelope with a code of their own and a **translated** message, in `fa` and in
   `en`, asserted through `Accept-Language`.
2. Both statuses are declared on every route that can produce them (the multipart plugin's scope is
   the derivation, not a hand list).
3. The outer ceiling's message names the real ceiling, in the same words W7.18 gives the inner one.
4. The per-kind 422 path is asserted **unchanged**, so the outer fix cannot swallow the inner one.
5. A scenario per status per route, and the untranslated-string case asserted by its absence: no
   response body on these paths contains a string that is not a translation key's output.

**DoD:** as above · 🔴 AC5's check is a general one and belongs in `_meta`, not in one suite.

---

### W7.8 — a declaration that cannot be true · #992 · #999 · #1031 · #921 `effort:M` · deps: W7.5

**Goal / why:** The reverse direction, and the one a sweep for _missing_ statuses would cement. A
route declares `422` it can never return (#992's duplicate) while its neighbour returns one it does
not declare; a body publishes _"Required for WEEKLY and refused otherwise"_ for two fields the code
defaults and nulls (#999); a route's TypeScript names `raisedAtFrom`/`raisedAtTo` while the
querystring accepts `raisedFrom`/`raisedTo` and **refuses the declared pair** (#1031); and a route
comment documents a 422 the code answers 400 for (#921).

**Personas:** 🧑‍💻 API consumer · 📝 technical writer · 🧪 QA

**Acceptance Criteria:**

1. Each of the four is repaired at the source of truth the CODE uses, and the other copy is deleted
   rather than corrected — a second source of truth repaired is a second source of truth.
2. #1031: the declared names and the accepted names are the same pair, and a request using the
   **previously accepted** spelling is handled per §6.1's versioning row (both accepted for a period,
   or the undeclared one removed — stated, not implied).
3. #999: the description matches the behaviour, whichever way §6.3's neighbour decision goes; a
   scenario asserts the sentence's claim directly.
4. A `_meta` guard that a route file's **comment** may not name a status code that the route's own
   `response` map does not declare — #921 is one line and the class is unbounded.
5. 🔴 A guard for declared-but-unreachable statuses is **explicitly not attempted** here, with the
   reason: reachability from a route to a status is exactly the question wave 2 got wrong twice, and
   an approximate answer in this direction **deletes** declarations. The four are fixed by hand and
   the class is filed.

**DoD:** as above · AC5's issue filed before the task closes.

---

### W7.9 — a success that serialises, and the rule that would have caught it · #1042 `effort:M` · deps: W7.3

**Goal / why:** 🔴 **The wave's worst defect and its only `priority::critical`.** Four of the nine
membership-plan endpoints answer **`500 INTERNAL_SERVER_ERROR` on every success**, and **two of them
have already written** by the time they do it. The operator creates a plan, is told something went
wrong, tries again, and is told `409 A plan with that key already exists`. It did not work, and also
it did.

**Current state, verified today:** `src/routes/admin/membership-plans.routes.ts:191` declares
`201: planResponseSchema`; `planResponseSchema` (`src/models/membership/plan.schemas.ts:45`) is the
**bare entity** with `required: ["id","key","name","categoryId","volumeType","visibility","active"]`;
`createPlan` (`src/services/membership/plan.service.ts:328`) returns `{ plan: PlanView }`.
fast-json-stringify raises on the missing required properties, Fastify turns that into a 500, and the
handler has already returned. The **list** endpoints are correct and are the contrast:
`plans: { type: "array", items: planResponseSchema }` uses the same schema in the position it fits.

**Target state:** the four endpoints answer their declared success, **and a rule exists that would
have found this without an operator meeting it**.

**Acceptance Criteria:**

1. `POST /admin/membership-plans/`, `POST …/categories`, `GET …/{id}` and `PATCH …/{id}` answer
   201/201/200/200 with the envelope the service returns, asserted on the **serialised body**.
2. The three scenarios in `test/endpoint/admin/membership-plans.test.ts` that **record** #1042 are
   rewritten to assert the repair. Their titles lose `🔴 records #1042`.
3. 🔴 **The rule.** A guard that fails when a route's declared 2xx schema cannot serialise what its
   controller sends. The derivation is the task's real work; §6.2's registry is not a substitute. The
   minimum acceptable form: in the test app, every 2xx reply's **pre-serialisation payload** is
   checked against the matching response schema's `required` list, and a mismatch fails the test that
   provoked it, naming the route.
4. AC3's guard is proved by sabotage on a **different** surface — re-point one healthy route's schema
   at a bare entity and watch that route's own scenarios redden.
5. The two `200: { type: "object" }` declarations in the same file (the two DELETEs, which are #895's
   three minus one) are left to W7.12 and cross-referenced, not fixed here — one task, one decision.
6. A census: every route whose declared success schema is a bare entity while its controller sends an
   envelope, or the reverse. The four are the reported instances; the number is the finding.

**DoD:** all ACs · `docs/api-versioning.md` (a 500 becoming a 201 is a behaviour change worth a row) ·
sabotage per AC4 · the census's result recorded whether or not it is zero.
**Risks:** AC3 in the test app only covers routes a test exercises. That bound is stated in the
guard's header; the census (AC6) is what covers the rest, once.

---

### W7.10 — the forty-three unfiltered roots · #922 `effort:L` · deps: W7.3 · §6.2

**Goal / why:** **43 of 690** 2xx JSON responses declare `additionalProperties: true` at the root, so
Fastify strips nothing and any property a mapper returns reaches the client — today, and after every
future refactor of that mapper. The list includes `GET /profiles/{handle}`, `PUT /me/profile/public`,
`GET /admin/cases/{id}`, `GET /me/cases/{id}/documents` and `POST /auth/password`. **No leak is
claimed.** The claim is about what protects them: on the other ~647 the serialiser catches a mapper
that starts returning a sensitive field, and on these it does not.

**Personas:** 🔒 security · 🧑‍💻 API consumer · 🧪 QA

**Acceptance Criteria:**

1. All 43 are triaged into **deliberate** and **inherited**, one line of prose each. The triage is the
   deliverable even where nothing changes.
2. Every inherited one declares its properties, and each such change is asserted by a test that reads
   the **whole serialised body** rather than key by key — the shape of test that can see a removal.
3. Every deliberate one carries its reason **at the declaration**, in the form the
   `test/endpoint/_meta/` exemption registries already use.
4. A conformance rule beside `spec-response-schema` flags a root-level `additionalProperties: true`
   with no registered reason, failing in both directions.
5. 🔴 `spec:diff` will call this **additive** — nothing is removed from a declared shape, because
   nothing was declared. The versioning row says plainly that this is the wave's largest behavioural
   change and that the diff cannot see it, and the `spec-diff` **sighting log** gains a row. Flip the
   severity on an escape, not on a sighting.
6. The request-side sibling is named in the new rule's header
   (`test/endpoint/_meta/request-schema-strictness.test.ts`, #530): this is the response half of a
   question settled on the request half three waves ago.

**DoD:** all ACs · the 43 enumerated in the commit body with their verdicts · sabotage: add a property
to a mapper on a now-declared route and watch its scenario redden.
**Risks:** 🔴 **AC2 can break a client that is reading an undeclared field.** No client exists
(2026-09-18), which is what makes this the moment; the versioning row says so explicitly.

---

### W7.11 — the public tracker gets its net · #887 `effort:S` · deps: W7.3

**Goal / why:** `caseTrackSchema` declares the public tracker's timeline as
`items: { type: "object", additionalProperties: true }`, so the only thing between a `CaseEvent` row
and an **unauthenticated** page is an explicit three-field map inside `trackCase`. A `CaseEvent`
carries `note` — free text an officer wrote about an applicant. **Nothing is wrong today.** The
distance between right and wrong is `return { ...e }`, which compiles and reads as a tidy-up.

**Acceptance Criteria:**

1. The public timeline item declares exactly the fields the tracker means to publish.
2. A test replaces the mapper with a spread and asserts the officer's `note` does **not** reach the
   body — the sabotage is the test, permanently, not a one-off check.
3. The tracker's scenario asserts the whole serialised body.
4. Any other public surface reading `CaseEvent` is named and checked in the same pass.

**DoD:** as above · this task is inside W7.10's population and is broken out because it is 🔒 and
unauthenticated; the registry row is written here and counted there.

---

### W7.12 — four declarations that discard what the service computed · #895 · #912 · #840 · #1049 `effort:M` · deps: W7.3 · §6.5

**Goal / why:** One mechanism, four shapes, all invisible from the handler. Three DELETEs declare an
empty object and answer `{}` while the service returns the revoked card (#895). A spec group's PATCH
returns `keys: []` **always**, and `keys` is in `required`, so the response positively asserts the
group is empty whatever it holds (#912). The cart's `requiresShipping` is computed on every read,
asserted by a test below the HTTP layer, and stripped before any client sees it — the one thing its
doc comment says it is for is the thing it cannot do (#840). And a timeline node written by the
system is served as a **deleted human account**, because `actorKind` is stored and never declared, so
every panel shows the erasure wording for work no person ever did (#1049).

**Acceptance Criteria:**

1. #895: each DELETE answers the entity with its new state, per §6.5; the three allowlist rows added
   in W7.3 are removed, and the sweep is asserted to be clean of them by the sweep, not by hand.
2. #912: the PATCH returns the group's real keys, and a scenario creates three keys before patching —
   the discriminating fixture, since an empty group passes either way.
3. #840: `requiresShipping` is declared and reaches the client, **or** it is deleted along with the
   test asserting it. Serving a computed field nothing reads is the third option and is refused.
4. #1049: `actorKind` reaches the client and a SYSTEM node is distinguishable from an erased-ADMIN
   one; the `deleted: true` tombstone keeps its documented meaning.
5. A test per issue over the **whole serialised body**, since all four are omissions.

**DoD:** as above · four scenario documents · `docs/api-versioning.md` (all four add response
properties — additive, and the rows say what a client may now stop inferring).

---

### W7.13 — an unknown parent is a 404 on the sub-resource reads too · #866 `effort:S` · deps: none · §6.6

**Goal / why:** `GET /admin/entries/{id}/references/incoming` answers `200 {"references": []}` for an
entry id that does not exist, and declares no 404 at all, where **seven** sibling sub-resource reads
404 the same input. It answers the most reassuring possible thing to the most dangerous possible
question.

**Acceptance Criteria:**

1. Both offending reads 404 an unknown parent, declare the 404, and keep answering `200 []` for a real
   entry with nothing to show — the two cases a test must separate.
2. The seven siblings are asserted in the same suite, so the family's answer is one assertion and not
   eight.
3. A `_meta` row per sub-resource read declaring whether it resolves its parent, failing both ways.
4. §6.6's answer on whether this is breaking is recorded in `docs/api-versioning.md` before the code.
5. The two recording scenarios (both `it.skip` against #866) are rewritten.

**DoD:** as above · sabotage: remove the parent resolution from one of the seven.

---

### W7.14 — one answer for "you named something I do not know" · #932 · #859 · #824 `effort:L` · deps: W7.5 · §6.3

**Goal / why:** The wave's one genuine vocabulary decision. A write names something the system does
not know — an unknown provider key, currency, tax class, form id, rule type — and this instance
answers **seven different ways on one surface**: 422 with the field named, 404 with no
`details.fields`, 400, and silent acceptance with a 201. Two of the seven are on **the same
endpoint**. An inconsistency inside one handler is not seven oversights; it is the absence of a rule
anybody could have followed. Wave 6 closed the silent-acceptance rows (#828, #904, #911); what is left
is the vocabulary.

**Personas:** 🧑‍💻 API consumer · 🧑‍🎨 panel developer · 🧑‍🔧 operator

**Acceptance Criteria:**

1. §6.3's rule is written in `docs/api-contract-standards.md` as an executable sentence, and the six
   named sites follow it.
2. #859: an unknown `currencyCode` on the campaign writes answers per the rule and carries
   `details.fields.currencyCode`, so the form has a field to mark. **This changes a 404 to a 422** —
   a versioning row, written first.
3. #824: the form-field writes declare the 422 they already answer (W7.5's guard should now fail on
   them if it does not — assert that it does).
4. A `_meta` registry of every write that resolves a foreign key by a client-supplied name or id,
   with what it answers, failing in both directions. 🔴 The registry is the deliverable: the seven
   were found by reading four bundles, and the eighth will be written by whoever has not read them.
5. The rule distinguishes the **addressed** resource (a path parameter — 404) from a **named**
   reference inside a body (422 with the field). That distinction is the whole of the decision and
   every row in the registry states which side it is on.

**DoD:** as above · `docs/api-versioning.md` · the registry non-vacuous (≥ 15 sites).
**Risks:** AC4's census is a static one over service code; its bound is stated in the header.

---

### W7.15 — the config rejection carries its field, and an impossible bound is refused · #833 · #822 `effort:M` · deps: W7.14 · §6.4

**Goal / why:** The content-field endpoints answer a bad request with **two different 400s**, and only
one carries the `details.fields` pointer the panel renders inline errors from. The split is
structural: the route's `configSchema` is `{ type: ["object","null"], additionalProperties: true }`,
so AJV validates the container and the per-type rejection happens in the service, where nobody built
the envelope. And a form field still accepts `minLength > maxLength` (#822), making a required field
**unsatisfiable on the public form** — every value is refused, by two messages that contradict each
other.

🔴 **Wave 6 pinned today's behaviour deliberately.** `S5` on `PATCH /admin/content-fields/{id}` asserts
`BAD_REQUEST` with no `details.fields`, because giving W6.10's cross-field bound a `details.fields`
would have introduced a third envelope for one refusal on one endpoint. §12.10 of the wave-6 doc says
in terms: _"#833 moves them all together or not at all."_ **This task is that move**, and S5 is the
scenario that changes.

**Acceptance Criteria:**

1. §6.4's answer applied to **every** per-type config rejection on the content-field, profile-field,
   setting-field and form-field surfaces — all together, per wave 6's argument.
2. `S5` and W6.10's cross-field-bound scenario are rewritten in the same commit as the code.
3. #822: `minLength > maxLength` is refused at the write with both numbers in the message (W6.10's
   answer — naming one field is not actionable), and the public form's contradiction is asserted gone.
4. A scenario proves the panel's contract end to end: a refusal for a per-type reason carries a
   pointer the panel can attach to a field.
5. The wave-6 `docs/api-versioning.md` row for #832 is **amended**, not duplicated.

**DoD:** as above · four surfaces, one envelope, one commit.

---

### W7.16 — a key collision is a 409, on the rename path too · #954 · #977 `effort:S` · deps: W7.5

**Goal / why:** Renaming a field set onto an existing key answers **500**, where the create path
answers `409` for the same collision (#954). And a duplicate layout-template key answers **400** where
the sibling content-type create answers **409**, with no 409 declared on the route at all (#977). The
same failure, three answers, two of them from adjacent code.

**Acceptance Criteria:**

1. Both surfaces answer 409 on a duplicate key, on **create and on rename**, with the conflict's own
   message key.
2. The 500 is proved gone by a test that fails if the unique violation is caught anywhere other than
   where it is translated.
3. A `_meta` row per unique-constrained key write, saying what it answers on collision, both
   directions — there are more than these two and the number is the finding.
4. `docs/api-versioning.md`: a 400 becoming a 409 and a 500 becoming a 409.

**DoD:** as above · the census recorded whether or not it finds more.

---

### W7.17 — the catch-all stops rewriting the refusal above it · #968 `effort:S` · deps: none

**Goal / why:** A rearrangement with a malformed `expectedVersion` tells the editor their **row list**
is wrong, when the row list was perfect. The specific message the code wrote for this case —
`layout.version_invalid` — is **unreachable from every route**, because a catch-all below it rewrites
it, and a server fault reads as a client error on the same path.

**Acceptance Criteria:**

1. `layout.version_invalid` is reachable and is what a malformed version answers, on every route.
2. A server fault on that path is a 500 and is not relabelled a client error — asserted by injecting
   one, which is the half a status-code test cannot see.
3. A `_meta` guard: no message key defined in `src/` is unreachable from every route. 🔴 The
   derivation's bound is stated — this finds a key referenced nowhere, not one shadowed at runtime,
   and #968 is the second kind. The first kind is cheap and worth having anyway; say which one the
   guard catches.
4. The catch-all keeps catching what it is for, asserted.

**DoD:** as above · sabotage: reorder the catches.

---

### W7.18 — an upload refusal states the real limit, and a truncated image is refused · #1026 · #923 `effort:M` · deps: W7.7

**Goal / why:** `upload.too_large` reports a **rounded megabyte** figure: `0 MB` for any policy under
512 KB, and a limit **larger than the real one** whenever it rounds up — so the message tells the
operator they may upload more than they may. And a genuine PNG truncated to a third of its bytes —
what an interrupted upload actually produces — answers **500** and leaves the original object in
storage with no asset row to find it by, where bytes that are not an image at all answer a correct
`422 MEDIA_UNSUPPORTED`.

**Acceptance Criteria:**

1. The refusal states the limit exactly, in a unit that does not lie for any policy between 1 byte and
   the outer ceiling; asserted at four policy sizes including a sub-512 KB one and a 1.5 MB one.
2. The figure is produced in one place shared by the outer ceiling (W7.7 AC3) and the per-kind cap.
3. A truncated-but-genuine image answers the same 422 family as unrecognisable bytes, with a message
   that distinguishes them, and **writes no storage object** — asserted by listing the bucket double
   after the refusal.
4. The existing orphan-object path is checked for other producers: any pipeline stage that can throw
   after the original is written either cleans up or is named in a registry row.
5. Both scenarios that record these issues are rewritten.

**DoD:** as above · AC3's storage assertion uses the in-memory S3 double.
**Risks:** AC4 may uncover more orphan paths than the issue names. They are filed, not absorbed.

---

### W7.19 — a cap counts what it says it counts · #941 · #1035 `effort:S` · deps: none

**Goal / why:** `MAX_QUERY_BYTES = 8192` is enforced with `String.prototype.length`, which is UTF-16
code units — the two agree for ASCII, which is why it reads as correct, and disagree for every Persian
saved view. And Fastify's `maxParamLength` default of **100** applies while three parameter schemas
declare **128**, so a path parameter between the two escapes the error envelope entirely.

**Acceptance Criteria:**

1. The saved-view cap is enforced in the unit it names, asserted with a Persian string whose byte and
   code-unit counts straddle the cap.
2. `maxParamLength` and the three schemas agree; a parameter one over the bound answers the **M25
   envelope** with a documented status, not Fastify's own error.
3. A `_meta` guard that no `params` schema declares a `maxLength` above the configured
   `maxParamLength` — this is a two-place invariant and the second place is a server option.
4. The three routes' scenarios assert the envelope, not just the status.

> **#1035 was closed early, in W7.5.** Its behavioural spot-check is what hit the router's 414, so
> AC2, AC3 and AC4 landed with `283771eb`: `MAX_PATH_PARAM_LENGTH`, `frameworkErrors`, the
> path-bound conformance rule, and five rewritten scenarios. **What remains of this task is #941
> alone** — the saved-view cap counted in UTF-16 code units — and AC1 with it. See §12.5.

---

### W7.20 — what a field definition may carry, and what it may serve · #877 · #913 · #1015 `effort:M` · deps: W7.15 · §6.10

**Goal / why:** Three defects in one contract. `config.shared` — the flag that makes a field belong to
the **product** rather than to the language — cannot be set through the admin API: the body is
accepted, `201` is answered, and `config: null` is stored; the only way an instance gets a shared
field is by writing the row directly, which is what the integration test does (#877). A spec key's
machine key is unique **within its group**, so one form holds two `ram` keys and the flat
field-metadata surface emits two fields with one key (#913). And the field-metadata contract says a
document carries no presentation **at any depth, including inside a definition's stored config** —
three of the five surfaces serve stored `config` verbatim, one of them reachable through an ordinary
`POST /admin/profile-fields`, and `FORBIDDEN_PRESENTATION_KEYS` exists, names the right keys and **is
asserted by a test that cannot fail** (#1015).

**Personas:** 🧑‍🎨 panel developer · 🧑‍💻 API consumer · 🧪 QA · ✍️ content editor

**Acceptance Criteria:**

1. #877: `config.shared` and `config.unique` are settable through the API, or they are removed from
   the accepted body — a body key that is accepted and dropped is the shape this whole family is
   about. The integration test stops writing rows directly.
2. #913: §6.10's answer, and whichever way it goes, the flat metadata surface cannot emit two fields
   with one key — asserted by constructing the collision.
3. #1015: the guard is made non-vacuous first, **watched to fail** against the current tree, and then
   the three surfaces are repaired. 🔴 In that order: a guard written after the fix proves nothing.
4. The `POST /admin/profile-fields` front door refuses a presentation key with `details.fields`.
5. Each of the five metadata surfaces is asserted, not the three that are reported.

**DoD:** as above · AC3's failure is recorded (paste the failing output in the commit body).

---

### W7.21 — the content router's static segments and its filter registry · #959 · #961 · #1012 `effort:M` · deps: none · §6.9 · §6.12

**Goal / why:** Three findings on one router. An entry slugged `filters` is published, readable in the
panel, and **unreachable at its canonical address**, because Fastify prefers a static segment over a
parameter and nothing reserves the name at write time (#959). The route that shadows it declares a
**404 it cannot emit** and echoes an unchecked type key (#961). And it can only ever answer empty:
every filter in the registry declares `content_list` or `catalog_list`, no filter anywhere declares
`admin_entries`, and `admin_entries` is what the sibling admin route defaults to — the discovery
endpoint was built against a surface nobody populated (#1012).

**Acceptance Criteria:**

1. §6.9's answer applied: either the reserved names are refused at the write with the list in the
   message, or the discovery routes move under a prefix that cannot collide. Both are versioning rows.
2. Every static segment on a parameterised path is derived from the route table — not a hand list —
   and the write-time reservation uses that derivation, so a new static route reserves its own name.
3. #961: the unemittable 404 is removed **and** the type key is resolved, so the route either 404s for
   real or declares nothing it cannot do.
4. #1012: §6.12's answer, and either way the response can no longer be read as "this list supports no
   filtering" when the truth is "this surface was never enrolled".
5. A scenario for an entry slugged with each reserved name, and one for a slug that merely starts with
   one.

**DoD:** as above · AC2's derivation is the task's durable half.

---

### W7.22 — the public router's cache key and its locale bound · #928 · #929 `effort:S` · deps: none · §6.8

**Goal / why:** The public content router answers a **different body** to a signed-in caller than to a
guest and says so in its cache directive, but nothing in `Vary` names the credential that decides
which body it is — so a shared cache holding the guest copy may answer a signed-in caller from it
(#928). And six of the seven public content satellites bound `locale` through the shared
`publicEntryQuerySchema`; the seventh spells its querystring out inline and its copy carries **no
bounds at all** (#929).

**Acceptance Criteria:**

1. §6.8's answer implemented and asserted at the header level for both the guest and the signed-in
   read.
2. The seventh satellite uses the shared schema; a `_meta` row asserts all seven use it, both
   directions.
3. A scenario proves the two bodies differ, since the whole issue rests on that being true.

---

### W7.23 — sorting a list does not discard its filters · #951 `effort:M` · deps: none

**Goal / why:** `GET /admin/support-visits?sort=-recordsRead&operatorId=A` returns operator **B**'s
visits, with `total` counting every row in `support_visit_stats` rather than the filtered set — and it
drops every visit with no counter row, which is the set where read-recording **failed**, a state the
design explicitly treats as real.

**Acceptance Criteria:**

1. Every filter the contract declares survives every sort the contract declares — asserted as a
   matrix, not one pair.
2. `total` describes the filtered set, and a visit with no counter row appears with `volume: null`.
3. A `_meta` guard for the shape: a list whose sort branch builds its own query must apply the same
   `where` the default branch does. 🔴 If that cannot be derived statically, the matrix in AC1 is
   generalised into a shared list-contract test that every list adopts — and which one was done is
   stated.

**DoD:** as above · the recording scenario rewritten.

---

### W7.24 — the short-link surface: a PATCH keeps its target, a window has one end · #1009 · #1011 `effort:M` · deps: none · §6.11

**Goal / why:** `PATCH /admin/links/short-links/{id}` answers **200** and silently discards the new
target whenever `targetType` is omitted, because `resolveTarget` reads the **merged** object and the
row always carries a type, so the inference that would have read the supplied field is dead on that
path. And the click series has an **inclusive** `to` with a **lifetime** `total`, so adjacent windows
double-count and an empty window reports 15 clicks.

**Acceptance Criteria:**

1. A PATCH supplying `targetEntryId` alone, or `targetUrl` alone, changes the target — both
   directions, since the row's existing kind is what currently wins.
2. A PATCH that changes nothing is still a no-op and is not a 422.
3. §6.11's answer on the window: whichever end moves, two adjacent requests tile the range exactly
   once, asserted with three day-rows.
4. `total` describes the requested window.
5. `docs/api-versioning.md` for both — AC3 is breaking under either option and the row says which.

---

### W7.25 — a bulk action records what it did · #947 `effort:M` · deps: none

**Goal / why:** `bulk.service.ts:109` writes one summary audit row with counts and no ids, justified
by the comment _"(each record was audited by its delegate)"_. **It is not true** — no bulk handler
calls `recordAudit`, all nine delegate to services, and the four services named contain zero calls.
So a bulk action of 500 records leaves one row saying `processed: 500` and nothing that says which.

**Acceptance Criteria:**

1. Either each applied record is audited by its delegate — making the comment true — or the summary
   row carries the ids it acted on. The choice is stated with its cost (row volume versus
   reconstructability) rather than assumed.
2. The comment is rewritten to describe what the code does, in the same commit.
3. A failed record is distinguishable from a skipped one in whatever is recorded.
4. A `_meta` guard that a claim of the form "audited by its delegate" is not written where the
   delegate has no `recordAudit` call. 🔴 If that is not derivable, AC4 becomes a row in the
   audit-coverage registry instead, and the substitution is recorded rather than dropped.
5. An assertion over a bulk run of ≥ 3 records that the audit trail can answer _which records_.

**DoD:** as above · 🔎 auditor persona signed off in the decision record.

---

### W7.26 — an explicit null is supplied, not absent · #831 `effort:S` · deps: none

**Goal / why:** `PATCH /admin/campaigns/{id}` treats an explicit `"startsAt": null` as _not supplied_
while validating, so clearing the start and pulling the end earlier in one request is refused against
the campaign's **existing** start — a valid campaign the operator cannot express.

**Current state:** wave 6 built `src/utils/patch.ts` and
`test/endpoint/_meta/patch-null-clears.test.ts` for exactly this distinction on a different surface.

**Acceptance Criteria:**

1. `{"startsAt": null, "endsAt": <earlier>}` is accepted and persists both.
2. The window check runs against the **requested** state, not the merged-with-row state, and a
   genuinely inverted window is still refused with `details.fields.endsAt`.
3. The campaign surface is added to wave 6's `patch-null-clears` registry with its row.
4. The three-way distinction — absent, null, value — is asserted for every nullable field on this
   PATCH, not only `startsAt`.

**DoD:** as above · the recording scenario rewritten.

## 6. Decisions the owner owns

Twelve. Each states the options, the cost, and my recommendation. Nothing in §5 proceeds past a task
whose decision is open.

### §6.1 — how 425 declarations land (W7.5)

| option                                                                                                                            | cost                                                                                                                                   |
| --------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| **A. a shared helper** — `errorsFor(schema)` adds 400 (and 401/403 where security is declared) whenever a route declares an input | 746 call sites change mechanically in one commit; new routes are correct by default; the diff is large and must be reviewed as a shape |
| B. 425 explicit `400: errorRef` lines                                                                                             | reviewable per route; leaves the 426th to be forgotten; the guard alone then carries the rule                                          |
| C. a post-step in the spec generator                                                                                              | zero route churn — and the **document stops describing the code**, which is the defect                                                 |

**Recommendation: A, with the guard from AC2 regardless.** C is refused outright: a generated document
that adds statuses the routes do not declare makes the spec true and the code unreadable, and every
future reader of a route file learns the wrong contract. Between A and B, the measurement decides —
425 did not fall while the surface grew by five, so the omission is the default and only A changes the
default.

### §6.2 — the 43 unfiltered roots (W7.10)

**A.** declare properties everywhere, allowing no exceptions · **B.** keep `additionalProperties: true`
wherever it is deliberate, with a registered reason at the declaration · **C.** leave them and add
only the rule, so the decision is visible next time.

**Recommendation: B.** `/config/` and the dashboard widgets genuinely serve open-ended shapes and A
would force a lie; C leaves 43 unprotected surfaces protected by nothing while claiming a rule. B is
also the form every other exemption in `test/endpoint/_meta/` already takes, so a reviewer reads it
without learning a new convention.

### §6.3 — what a write answers when it names something unknown (W7.14)

**A.** 422 `VALIDATION_FAILED` + `details.fields.<field>` for a **named reference inside a body**, and
404 only for the **addressed** resource in the path · **B.** 404 for anything unknown · **C.** 400 for
everything.

**Recommendation: A.** It is the only option under which a panel can attach the error to the field the
operator typed, which is the thing the whole `details.fields` contract exists for. B is what #859 does
today and the issue's own sentence is the argument against it: _"so the form has no field to mark"_.
The path/body split is the part that needs stating, because both are "unknown" and only one is
addressable.

### §6.4 — the config-rejection envelope (W7.15)

**A.** fold per-type config rejections into `REQUEST_VALIDATION` with `details.fields`, so one
endpoint has **one** envelope for "a field is wrong" · **B.** keep `BAD_REQUEST` and add
`details.fields` to it · **C.** leave it.

**Recommendation: A.** Wave 6 §12.10 already refused to create a **third** envelope for this and said
the four move together; A is that move. B keeps two codes for one condition and a client still has to
branch. 🔴 Either A or B rewrites wave 6's `S5`, which was written deliberately to pin today's shape
until this decision — so the scenario changing is expected, not a regression.

> **Taken: A, with the envelope the layer owns — `422 VALIDATION_FAILED`, not `400
REQUEST_VALIDATION`.** A's substance is "one envelope, carrying `details.fields`", and that is what
> shipped; only the status differs from the literal wording above, because `REQUEST_VALIDATION` is
> the AJV handler's code for a schema failure and these refusals run after the schema passed. The
> fourth surface was already answering 422. Reasoning in §12.15.

### §6.5 — does a DELETE answer the removed entity? (W7.12)

**A.** yes — the entity with its new state · **B.** `204 No Content` · **C.** leave `{}`.

**Recommendation: A.** The customer needs to see **which** card was removed, and re-fetching the list
and diffing it is what B forces. C is the current state and is the defect: a schema that asserts an
empty object where the service returned a body.

### §6.6 — is #866's 200-to-404 a breaking change? (W7.13)

**A.** treat it as breaking, label it, and write the row · **B.** treat it as a bug fix.

**Recommendation: A.** No client exists, so the cost is a row and a label; and a client that branched
on `200 []` is exactly the reader the row is for. The repository's rule is that the label goes on the
MR after the row is written, never on an issue.

### §6.7 — what a download token binds to (W7.2)

**A.** the caller, and the address stays as a second check · **B.** the caller only · **C.** the
caller, and the address becomes advisory (recorded, not enforced).

**Recommendation: A**, unless the census in W7.2 AC5 finds a flow where the redeemer is legitimately
not the minter — an emailed link would be one. If it does, that flow gets its own grant kind rather
than weakening this one.

### §6.8 — the personalised public content response (W7.22)

**A.** `Vary: Cookie` (or the credential header) on the personalised branch · **B.** never serve a
personalised body with a public cache directive — `private, no-store` whenever a credential is
present, which is what the code already does, plus `Vary` for the shared-cache case · **C.** two
addresses.

**Recommendation: B**, which is A plus the thing that makes A safe. `Vary: Cookie` alone is famously
weak in shared caches because every cookie varies it; the directive is the guarantee and `Vary` is the
hint.

### §6.9 — route shadowing (W7.21)

**A.** reserve the static segment names at write time, refusing a colliding slug with the list in the
message · **B.** move discovery routes under a prefix (`/_meta/filters`) so no slug can collide ·
**C.** both.

**Recommendation: C**, with A as the part that lands in this wave: B alone leaves every future static
route able to shadow a published entry, and A alone leaves an operator refused a legitimate word.
A is the correctness half; B is a follow-up issue if the prefix churn is not wanted now.

### §6.10 — is a spec machine key unique per form or per group? (W7.20)

**A.** per form — a flat metadata surface is the contract, so the key must be unique in it ·
**B.** per group, and the flat surface qualifies the key (`group.key`).

**Recommendation: A.** B changes the shape of a document every panel already reads, to preserve a
freedom nobody has asked for. A is a `@@unique` move plus a 409, and the migration is the question:
existing duplicates must be reported before the constraint is added, never resolved by picking one.

### §6.11 — the click series' window (W7.24)

**A.** `to` becomes **exclusive** · **B.** `to` stays inclusive and is documented, with `total`
describing the window · **C.** the parameters are renamed to make the boundary explicit.

**Recommendation: A.** Adjacent windows tiling exactly once is what a series is for, and every other
range in this repository is half-open. It is breaking; the row says so, and no client exists.

### §6.12 — the `admin_entries` filter surface (W7.21)

**A.** enrol the admin entry list's filters in the registry against `admin_entries` — which is what
makes the public/admin-only marking mean anything, since today every declared filter is
`public: true` · **B.** the endpoint states that the surface is unpopulated · **C.** delete the
surface.

**Recommendation: A**, scoped to the filters the admin list already supports outside the registry
(`status`, `type`, `q`). B is honest and leaves the panel with nothing; C deletes the only place the
public/admin distinction could ever be expressed.

## 7. Entry and exit criteria

**Entry**

- `main` at `2473fce0` or later, gate 10 of 10. ✅ true as of 2026-09-18.
- The twelve §6 decisions are answered, or delegated to me in writing.
- 🔴 Nothing else in flight. W7.3 and W7.4 widen two sweeps, which reddens any branch on its next
  rebase — #897 and #922 both say so in their own text, and both were deferred for that reason.

**Exit**

1. All 50 issues `closed` + `status::done`, each from a `Closes` line in **its own commit body**.
2. Gate 10 of 10.
3. The three censuses re-measured and reported: operations with an input and no `400` → **0** (less
   the allowlist, itemised); root `additionalProperties: true` with no reason → **0**; 2xx schemas
   through which nothing can survive → **0** (less `by-design` rows).
4. Every behavioural change has a `docs/api-versioning.md` row **written before the code**, and the MR
   carries `breaking-change`.
5. Every scenario that **recorded** one of these defects is rewritten, not un-skipped — enumerated in
   the MR body.
6. §12 records all twelve decisions with the option that lost.

## 8. Risks and open questions

1. 🔴 **W7.5 is the largest mechanical diff this repository has taken.** 746 response maps. It must be
   one commit, reviewable as a shape, with AC1's measurement as the proof — and AC6's behavioural
   spot-check as the thing that stops it being a lie.
2. 🔴 **W7.10 changes behaviour that `spec:diff` will call additive.** Declaring properties on a root
   that declared none removes fields from the wire while removing nothing from the document. The
   sighting log gets a row; the severity is not flipped on a sighting.
3. **W7.9 AC3's guard only sees routes a test exercises.** Stated in its header, and AC6's census is
   what covers the rest — once.
4. **W7.6 AC2 and W7.17 AC3 both propose a static reach** from a route to something it can produce.
   Wave 2 got reachability wrong twice. Both ACs carry an explicit degradation path and a requirement
   to state which question the guard actually answers.
5. **Six issues are shape B** — a declaration that cannot be true. A wave that only adds declarations
   makes shape B worse. W7.8 exists so that direction is worked deliberately, and it explicitly
   refuses to build an automated unreachable-status detector.
6. **Open question for the owner:** #833's move (W7.15) rewrites a wave-6 scenario that was written
   four days ago to pin today's behaviour. That is the design working, but it is worth saying out loud
   before it happens.
7. **Open question:** #1015 is `priority::high` and was not in the triage's family C. If it is wanted
   sooner than W7.20, it splits cleanly — the vacuous guard is a half-day on its own.

## 9. Candidate ideas (pending owner approval — NOT in scope)

- **IDEA-7.1** — the OpenAPI document gains `examples` for each documented error status, generated
  from the endpoint scenarios that already produce them. The scenarios are the corpus; nothing
  currently uses them twice.
- **IDEA-7.2** — a typed client generated from the spec, built in CI and compiled against the endpoint
  tests' expectations. It is the only check that makes the spec's correctness load-bearing rather than
  aspirational. #13 is the existing spike.
- **IDEA-7.3** — `details.fields` becomes a declared schema rather than a convention, so the panel's
  contract is in the document.
- **IDEA-7.4** — an unreachable-status detector (W7.8 AC5's refused half), done as a **runtime**
  observation over the whole suite rather than a static reach: a status declared and never produced by
  any scenario is a candidate, not a verdict.

## 10. Effort roll-up

| phase                      |  tasks | issues |     S |      M |     L | needs a decision   |
| -------------------------- | -----: | -----: | ----: | -----: | ----: | ------------------ |
| 0 — not contract questions |      2 |      2 |     2 |      — |     — | §6.7               |
| 1 — the instruments        |      2 |      4 |     — |      2 |     — | no                 |
| 2 — the declaration        |      4 |     11 |     — |      3 |     1 | §6.1               |
| 3 — schema and payload     |      5 |      8 |     2 |      2 |     1 | §6.2 · §6.5 · §6.6 |
| 4 — the refusal vocabulary |      6 |     12 |     3 |      2 |     1 | §6.3 · §6.4        |
| 5 — the rest, by surface   |      7 |     13 |     2 |      5 |     — | §6.8 – §6.12       |
| **total**                  | **26** | **50** | **9** | **14** | **3** | **12 decisions**   |

Larger than any wave so far by issue count (wave 6: 30) and comparable by task count (27). The
difference is the batching: three tasks carry 425, 43 and 12 endpoints respectively, and nine tasks
carry one issue each.

## 11. Task dependency order

```
phase 0 (no deps, and first on purpose)
  W7.1  #939     W7.2  #894 ─ §6.7

phase 1 (the instruments — before anything they measure)
  W7.3  #897 #949 ──┬─ W7.9  #1042
                    ├─ W7.10 #922 ─ §6.2
                    ├─ W7.11 #887
                    └─ W7.12 #895 #912 #840 #1049 ─ §6.5
  W7.4  #845 #823

phase 2
  W7.5  #876 ─ §6.1 ──┬─ W7.6  #914 #969 #973 #994
                      ├─ W7.7  #924 #1038 ── W7.18 #1026 #923
                      ├─ W7.8  #992 #999 #1031 #921
                      ├─ W7.14 #932 #859 #824 ─ §6.3 ── W7.15 #833 #822 ─ §6.4 ── W7.20 #877 #913 #1015 ─ §6.10
                      └─ W7.16 #954 #977

no deps:  W7.13 #866 ─ §6.6      W7.21 #959 #961 #1012 ─ §6.9 §6.12
          W7.17 #968              W7.22 #928 #929 ─ §6.8
          W7.19 #941 #1035        W7.23 #951
          W7.26 #831              W7.24 #1009 #1011 ─ §6.11
                                  W7.25 #947
```

**W7.3 and W7.5 are the only real blockers.** Everything else waits on a decision or on nothing, and
eleven tasks could be done in any order at any time.

## 12. The decisions as taken

_(written as each task lands, with the option that lost — the wave-4/5/6 pattern)_

### 12.1 W7.1 / #939 — the fourth copy of a question that already had an answer

**The defect as filed** is a menu item's `href` accepting `javascript:` and `data:` and the public,
unauthenticated read serving them verbatim. The obvious repair is a scheme check on the menu write.

**That repair would have been the fourth partial implementation of one question.** This repository
already decides "where may an authored link point" in `seo/redirect-target.ts`, for redirects and
short links, against an evasion corpus written **before** the code — and the module's own header says
why: _"a second implementation of this check would be a second chance to get it wrong."_ The menu was
the third consumer and had none. So the fix is a call, not a predicate.

**§6.3 and §6.4 were taken here rather than waited for.** The surface was being changed anyway, and
leaving it with two envelopes — a `422` for the new href rules beside the existing `400 BAD_REQUEST`
with no `details.fields` for the presence and icon rules — would have created, on the endpoint I was
repairing, exactly the defect #833 reports. Every field refusal on the menu-item writes is now
`422 VALIDATION_FAILED` with `details.fields`; an **undeclared property** keeps the schema's `400`,
because a request the API never had is a different event from a value it does not accept. The ghost
`iconAssetId` is §6.3's rule in miniature: a NAMED reference is a 422 with its field, and 404 is
reserved for the resource the path addresses.

#### The split the design rests on

Two questions, not one. _Is this navigable at all_ — scheme, userinfo, control characters, the
protocol-relative shapes — is asked by every surface. _May it leave for THAT host_ is asked only by a
redirect and a short link, which send a visitor away from a URL on our own domain; **a menu item is a
visible anchor and linking out is the feature**, so an allow-list there would be a different product
rather than a stricter one. `allowedHosts: null` is the caller saying so, and the type is what stops
it reading as "skip validation".

#### Two things the sabotages found that the issue did not report

🔴 **A naive predicate reddened only one row, and not the one I expected.** Replacing the shared
validator with `startsWith("javascript:")` left the suite green except for `//evil.example` — because
every bad href in the scenario was posted as `INTERNAL`, and `JaVaScRiPt:alert(1)` is not a path
either, so the **link-type** check refused it and the scenario could not tell the scheme rule had been
removed. A guard green for the wrong reason, in the scenario written to prove the guard. Fixed by
asserting the refusal's **message** — built from the catalogue, not from literal English — and by
posting every row under both link types. The sabotage then fails on exactly the mixed-case row.

🔴 **The validator normalises and the write was storing the input.** `navigableTarget` removes what a
browser removes (tab, LF, CR) _before_ deciding, so `ht\ttps://evil.example` is judged as
`https://evil.example` — and storing the raw string would have left our decision and our stored value
about two different strings, which is the failure the module's header opens by describing. Both
existing consumers store `verdict.target`; the menu and the `url` field type were about to be the two
that did not. Found because sabotage 6 (reverting the field type to its local check) **reddened
nothing** — the field type had no scenario for any of the three rules the shared validator adds.

#### The rows already stored

The public read serves them with `href: null` and keeps the item; the admin read carries
`hrefNavigable: false`. **Deliberately not** wave 6's "report, do not refuse" precedent (#851, #904):
an unquotable shipping rate is an operational disagreement an operator can take their time over, and
this is script execution in the site's own origin. Reporting belongs where somebody can act on it;
neutralising belongs where the payload would otherwise land.

#### The registry

`test/endpoint/_meta/authored-url-fields.test.ts` — every authored URL and what checks it, derived
from **two** sources, because an authored URL takes two shapes here: a column whose name reads as a
location (7 today), and a field type declaring `format: "uri"` (1). The UGC body is enrolled by hand
with the reason, since it is a _document containing_ links and no derivation finds it — the bound is
stated rather than discovered later.

### 12.2 W7.2 / #894 · #945 — one defect, two issue numbers, and two places that were already right

**§6.7 answered: the caller, and the address stays.** The census the task owed (AC5) found no flow
where the redeemer is legitimately not the minter, so recommendation A stands unmodified.

🔴 **The wave's population was short by one, and the test suite said so.** #945 was not in the
triage's family C. It is the _admin_ half of #894: both routes call one `redeemDownloadToken`, and
repairing the customer route turned #945's two recording scenarios red within a minute. Folded in
here, because fixing one and leaving the other would have left the identical hole one URL over — and
#945 is `priority::high` while #894 is `medium`, which is the better read of the same defect.

**Two checks, not one, and each has its own scenario because each answers a different question.**
`mintedById === caller` makes a token found in an access log, a proxy log or a browser history
useless to anybody else, including another officer who could have minted their own. Re-running
`accessibleDocument` at redemption — the same function the mint runs — makes a _withdrawn_ access
stop the redemption, which a two-minute-old decision cannot. The refusal is the surface's own **404**,
so the token cannot become an oracle for document ids.

#### The census found that two of the five byte-serving grants were already right

`collectDataExport` refuses a token whose `userId` is not the caller's and answers exactly as an
unknown token does. `resolveDownload` refuses one whose `requestedById` is not the caller's, with the
comment _"the reason a forwarded link is useless to whoever receives it."_ **Three places agreeing
pairwise and one disagreeing** is the shape a per-issue fix cannot see, and it is why the deliverable
is `test/endpoint/_meta/bearer-grant-binding.test.ts` — derived from the schema (a model with a
`tokenHash` and an `expiresAt`), with a row per grant naming what its redemption binds to, and an
assertion that every grant serving BYTES to a signed-in caller binds to that caller.

`DownloadGrant` and `PaymentLink` are the two rows that say `bearer`/`address-only` **on purpose**:
one is redeemed by a lead who may hold no account, the other by a customer who deliberately has none.
Their rows name what compensates instead, so a reader can weigh them rather than discover them.

#### A second defect the issues reported and nobody would have tested for

The download's audit row carried **no actor**. For the one action this surface exists to control — a
member of staff opening a customer's identity document — the system could not say who did it. The
_mint_ was attributed, which is exactly what makes it read like a proxy and not be one: an officer may
mint twice and a third person spend either.

#### 🔴 The sabotage that reddened nothing, and what the fixture had to become

Reverting the redemption to a raw document read left the whole suite green. The scenario written for
the access re-check moved the document to **another case** — and a case mismatch is caught by a
separate branch that exists in both versions, so the fixture was measuring the wrong guard. Rewritten
to change the document's **owner** (a merge, a correction, a support action), the sabotage fails on
exactly that row. _A fixture chosen for the feature is not chosen for the sabotage_ — the lane
contract already carries this, and it caught it again.

### 12.3 W7.3 / #897 · #949 — the rule found twice what the issues reported

**#897's gap, restated:** `spec-response-schema` asks _does this response declare any content?_, so
`{"type":"object"}` with no properties passes — content is declared. **Documented and documented-as-
nothing are opposite conditions and only one is intentional.**

**#949 supplies the third spelling**, and it is the one that looks most deliberate: a union `type`
array declares every JSON type and lets fast-json-stringify write none of them for an object. It is
the inverse of a leak, and it reads as more explicit than either of the shapes an unnetted-response
sweep looks for.

#### The rule descends, and that is where the two extra findings came from

#897 measured the ROOT and found three. Both of #949's are properties **two levels down**, so a
root-only rule would have been written, gone green, and left the audit log empty on the wire. Walking
`properties`, `items` and the composition keywords — resolving `$ref` through `components.schemas`,
with a stated depth bound — the sweep finds **13 hollow nodes in 4 distinct declarations**:

| declaration                                            | operations | reported by                                                                  |
| ------------------------------------------------------ | ---------: | ---------------------------------------------------------------------------- |
| three `DELETE`s answering `{ type: "object" }`         |          3 | #895 (allow-listed as `debt`, repaired in W7.12)                             |
| `AuditLog.metadata`, `SupportVisit.actions[].metadata` |          2 | #949                                                                         |
| 🔴 `CouponRulebookVersion.audience.query`              |          6 | **nobody**                                                                   |
| 🔴 `TimelineNode.payload`                              |          1 | **nobody**                                                                   |
| the JSON branch of the export download                 |          1 | allow-listed `by-design` — the handler streams a file, so nothing serialises |

A coupon rulebook's frozen audience is the record of **who a live promotion applies to**, and it was
`{}` on every operation that serves it. A timeline node's payload is the tracking number and the
courier. Neither had an issue, and neither would have been found by repairing the two that did.

#### 🔴 The spelling was measured rather than copied

The issue recommends the taxonomy idiom, `{ type: "object", additionalProperties: true }`. Run against
fast-json-stringify:

| value                | union (before) | `object` + `additionalProperties` | `["object","null"]` + ap | `{}`     |
| -------------------- | -------------- | --------------------------------- | ------------------------ | -------- |
| `{ field, version }` | `{}`           | faithful                          | faithful                 | faithful |
| `null`               | `null`         | **`{}`**                          | `null`                   | `null`   |
| `[1, 2]`             | `{}`           | **`{"0":1,"1":2}`**               | `{"0":1,"1":2}`          | `[1, 2]` |
| `"text"`             | `"text"`       | **`{"0":"t",…}`**                 | **throws**               | `"text"` |

So the recommended repair loses `null`, mangles arrays and strings, and its null-tolerant variant
raises a 500 _after the handler has returned_ — the same class of failure as #1042. `{}` is the only
spelling that round-trips what these columns hold, and it is what landed, with the table written at
each declaration so the next reader does not re-derive it.

That deliberately moves four properties into #922's population — declared open rather than declared
empty. It is the right trade for a bag whose contents are decided by its writers, and W7.10 will want
a reason at each declaration, which is exactly what is now there.

#### What the rule does not chase

`additionalProperties: true` and a bare `{}` both let everything through. That is #922's question,
with a different answer, and conflating them would make this rule demand the change the other rule
forbids. Asserted in the unit tests, both directions.

### 12.4 W7.4 / #845 · #823 — the narrowing the issue asked for was the wrong half

**#845's premise is partly stale.** The issue quotes a comment reading _"Is this property's OWN type
an array (as opposed to one nested in `items`)?"_ and asks for the matcher to be narrowed to depth
one. The file now carries the opposite comment, written deliberately: an envelope with one collection
inside it (`{ job: { results: [...] } }`) is exactly the shape a list response takes when somebody
wraps it, and a rule that asks about fewer things is not a more precise rule, it is a smaller one.

**So the narrowing was refused and the actual complaint answered instead.** #845's real sentence is
_"a reviewer cannot tell which is which without opening every schema"_ — and that is not a
documentation problem. It is why #823 survived: an exemption whose prose describes a **different
schema** is indistinguishable, in form, from a decision. The matcher now reaches into envelopes as
before and **says which it found**, and the one map became two, each asserting the class it claims:

| map          | the claim it makes                                             | entries |
| ------------ | -------------------------------------------------------------- | ------: |
| `EXEMPT`     | a real collection that deliberately does not page              |     106 |
| `NOT_A_LIST` | not a collection at all — the array belongs to an object in it |       8 |

Measured 2026-09-18: **217 declarations under 214 names — 100 paginated, 106 exempt, 8 not a list.**
Nothing was deleted as stale; one entry (`fieldListResponseSchema`) was deleted because the endpoint
now pages, and a sixth assertion refuses an exemption on a schema that has since been paginated —
the third way an entry rots, and the one that leaves a reason for a decision nobody made any more.

#### 🔴 Two findings the issues did not report

**The blanking regex was greedy, and the matcher's reach depended on key order.** `isArrayProperty`
blanked `items:\s*\{[\s\S]*\}` — which runs to the LAST brace in the property, not the matching one.
A property declaring `items` before `type` loses its own `type: "array"` to the blanking and leaves
the corpus silently. Nothing forbids that order and a formatter could produce it. Replaced with a
depth-aware read of the property's own declaration, and the case is a fixture rather than a comment.

**A union arm is the property's own array, and the old matcher was right about it by accident.**
`fieldConditionSchema.equals` is an `anyOf` of string, number, boolean, null and an array of strings.
The property has no `type` of its own and the array is not inside a child object either — it is one
of the shapes the property itself may take. The first structural rewrite called it `nested`, which
filed it under a claim that is not true of it, and the new assertion caught that immediately. The
matcher now descends `anyOf`/`oneOf`/`allOf`.

#### AC6 — the sibling sweeps do not share the bug

`list-filter-contract.test.ts` keys off pagination, not array position, and its `isPaginated` is
asserted against the sibling's reading in its own test. `list-contract-columns.test.ts` reads Prisma
columns and never inspects a schema's arrays. `internal-annotations.test.ts` walks nested structures
on purpose — depth is its subject. None of the three carries the matcher; nothing was changed in
them.

#### #823 — the field picker pages, and the default it had is the default it keeps

`GET /admin/form-fields/` takes the baseline ascending list contract plus `type` and `isActive`, and
answers `total`/`page`/`pageSize` from one `where` shared by the rows and the count inside a
`$transaction`. It is a **breaking change** — a caller that read the whole catalogue now reads
twenty — and it cannot be made additive: a page parameter that only takes effect when asked leaves
the default read unbounded, and the default read is the one the panel makes. The row is in
`docs/api-versioning.md`; 🔴 **`spec:diff` reports it as additive**, because OpenAPI cannot see that
an array became a page, which is the clearest case yet for the standing rule that a green `spec:diff`
is not proof.

**`isActive` omitted still returns both**, unlike the content-side twin that defaults to active-only.
This is the screen that brings a retired field back, and a filter defaulting to active would hide the
rows the screen exists to show. Searching by KEY is **not** offered: the shared contract has no text
dimension, and giving this one endpoint a vocabulary none of the other lists have is how two
vocabularies start. Recorded in the scenario document rather than filed.

#### 🔴 A sabotage that reddened nothing, again

`skip: 0` in the service — page two returning page one — passed the whole suite. The scenario
asserted `total`, `page`, `pageSize` and a length of ten, which a list that ignores the offset
satisfies exactly. **A list that hands back the first page under every page number is #531's silent
truncation wearing the metadata that was supposed to end it.** The scenario now walks pages one, two
and three and asserts they are disjoint and together the whole set; the sabotage reddens it.

### 12.5 W7.5 / #876 — §6.1 chose a helper; the measurement chose the guard

**§6.1 recommended option A** — a shared `errorsFor(schema)` helper applied at 746 call sites,
"because only A changes the default". **Executed as B plus A's guarantee, and the reason is a
number.**

| what §6.1 assumed                              | what the measurement said                                                                                           |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| a route that declares an input can answer 400  | **166 of 678 cannot** — a bare `{ type: "string" }` path segment has no value that fails validation                 |
| the helper makes new routes correct by default | a helper is written by hand at each call site, so it forgets exactly as easily; the GUARD is what changes a default |
| the statuses are uniform enough to derive      | 404/409/422 vary per route and would still be hand-written, so the helper covers only the mechanical part           |

And the objection that killed option C applies to the helper one level up: `errorsFor(schema)` moves
the contract out of the route file, so a reader must open the helper to learn what the endpoint
answers. The nine files that already keep a local `const errors = { … }` show the idiom is available
to anyone who wants it, and they got their `400` in front of the spread rather than a new import.

So: **274 explicit `400: errorRef` declarations** (plus four through the shared `metadataResponses`
map), and a **fail-closed conformance rule** that refuses the 279th omission by operation id, with a
message saying what to add.

#### The predicate is "can this be refused", not "does it take an input"

AC6 exists because a sweep that writes `400: errorRef` everywhere satisfies AC1–AC5 and is wrong.
Three ways a request can be refused before the handler runs:

- **a body** — every request schema declares `additionalProperties: false` (#530, itself guarded), so
  an unknown key is a 400, and a required body absent is one too;
- **a querystring** — the same strictness, so an unknown parameter is a 400;
- **a path parameter carrying a BOUND** — `pattern`, `format`, `enum`, `maxLength`, or a non-string
  type. `minLength: 1` deliberately does not count: the value that would violate it is the empty
  segment, and the router never gets there.

**512 of 755 operations are in the population; all 512 declare 400.** The other 166 answer 404 for a
bad id, which is the right answer and not this rule's business. They are excluded by the PREDICATE
rather than by 166 allowlist entries, because an exemption should mean "the rule applies and we chose
otherwise", not "the rule never applied".

#### 🔴 Two findings AC6 produced on its fourth assertion

The behavioural spot-check sends an over-long token to `GET /admin/exports/download/{token}`, whose
schema says `maxLength: 128`. It came back **414, carrying Fastify's own body**:

```json
{ "error": "Bad Request", "code": "FST_ERR_MAX_PARAM_LENGTH", "message": "…", "statusCode": 414 }
```

1. **`maxParamLength` defaulted to 100 and is checked during ROUTING**, so it was a silent ceiling
   over every declared path bound. Twenty-six parameters declared one above it — two at 512, twenty
   at 200, four at 128 — and every one of those declarations described a limit the caller could never
   reach. Nothing was broken in practice (the longest token the system mints is 69 characters), which
   is precisely why it had survived: the defect is in the part of the contract nobody exercises.
2. **That 414 was the only response in the API a client could not parse.** It is raised before
   `setErrorHandler` exists, so the central envelope never saw it — on every route that takes a path
   parameter. `setNotFoundHandler` beneath it was written for exactly this hazard and covers a
   different door.

Both repaired: `MAX_PATH_PARAM_LENGTH` (512, the largest declared bound) is consumed by
`Fastify({ maxParamLength })` **and** by a conformance rule that refuses a declared path bound above
it, so the schema and the router cannot drift apart again; and `frameworkErrors` renders the contract
envelope for all three framework errors, keeping the status Fastify chose.

#### 🔴 The desk's own derivation caught the predicate short

`order-desk.test.ts` carries a floor — _"the derivation reaches the whole desk, so a route cannot
escape it by being new"_ — pinning at least seventeen refusable desk routes. The first version of
`requestCanBeRefused` counted sixteen: it had no case for a REQUIRED HEADER, and three draft
mutations are refusable only by `If-Match` being absent. Two more went the other way — the desk's own
predicate (`requiredHeader || requiredBody`) had no case for a QUERYSTRING, so it called two lookup
routes unrefusable while they take `q`. **Both predicates were incomplete, in opposite directions,
and each caught the other.** There is one definition now, imported by the desk from the conformance
rules, and #994's skipped scenario is unskipped and green.

#### AC3 — the other half of the ratchet

`staleAllowlistEntries` retires an entry whose OPERATION is gone. Nothing retired an entry whose
operation is still there and **no longer breaks the rule** — a silenced test with a reason attached,
which is worse than a bare one because the reason reads as a decision. The sweep now recomputes every
document rule unfiltered and refuses an entry that excuses nothing. All 18 current entries still
offend. The check also refuses an allowlist entry for a rule it cannot recompute, so the coverage
cannot be quietly lost; `spec-security` was extracted out of the test body into `rules.ts` to satisfy
that.

#### Five scenarios that recorded the defect, rewritten the day it was fixed

`inventory-vocabulary` S4, `waitlist` S6, `verification` S8 and `email-change` S6 each pinned the
**414** as observed behaviour, and three scenario documents described it in prose. A scenario that
asserts a defect goes green by the fix not existing, so all five were rewritten rather than deleted —
the same rule wave 6 wrote down for #821. `email-change` S6 is the one that changed shape rather than
status: the branded-page promise used to stop at 100 characters and now survives a token five times
the real one, with the router's own ceiling asserted beyond it.

**#994 is satisfied by this commit's code** — the ten desk routes declare their 400 and the skipped
scenario is green — but it is W7.6's issue and its sixteen scenario documents still say "undeclared".
W7.6 closes it with that sweep; the declaration is not the whole of what #994 asks for.

#### The floor, because a fail-closed guard cannot report its own vacuity

`requestCanBeRefused` returning `false` for everything leaves the rule green over an empty
population. Measured 2026-09-18: **512 refusable of 755 operations, 678 declaring some input.** The
floor is 450, and a predicate that stops matching fails on it. Seven sabotages, each reddening
exactly one assertion: a dropped declaration, a predicate that matches nothing, one that matches
everything, a ceiling below a declared bound, `frameworkErrors` removed, `maxParamLength` back to
100, and a redundant allowlist entry.

### 12.6 W7.6 / #914 · #969 · #973 · #994 — four surfaces found by hand is a derivation waiting to be written

Four issues, four surfaces, one omission: a status produced **below** the route. `422` is the domain
`ValidationError` and `409` is `ConflictError`, thrown three or four files away, in a module the route
file does not import and whose name does not appear in it. That is why a route author does not think
of them, and why finding them by hand four times is the definition of something that should be
derived.

**The derivation:** a function-level reach from each route's named handler, resolving every called
identifier through the module's imports (or to a module-local function of the same name), collecting
`new <Error>` to a depth of ten. `test/endpoint/_meta/error-reach.ts`, with the guard beside it.

**The first run found 80**, across 40 files, including all four issues' own routes:

| status | class                   | operations |
| ------ | ----------------------- | ---------: |
| 422    | `ValidationError`       |         50 |
| 409    | `ConflictError`         |         14 |
| 415    | `UnsupportedMediaError` |          8 |
| 413    | `MediaTooLargeError`    |          8 |

#### AC3 — what the reach cannot see, stated rather than discovered

- **A branch it will not take.** Structural, so a `ValidationError` on a helper's error path counts
  even if this route's arguments can never reach it. It over-approximates deliberately: a status
  hidden from the document costs a client more than one documented and rare.
- **A `try` that swallows.** Calls inside a `try` are dropped — `hrefIsNavigable` catches the
  validator it calls and returns `false`, which made every read that renders a menu look like it could
  answer 422. The `catch` body is kept, so a rethrow as another class is still seen. A `try` that
  swallows some and rethrows others is read as swallowing all: the one direction where this
  UNDER-approximates.
- **An inline handler.** 68 registrations pass an arrow rather than a named import, and the reach
  starts at a name it can resolve. 🔴 **So the blindness is itself ratcheted** — a new inline handler
  fails the guard, because an approximation whose unseen half can grow silently is not a guard.
- **A dynamic call**, and **a re-export barrel** whose identifier resolves to a file with no body.

#### 🔴 Two false positives, and what each taught

1. **`fieldSetErrors` is IMPORTED**, and the first version of the declared-status reader resolved only
   a spread declared in the route file itself — so five field-set routes were reported as declaring
   nothing while their map already carried 409 and 422. A reader that understands one of two spellings
   of the same idiom reports the other as a defect.
2. **`hrefIsNavigable`**, above. Both were caught by reading the finding rather than by trusting the
   count, which is the only way a first derivation can be checked at all.

#### The two predicates that were each short, in opposite directions

`order-desk.test.ts` carried its own derivation for #994 — `requiredHeader || requiredBody` — with a
floor of seventeen refusable desk routes. W7.5's `requestCanBeRefused` counted sixteen, because it had
no case for a required HEADER; the desk's had no case for a QUERYSTRING, so two lookup routes taking
`q` were classified as unable to refuse. **Each caught the other**, and there is one definition now,
imported by the desk. #994's ten, from the same `app.swagger()` derivation the issue used:

```
POST   /admin/orders/drafts/{id}/abandon            DELETE /admin/orders/drafts/{id}/adjustment
PUT    /admin/orders/drafts/{id}/adjustment         POST   /admin/orders/drafts/{id}/coupons
DELETE /admin/orders/drafts/{id}/coupons/{code}     DELETE /admin/orders/drafts/{id}/lines/{lineId}
PUT    /admin/orders/drafts/{id}/lines/{lineId}/price   PUT /admin/orders/drafts/{id}/price-lock
PUT    /admin/orders/drafts/{id}/provenance         PUT    /admin/orders/drafts/{id}/suppression
```

#### The one place the envelope is not `errorRef`

`POST /webhooks/payment/{providerKey}` declares its 409 and 422 in `webhookErrorSchema`, the
provider-facing shape the rest of that file uses. A webhook's reader is the provider, not our own
clients (#532), and the codemod's default would have put our envelope on a surface that does not serve
it.

#### Three scenarios rewritten rather than deleted

The shipping S9 asserted the gap — _"declares neither 409 nor 422"_ — with a note saying to delete it
once fixed. It asserts the pair now: both statuses declared, each through the shared `ErrorResponse`
ref, because a locally re-declared error shape drops every `details` key it does not name and
`details.fields.rules` is the whole reason that 422 is worth having. The bulk-translate and reports
scenarios gained the same document half beside the behaviour they already proved, and sixteen scenario
documents that said "undeclared (#994)" were swept.

---

### 12.7 W7.7 / #924 · #1038 — the refusal a route file cannot see, and a status table read off class NAMES

Two refusals reach a client without any of our code choosing them: Fastify's own — a content type it
has no parser for, a body over the limit, a path segment too long — and `@fastify/multipart`'s — not
multipart, over the request ceiling, a stream that closed early. Nothing in a route file can see
either, so **everything about them was wrong at once**: the status was the library's, the code was
`ERROR_CODES.BAD_REQUEST` handed out by the generic sub-500 branch, and the message was the library's
literal English string — the one refusal on the upload surface a Persian client read in English.

**Aborting at the parser stays exactly where it is.** Refusing before the file is buffered is the
whole point of a ceiling, and the alternative — reading the bytes to measure them — is worse than any
envelope. Only the answer changed.

#### The rule the two issues turn out to share

#924 is a 413 carrying a 400's code; #1038 is a 406 carrying a 400's code. Written as one line:

> **A code may not name a status other than its own.**

That is checkable without a list. `codeForStatus` is the only place that decides, and
`test/unit/pre-handler-refusals.test.ts` derives the sub-500 errors the **installed** framework and
plugin define — 13 from `fastify.errorCodes`, 8 from `@fastify/multipart`'s own `createError` calls —
and asserts every one is answered, with the code compared against **Node's `http.STATUS_CODES`**
rather than against a table this repo wrote. `413 → PAYLOAD_TOO_LARGE`, `414 → URI_TOO_LONG`,
`415 → UNSUPPORTED_MEDIA_TYPE` are HTTP's own names, upper-snake-cased; the guard would redden if any
of them were invented here.

#### The decision: 406 → 415, not the 400 the issue proposed

#1038's "Expected" preferred 400, reasoning that _send multipart_ is one fact to a caller and deserves
one answer. The reasoning is right and points **past** 400: the same route already answers
`Content-Type: application/xml` with **415**, from Fastify's own content-type check, because Fastify
has no parser for it. A 400 would therefore have left the split rather than closed it — two statuses
for one mistake, decided by which wrong type the caller guessed.

406 is "nothing I can produce satisfies your `Accept`" (RFC 9110 §15.5.7). It is not about the body
the caller sent, and `@fastify/multipart` using it is a misuse the client has to live with only if we
forward it. Choosing 415 means **406 does not appear anywhere in this API**, drops the fourth status
nine routes would otherwise have had to declare, and reuses a status six of the seven route files
already declared. `local-upload.test.ts` asserts both doors — 13b `application/json`, 13c
`application/xml` — side by side, so a repair that moved one and not the other reddens.

The second override is smaller and the same shape: `FST_INVALID_JSON_FIELD_ERROR` is a malformed
field inside a body that **was** multipart, which is a 400, not a 406. The two overrides are named in
the test with their reasons; every other row must match the installed package's own status, so a
status cannot move quietly.

#### 413 keeps `MEDIA_TOO_LARGE` — the same code as the per-kind 422

Deliberately. They are one fact to a caller with one remedy: send a smaller file. The **status** is
what distinguishes them — 413 "larger than a request may carry", 422 "larger than this kind's policy
allows" — and a client that branches on the code does the same thing either way. AC 4 is asserted in
one scenario rather than two: `media-library.test.ts` S6 drives the 413 and then the 422, so a repair
that collapsed one into the other reddens on the line below the one it fixed.

#### The message names the ceiling that actually applied

`POST /admin/media` narrows the parser's limit per request to the policy's own, and the abort arrives
carrying nothing but a code — the handler cannot recompute it. So the caller that narrows the limit
records what it narrowed it **to** (`request.uploadCeilingBytes`), and a refusal naming the plugin's
200 MB on a policy capped at 8 is impossible rather than unlikely. The figure is still a rounded
megabyte, in this path and in the per-kind one; **#1026 (W7.18) owns the unit** and unifies them, and
S6 picks a whole-megabyte ceiling so that it asserts the envelope rather than pinning the rounding.

#### 🔴 The finding no issue reported: a derived guard with a hand list at the bottom of it

W7.6's `THROWN_STATUS` recorded `UnsupportedMediaError` as **415** and `MediaTooLargeError` as **413**.
Both are **422** — `UnsupportedMediaError`'s own docblock says why ("422 so the frontend can surface a
field-level message"). The five rows were written from the class **names**.

The whole claim of that guard is that it _derives_ the statuses a route must declare, and two of its
five inputs were guesses. It cost in both directions, which is what makes it worth recording:

- `POST /admin/media/uploads/{id}/confirm` and `PUT /admin/media/{id}/focal-point` declared **413 and
  415**, neither of which anything on those paths can produce — the confirm reads an object already
  in storage and the focal point re-runs the pipeline; no multipart parser is in either path.
- `PUT /admin/media/{id}/focal-point` did **not** declare the **422** it can answer, which is the half
  the guard existed to catch. It was invisible for one task because the wrong row excused it.

`THROWN_STATUS` is now built by constructing each class and reading `statusCode`. Restoring the hand
table as a sabotage turns the guard red, which is the only evidence that the correction is load-bearing
rather than cosmetic. **A table keyed by a name is not a derivation, however derived everything around
it is** — and the failure it produces is a route that declares two statuses it cannot answer and omits
the one it can, which reads, in a diff, exactly like thoroughness.

#### Two scenarios that recorded a defect, rewritten the day it was fixed

`media-library.test.ts` S6 asserted `expect(code).toBe("BAD_REQUEST")` under the comment _"a 400's code
on a 413"_; it asserts the repair now, in `fa` and `en`, from the catalogues themselves and with the
two renderings asserted to **differ** — a catalogue that returned English for every locale satisfies
every other assertion in the block, and that is half of what #924 reported. `local-upload.test.ts`'s
13b pinned the 406. And W7.5's own 414 scenario in `refusal-behaviour.test.ts` asserted `BAD_REQUEST`
on a 414 — the envelope repaired and the code left behind, found by this task's rule rather than by
anyone re-reading it.

#### Eight sabotages, eight red

The 415 override reverted to 406 (4 red, including the route-declaration guard, because
`MULTIPART_REFUSAL_STATUSES` is derived from the table); the handler ignoring the narrowed ceiling (S6);
the controller not recording it (S6); the `fa` catalogue answering in English (S6 and the key-parity
guard); the 415 row removed from `CODE_FOR_STATUS` (the HTTP-name guard and 13c); a route's `415`
declaration deleted (the multipart guard); the hand-written `THROWN_STATUS` restored (the reach guard);
and the inner 422 routed through the outer path (S5 **and** S6, which is AC 4 working).

---

### 12.8 W7.8 / #992 · #999 · #1031 · #921 — the direction a missing-status sweep would cement

W7.5 and W7.6 both sweep for statuses a route can answer and does not declare. Run alone, they teach
the surface one habit: **add the declaration**. These four are the other direction — a declaration
that says something the code does not do — and the reason they were scheduled immediately after is
that the two sweeps make this class harder to see, not easier.

| #     | The claim                                      | Where it lived                   | What it cost                                   |
| ----- | ---------------------------------------------- | -------------------------------- | ---------------------------------------------- |
| #992  | `422` on `duplicate` (and none on `translate`) | the `response` map               | a dead client branch, and a missing live one   |
| #999  | "Required for WEEKLY and refused otherwise"    | a published schema `description` | a generated client refusing bodies we accept   |
| #1031 | `raisedAtFrom` / `raisedAtTo`                  | a TypeScript `Querystring`       | the only names in the repo, and both wrong     |
| #921  | "(422 on parity failure)"                      | a route-file comment             | a reviewer who checks and is confirmed wrongly |

**The four copies are four different artefacts, and only one of them executes.** A response map is
served; a description is published; a TypeScript type is erased; a comment is read. Ranking them that
way is what AC1 asks for — repair at the source of truth the CODE uses and **delete** the other copy
— and each repair took a different shape because of it.

#### #992 — closed in half by the previous task

`translate` answers 422 on any locale that is well-formed and switched off (`assertEnabledLocale`), and
declared 400/401/403/404/429. **W7.6's derived reach declared it before this task reached the issue**,
among the other seventy-nine. The issue was filed by hand on 2026-09-08 and the repair arrived without
anyone reading it, which is the argument for a rule over a fix in one operation.

`duplicate`'s 422 came off, and that needed an exemption rather than a fix, which is the whole of
§12.8's lesson below. `duplicateEntryBodySchema` now imports `MAX_COPY_COUNT` instead of repeating
`20` — the two were a bound and its shadow, and only the schema's copy was reachable from HTTP.

#### 🔴 AC4's guard cannot catch the issue AC4 names, and the sabotage is what said so

The rule is _a route file's comments may not name a status the file's routes do not declare_. Written,
measured (78 status mentions across 140 files, 75 already declared), green.

Then the sabotage: restore #921's sentence. **Nothing went red.** Those routes DO declare 422 — for a
disabled locale, from `assertEnabledLocale` — so a comment naming 422 names a status the file really
answers. What was wrong was the **condition** the comment attached it to, and no reader of prose and
response maps can see a condition.

The first version of the test had a case called _"would catch the sentence it was written for"_, and
it passed — against a **fabricated** declared set that left 422 out. It proved the mechanism and
asserted the case, which is the lane contract's oldest shape wearing a new coat. It is now two
assertions in both directions: against the file's real statuses the sentence produces **no** finding,
and against a file that cannot answer 422 it produces one. The blind spot is in the header.

A second sabotage found a second defect, in the reader rather than the rule: the mention pattern
rejected a trailing `.` to avoid matching `T30.176`, and so skipped **every status that ends a
sentence**, which in prose is most of them. Adding _"…is refused with a 410."_ to a route file turned
nothing red. Fixed to reject a period only when a digit follows; the corpus went from 65 mentions to 78. 🔴 **A guard whose corpus grows by 20% when you fix its regex was not measuring what its name
said**, and only a sabotage aimed at the reader — rather than at the rule — could show it.

#### The denial clause, and why it is pinned rather than trusted

A comment may name a status precisely to deny it: _"another customer's id is a 404 rather than a 403
that would confirm it exists."_ Three exist, all one security idiom. Left as a bare regex, that clause
would widen one comment at a time until the rule meant nothing, so the three are **pinned by name** —
a fourth has to be added deliberately, where somebody reads the sentence. The measurement that keeps
it proportionate: 75 of 78 mentions are declared, so the clause carries three. It is an escape hatch
on a rule, not a rule dressed as one.

#### AC5 — the guard deliberately not written, and #1095

A missing-status guard fails safe: its false positives add a declaration, and a documented-but-rare
status costs a client nothing. The inverse fails the other way — a false positive **removes** a branch
a client needs, invisibly, until the status arrives. And inverting an over-approximating reach (W7.6's
is structural, branch-insensitive, `try` blocks dropped) yields an _under_-approximation of
unreachability, which is exactly the shape that deletes a correct declaration. Reachability standing
in for something adjacent is the mistake wave 2 made twice.

So `duplicate` takes the first row `thrown-status-declarations.test.ts`'s `EXEMPT` map has ever
carried, and the bar for a row is stated there: **name the check that refuses first**, not "I do not
think it can happen". #1095 carries the class, the three known sites — W7.7's two mis-declared media
routes among them — and the five things an attempt would have to clear.

#### #999 — the half that was decided and the half that was not

Both descriptions were wrong in the same sentence, and the two halves have different provenance. The
**nulling** was decided: `inputFrom` argues for it, the database refuses a WEEKLY row carrying a day
of the month, and the response shows the null. The **defaulting** was decided nowhere; it is a `?? 1`
that keeps a non-null column filled. Monday happens to be defensible — ISO-8601 starts the week there
— so it is documented rather than removed, and the stricter reading is recorded as considered and not
taken rather than left implied. AC3 is satisfied by reading the sentence back **out of the generated
document** and asserting it against the three requests that prove it, in one scenario: #999 is not a
bug in the code or in the prose but in the two disagreeing, and a test pinning only the behaviour is
what let them disagree.

#### #1031 — a type that validates nothing is still the only place a name is written

`raisedAtFrom`/`raisedAtTo` appeared in a route's `Querystring` and in the controller's `QueueQuery`,
and nowhere else in the repository. The real pair is `raisedFrom`/`raisedTo`, which
`defineListContract` derives from the `raisedAt` column by dropping the `At`. Nothing was broken —
TypeScript validates no request — but a reader looking for the date filter found the wrong name
twice, and the endpoint's `Unknown field.` reads as _there is no date filter here_.

Deleted rather than corrected: the handler's type names only the three keys the handler itself reads,
and inherits the rest from `ListQueryInput`, which is what `claimListContract.resolve` takes. A set
with one declaration cannot disagree with itself. The scenario asserts the accepted pair by
**filtering with it** and the declared pair by reading the document — a rename that satisfied only the
first would leave the spec free to drift again.

#### 🔴 A W7.7 regression this task's run found, and the process miss behind it

`rate-limit-indistinguishability.test.ts` AC4 — _"a 4xx that is genuinely a bad request still says
`BAD_REQUEST`"_ — went red. It was W7.7's change working exactly as designed: an `application/xml`
body now answers `415 UNSUPPORTED_MEDIA_TYPE` rather than `415 BAD_REQUEST`. The scenario was written
to protect the 429 relabelling from spreading, and it pinned the catch-all's defect while doing it.
Rewritten, not deleted: it asserts each probe's own status and code, plus the property it actually
exists for — _neither is a 429 and neither wears the limiter's code_ — which no longer rides on a
shared literal that was wrong.

**W7.7 was committed with this red**, because that task ran the endpoint suite and not the integration
one. The endpoint suite passed 6 348 tests over the change and could not have caught it: the scenario
lives in `test/integration`, and the surface it probes is the error handler, which is shared by every
suite in the repository. **A task that edits shared error handling owes the integration suite too**,
and "the affected suites" is a judgement that gets smaller than the blast radius exactly when the
change is central. The gate would have caught it at the end of the wave; catching it one task later
is luck with a short lead.

---

### 12.9 W7.9 / #1042 — a success that could not serialise, and why nothing noticed for a release

The wave's only `priority::critical`, and the smallest fix in it: two schemas. Four of the nine
membership-plan endpoints answered **500 on every success** — `POST /`, `POST /categories`,
`GET /{id}`, `PATCH /{id}` — and the two creates and the patch had already written by the time they
did. The operator creates a plan, is told something went wrong, tries again, and is told
`409 A plan with that key already exists`. It did not work, and also it did.

The route declared `planResponseSchema`, whose `required` names seven properties of a plan; the
controller sends `{ plan }`. fast-json-stringify raises, Fastify turns that into a 500, and **the
handler has already returned** — which is why the write survives the error. `GET /{id}` had never,
once, returned a plan: its refusals were the only answers it could give.

**The list endpoints are the contrast that identified it.** `plans: { items: planResponseSchema }`
uses the same schema in the position it fits, and always worked. One schema, two positions, one of
them wrong — so the repair is an envelope beside the entity, not a change to the entity.

#### Why nothing caught it, which is worth more than the fix

- `test/integration/membership-plans.test.ts` is 300 lines and proves all eight acceptance criteria
  — **against the services**. It contains no `app.inject` at all, so nothing ever serialised a
  response.
- `permission-gate-reachability.test.ts` _does_ drive these routes, in both directions, from a corpus
  derived from this very route file. It asserts the passing side as **not 403**, deliberately and for
  a stated reason. **A 500 is not 403.** Every row was green.

🔴 **A gate test whose passing side is "not 403" says nothing about whether the endpoint works**, and
on a route file with no other endpoint-level test it is the only thing between a broken surface and a
green suite. This is the second critical defect that one weakening has hidden on the two route files
it covers; #1028 is the first.

#### The rule (AC3): check the payload, not the response

`src/plugins/responseShapeProbe.plugin.ts`, a `preSerialization` hook armed only by
`RESPONSE_SHAPE_PROBE=1`, which the test env sets and nothing else does. Every 2xx payload is checked
against the `required` list of the schema its own route declared for that status, **before**
fast-json-stringify sees it. `test/setup/response-shape-hooks.ts` drains the findings in an
`afterEach`, so the failure lands on the test whose request produced it:

```
POST /admin/coupons → 201: sent {coupon}, schema requires id, code, isActive, rules, timesUsed, createdAt
```

It has no false positives — it reads what was actually sent — and exactly one blind spot: **a route
no test exercises is invisible to it.** That bound is in its header and is what AC6's census exists to
cover.

**AC4 — proved on a surface it was not written for.** Re-pointing `couponResponseSchema` at its bare
entity turned 42 of the coupon suite's 55 tests red, one of them naming the route in the line above.
Proving a guard on the endpoint it was written for proves that the endpoint is broken; proving it
elsewhere proves the guard.

#### AC6 — the census, and the number

`test/endpoint/_meta/response-envelope-census.test.ts` reports the SHAPE that makes this mistake
available: a schema used as a collection item **and** as a top-level 2xx. **Fourteen**, pinned by
name, plus the two that #1042 was about and no longer are.

🔴 **The census does not decide, and says so.** A static reader cannot tell a defect from a design —
a route may legitimately answer the bare entity, and a census that FAILED on this shape would be
asserting a rule nobody agreed to. What it asserts is that the shape has been seen; what verifies is
the probe, whose evidence is the endpoint suite running with it armed. Writing the header the other
way round — _"all fourteen were reviewed"_ — would have been a claim the artefact cannot support,
which is the failure this wave keeps finding in other people's guards.

#### 🔴 `spec:diff` calls the repair 66 breaking changes

`response-property-removed`, sixty-six times: `id`, `key`, `name` and the rest leaving the top level
of the 201 because they moved under `plan`. The classification is right and the comparator should not
be taught otherwise — and it is the exact inverse of the truth, because those properties were never
at the top level of any response a client received. Every one of those responses was a 500.

This is the case the `breaking-change` label exists for, and the case a green `spec:diff` would have
been worthless for: the judgement _is a removed property a loss?_ needs somebody who knows the
endpoint answered 500, and no comparator can learn that from two documents. It is also why the
owner's rule puts the `docs/api-versioning.md` row BEFORE the label rather than after.

#### 🔴 W7.8's guard caught W7.9's author, on the next full run

`comment-status-claims.test.ts` went red on one line of this task's own work. The comment left above
the two membership DELETEs says _"a schema with no `properties` serialises none. **Not a 500** and
not right either"_ — a correct sentence that names a status in order to deny it, written by the
author of the guard that pins those denials, one task after writing it.

The finding is not the sentence; the sentence is fine. The finding is that the escape hatch widened
by one without anybody noticing, which is exactly what the pin exists to prevent and exactly how it
would have decayed without one. **The person most likely to widen an escape hatch is whoever wrote
it**, because they know why it is there and stop reading it. Four denials now, each a sentence
somebody added on purpose.

#### AC5 — the two DELETEs, left alone on purpose

`DELETE /{id}` and `…/categories/{id}` declare `200: { type: "object" }` while the services return
`{ deleted: true }`; a schema with no `properties` serialises none, so the caller gets `{}`. The same
root cause, quieter — and a **decision**, not a defect: what a DELETE answers is settled once, in
W7.12 (#895). The probe deliberately does not fail on a dropped key for the same reason: a guard that
fails a test for an open decision is a guard somebody switches off.

### 12.10 W7.10 / #922 — B was the right method and A was the right answer

Forty-three of 691 2xx JSON responses declared `additionalProperties: true` at the ROOT, so Fastify
filtered nothing on them: any property a mapper returned reached the client, today and after every
future refactor of that mapper. All 43 are closed. The document now names a property set for every
2xx JSON body in the API.

#### §6.2 chose B, and B's exceptions turned out to be empty

The decision offered A (declare everywhere, no exceptions), B (keep the open root where it is
deliberate, with a registered reason) and C (only add the rule). The recommendation was **B**, on the
grounds that `/config/` and the dashboard widgets "genuinely serve open-ended shapes and A would
force a lie".

Both halves of that premise were wrong, and only reading the code showed it:

- **`/config/` is fully enumerable.** `PublicConfig` is `{ features, branding, commerce, settings }`
  with three fixed sections; only `settings` is a dynamic map, and it is one property, two levels
  down, not the root. It is open — as `additionalProperties` over typed values — inside a root that
  names four properties.
- **The dashboard widgets were never in the 43.** `widget.data` is a nested node on an admin
  dashboard response whose root was already closed. The example that justified keeping a root open
  was not an example of a root.

So **zero of the 43 needed to stay open**, and the outcome is A. B was still the right method: it is
what made each of the 43 a question — _is this deliberate?_ — rather than a line to edit, and the
answer came out the same way forty-three times only because it was asked forty-three times.
`openResponse(reason)` and `openValue(reason)` exist and are used — five times, all on nested
payloads (a notification's `data`, an entry's `data`, a spec key's `value`), none on a root.

#### Ground truth came from the mappers, and the recorder was a floor

A temporary `RESPONSE_SHAPE_RECORD` branch in `responseShapeProbe.plugin.ts` captured the real
serialised key set of every route across the full endpoint suite (295 files, 6357 tests) into a TSV,
and was then removed. It gave the observed shape of 42 of the 43 — `GET /config/` was the exception,
for a reason that became the finding below.

🔴 **An observed key set is a floor, not a contract**, and it cost three separate corrections:

- **`ContentPage` has three optional sections no fixture turned on.** `layout`, `specs` and `ugc` are
  absent unless the content type opts into each, so the recorder saw `{entry, breadcrumbs, reverse}`
  on both `/page` and `/preview`. Closing the root to what was observed would have deleted three
  whole features from the wire. They are in the schema because the interface was read.
- **A list's root protects almost nothing while its items stay open.** The probe records ROOT keys
  only, so the first `adminCaseListSchema` dropped `ownerEmail`, `assigneeEmail`, `entryTitle` and
  `typeKey` — four fields that live on items and are invisible to a root recorder.
- **A schema copied from a sibling describes the sibling.** The customer `caseDetailSchema` types
  `documents` as an object (it sends `{total, byStatus}`); the admin surface sends an array. The copy
  silently changed the type of a field on a moderation surface.

#### `GET /config/` declared a schema that could not have run

The handler built `JSON.stringify(config)` for its ETag and then sent **the string**. A string
payload with `content-type: application/json` makes Fastify skip the response serialiser entirely —
so this route's declared schema was not filtering anything and could not have, whatever it said. The
open root was the visible half of a route where closing it would have changed nothing at all.

It now sends the object. The ETag still hashes `JSON.stringify(config)`, which remains a
deterministic function of the same config and is therefore still a valid validator — an ETag has to
change when the body changes and be stable when it does not, which does not require it to be a hash
of the bytes.

#### Two rationales that argued for the wrong conclusion

Both were written by somebody who had thought about the problem, which is what makes them worth
recording.

- **The template preview**: _"Open rather than the old fixed `{subject, html, text}`: an SMS preview
  has no subject and no HTML."_ True, and it argues for **optional properties**, which the schema
  already had — only `shape`, `to` and `unresolved` were required. The open root was covering
  something else: the union was **incomplete**. `push` and `inbox` carry a `data` payload no property
  named, so it had been travelling undeclared since T41.1c. `test/unit/preview-shape-union.test.ts`
  now reads the five `ChannelMessage` interfaces out of `contracts.ts` and compares them to the
  schema in both directions.
- **`POST /auth/password`**: _"One 200 shape with three faces, exactly as the admin login answers."_
  The admin login **enumerates** its three faces; this one enumerated none. The sentence described a
  schema that did not exist. Both now build from one `antiAutomationChallengeProps`, so the three
  login endpoints that can raise that challenge describe it from one declaration rather than three
  — the customer one having previously described it zero times.

#### AC4 — `spec-open-response`, and what it is honestly worth

The rule is in `test/endpoint/_conformance/rules.ts` and fails in both directions: an open root with
no `openResponse` marker, and a marker on a root that is not open. Both were proved by sabotage
against the built app.

🔴 **Both of its populations are now empty by construction.** Every root is closed, so no root is
open-without-a-reason and none is marked-without-being-open. A green run of this rule proves nothing
about the document; it is a gate on the next root somebody writes. That is stated in the rule's
header and in the test, and a **corpus floor** on the 691 2xx JSON roots sits in front of the
assertion so the one failure a fail-closed rule cannot report about itself — its finder silently
matching nothing — is reported.

It is scoped to **roots**, deliberately. Nested `additionalProperties: true` is a different and much
larger population — 305 nodes over 150 distinct schema paths across 190 operations, measured
2026-09-18 — and most of it is legitimate: `entry.data` and `field.config` are author-defined JSON
whose whole point is that this codebase does not know their shape. Widening the walk before triaging
that population would paint the sweep red on every branch. Filed as **#1096**, with the triage in it,
rather than left as an implied tail of this task. `200.order.shipTo` is its first candidate: 28
operations, typed `unknown`, and an address is not an open-ended shape.

#### AC3 — the sabotage that proves the schema is what cuts the wire

Adding a property to a mapper on a now-closed route is not a red test, and should not be: the schema
drops it, which is the whole point. So the proof runs in two steps, on the public comments listing,
whose S8 scenario asserts that a guest's contact fields never leave:

1. `authorEmail` added to `toPublicItem` in `ugc-read.service.ts` — **S8 stays green.** The schema
   cuts it.
2. The same mapper, with that one root reopened — **S8 fails on the address.**

That difference is the property the 43 did not have, and it is the only form of evidence available
here: a guard cannot redden for a leak that the change under test has just made impossible.

#### The other sabotage, and a bound worth deriving

`publicCommentListSchema` unrolls a comment's reply tree to a finite depth rather than using a
recursive `$ref` — which serialises correctly but bundles into an OpenAPI document whose reply shape
no client generator can follow. A finite unroll is only safe if it is deep enough, so the depth is
`UGC_MAX_NESTING_DEPTH`, which is now the single constant behind **both** clamps on
`config.ugc.maxDepth` (the write validator and the tolerant read) instead of two independent `5`s.
`test/unit/ugc-nesting-depth.test.ts` serialises a thread nested to that ceiling through the real
serialiser and asserts the deepest reply survives — unrolling one level short reddens it — and checks
that both locale messages still quote the number they promise the caller.

#### 🔴 Four registries had been green because there was nothing to read

The half of this task that was not in the plan. On the full endpoint run after the roots were
closed, four `_meta` registries went red — not one of them on a new endpoint. Each reads RESPONSE
SCHEMAS, and each had been answering about a corpus that excluded these routes entirely, because a
route with an open root has no declared shape to inspect.

| Registry                           | What it found                                                          |
| ---------------------------------- | ---------------------------------------------------------------------- |
| `list-pagination-contract` (#531)  | 18 responses, of which **five paged their QUERY and not their ANSWER** |
| `actor-representation` (#545)      | 5 responses carrying a bare actor id, on the two CRM surfaces          |
| `list-filter-contract` (#544)      | 6 paginated lists with no declared filter contract                     |
| `response-envelope-census` (#1042) | 4 more schemas sitting in both the entity and the response position    |

The five real defects are the interesting ones, because all five are the same sentence: **the
endpoint takes `page` and `pageSize`, computes a `skip` and a `take`, and answers without saying
which page arrived.** `GET /me/notifications`, `GET /me/saved-articles`, `GET /admin/ugc`,
`GET /admin/ugc/profiles` and `GET /profiles/{handle}`. That is #531's silent-truncation defect —
a caller receives twenty rows and cannot learn there are two hundred — and it had been sitting on
five surfaces for as long as they have existed. Two of them declared **no querystring schema at
all**, so `page` arrived as an unvalidated string and worked by coercion (#530).

The #545 half is the same story with a different rule: `assignedToId` on every admin case response
and `userId` on every admin UGC response travelled as bare cuids. Both surfaces already went to
the trouble of resolving a person — the case list fetched two emails per row, the UGC queue carried
`authorName`/`authorEmail` — and both did it in a shape of their own rather than the shared one,
which is precisely the thirteen-schemas-drifting-into-thirteen-shapes that #545 exists to stop. The
UGC one was also plainly wrong in use: `authorName` and `authorEmail` are the GUEST-supplied
identity, so a moderator deciding about a MEMBER's post saw a cuid and two nulls.

**All of it was fixed rather than excused**, apart from `adminUgcProfileSchema`'s `userId` — which
names the subject of a moderation decision rather than anybody who made one, and is registered with
that reason. The twenty-three exemptions written in the same pass each say what the array is and
why it is not a page.

#### 🔴 And the blind spot was one I had just created

`indexSchemas` — the shared index all three list/actor rules read — matches
`const <name>Schema = {`, and it reads a schema's TEXT. Factoring a property set into a sibling
const (`adminUgcPostProps`, `adminCaseSummaryProps`) therefore removes every property in it from
every rule's view. `adminUgcPostSchema` holds the `userId` that `actor-representation` exists to
find, and read to that rule as a schema with no actor id at all.

The refactor was innocent, the blind spot was total, and the rule went green **because it could not
see the property** — the one failure a fail-closed rule cannot report about itself. The index now
inlines same-file property-set spreads, which turned 2 offenders into 5 and 18 into 20.

Two things went wrong writing that, both caught by existing pins:

- **`/\.\.\.(\w+)\b/` matches the identifier inside `...remarkSchema.properties`** and stops before
  the dot, so the substitution replaced the object and left `.properties` dangling. That silently
  changed what `remarkWriteResponseSchema` looked like and retired a LIVE exemption as stale. The
  staleness check is what said so.
- **Inlining a schema-level spread is not the same operation as inlining a property set.**
  `{ ...remarkSchema, properties: { … } }` is correct JavaScript and, pasted out flat, a body with
  two `properties` keys — a lie to every rule reading the text. Expansion is now gated on the target
  having no top-level `type:`, which is what distinguishes a bag of properties from a schema. A
  schema-level spread was never the blind spot anyway: the rules already saw those correctly.

#### AC5 — the wave's largest behavioural change, and the diff cannot see it

Measured against the wave's previous tip: **327 `response-property-added`, four
`request-parameter-added`, three `response-status-added`, one `unclassified`, no breaking changes.**
The row in `docs/api-versioning.md` says why that reads backwards — the properties "appear" in a
document that had described none of them, while the change itself (anything a mapper adds and the
schema does not name is now dropped) leaves no trace a comparator working from two documents can
emit. The six rows that are NOT documentation catching up — the page metadata, the querystrings and
the actors above — are tabulated there too, including the task's one removal.

### 12.11 W7.11 / #887 — three audiences for one row, and the difference was in a mapper

`caseTrackSchema` declared its timeline items as `{ type: "object", additionalProperties: true }`,
so the only thing between a `CaseEvent` row and an **unauthenticated** page was an explicit
three-field map in `trackCase`. A `CaseEvent` carries `note` — free text an officer wrote about an
applicant — plus `actorId`, `fromStatus` and `metadata`. Nothing was wrong; the distance between
right and wrong was `return { ...e }`, which compiles, typechecks and reads as a tidy-up.

#### AC4 — every reader of `CaseEvent`, named

Three surfaces read the table, and the differences between them are a decision rather than an
accident — which is why they are now three schemas rather than one open map:

| Reader                | Audience                              | Publishes                                          |
| --------------------- | ------------------------------------- | -------------------------------------------------- |
| `trackCase`           | **anonymous**, on a code + an address | `type`, `toStatus`, `at`                           |
| `getUserCase`         | the case's own owner                  | the above, plus `fromStatus` and `note`            |
| `getCaseForAdminView` | the CRM, behind `cases:manage`        | the above, plus `actorId` and the resolved `actor` |

A fourth reads it and is deliberately unchanged: `timeline.service.ts`'s `case_event` adapter, which
publishes `metadata` on purpose behind `admin-timeline.controller.ts`. `metadata` reaches nobody on
the other three.

The owner seeing `note` is the one that is worth stating rather than assuming. A status change is
explained to the person it is about, and the note is the explanation; an anonymous tracker does not
get it because a tracking code plus an address is a weaker claim than a session, and the tracker's
whole purpose is to answer _where is my application_ to somebody who has not signed in.

#### AC2 — the sabotage is the test, and it is two tests

The issue asks for a sabotage that is permanent rather than a one-off, and the reason is in its own
sentence: the failure mode is a future tidy-up, so a check run once proves nothing about the future.
Two nets, proved separately:

- **The outer one**, end to end: the tracker's S2 scenario writes a real `CaseEvent` with an
  officer's note, an actor id and a metadata blob, and asserts over the WHOLE serialised body plus
  the exact key set. That scenario predates this task; what changed is its header, which used to
  explain that the schema stripped nothing and would have become a false statement.
- **The inner one**, on every run: `test/unit/case-timeline-nets.test.ts` compiles all three schemas
  with the serialiser Fastify actually uses and feeds each a WHOLE `CaseEvent` row — which is
  exactly what the spread produces — asserting each drop by name. It fails if somebody widens a
  SCHEMA, which the endpoint scenario cannot see, and it carries a floor asserting the three cuts
  are still three: public ⊂ owner ⊂ CRM, strictly.

Demonstrated in both directions against the built app: with `trackCase` replaced by
`{ ...e, at: … }` the scenario stays **green** — the schema cuts the note — and with that spread
still in place and the item map reopened it fails on the officer's note. The mapper is no longer
the protection.

#### The nested map beside it

`caseDetailSchema.documents` was `{ type: "object", additionalProperties: true }` for a body that is
`{ total, byStatus }`. Closed in the same pass, with `byStatus` as a typed
`additionalProperties: { type: "integer" }` — the keys are the document-status vocabulary and the
counts behind them are filtered. Two of #1096's 305 nodes, closed here because they are the same
mapper's output and reviewing them separately would mean reading this file twice.

**spec:diff: ten `response-property-added`, no breaking changes.** Every one of the ten is a
property that was already on the wire and is now described.

### 12.12 W7.12 / #895 · #912 · #840 · #1049 — one mechanism, four shapes, all invisible from the handler

Four responses discarded what the service computed, and no handler could tell. Fastify serialises
through the declared schema, so the four failure modes are: a schema with no `properties`
(serialises none), a mapper passing a literal where a re-read belongs, a field never declared at
all, and a field computed, stored and then dropped at the DTO. Every one of them is silent.

#### §6.5 — what a DELETE answers

**A: the entity that was removed.** For a hard delete that is its LAST state, which is the only
state there is to report, and it is what an operator or a customer needs in order to confirm they
removed the right row. B (`204`) forces a re-fetch-and-diff on the one client that most needs the
answer; C (leave `{}`) is the defect.

Two of the three did not even return the entity from the service — `deletePlan` and
`deletePlanCategory` returned `{ deleted: true }` into a schema that serialised nothing, so the flag
never reached a client either. Both now return the row they removed. Nothing leaves the wire: `{}`
is what arrived before.

The three `spec-hollow-response` allowlist rows written in W7.3 are deleted, and the sweep is what
says they are gone — `conformance.test.ts`'s redundancy check recomputes every document rule and
fails on an entry whose operation no longer offends, so the rows could not have been left behind
quietly.

#### #912 — the discriminating fixture is three keys, not none

`updateSpecGroupForAdmin` answered `toSpecGroupDTO({ ...group, keys: [] })`. `keys` is in
`specGroupSchema.required`, so the body did not omit the group's contents — it positively asserted
there were none, and a client merging the 200 to apply an optimistic rename emptied the group in its
own view. `{ keys: [] }` is correct one function above, in `createSpecGroupForAdmin`, where a group
genuinely has none; it was carried into a path where it is a lie. The sibling returning the same
schema, `reorderSpecKeysForAdmin`, already re-read the assembled form.

**An empty group passes either way**, which is why the AC asks for three keys. A fixture without
keys cannot tell the repair from the defect — both answer `[]` — and three also catches the next
mistake after this one: a re-read that loses the order.

#### #840 — the guard sat below the layer that breaks the thing

`buildCartView` has computed `requiresShipping` since M29 and `cartSchema` never declared it, so
every response was stripped of it. The AC offered three options and refused the third: declare it,
delete it, or keep serving a computed field nothing reads. **Declared** — the field's own comment
says it exists so checkout can stop asking for an address on an all-digital basket, and a client
cannot derive it, because `lineSchema` does not publish `kind` either.

🔴 `test/integration/digital-sales.test.ts` asserted this field three times and passed throughout,
because it calls `buildCartView` as a SERVICE. A guard under the layer that strips the value cannot
see it stripped. The scenario is at the HTTP layer now; the service assertions stay, because they
are about the computation rather than the contract.

#### #1049 — the repair belonged in the shared resolver

A node written by the system stores `actorKind: "SYSTEM"` and a sentinel `actorId` with no `User`
row. `TimelineNodeDTO` had no `actorKind`, so the field never left the server — and
`resolveAdminActors` tombstones any id it cannot resolve, so the sentinel arrived as
`{ displayName: "Deleted account", deleted: true }`. Every panel rendering an automated step showed
the erasure wording for work no person ever did, and `deleted` is the flag clients are documented to
localise their own wording from.

The issue's own argument is that the file already makes this case one field over: `confirmable` and
`confirmedAt` are both explicit because _"a client that had to infer 'unconfirmed' from a null date
could not tell it apart from a node that is not confirmable"_. The reasoning was applied to one pair
and not the adjacent one.

🔴 **And the sibling had the same defect with better documentation.** `history.service.ts` has
carried a comment since M37 saying _"the system sentinel is not an account, so it resolves to
nothing — the `actorKind` is what a client renders it from"_. It resolves to a TOMBSTONE, and always
did; the comment described a resolver that never behaved that way. Excluding the sentinel inside
`resolveAdminActors` makes the sentence true, repairs a second surface nobody had filed, and is why
the fix is four lines in `actor.ts` rather than a special case in the timeline mapper.

`actorKind` is nullable on a BORROWED node, and the reason is the same one that makes #1049 a
defect: a `CaseEvent` records WHO and not WHAT KIND — an officer on the admin paths, the applicant
on `submitCaseForUser` — so `null` says the source cannot answer. Inventing `ADMIN` there would be
#1049 pointing the other way. Only a row with no actor at all is certainly the system.

#### 🔴 The W7.8 guard caught its author's author, in the other direction

`comment-status-claims.test.ts` pins the comments that name a status in order to DENY it. W7.9 added
a fourth — _"Not a 500 and not right either"_ above the two membership DELETEs — and the ratchet
caught it on the next full run. **W7.12 repaired those DELETEs, so that sentence went away, and the
ratchet caught the pin still naming it.** An entry left behind after its comment is gone is the
stale half of the same decay: a pin that names nothing still reads as a considered exception. Four
became three. Both directions cost a red test, which is why the assertion is equality and not
containment.

#### 🔴 Three golden pins, and one of them was a flake with a security-shaped message

Adding a field to the public cart payload turned two shape pins red, which is what they are for:
`cart-api.test.ts`'s AC10 key list and the M38 one-of-one golden master. The master's own header
says regenerating it is "deliberately awkward" and that during M38 there was no legitimate reason to
— so the regeneration is recorded IN that header, naming the change that made the old payload wrong.
A fixture refreshed because a test went red is a golden master that has stopped being one. The
re-captured diff is exactly one line.

The third was not caused by this task and was found by it. `payment-cards.test.ts` S3 asserted that
the body contains no card-data vocabulary — `pan`, `cvv`, `cvc` — as a SUBSTRING search over a
payload full of 25-character cuids. On 2026-09-18 an id contained `cvc` and the suite failed with
_"the provider token is absent from the whole serialised body"_, which is a security-shaped message
for an event with no security content. **A needle shorter than the noise it searches is a flake, and
a flake whose failure reads as a leak is the worst kind to triage.** The vocabulary is now asserted
over the response's KEY NAMES, walked recursively, with a floor so a walk that finds nothing cannot
pass; the TOKEN — a long random string, where a substring search is sound — is still asserted over
the whole body, because that is the leak that arrives renamed.

**spec:diff: twelve `response-property-added`, no breaking changes.** The `docs/api-versioning.md`
row carries the fourth column that matters — what a client may now stop inferring — and names the
one change no comparator can see: the spec group's `keys` did not move, its VALUE stopped being a
lie.

---

### 12.13 W7.13 / #866 — the census the acceptance criteria asked for found five more

The issue is small and exact: `GET /admin/entries/{id}/references/incoming` answers
`200 {"references": []}` for an entry id nobody recognises and **declares no 404 at all**, and
`GET /admin/entries/{id}/versions` declares one and never produces it. §6.6 chose **A — treat the
200→404 as breaking, label it, write the row** and the row went into `docs/api-versioning.md` before
the code, per AC4.

The repair is the one the issue describes. What follows is what AC3 turned up on the way.

#### The census, and the seven

AC3 asks for _"a `_meta` row per sub-resource read declaring whether it resolves its parent, failing
both ways"_. Written as a derivation rather than a list — the route files mounted at `/entries` come
out of `src/routes/admin/index.ts`, each route's handler is followed through its imports to a call
of `findEntryInOrganization` — it reports **39 operations, of which 7 resolved nothing**:

| Operation                                      | What it did                                                            |
| ---------------------------------------------- | ---------------------------------------------------------------------- |
| `GET /admin/entries/{id}/references/incoming`  | `200 []` for any id · another tenant's referrers                       |
| `GET /admin/entries/{id}/versions`             | `200 { versions: [], total: 0 }` for any id · another tenant's history |
| `GET /admin/entries/{id}/versions/{versionId}` | another tenant's full snapshot — `data` and `seo`                      |
| `GET /admin/entries/{id}/specs`                | another tenant's spec values and resolved form                         |
| `GET /admin/entries/{id}/translation-coverage` | another tenant's sisterhood and its stale fields                       |
| **`PUT /admin/entries/{id}/specs`**            | **wrote** spec values onto another tenant's entry                      |
| **`PUT /admin/entries/{id}/terms`**            | **wrote** term assignments onto another tenant's entry                 |

Two of the seven are the reads the issue names. The other five were invisible to every scenario
written about them, and the reason is the shape worth keeping:

> 🔴 **An unknown id and a foreign id are different questions, and only one of them is answerable by
> a single-tenant suite.** `GET /{id}/specs` and `GET /{id}/translation-coverage` _already 404'd_ an
> id that exists nowhere. Every test they had was green, and correct, while they answered 200 with
> another organisation's content. A suite that never builds a second organisation cannot tell a
> resolver that narrows from one that merely exists.

Both writes went through `findEntryById(id, { viewer: SYSTEM_VIEWER })` — a resolver whose own doc
block says it has **no organisation axis** and that _"an admin surface reaches
`findEntryInOrganization`"_. The instruction was written down, next to the call, and the call is
four characters shorter.

#### 🔴 Why the guard that exists for exactly this was green

`EntryReference` and `EntryVersion` are both declared `scoped("Entry")` in `scoped-tables.ts`, and
`organization-scope-parent-reads.test.ts` is the fail-closed registry for that declaration. It
passed, and it was right to: its **form 2** accepts _"it addresses the row through its declared
parent — the parent relation or its foreign key"_, and `where: { toEntryId }` is precisely that.
That file's own ⚠️ note already says what form 2 does not prove:

> Being addressed by a parent id is safe only if that id was itself resolved in scope, and nothing
> in the type, the call or any test carries that provenance.

**These are seven live instances of a sentence a guard wrote about itself.** A documented weakness
is not a covered one — and the gap it leaves is not the kind sabotage finds, because the guard
examines the read and reaches a defensible verdict; there is nothing wrong to catch. The new census
supplies the missing provenance for one family, and it declares **where** each operation resolves,
not merely that something does: "something in this chain narrows" is exactly what form 2 already
gives.

#### The two decisions inside the census

- **`GET /{id}/translate/{jobId}` is exempt, and the exemption is verified rather than believed.**
  `readTranslationJob` is a `findFirst` narrowed by `entry: whereForOrg(…)`, so a job under a
  foreign entry is indistinguishable from one that does not exist. The test re-reads the source for
  that predicate before accepting the row — an exemption nobody re-checks is one that expires
  silently.
- **That equivalence holds for a single-row read and for nothing else**, which is the whole of
  #866. The same predicate on a `findMany` answers `200 []` for an id out of reach: the enumeration
  answer wearing a success code, which is what `GET /{id}/versions` was doing. The exemption map
  says so in its own header, because the next person to add a row to it will be adding a list.

#### 🔴 The fixture that made the write assertions vacuous, found by the sabotage

The first version of the tenancy suite asserted the two writes refuse **and that nothing moved** —
and the counts were zero under the sabotage too. `PUT /{id}/specs` refuses with `400 "no spec form
applies to this entry"` before it can reach the persist unless a form actually applies, and
`{ termIds: [] }` is a no-op whatever the handler decides. So the fixture now builds a spec form
that applies to the type and a term that is assignable, and the suite asserts the **database before
the status** — asserting the status first stops at the refusal and never looks, which is the half of
the claim that is easy to leave unmeasured. Under the restored sabotage it now fails with _"a spec
value was written onto another organisation's entry: expected 1 to be 0"_.

**A 404 that still writes is strictly worse than the 200 that started the issue**: the operator is
told it did not happen.

#### The permission key the census did not fix

A second, smaller mismatch surfaced while mapping handlers to their gates and is **filed as #1097
rather than fixed here**: five routes compute their organisation reach from a permission other than
the one the route gates on — four block routes gated on `content_types.*` calling `adminAccess(…, "content.*.*")`, and
`POST /{id}/versions/{versionId}/rollback` gated on `content.*.create` calling with
`content.*.edit`. `orgScopeFor` reads the permission it is given, so an operator holding
`content.*.edit:all_orgs` and not `content_types.edit:all_orgs` gets cross-organisation reach on a
route that never gated on it. Changing the reach of four existing write routes is its own decision
with its own tests, and burying it in a task about a 404 is how a widening acquires the appearance
of a cleanup.

**spec:diff: one `response-status-added` (`404` on `references/incoming`) and no breaking rows** —
the branch total stays at 67, all of them from W7.4, W7.8 and W7.9. Which is true of the document
and false of the behaviour: a read that stopped answering 200 for five classes of id, and two writes
that stopped landing on other tenants' rows, are invisible to a comparator reading two schemas. The
`docs/api-versioning.md` row is the record.

#### 🔴 The sweep this task turned into: eight skips outliving their issues

The two `it.skip`s #866 owned came off with the repair. That raised the obvious question, and the
answer was worse than expected: **a test skipped against a CLOSED issue is a repair with no pin**,
and the repository had eight.

| Skip                                                         | Issue               | On switching it on                                                     |
| ------------------------------------------------------------ | ------------------- | ---------------------------------------------------------------------- |
| `entry-prices-specs-terms-translations.test.ts` S8, S13, S12 | #867 `status::done` | **failed** — repaired here, by the same `findEntryInOrganization` call |
| the same file, S9 and S14                                    | #867 `status::done` | passed — stale since the repair                                        |
| `coupons.test.ts` S13                                        | #826                | passed — stale since the repair                                        |
| `role-endpoints.test.ts` S7, S8                              | #965                | passed — a **privilege-escalation** fix with no pin                    |

The first row is the expensive one. **#867 was closed `status::done` with three of its eleven named
endpoints still unrepaired**, and the evidence was sitting in the tree switched off. The issue's own
title says "eleven sibling endpoints ignore it, including DELETE"; the spec surface was three of the
eleven, and its scenarios said so in the present tense while nobody ran them.

The last row is the most alarming. #965's scenarios pin an operator handing themselves a level-90
role through `?reassignTo=` — the repair landed, the pins did not come back on, and for that whole
period the fix for an escalation had no test. Neither skip was even _detected_ by the first version
of the sweep, because both name `#965` in a comment written ABOVE the block and the window only
looked forwards. A sweep for silent staleness that is itself silently blind is the joke that writes
itself; the window now reaches backwards, and it found them on the next run.

`npm run issues:stale-skips` is the sweep, in `scripts/gitlab/` rather than `_meta/` because whether
an issue is closed is a fact that lives in GitLab and the gate has no network. It exits non-zero on
any stale row and also reports skips naming **no** issue at all, which is the other way a scenario
becomes debt nobody is carrying.

#### Two registries caught the repair, which is the point of them

`organization-scope-reads.test.ts` pins, per exemption, the modules that call the read it exempts —
and reported `findEntryById` **losing** `entry-coverage.service.ts` and `entry-spec.service.ts`. The
drift check is written for callers arriving; it is just as useful when they leave, because the
exemption's prose ("preview, references, downloads and specs") is what stops being true. Those two
are also the entries that say what the exemption costs: both resolved an ADMIN route's path id
through the resolver with no organisation axis, and one of them was a write.

`conventions.test.ts` refused the new suite twice — once for naming no endpoint in a `describe`
title, once for driving a `POST` its cross-cutting declaration did not list. The second is the more
interesting refusal: the `POST` is the **fixture**, not the subject, and the rule does not care,
correctly. A file that writes through an endpoint is exercising it whatever it calls that in its own
head.

---

### 12.14 W7.14 / #932 · #859 · #824 — the rule was the deliverable, and six of the seven sites were already gone

§6.3 chose **A — 422 with `details.fields` for a reference NAMED in a body, 404 only for the
resource the path ADDRESSES**. The rule went into a new `docs/api-contract-standards.md` §1 before
any code, and the versioning row followed it.

#### The first thing the census said was that the task had shrunk

#932's table has seven rows. Wave 6 closed four of them (#828 twice, #904, #911) and two were
already correct — the carrier `providerKey` and the shipping `rules[].type`, which are the model the
rest were brought to. **One row was left**: #859's campaign currency. And #824 turned out to have
been closed by W7.6's derived guard three tasks earlier, which is the outcome the issue itself
predicted:

> a sweep that drove each operation's known error paths and asserted the status was declared would
> find any others

It did, before anybody came back to the issue. That is the second time in this wave a derivation has
closed a hand-filed issue on its way past.

So the deliverable is AC4's 🔴 — _"the registry is the deliverable: the seven were found by reading
four bundles, and the eighth will be written by whoever has not read them"_ — and the registry is
what found the rest of the work.

#### 🔴 The helper decided the status, in five places

```ts
if (!currencyCode) throw new ValidationError({ currencyCode: "campaign.currency_required" });
await getCurrency(currencyCode.toUpperCase()); // ← 404, no details.fields
```

Two adjacent lines, two different contracts, and the second one was **not a decision anybody made**.
`getCurrency` throws `NotFoundError`, which is right for its own callers — it is a lookup — and
wrong inside a validator that is building a field error one line above. #859 asked for the general
rule, and the count is the argument for it: **five validators had reached for the same helper**,
because it has the obvious name and asks for nothing. `findCurrency` now returns null.

The guard is the second rule in `named-reference-answers.test.ts`: it walks every field-error
validator's call graph and fails when one can reach a `NotFoundError`. Two exemptions, and the bar
for them is not "the 404 is unreachable" but _the lookup resolves something the caller did not name,
so there is no field to attach a message to_.

#### The rule's own measurement, which is what makes it enforceable

The registry's first rule is that **an "unknown thing" message key is thrown with exactly one error
class**. That is #932's thesis restated in the only vocabulary a machine can check, and on 218 such
keys it found **seven** thrown two or three ways:

| Key                             | Before                                         |
| ------------------------------- | ---------------------------------------------- |
| `content.type_not_found`        | 13 × 404 (addressed) + **400** on a body field |
| `dashboard.unknown_widget`      | 404 (addressed) + **400** on a body field      |
| `field_set.not_found`           | 404 (addressed) + **400** on a body field      |
| `geo.not_found`                 | 404 (addressed) + **400** on a body field      |
| `order_workflow.unknown_effect` | 422 (named) + 404 on a **stored** key          |
| `upload_policy.unknown_key`     | 422 (named) + 404 (addressed) — already right  |
| `payment.provider_unknown`      | **three** classes across five sites            |

Four of them were the same defect: a word in a body answered with a status that names no field. Two
were already the split working correctly, and they are the proof the rule is not "422 for
everything". `SPANS_SIDES` records them, and a row there is **checked harder than the rule it
excuses** — it names each file's side, and the side decides the class, so a repair that over-reaches
fails too.

#### The third side, and why it is #1098 rather than a seventh repair

The rule names three sides, not two. A value the SERVER supplied — an order's stored provider key, a
configured default, an effect key on a transition row — is _neither_ addressed nor named: the caller
typed nothing and can fix nothing. Three sites report one as a client error, in two different
classes. Converting a customer-facing checkout path from 4xx to 5xx is a decision with its own
versioning row and its own blast radius, so they carry `side: "stored"` and an issue number, where
they are **visible rather than excused**.

#### And two 422s that promised a field and carried none

`new ValidationError({}, { messageKey: … })` — a `VALIDATION_FAILED` with an empty `details.fields`,
which is the one failure mode that envelope has. Two of them, in the offline payment start and the
wallet transfer, both for something the instance had not configured. A third rule in the registry
now forbids the shape outright, and both name the field the caller actually typed.

**spec:diff: five `response-status-added` (`422` on the routes that could always answer it), no
breaking rows.** The status moves are behavioural and invisible to a comparator, which is what the
`docs/api-versioning.md` row is for.

---

### 12.15 W7.15 / #833 · #822 — the option the issue asked for was the schema layer's code

§6.4's option A says "fold the per-type config rejections into `REQUEST_VALIDATION`", and both
issues, written months apart, say the same thing. **The envelope shipped is `422 VALIDATION_FAILED`,
not `400 REQUEST_VALIDATION`**, and the reason is the layer rather than taste.

`REQUEST_VALIDATION` is the code the **AJV handler** emits for a schema failure. These refusals run
_after_ the schema passed: the route's `configSchema` is
`{ type: ["object","null"], additionalProperties: true }`, because the shape required depends on the
field's `type` and AJV cannot express that. `test/helpers/contract.ts` already states the split in
terms — _"same contract, same `details.fields`, different status and different code, because they
are produced in different layers"_ — so answering the schema layer's code for a service rule is the
same class of defect this wave exists to remove, one layer up.

What decided it was that the fourth surface was **already there**. `validateValue` in
`settings.service.ts` answers 422 with `details.fields` for exactly this kind of refusal. So the move
brought three surfaces to a shape the codebase already had rather than inventing a fourth; and the
part both issues actually need — a pointer the panel can attach a message to — is identical either
way. Recorded as a deviation here, in the versioning row, and in the new
`docs/api-contract-standards.md` §1 the previous task wrote.

#### The pointer is built as the validator descends, which is the whole repair

`config-validation.ts` took a `path` (default `"config"`) and threads it through every branch and
every recursion, so a member three levels down reads

```
config.subFields[0].config.subFields[0].config.subFields
```

rather than `config`. **20 refusals** in the content validator, 3 in the profile one, 5 in the form
service. The profile surface had a different problem: its refusals carried an AJV **instance
pointer** (`/maxLength`, `/options/2/value`), which is not a `details.fields` key, so `pointerToPath`
converts one to the other and the panel gets `config.options[2].value`.

| Surface        | Was                          | Now                                                    |
| -------------- | ---------------------------- | ------------------------------------------------------ |
| content fields | `400 BAD_REQUEST`, no fields | `422` + `config.options`, `config.subFields[1].key`, … |
| profile fields | `400 BAD_REQUEST`, no fields | `422` + `config` + the AJV pointer rewritten as a path |
| form fields    | `400 BAD_REQUEST`, no fields | `422` + `options`, `config`, `fields`, `notifyEmails`  |
| setting fields | **already `422` + `value`**  | untouched — the model the other three were brought to  |

`assertRangePossible` now names **both** bounds, because wave 6's own row says naming one is not
actionable: an operator told `minLength` is wrong cannot know whether to raise the floor or lower
the ceiling. #822 is that function called on the form surface — on create, and on the **merged**
result at edit, because lowering only `maxLength` under a stored `minLength` is the request a check
on the payload alone cannot see. The sabotage that drops the merge (`existing.minLength` →
`body.minLength`) reddens S15's second half and nothing else.

#### 🔴 The ratchet, and what it is worth

The fourth rule in `named-reference-answers.test.ts` fails if any of the four named validators
contains `new BadRequestError(`. Sabotaged by swapping one `ValidationError` back, it named
`src/services/content/config-validation.ts` and no other file. Beside it, a rule that each named path
still **exists**: a ratchet passes trivially for a file that has moved, and a rename is exactly when
somebody reintroduces the old shape.

The behavioural half is a `named-reference-refusals.test.ts` describe driving all three surfaces.
Sabotaged by making the pointer the constant `"config"`, it failed with
`expected { config: … } to have property "config.options"` — the pointer, not merely the status.

#### 🔴 Two pins from the previous task were still red, and only a wider run said so

`entry-prices` had two assertions pinning a currency refusal at **404** — one integration, one
endpoint scenario — that W7.14's currency repair turned into 422. Its own suite selection did not
include them. The scenario document for that endpoint had **already** been rewritten to say
"422 naming `currencyCode` (#859; both were 404 before)", so the doc and the test disagreed and the
commit landed anyway. _A task's own test selection is an argument about where its change reaches,
and it is the argument most likely to be wrong._

#### What did not move, and why it is #1099

The content **TYPE** config — `PATCH /admin/content-types/{id}` — still answers `400 BAD_REQUEST`
with no `details.fields`, and two scenario documents already call it "the same shape #833 describes".
It is **65** more refusals, 55 of them inside a 997-line shape validator that needs the same `path`
treatment through every branch, plus 6 reference checks that are `docs/api-contract-standards.md` §1
violations in their own right and one (`content.field_id_unknown`) that names a body property
outright. W7.14's census could not see them because its first rule only fires on a message key thrown
with **two** classes, and each of these is thrown once.

Folding it in would have roughly doubled a task already carrying a breaking row, and the shape
validator deserves the same deliberate pass rather than a hurried one at the end of this one. Filed
as **#1099** with the inventory, so it is owned rather than implied. For scale: `src/` holds **464**
`new BadRequestError` sites, and this is not a programme to give all of them a pointer — it is the
one cluster two scenario documents already point at #833 for.

**spec:diff: six `response-status-added` (the 422 on the three field-defining pairs), no new breaking
rows — the branch total stays 67.** A 400 becoming a 422 on a route that still answers 400 from AJV
is invisible to the comparator, which is what the `docs/api-versioning.md` row is for.

---

### 12.16 W7.16 / #954 · #977 — the census found six, and two of them were 500s nobody had hit

Two issues, one failure, from two directions. #954: the field-set **rename** answers 500 because the
create translates the unique violation and the update never did. #977: a duplicate layout-template
key answers 400 where the sibling content-type create answers 409, with no 409 declared on the route
at all.

#977's own text asked for the census in terms:

> Worth checking the other pre-check-then-refuse key collisions at the same time rather than one at a
> time … I have not measured which class each throws.

#### The population had to come from the schema, not from the services

A census of collision **handlers** cannot see a write that forgot to handle one — which is #954
exactly. So the population is every unique constraint in `prisma/schema.prisma` whose columns include
a key-like one (`key`, `slug`, `code`, `name`, `handle`, `email`, `username`): **51 of them**, the set
of writes a caller can lose by supplying a value somebody else holds. Each carries a row saying what
it answers and where that is decided, and both directions are checked — a constraint with no row
fails, and a row naming a constraint the schema no longer has fails too.

| What the census found                              | Count |
| -------------------------------------------------- | ----- |
| already 409                                        | 36    |
| **500** — nothing translated the constraint        | **3** |
| **400** — a client error with the wrong class      | **3** |
| deliberately not a refusal (upsert, resolved race) | 4     |
| no runtime writer (seeded reference data)          | 5     |

The issues named **two** of the six. The other four:

- 🔴 **`POST /admin/divisions/` and `PATCH /admin/divisions/{id}`** — `@@unique([parentId, level,
name])`, nothing translated it, **500 on both**. The scenario document had filed `conflict` under
  _not applicable_, reasoning that "two places may legitimately share a name — that is what the
  search's ancestor path exists for". Half true, and the wrong half is the half with an index behind
  it: two Springfields are fine, two Springfields **in one province** are not, and the database had
  always said so. _A scenario class dismissed in prose outranks nothing; the schema is the authority
  on what can collide._
- 🔴 **`PATCH /admin/auth/me`** — an email another account holds answered **400**, while
  `PATCH /admin/users/{id}` answers **409** for the same message key, from adjacent admin code. That
  document, too, had filed `conflict` under not-applicable and written down the 400 as a fact worth
  knowing "before writing a client that switches on the code" — which is the defect stated as a
  feature. The predicate was narrowed at the same time: `User` carries more than one unique index and
  the check was the wide one, so a username collision would have told somebody their email was taken.
- **`POST /admin/layout-templates/capture`** — the second door on #977's check, through
  `createLayoutTemplate`. A repair that lands on one of two callers because the issue named one is
  wave 4's recurring finding, and this is the same shape one wave later.
- **`createProviderForAdmin`** — a unique `key` with no translator, and **no route reaches it**. Fixed
  anyway: the wiring is what a later task adds, and it will not come back to read this.

#### What the rules actually guarantee, said before the numbers are read as a result

The row's `decidedIn` is checked to be a real file that can raise a `ConflictError`. It is **not**
proof that this particular collision reaches that throw — the endpoint tests are for that, and they
exist for every surface this task moved. What the census guarantees is that nobody adds a
unique-keyed model without stating the answer, and that no row claims a 409 from a file that cannot
produce one. The second rule is the sharp one: **a refusal whose message key and whose English text
both say a value is already held is a `ConflictError`**, derived from the catalogue rather than from
a list, and it is what named the layout template under sabotage.

#### The exemption that is a decision, not a waiver

`account.phone_in_use` on `PATCH /me/profile` stays a 400. Wave 4 metered that probe rather than
closing it (#870) and recorded a decision about the **message**; the class was never the subject. The
admin half answers 409 and the customer half does not, and that asymmetry is in the census with its
reason, because a status change on an enumeration-sensitive customer path is its own decision with
its own row — not a line in a sweep.

Two more are deliberately not refusals at all: a newsletter re-subscription and a stock-waitlist
re-join answer exactly as a first one does, for the same reason — "you are already on that list" is
an oracle for whether an address is on it.

#### 🔴 The discriminating half of a translated collision

`S10b` on the field set: an id naming nothing, on the same path, must still read as a **404**. A
`catch` that answered 409 for anything the transaction threw would pass `S10` and would relabel every
later fault on that path as "that key is taken" — including the ones that are somebody else's bug.
The same logic put the catch **outside** the `$transaction`: the rollback is complete before the
answer is built, which is the property `S11` was already asserting when the answer was still a 500.

And `S2c` on the divisions: the same name under a **different** parent is still a 201. Without it, a
guard that refused every repeated name would satisfy the collision scenario and make the gazetteer
unable to hold the two Springfields the scoped index exists for.

---

### 12.17 W7.17 / #968 — the repair is in the catch, and the guard that would have found it is not the guard the AC asked for

`runRearrangement` translated by **position**, not by type: `LayoutVersionConflict` by `instanceof`
and everything else onto `layout.arrangement_mismatch`. Two different things fell into that, and only
one of them was in the issue's title.

`assertSameSet` raises a typed `LayoutArrangementMismatch` now, beside the existing conflict
sentinel; the wrapper translates the two it knows and **re-throws the rest**.

#### 🔴 Which half of the repair is load-bearing, measured rather than assumed

The issue proposes two changes: type the mismatch, and move `parseVersion` out of the callback. They
are not equal, and the sabotage said so — **moving the parse out alone changes nothing a test can
see**, because with the typed catch in place a `BadRequestError` raised inside the callback is
re-thrown untouched and reaches the wire anyway. Sabotaging only that line leaves the scenario green.

Both changes are kept — the parse before the transaction is entered is a property of the code rather
than of a `catch` three frames away continuing to behave — but the comment beside it now says which
one is the guarantee. _A repair with two parts and one test is a repair whose second part nothing is
holding._

#### The half a status-code test could not see

`layout-rearrange.test.ts`'s AC3 scenario injects a failure into the transaction's own client and
asserted `statusCode >= 400`. The looseness was hiding the defect exactly: every non-conflict throw
became a 400, so a constraint violation, a dropped connection and a Prisma fault reached the editor
as their own mistake and appeared in no 5xx rate anything could alert on. It asserts **500** now.

Turning a 400 into a 500 makes an error visible that was being absorbed; nothing that worked stops
working. That is the second row of the versioning entry and the one worth reading twice.

#### AC3's guard, and the bound the AC asked to have stated

Two rules, because there are two ways a message becomes unreachable and only one is cheap:

1. **Nothing names it.** Derived: a catalogue key that appears in no `src/` file outside the
   catalogues, in no migration or seed, and under no prefix the code builds with a template literal —
   and those prefixes are **derived by scanning for `` `<prefix>.${ ``**, not listed, so a new dynamic
   family does not become a false finding. `prisma/` is in the corpus because several vocabularies
   live in `name_key` columns: an order state's label is seeded, and a rule reading only `src/` would
   report the whole workflow vocabulary as dead.
2. **Something names it and something else rewrites it.** A `catch` that raises a status-bearing
   `AppError` and never re-throws what it caught.

🔴 **Rule 1 could not have found #968, and the file says so in an assertion rather than in prose:**
`reachable("layout.version_invalid")` is asserted `true`. It was referenced, thrown, and shadowed one
frame out — reachable by every static measure and unreachable in fact. Rule 2 is the one that finds
that kind, and the sabotage confirms it: reverting the catch makes it name the file alone.

**Rule 2's allowed set is empty**, which is the most dangerous shape a rule can have — a matcher that
stops matching empties it without failing. So it carries a **positive control**: the matcher is run
against `runRearrangement` as it was before this repair and must find it, and against the repaired
form and must not. The difference between those two fixtures is the `throw error`.

The class list is read from `src/utils/app-error.ts` rather than written down, and it deliberately
excludes sentinels: the eight `catch` blocks that convert any failure into a `ZipReadError`,
`ProviderError` or `TypstRenderError` are external-boundary adapters naming what happened and leaving
the status to a caller, which is the pattern this rule protects rather than forbids.

#### What rule 1 found on its first run, and why it is #1100

**59 message keys are in both locale catalogues and nothing names them.** Each is one of two things
needing opposite repairs — dead vocabulary left by a rename, or a refusal that was written and never
wired — and deciding which takes reading the surface. Several read strongly like the second kind:
`order.withdrawal_window_closed`, `inventory.movement_immutable`, `upload_policy.key_immutable`,
`user.last_super_admin`, `collection.arrangement_missing`/`_unknown`/`_duplicate`. Pinned in the
guard in **both directions** — a new one fails, and one that becomes reachable must leave the list —
and filed as **#1100** rather than swept.

#### The refusal vocabulary that is NOT a defect, recorded so nobody files it

A subset, a duplicate and a foreign row id all answer with one
`layout.arrangement_mismatch`, and that is correct: the sentence enumerates all three conditions, so
it is accurate for each. Splitting it would produce three messages saying the same thing. The version
case was the one the sentence did not describe, and it was the only one borrowing it. AC4's scenario
drives all three so a repair to a catch-all cannot take its legitimate job with it.

**spec:diff: no new rows.** A message key changing and a 400 becoming a 500 are both behavioural and
invisible to a comparator, which is what the `docs/api-versioning.md` row is for.

---

### 12.18 W7.18 / #1026 · #923 — the issue found two sites and the helper found seven, and one repair had no test

#### The unit had to be chosen from the value, and the reason is the catalogue

`Math.floor` fixes the misdirection — a 1.5 MB policy reporting 2 MB, which sends an operator back to
re-export at a size that will be refused by the same sentence — and leaves `0 MB` for every policy
under a megabyte, where the avatar, thumbnail and document-preview policies live. Only a unit that
can express the real value fixes both.

The issue's own preferred option was "send bytes and let the renderer choose the unit". Faithfully
applied here, the **renderer is the message catalogue**, and this repository keeps every translated
word in it: the Persian sentence for a kilobyte limit says «کیلوبایت», not "KB". So the unit is
chosen in one helper and the sentence that names it is chosen with it — three keys per refusal,
`upload.too_large` / `_kb` / `_bytes`, with the number exact in each.

🔴 The keys are passed to the helper as **literals** rather than built with `` `${base}_kb` ``. A
constructed key is one no grep and no reachability guard can see, and the guard the previous task
added — whose first rule is exactly "a key nothing names" — would have reported the two new ones as
dead. _A rule written one task earlier is what made the wrong shape visible before it shipped._

#### The issue said two sites; there were seven

#1026 says "Grep for `1024 * 1024` in that file rather than fixing the first hit", and names the two
in `policy-enforcement.ts`. Grepping the **tree** rather than the file found five more of the same
expression: the buffered-upload ceiling in `upload-grant.service.ts`, the multipart truncation check
in `media-admin.controller.ts`, the import controller's copy of it, and both `upload.over_request_ceiling`
sites in the error handler — where the figure is a _policy's_ whenever an admin upload narrowed the
parser's limit, which is precisely the sub-megabyte case. _An issue that tells you where to grep is
telling you where it looked, not where the defect is._

#### 🔴 The repair whose only test passed without it

#923 has two halves. Writing the original **last** handles the case the issue reports — a truncated
image fails on the first rendition's decode, so nothing is written at all. Cleaning up what a call
already wrote handles the case ordering cannot reach: a rendition that fails **after an earlier one
succeeded**.

The endpoint scenario asserts the first and is green with the second deleted. That was measured, not
assumed — the cleanup was sabotaged and `media-library.test.ts` stayed green. So the cleanup has its
own test, `test/unit/image-pipeline-cleanup.test.ts`, which injects a failure on the storage double's
**second** write and asserts nothing survived; sabotaging the cleanup reddens it alone.

It carries the discriminating half beside it: a storage failure must come back as itself and not as
`UnsupportedMediaError`. Only the decode is wrapped — a `catch` that gives every error a client
status is the defect W7.17 had just finished removing, one task earlier and one layer down.

#### AC4's census, and the third disposition

Every `storage.put` in the tree carries a row saying what happens to its bytes when the call does not
finish. Seven sites, three dispositions:

| Disposition               | Sites | What it means                                                                                                                                                          |
| ------------------------- | ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cleans-up`               | 3     | the call removes what it wrote — including the import service, which deletes the ROW instead, because a job pointing at an object that was never written can never run |
| `row-first`               | 2     | the row exists before the bytes, so a failure leaves something to find the object by                                                                                   |
| `content-addressed-retry` | 2     | the key is derived from the content or the request, so a retry writes the SAME key                                                                                     |

The third is the one worth naming: it is **bounded, not zero**, and a row that says so is a decision
where silence is not. The media upload's SVG and VIDEO/RAW branches write and then create the row; a
database failure in between leaves one object per distinct file rather than one per attempt, and that
same content-addressing is what lets a second policy reuse an existing object (#739).

**The orphan report is untouched**, deliberately. It is right about the population it means — asset
rows with no record — and says so in its own `definition`. The repair for objects with no row was
never to widen it.

**spec:diff: no new rows.** A message key varying by size and a 500 becoming a 422 are both
behavioural; the `docs/api-versioning.md` row is what carries them.

---

### 12.19 W7.19 / #941 · #1035 — half the task was already done, and the other half was one operator

**#1035 closed in W7.5** (`283771eb`), three tasks before this one was opened: its behavioural
spot-check is what hit the router's 414, so `MAX_PATH_PARAM_LENGTH`, `frameworkErrors`, the path-bound
conformance rule and five rewritten scenarios all landed there. AC2, AC3 and AC4 went with it. See
§12.5. What remained here was **#941 alone**.

#### The operator, not the number

```ts
const MAX_QUERY_BYTES = 8192;
if (JSON.stringify(query ?? null).length > MAX_QUERY_BYTES) {   // was
if (Buffer.byteLength(JSON.stringify(query ?? null), "utf8") > MAX_QUERY_BYTES) {   // is
```

`String.prototype.length` is UTF-16 code units. **For ASCII the two numbers are identical**, which is
the whole reason this survived review: there is no reading of the line that looks wrong, and no test
written in English can tell the two implementations apart. A 5 000-character Persian query serialised
to 5 008 code units and 10 008 bytes and was stored against a cap called 8 KB.

Renaming the constant to `MAX_QUERY_CHARS` would also have made the name and the behaviour agree. It
is the weaker fix and the issue says why: the cap exists for **storage**, and storage is bytes. What
makes it more than pedantry is the axis — the amount a saved view could hold was a function of the
caller's alphabet, and the alphabet this instance is written for is the one that got twice the
allowance.

#### 🔴 The payload has to straddle the cap, or it pins nothing

S2 sends a string that is **under** the cap by the old measure and **over** it by the new one. A
string over by both is refused by either implementation, so the obvious test — "a huge query is
refused" — passes against the defect. The numbers are asserted in the test rather than left in the
issue, and both directions: S2b sends 3 000 Persian characters and expects **201**, because a check
that refused every non-ASCII query would satisfy S2 and make saved views unusable in Persian, which
is the opposite defect and equally invisible from a status code.

#### The guard, and why its offender set is empty

`test/endpoint/_meta/byte-caps-count-bytes.test.ts`: every comparison of a `.length` against an
identifier whose NAME says bytes must carry a row saying why that length really is a byte count. A
`Buffer`'s `.length` is one; a string's is not; and which an expression is cannot be read off the
text, so the row is a claim about a type. There is deliberately **no exemption for "it is ASCII in
practice"** — that is the assumption the defect was made of.

Two such comparisons exist in the tree and one of them was the defect, so the rule guards an empty
set after the repair. It therefore carries a **positive control** — the matcher is run against the
saved-view check as it was written and must find it, and against the repaired form and must not. The
difference between the fixtures is `Buffer.byteLength`, which has no `.length` to compare at all.

The census also confirmed the negative: `MAX_SVG_BYTES` was already measured with
`Buffer.byteLength`, `MAX_IMAGE_BYTES` against a `Buffer`'s own length, and every other `*_BYTES`
constant against a size the storage layer reported. One site, not a family — which is worth saying,
because the previous two tasks both found the issue had undercounted.

**spec:diff: no new rows.** A 201 becoming a 400 for one class of payload is behavioural.

---

### 12.20 W7.20 / #877 · #913 · #1015 — a guard written after the fix proves nothing, and three surfaces kept the same rule three ways

Three defects in one contract, and the task's shape is AC3's ordering: **the vacuous guard is made
non-vacuous first and watched to fail**, and only then is anything repaired.

#### 🔴 AC3: the failure, recorded

`test/unit/field-metadata.test.ts` asserted that no metadata document carries a presentation key at
any depth — and built its documents from a config that had never contained one:

```ts
config: { options: [{ value: "a", label: "A" }], minLength: 2 },   // ← no presentation key
```

A guard for a STRIPPING rule has to introduce the thing being stripped. Rewritten to spread every
member of `FORBIDDEN_PRESENTATION_KEYS` into the config and into a nested `subFields[].config`, run
against the unrepaired tree, it reported **418 findings** across the nineteen registry types:

```
 ❯ test/unit/field-metadata.test.ts (11 tests | 2 failed)
     × has no presentation key at any depth, including inside config
     × keeps the rest of the config it was given

AssertionError: expected [ '$[0].config.width', …(417) ] to deeply equal []
+ [ "$[0].config.width", "$[0].config.colour", "$[0].config.color", "$[0].config.icon",
+   "$[0].config.modalSize", "$[0].config.columnOrder", "$[0].config.cssClass",
+   "$[0].config.className", "$[0].config.style", "$[0].config.variant",
+   "$[0].config.theme", "$[0].config.subFields[0].config.width", … ]

AssertionError: expected { …(4) } to not have property "icon"
- Expected: undefined
+ Received: "star"
```

The second test is the control that came with it. A strip that emptied `config` entirely would have
satisfied the first one perfectly.

#### #1015 — two repairs, not one, and they answer different people

The strip lives in `toFieldMetadata`, so every surface inherits it, including the rows already in
every instance's database and the emitter somebody writes next. The refusal lives at
`POST /admin/profile-fields`, so an author learns immediately. Neither replaces the other: with only
the strip, an admin sets `icon`, gets a `201`, reads the definition back and finds their key gone
with nothing anywhere saying why — a **silent drop is the worst of the three available answers**.

Every offender is named in one answer rather than the first one found. An operator who pasted a
panel's style object has several, and reporting them one refusal at a time is a loop they have to
run.

#### 🔴 The finding AC5 was written for: one rule, three mechanisms, two of them accidents

The issue measured three surfaces, probed a fourth and left the fifth alone. Asserting all five
found that each emitter decides for itself what of a stored config reaches the wire, **by a different
mechanism**:

| surface   | how stored config reaches the document                                       | leaked |
| --------- | ---------------------------------------------------------------------------- | ------ |
| `content` | the row is spread into `config`                                              | yes    |
| `setting` | the row is spread into `config`                                              | yes    |
| `profile` | the row is spread into `config`                                              | yes    |
| `form`    | config is **built from the DTO's own columns**; the stored one is never read | no     |
| `spec`    | the row goes through `readSpecKeyConfig`, a **whitelist**                    | no     |

Neither clean surface was clean by decision. `form` serves no stored config at all — which also means
the five-surface guard needed a **per-surface control**: a uniform `expect(body).toContain("minLength")`
reported `form` as a pass while the document carried no config to strip, and `spec`'s whitelist takes
`maxLength` and not `minLength`. A control that is satisfied by the empty document is not a control.

#### #877 — unreachable by construction, not by decision

`config.shared` and `config.unique` were accepted, answered `201`, and stored `config: null`.
`validateFieldConfig` is written per field TYPE and every branch builds a fresh object out of its own
extras, so a key that belongs to the DEFINITION has no branch to be named in. The carry is therefore
a **single merge at the validator's one exit**, not nine additions inside the switch — nine is the
arrangement that produced the defect, and it would have produced it again for the next cross-type key.

`unique` without `shared` is refused, and so is a sub-field's `shared`. Both would otherwise be
stored and read by nothing, which is this same issue one layer further in.

The integration test stopped writing rows directly, and that is the load-bearing half: `makeType` now
builds its shared field through `createContentFieldDef`, so **nine tests in `shared-fields.test.ts`
fail the day the writer stops carrying the flags**. A fixture that reaches past the writer cannot
notice what the writer drops, and this one did not for a year.

#### #913 — §6.10 option A, and a column the database guarantees

The key becomes unique per FORM. The obvious objection is that `SpecKey` has no `formId`, so option A
looks like a denormalised column kept true by whoever remembers. It is not: `spec_groups` gains
`UNIQUE (id, form_id)` and the key's foreign key becomes the composite `(group_id, form_id)`, so
Postgres refuses a key whose form is not its group's, and `ON UPDATE CASCADE` carries the keys along
if a group ever moves. The per-group unique is implied by the new one and is dropped rather than kept
beside it.

**The migration refuses rather than resolves.** Existing cross-group duplicates are reported by form
and by key in a `RAISE EXCEPTION`, and nothing is altered. Two keys called `ram` in two groups hold
two different sets of stored values; there is no rule this migration could apply that is not
somebody's data quietly disappearing.

`spec-repo.test.ts` held the inverse assertion in terms — _"…but the same key is fine in a different
group"_ — and it is now the other way, with the second half kept: **another form is still its own
namespace**, which is the assertion that fails if somebody later "fixes" this by making the key
globally unique.

#### 🔴 And the census counted its own documentation

W7.16's `key-collision-answers` census derives its population by scanning `prisma/schema.prisma` for
`@@unique([...])`. The doc comment written onto `SpecKey` here — recording that the constraint _used
to be_ `@@unique([groupId, key])` — was read as a declaration, and the rule reported a retired
constraint as an unanswered one. Comments are stripped before the scan now. **A census that counts
its own documentation is measuring the file, not the schema**, and every derivation in this repo that
reads a source file has the same exposure; the `_meta` helpers already carry `withoutComments()` for
TypeScript, and this was the Prisma equivalent going missing.

#### The shapes

- **A guard for a stripping rule must introduce the thing being stripped**, and needs a second test
  saying what survives — otherwise deleting the field entirely passes it.
- **A control that the empty answer satisfies is not a control.** Five surfaces, one control key,
  and the surface that serves nothing reported green.
- **A fixture that reaches past the writer cannot notice what the writer drops.**
- **When a key is unreachable by construction, fix the construction.** A per-type validator gets a
  single exit, not one more branch.

**spec:diff: no new rows.** A `201` becoming a `409` or a `422` for one class of payload is
behavioural, and the response schemas already declare both.

---

### 12.21 W7.21 / #959 · #961 · #1012 — a reservation that reserves too much is the same defect facing the other way, and §6.12's recommendation did not survive measuring the list

Three findings on one router, and two of the three decisions changed once the code was read.

#### #959 — the reservation had to be derived, and then narrowed

§6.9 recommended **C** with **A** landing here: reserve the static segment names at write time, and
leave the prefix move (`/_meta/filters`) as a follow-up. AC2 asked for the reserved set to be derived
from the route table rather than typed out, and an `onRoute` hook on the content router does that —
a static route added tomorrow reserves its own name the moment it is declared.

🔴 **The first derivation was right and unusable, and the cost was 132 red tests.** It read the route
table at boot through an `onRoute` hook, and the reader threw while the set was still empty so it
could not pass vacuously — the fail-closed instinct this wave keeps rewarding. Both halves were wrong
for one reason: `slugify` is a **pure function**, reached by unit tests, seeds and service-level
integration tests that never build an app, and a reservation that needs a booted Fastify is a
reservation most of its callers cannot have. The broad run turned 18 files red, and every one of them
was the guard rather than the repair.

What replaced it keeps both properties without the boot. The paths are declared in
`reserved-slugs.ts`, the derivation runs eagerly at module load, and the staleness a declared list
invites is closed **at the other end**: an `onRoute` hook fails the process if the router registers a
path the file does not declare. A static segment cannot reach production without passing through that
list, which is what AC2 asked for, and nothing has to boot to read the answer. The shape worth
keeping: **a fail-closed guard has to fail closed for the callers it actually has** — the layer that
knows is the router, the layer that asks is a pure helper, and the bridge belongs at boot rather than
at call time.

🔴 **The obvious derivation is wrong, and wrong in the direction §6.9 warned about.** "Any static
segment sitting where a slug sits" yields three names, and only two of them shadow anything:

| route                         | shadows                                                          | reserved |
| ----------------------------- | ---------------------------------------------------------------- | -------- |
| `/:typeKey/filters`           | the entry read itself                                            | yes      |
| `/:typeKey/by-url/:urlEncode` | every entry sub-path — the parameter swallows `page`, `related`… | yes      |
| `/:typeKey/specs/compare`     | nothing: no entry sub-route is named `compare`                   | **no**   |

§6.9's own objection to option A is "A alone leaves an operator refused a legitimate word", and the
shape-based derivation is exactly how that happens. The rule is therefore a **collision between two
patterns** rather than a property of one: a static segment is reserved when some route beneath it
matches some entry route of the same arity, position by position, with a parameter on either side
matching anything. The day somebody adds `/:typeKey/:slug/compare`, `specs` starts being reserved
with nobody editing the file.

🔴 **And a per-name demonstration, because the general assertion cannot fail.** The first version of
the guard looped over the reserved set asserting "something about this address differs". Every shadow
looks different — `filters` replaces the canonical read, `by-url` hijacks the sub-paths — so the only
condition broad enough to cover both is broad enough to be satisfied by an unrelated 404. Each name
now has its own test showing what it costs, and the set is asserted to equal exactly the demonstrated
names: **a name that starts being reserved without somebody showing the damage fails the guard.**
`by-url`'s demonstration is the sharpest available form — asked for one entry's sub-resource, the
router answers with a _different_ entry.

The refusal moved `entry.slug_needs_alnum` to the same envelope in the same commit. One endpoint
answering a bad `slug` two ways is the defect W7.15 closed on four other surfaces, and the wave-6
note it quotes says the move happens together or not at all.

#### #961 — an unemittable status cannot be observed by calling the endpoint

Option 1: keep answering, drop the `404`. Answering an unresolved key is the better property — a
caller cannot use discovery to enumerate an instance's content types — and it is now in the route's
own description rather than being a silence a reader has to interpret.

The assertion is the interesting part. **A status a route cannot emit is invisible from the wire**,
which is the whole difficulty of this family and why W7.8 refused to build an automated detector for
it. So the guard reads the generated `docs/endpoints/openapi.json` and asserts the operation declares
`200` and `400` and nothing else — the artefact the declaration exists for, and the one a client
builds against. Putting the `404` back turns it red.

The `resource` bound went with it: `typeKey` was `minLength: 1`, so any string reached the handler
and came back reflected in a cached document. It now carries the content type key's own pattern,
which also ends one route 404-ing a key that its sibling 400s.

#### 🔴 #1012 — §6.12 recommended A, and measuring the list changed the answer

**A** was "enrol the admin entry list's filters in the registry against `admin_entries`", scoped to
`status`, `type` and `q`. Reading the list first makes A unbuildable as scoped, for two independent
reasons:

1. **The compilation channel does not match.** `FilterDefinition.toSql` returns a `Prisma.Sql`
   fragment that `compileFilters` ANDs into a raw query. `listEntriesForAdmin` narrows through
   Prisma's query builder — `where`, plus a separate full-text branch. Enrolling the four would mean
   a `toSql` nothing ever executes.
2. **The keys cannot match the parameters.** `defineFilter` requires snake_case; the list's
   parameters are `contentTypeId` and `isTemplate`. Making them agree costs either a registry rule or
   a breaking rename of the panel's busiest list, and nobody asked for either.

And a third, which is the one that settles it: a registry filter carries an **index declaration**
checked at boot against the indexes that exist. These four have no such guarantee, so enrolling them
means inventing an index claim for each — which is the one thing the `index` field exists to prevent.
A wave whose subject is _declarations that cannot be true_ should not add four.

**Taken: report them as what they are.** The document gains a `parameters` array beside `filters`,
carrying the list's own query parameters and their schemas, read from
`ADMIN_ENTRY_FILTER_PROPERTIES` — the same object `listEntriesQuerySchema` spreads, so the
discovery document and the endpoint it describes cannot drift. AC4 is met: the response can no
longer be read as "this list supports no filtering". The separation is the honest part, and it is
written into the field's own doc comment.

A second guard keeps it true: **every parameter the document names is sent to the list and must
narrow it**, derived from the document rather than listed in the test. Without that, `parameters` is
just a second place to write the truth — and a discovery document that disagrees with its endpoint is
worse than the empty one it replaced.

🔴 **And the first version of the repair committed #961's own defect, one route across.** Both the
public and the admin discovery routes answer with `filterDiscoverySchema`, so adding `parameters` to
it declared a response property the PUBLIC route can never emit: `parameters` exists only for
`admin_entries`, and `resolveSurface` refuses that surface to a public caller outright. `spec:diff`
is what showed it — `GET /content/{typeKey}/filters — 200 response also returns parameters` — in the
same run as the intended row. The admin route now has its own schema. **A repair for a declaration
that cannot be true is exactly where the next one gets introduced**, and the only reason this one
was caught is that the wave measures its own contract on every task.

#### The shapes

- **A fail-closed guard has to fail closed for the callers it actually has.** Throwing until a
  Fastify instance exists is fail-closed for the request path and fail-_shut_ for every unit test,
  seed and service call that reaches the same pure function.
- **A reservation that reserves too much is the same defect facing the other way.** Deriving from
  shape is easy; deriving from consequence is the one that does not cost an operator a word.
- **A guard whose subjects each fail differently needs a test each, and a completeness check** —
  the one condition broad enough to cover them all is broad enough to pass for the wrong reason.
- **An unemittable status is invisible from the wire.** Assert it against the generated contract,
  which is the artefact the declaration was for.
- **A repair for a declaration that cannot be true is where the next one gets introduced.** Adding
  a field to a schema two routes share declares it on both.
- **A recommendation written before the code was measured is a hypothesis.** §6.12's option A was
  unbuildable as scoped, and building it anyway would have added four declarations that cannot be
  true — to the wave whose subject is declarations that cannot be true.

**spec:diff: 67 → 68.** The one new row is `GET /content/{typeKey}/filters — no longer documents a
404 response`, which is #961's repair and has its own versioning entry. The `typeKey` bound is a
tightening of an existing 400; `parameters` is additive and now lands only on the admin route.

---

### 12.22 W7.22 / #928 · #929 — the repair that looks right and changes nothing, and a second count that was one short

#### 🔴 #928: the header belongs on the branch that is never personalised

`Vary` governs matching through the **stored** response. The personalised body is `no-store` and is
therefore never stored; the guest copy is. So `Vary: Cookie` on the personalised branch — which is
what "vary the personalised response by the credential" reads as, and what the issue's own fix sketch
sits next to — would satisfy every plausible assertion and change nothing a cache does.

The scenario is written to fail against exactly that. Its load-bearing line asserts the header on the
**guest** response, and the sabotage run confirms it: `if (request.authUserId) appendVary(...)` turns
S3 red. A test asserting only the signed-in response would have passed the wrong fix.

Three sabotages, three reds: the header removed, the header on the wrong branch, and `appendVary`
setting instead of appending. The third matters because `Vary` accumulates from three unrelated
`onSend` hooks — CORS's `Origin`, the locale plugin's `Accept-Language`, and now the credential —
and each knows nothing about the others. Losing `Accept-Language` would be a worse bug than the one
being fixed: a shared cache serving one language to another reader. `appendVary` moved to
`src/utils/vary.ts` so there is one implementation of that rule rather than a second careful copy.

§6.8 took **B** — the directive plus the hint — and the reason is worth keeping: `Vary: Cookie` alone
is weak in shared caches, because every unrelated cookie varies it and intermediaries differ on
whether they honour it at all. The `no-store` is the guarantee. This is why the issue is filed low
and repaired anyway: the dangerous direction was already closed, and what remained was a correctness
bug invisible without an intermediary.

#### 🔴 #929: the issue counted seven and the router had nine

"Six of the seven satellites use the shared schema." Scanning the file rather than trusting the count
found an **eighth** — `GET /:typeKey/:slug/preview`, with the identical unbounded
`locale: { type: "string" }` — and two more on `ugc-content.routes.ts`, which is mounted under the
same `/content` prefix and is a public content surface by any reading. **Three undercounts in one
wave** (#1026's seven sites against two, #1099's sixty-five against the issue's handful, and this),
which is why the guard reads the files.

`test/endpoint/_meta/public-locale-bound.test.ts` resolves each `querystring:` — inline object or
named const — and requires any that mentions `locale` to take `publicEntryQuerySchema`. It carries
two controls, because a source-scanning rule with an empty offender set is the failure mode this
suite keeps finding: one asserts the parser actually found ten-plus querystrings and that at least
one really carries a locale, and one asserts the shared schema is a real bound in both directions —
otherwise every route could name a schema that bounds nothing and the rule would still pass.

#### The shapes

- **A cache-key repair belongs on the stored response**, not on the one that varies. The obvious
  placement is the one that cannot work, and only an assertion on the guest copy can tell them apart.
- **A header that accumulates needs one appender.** Three `onSend` hooks writing `Vary` is three
  chances to discard the other two.
- **An issue's count is a sighting, not a census** — for the third time in this wave.

**spec:diff:** no new rows. A `Vary` header is not in the spec, and a 404 becoming a 400 for a
malformed parameter is behavioural on statuses both routes already declare.

---

### 12.23 W7.23 / #951 — the branch was taken before the question was read, and both halves of AC3 were done

#### The repair is an ordering, not a query

`listSupportVisits` routed the two volume sorts to an inverted query **before the contract resolved**,
so `listByVolume` received a column, a direction and a page — and no `where` at all.
`?sort=-recordsRead&operatorId=A` answered with operator **B**'s visits, ordered correctly, with a
plausible total counting every row in `support_visit_stats`. Nothing in the response suggested a
filter had been dropped, and the caller is a reviewer.

The inversion itself was right and its comment says why: the ordering column lives on another table,
and sorting the page in memory orders the twenty rows somebody was already going to see — which makes
"show me the heaviest visits" return whichever heavy visits happened to be recent. What was missing is
that the filters have to travel into the inverted query. So the contract resolves first, the branch
comes after, and the `where` is passed in.

#### 🔴 The half that made it medium: the visits it hid were the ones worth finding

The old branch read `SupportVisitStat` directly, so a visit with **no counter row** was absent from
the page and from the total. That is exactly the set where read-recording FAILED — a state this
feature treats as real and renders as `volume: null` — and "show me the heaviest visits" is how
somebody goes looking for a visit that looks wrong. The one query that would find them was the one
that could not see them.

They now sort **last in both directions**, and that is a decision rather than a default: an unknown
volume is not an extreme of volume, and letting the database's own null ordering decide would put
them first descending and last ascending — two answers to one question. Sabotaging it to the
database's default turns S12b red.

#### The bound, stated rather than assumed

The filtered visit ids are read in full, because the ordering column is on another table and there is
no way to push it into the page query without a join this ORM does not express. That is affordable
here and would not be on `entries`: a row is one operator impersonation session. The alternative was
raw SQL, which would have meant a second implementation of the contract's `where` — a correctness risk
that will eventually bite, traded against a performance risk on a table that does not grow that way.
The comment says what to do if that stops being true, and it is not "re-arrange the page".

#### 🔴 AC3: both halves, and what each cannot see

The AC allowed either a static guard or the matrix generalised, and asked which was done. **Both**,
because they answer different questions:

- `test/endpoint/_meta/list-sort-keeps-filters.test.ts` is the STRUCTURAL half: a function that
  resolves a list contract may not `return` before it does. That is exactly the shape #951 had, it
  covers every list at once, and it **cannot see intent** — a function could resolve the contract,
  ignore the result and return the same wrong answer. Stated in its own header rather than left for a
  reader to discover, and it carries a positive control running the matcher against the code as it
  was and as it is, because its offender set is empty after the repair.
- S12 is the BEHAVIOURAL half: every filter the contract declares against **every sort the contract
  declares**, with the sort list read from `supportVisitListContract.sortValues` rather than written
  out — so an alias added later is covered without anybody editing the test. It covers one list
  exactly and cannot generalise.

🔴 A matrix rather than a pair, and the reason is specific: the defect was one branch dropping the
whole `where`, so a test pinning `operatorId` against `-recordsRead` would have gone green the day
somebody fixed that one combination and left `subjectId` or the date window behind. The fixture is
chosen so that every wrong answer the matrix can produce surfaces the other visit first — the wanted
visit is both the lighter and the older one.

#### The shapes

- **A branch taken before the question is read cannot honour it.** The early `return` is the defect;
  the query it returns into is only where the symptom appears.
- **A structural guard and a behavioural matrix are not alternatives.** One sees every list and no
  intent; the other sees one list exactly. Say which was done, and what each cannot see.
- **Null is not an extreme.** A sort over a nullable dimension has to decide where unknown goes, in
  both directions, or the database decides differently in each.

**spec:diff:** no new rows. The response shape is unchanged; what changed is which rows it contains.

---

### 12.24 W7.24 / #1009 · #1011 — a fallback the merge made unreachable, and a window with no sentence

#### #1009: the inference was alive in one caller and dead in the other

`resolveTarget` opens with `input.targetType ?? (input.targetEntryId ? "ENTRY" : "URL")`, which is
correct for `createShortLink` and **unreachable** for `updateShortLink`: the latter passes the row
merged with the patch, and a stored row always carries a type. So the `??` never fell through, the
row's existing kind always won, and a `PATCH { targetUrl: "/moved" }` on an entry link answered 200
with the URL discarded.

The shape is worth naming because the code reads as correct at both ends. The fallback is there, it
is right, and the ONE thing that makes it dead — a merge two functions away — is invisible from
either site. This is the same family as wave 4's "a data literal that looks like a spread and is a
whitelist": a write that typechecks, answers 200, and drops the field.

The AC asked for inference rather than refusal (#1009 itself suggested refusing was "arguably
better"), and both are in the repair: the kind is inferred from **what the patch supplied**, and the
one genuinely ambiguous case — both fields, no type — is refused naming both. Inferring a kind from
the single field somebody set is one thing; choosing between two targets they both named is another,
and a wrong guess there sends printed traffic somewhere nobody asked for. AC2's control is its own
scenario: a PATCH that names no target must not start 422-ing.

#### #1011: the boundary and the number, and neither had a sentence

`to` was `lte`. Two adjacent windows both contained the boundary day, so stitching them
double-counted it — while the list endpoint on the same resource generates `createdTo` whose
description reads _"Exclusive, so `createdTo=2026-08-25` ends at the close of 24 August. Half-open
ranges tile: two adjacent ranges cover everything once and nothing twice."_ One resource, two
conventions, and **the clicks querystring was declared inline with no description at all**, so a
caller had no way to know which they had. §6.11 took A: the convention the resource already
publishes.

`total` was `link.clickCount` regardless of the window while `series` was filtered, so an empty
October answered `{ total: 15, series: [] }`. It is now the window's sum, with `lifetimeTotal` beside
it: renaming the figure rather than removing it, because both numbers are real and the defect was
that one of them was wearing the other's name.

🔴 **The control that matters is the windowless call.** With no `from`/`to` the two figures agree —
which is exactly why the old behaviour looked right in every test that did not pass a window. S5
asserts both the empty window and the whole range, so a repair that made `total` always zero, or
always the lifetime, fails one of them.

#### AC3's three day-rows, and the assertion a sum cannot make

Two adjacent windows over three seeded days. The sum tiling to fifteen is necessary and not
sufficient: a window that lost a day and gained a duplicate sums the same. So the days themselves are
asserted as a concatenation — `["2026-09-01", "2026-09-07", "2026-09-14"]` — which is "everything
once and nothing twice" stated directly rather than inferred from an arithmetic coincidence.

#### 🔴 The prior analysis said inference was impossible, and it had run the experiment one layer too low

`PATCH_admin_links_short-links_id.md` carried a careful argument, written when #1009 was filed, that
the inference **cannot** be made correct: repairing it inside `resolveTarget` and preferring the
supplied `targetEntryId` reddens S5 and leaves S4 green; preferring `targetUrl` does the reverse. Both
sabotages were run. The conclusion drawn was "the information it would need was destroyed by the merge
one line earlier, so refusing is the fix that can be right."

The experiment was sound and the conclusion over-generalised. The information is not destroyed — it is
destroyed **by the merge**, and the merge happens one function up, in `updateShortLink`. Deciding the
kind from `input` _before_ the spread has the answer in hand: exactly one target field is set, and
which one it is IS the intent. Both directions now move.

What survives is the genuinely ambiguous case — both fields, no type — which looking earlier cannot
resolve either, and which is the 422. So the original analysis was right about one case and
generalised from it. **An experiment run at the wrong layer proves a limit of that layer**, and a
scenario document that records a conclusion has to record where it was measured, or the conclusion
outlives its premise.

#### The shapes

- **An experiment run at the wrong layer proves a limit of that layer.** "This cannot be inferred"
  meant "this cannot be inferred from here", and the difference was one function call.
- **A fallback can be dead at one call site and alive at another**, and neither site shows it. The
  merge that kills it lives between them.
- **Renaming a figure beats removing it** when both numbers are real and only the name was wrong.
- **A sum is not a tiling.** Assert the members, not the arithmetic — a lost day and a duplicated one
  cancel.

**spec:diff:** `lifetimeTotal` is a new required response property and `total` changes meaning; the
versioning row carries both. The window's end is behavioural.

---

### 12.25 W7.25 / #947 — the comment was the defect's alibi, and the guard AC4 asked for was the wrong instrument

#### AC1's choice, with its cost

**Taken: the ids go in the summary row.** The alternative — a row per record, which would have made
the old comment true — loses on three counts, and the third is the one that decides it:

1. **Volume.** `MAX_BULK_IDS` is 200, so the ids are bounded and the batch is one row either way. A
   row per record multiplies the audit table by the batch size for exactly the operation that is
   already the heaviest write, which is the traffic-multiplication this codebase refuses on the read
   path for the same reason.
2. **Reconstructability is equal.** `applied` and `failures` answer which records changed and which
   did not, which is what 200 rows would have answered.
3. 🔴 **"Make the two paths match" has nothing to match to.** The issue measured the asymmetry
   running BOTH ways: `POST /admin/entries/{id}/publish` writes **no** audit row at all while the bulk
   publish writes the summary. So there is no single-record shape for the bulk path to copy, and
   choosing one would be deciding what every action records — a bigger decision than this issue, made
   sideways.

**🔎 Auditor's view, signed off.** The row answers _who_, _when_, _which records_, _which of them
changed_ and _why the rest did not_. It does **not** answer what the values were before — and that is
stated at the call rather than left to be discovered, because it is #907's subject on the
single-record path and is no better here. An auditor reading this row can reconstruct the batch; they
cannot reverse it.

`applied` and `failures` are separate lists rather than one list with a flag. The question asked of a
partial batch is "which ones actually changed", and a reader scanning a flag gets that wrong once and
never notices.

AC3's distinction turned out to have a real subject: a duplicated id is **deduplicated before the
loop**, so it is never attempted a second time — skipped rather than failed — and `processed` silently
disagreed with what the operator submitted. `requested`, `processed` and `duplicates` make the three
numbers tell one story.

#### 🔴 AC4: the guard as specified had two hits and both were wrong

AC4 asked for a guard that _"a claim of the form 'audited by its delegate' is not written where the
delegate has no `recordAudit` call"_. Written as a phrase match over `src/`, it produced two hits:

- this repair's own note, which **quotes** the sentence it removed, and
- `export-schedule.controller.ts` — _"a firing is audited by the run itself"_ — whose very next
  sentence explains that the deliveries are `ExportScheduleRun` **rows** and why those are the better
  history.

**A phrase match cannot tell a claim from an explanation.** So the rule became a census of the shape
instead, and measuring first is what made that possible: **185 audit call sites, 3 without a
`targetId`**, one of them the repository's own signature and one a test. The real population was one
row. An audit row now either carries a `targetId` or declares the metadata field that names its
subjects — and that field must appear in the call.

The phrase rule survives, narrowed to the shape #947 actually had: a deferral written directly above
a row that cannot name its own subjects. That is what let the defect through review — the sentence
read as a reason.

🔴 **And the census's bound is stated in its own header**: it reads source, so it checks the field is
written and not that it is populated. `applied: []` leaves it green — measured by sabotage — while
the three behavioural scenarios all turn red. A bound that is written down is a bound; one a reader
has to discover is a blind spot.

#### The shapes

- **A false comment is an alibi.** The sentence justifying a thin record was itself the reason nobody
  looked: it read as a decision already taken.
- **Measure before choosing the instrument.** The rule as specified would have guarded a phrase; the
  census guards the property, and the census was only obviously right after counting 185 sites to
  find one offender.
- **Say what a guard cannot see, in the guard.** Especially when a behavioural test covers the gap —
  otherwise the next person removes the behavioural test as redundant.

**spec:diff:** no new rows. The audit row is not part of any response.

### 12.26 W7.26 / #831 — the registry could not see the defect it was built for

#### The repair, and the two it found

`PATCH /admin/campaigns/{id}` read an explicit `"startsAt": null` as _not supplied_ while
validating, so clearing a start and pulling the end earlier in one request was refused — naming
`endsAt`, for a constraint the same request had removed. The write path beside it had always been
right (`startsAt === undefined ? {} : { startsAt }`), so one service disagreed with itself about
what `null` meant, and the campaign the operator asked for is one the CREATE path accepts.

Wave 6 built `patchedValue` for exactly this (#819) and repaired five services. It did not repair
this one, and the reason is the whole of this task:

> the sweep matched `?? existing.<column>`, and `campaign-admin.service.ts` writes
> `?? existing?.<column>` — an optional chain, because the stored row is a parameter the create path
> does not supply.

Seven fallbacks in one function, none of them ever put to the question. Widening the binding half of
the matcher — `existing`, `row`, `current`, `stored`, with or without the `?.` — added **21 sites**,
and two more real defects came with them:

1. 🔴 **The campaign's own currency, the same `??` costing the opposite thing.**
   `{ "currencyCode": null }` on a FIXED campaign passed the "a non-percentage sale must name a
   currency" guard **on the stored currency**, and the write then cleared it. 200, and a campaign
   `campaignMatches` compares against the cart's currency and never matches: a sale that applies to
   nothing while the admin list still reads `active: true`. The first defect was a request refused
   for a constraint it had removed; this one is a request accepted into a state nothing can use. One
   operator, both directions.
2. 🔴 **The exemption certificate on `PUT /admin/tax/customers/{userId}/tax-profile`.**
   `{ "taxExempt": true, "exemptionReference": null }` satisfied "an exemption needs a certificate"
   using the certificate the same request was clearing. The guard also read `input.taxExempt`, so
   clearing the reference alone on an already-exempt profile never reached it. Both halves now come
   from the state the request leaves behind.

**The rule taken for a guard on a merged state:** it judges what the request would leave behind, and
it runs only when the request names one of the fields it is about. Refusing an unrelated edit because
the stored row is already in a state this code can no longer create would be a second defect wearing
the repair as a disguise.

#### The two ACs whose wording the code answered differently

**AC2 — "the window check runs against the requested state, _not the merged-with-row state_".** Read
literally that removes the merge, and the merge is correct: a PATCH naming `endsAt` alone must be
judged against the stored start, which is what S4 has pinned since T30.46. What the AC is reaching
for is the case where the two differ — an explicitly nulled field, which is _supplied_ and which the
merge was treating as absent. So the check reads **the state the request leaves behind**: merged
where the request said nothing, and the request's own value, `null` included, where it did. S9 holds
the other direction with three inverted windows, one of them inverted by the request alone.

**AC3 — "the campaign surface is added to the registry with its row".** It could not be, and the
reason is the finding: a repaired site has nothing left to excuse and is not listed at all. What the
registry gained is the widened matcher that can _see_ this service, plus rows for the four
fallbacks here that stay — `discountKind`, `value`, `scope`, `targets`, none of them nullable in
`campaignProps`. The three that were the defect are `patchedValue` and silent.

#### 🔴 The instrument under all of it: a comment could open a comment

`withoutComments` — the stripper **sixteen** test files shared in one spelling or another — was two
`replace` passes with the BLOCK pass first. So a slash-star written inside a line comment or a string
opened a comment nobody opened, and everything up to the next star-slash left the sweep.

Measured, before deciding anything: **three files and 124 lines of `src/`**, the largest being the
whole body of `updateRedirect` — 33 code lines, a `prisma.redirect.findUnique`, a
`prisma.redirect.update` and an audit call — invisible because a comment two lines above says _an
exact rule edited into `/old/` + star_. Every rule sharing the helper was blind to the same lines,
and a rule that cannot see a line reports it clean.

Swapping the two passes does not fix it: a `//` inside a string then eats the rest of its line, and
`src/` is full of URLs. It is a scanner now, tracking the three contexts in which a `/` is not a
comment — a quoted string, a template literal including its `${…}` substitutions, and a regular
expression literal — with `test/unit/without-comments.test.ts` holding the cases and a positive
control proving the old strip loses exactly that code.

All sixteen call sites now use it, and a guard refuses the two-pass idiom anywhere under `test/`, so
the next person cannot re-introduce it by copying a neighbour — which is how sixteen files came to
share one blind spot in the first place. **Every rule was re-run: 246 files, 2 497 tests, no new
finding.** The 124 lines were hiding nothing; the point is that nobody could have said so before.

#### The pre-filter, and the third widening

The sweep skipped a file unless it contained `?? existing.` literally, while the pattern it guards
allows a parenthesis and any whitespace after the operator. `timeline.service.ts` writes
`?? (row.message ? … : null)`: the pattern matched it and the filter in front refused to hand it
over. The filter is `??` alone now, and loosening it found that site immediately. **A cheap filter
that can hide a site is not a cheap filter.**

#### The shapes

- 🔴 **A guard's matcher is a claim about spelling, and spelling is not the defect.** Wave 6's
  registry was green while carrying the exact bug it was written for, in a service whose only sin was
  an optional chain. The widening is measured in both directions: 21 sites added, two of them real.
- **The blind spot was in the instrument, not the rule.** Sixteen files asked a good question of a
  source they could not fully see. Fixing the sixteen rules would have been sixteen repairs of the
  same defect; there is one stripper now, and a guard that keeps it one.
- **Enumerate, then say what enumerating costs.** Four binding names rather than "any identifier",
  because `a ?? b.c` is ordinary and a wall of "not a patch merge" rows is how a registry stops being
  read. The price — a fifth name is invisible — is written where a reader adding one will be standing.

**spec:diff:** no new rows. Both repairs change which requests are refused, not what any response
declares; the four rows are in `docs/api-versioning.md`.
