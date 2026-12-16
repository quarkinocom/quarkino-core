# Wave 8 — content, i18n, SEO and notifications

Branch `wave8/content-notifications`, based on `origin/main` at the wave-7 merge (`8fe42eb3`).
Breakdown: [`docs/milestones/wave8-content-notifications.md`](../milestones/wave8-content-notifications.md)
— 32 tasks, 44 issues, 17 owner decisions, all 17 decided and recorded.

**Status:** complete. 37 commits · 44 issues closed · 32 rows in `docs/api-versioning.md`.

## Commits

| #   | Task  | Commit     | Closes             | What                                                                       |
| --- | ----- | ---------- | ------------------ | -------------------------------------------------------------------------- |
| 0   | —     | `3003fca9` | —                  | the wave-8 breakdown                                                       |
| 1   | W8.1  | `5967a9ea` | #918 🔒            | a stored credential is not usable against a destination that moved         |
| 2   | W8.2  | `f98c03c5` | #906 🔒            | a credential may not be stored in the bag that is served in the clear      |
| 3   | W8.3  | `fa5593e9` | #1092 · #1041 🔒   | an asset and a member are checked for ownership and for life               |
| 4   | W8.4  | `81da853f` | #935 · #958        | what a write invalidates, derived instead of remembered                    |
| 5   | W8.5  | `dc83f440` | #962 · #974 · #873 | a refusal's message names the thing it refused                             |
| 6   | W8.6  | `839792e5` | #1100 · #997       | fifty message keys nothing can produce, deleted; nine that were never dead |
| 7   | W8.7  | `6ce09e61` | #886               | the public spec sheet serves the form's own name, in the locale asked for  |
| 8   | W8.8  | `b7f30eab` | #993               | `staleOnly` works on its own, and its refusals say which case you are in   |
| 9   | W8.9  | `559d0c6c` | #948               | an hreflang set that names itself, and one URL that is not two             |
| 10  | W8.10 | `5732459f` | #950               | robots advertises a sitemap that exists                                    |
| 11  | W8.11 | `a1cde30f` | #861               | a publication date that records the publication                            |
| 12  | W8.12 | `54ea1ae1` | #1007 · #1008      | the short-link guard asks about the key, and the search finds the code     |
| 13  | W8.13 | `90b5b5d3` | #931               | a test send goes through the switches it is testing                        |
| 14  | W8.14 | `98106c96` | #919               | the channel guard protects the last reachable channel, not the flagged one |
| 15  | W8.15 | `1fe57ca1` | #934               | a template's stored pattern survives an edit                               |
| 16  | W8.16 | `95ac3884` | #917 · #915        | a provider failure answers a class, and a reply says whether it arrived    |
| 17  | W8.17 | `2a3be420` | #1002 · #920       | a provider is judged against the registry for its own purpose              |
| 18  | W8.18 | `ad44233c` | #996               | a duplicate mints every name from one transaction-visible list             |
| 19  | W8.19 | `80e2563f` | #858               | a soft-deleted entry releases its slug and its url key                     |
| 20  | W8.20 | `947251b7` | #933               | a saved search can hold the filters its surface declares                   |
| 21  | W8.21 | `6dc46263` | #985               | a glossary write that changes nothing leaves the revision alone            |
| 22  | W8.22 | `81bc1893` | #1088 · #1089      | a field's position is assigned, and a lossless widening is allowed         |
| 23  | W8.23 | `bd0f562e` | #1090              | an import preview survives one unwritable row                              |
| 24  | W8.24 | `a86ecf4d` | #899 · #901        | one display switch, one answer, and a spam mask that holds                 |
| 25  | W8.25 | `1ff06a51` | #900 · #916        | a total counts what the page shows                                         |
| 26  | W8.26 | `d666fb6d` | #926               | an unpublished form is unpublished on every surface                        |
| 27  | W8.26 | `2eeaa970` | —                  | the write path refuses a form unpublished mid-flight                       |
| 28  | W8.27 | `b4687541` | #960               | a reply past the configured depth is refused, not stored and hidden        |
| 29  | W8.28 | `28ff22a1` | #849               | submission columns are the union of what was answered                      |
| 30  | W8.29 | `0e9b265d` | #888               | a case moved backwards can be answered                                     |
| 31  | W8.30 | `c4f5126c` | #927               | a single-use grant is spent when the file is served                        |
| 32  | W8.30 | `0710eb45` | —                  | force the interleaving the single-use race depends on                      |
| 33  | W8.31 | `79044741` | #1000 · #1001      | accept writes where the action says, and the per-action gate is reachable  |
| 34  | W8.32 | `93dd3701` | #1099              | a content-type config rejection names the field it failed at               |
| 35  | —     | `d43ad9ff` | —                  | rewrite the two scenarios their own repairs had already falsified          |
| 36  | —     | `8d939b3d` | —                  | follow the config refusal to its new envelope                              |

## Key changes

**W8.1 · #918 🔒 — the credential-replay path on a notification channel.** `PATCH` on a channel
would change `host` while keeping the stored SMTP password, and the next `/verify` presented that
password to the operator's chosen server. Fixed as a **provider declaration** rather than an endpoint
check: `ChannelConfigField.scopesSecret` on SMTP `host`/`user` and Twilio `accountSid`, and a write
that moves a scoped field without re-supplying a held secret is a `422` naming both. Two load-time
registry rules keep it honest — a field may not be both a secret and the scope of one, and every
shipped provider holding a secret must scope its endpoint-shaped fields, by name, at boot. `port` is
deliberately not scoped. §6.1 option A; option C (an outbound allowlist) is **IDEA-8.1**, and the
bound — _this does not make the egress safe_ — is stated in the type, the row and the scenario.

**W8.2 · #906 🔒 — the plaintext bag beside the encrypted one.** `settings` is stored and returned
verbatim beside a `credentials` blob that is boxed and masked; nothing said which of the two a new
key belongs in. A shared guard refuses a key whose NAME reads as a credential — `key`, `secret`,
`token`, `password`, any case, at any depth, arrays included — with every offender named in one
`422`. §6.2 option A, and the census AC5 demanded ran first: no stored row and no settings key this
repository reads matches, so the exemption set ships empty.

**W8.3 · #1092 · #1041 🔒 — two writes that resolved a foreign row and asked less about it than the
surface implies.** An avatar could be **any** IMAGE asset in the instance; it must now be one the
caller uploaded or one that is not private (§6.3 option B — deliberately not the `asset-intent` rule,
which would refuse the ordinary case of picking from a library). A collection accepted a
soft-deleted, scrubbed **user** as a member — a fresh personal-data row about a person whose erasure
had already run — and a term in a retired taxonomy; all three member types now share **one** liveness
rule, and it is the liveness half of the predicate the public read pages by. An unknown or dead member
is a `422` naming `memberId` (§1: the value is in the body), where it was a 404.

**W8.4 · #935 · #958 — an invalidation that is remembered rather than derived.** Fifteen cache
modules, one dependency model, fourteen hand-maintained bust lists. The census found **five** writes
that had forgotten one — the two reported plus both organisation-override paths on a setting, an
operator's reply, a term delete and both halves of the content-type field attach. Three fail-closed
rules now cover the three shapes (busts nothing · busts one cache and misses a second · busts nothing
inside a module that busts the page cache), each reddening under its own sabotage and naming the
site. #935's second half — the delete guard and the orphan report asking different questions about
the same asset — is one question now, and the refusal's number and the `/usages` list are read from
one call.

**W8.5 · #962 · #974 · #873 — a refusal that is not true of the request.** A cancelled order was told
it had been dispatched (the reason is derived from the state's own `category`/`fulfilled` now, so an
invented state gets a true sentence); an unknown filter SURFACE was reported with the wrong-filter
message, naming the query parameter as if it were a filter. #974's premise was **stale** — it was
fixed on 2026-09-13 and the code says so — so its deliverable is the rule. Two of them, per §6.5
option B: a static one over every throw site, and a rendered one inside `expectError`, which runs on
every refusal the whole endpoint suite asserts. The static rule found **five** unbound placeholders
nobody had reported.

**W8.16–W8.21 · the notification and content half.** A provider failure stopped quoting the
provider's own words back at an operator and answers a CLASS instead — auth, rate, transport,
recipient — with the reply saying whether the message arrived (#917 · #915). An automation provider
is judged against the registry for the purpose it is being configured FOR, so an SMS provider can no
longer be attached to an email lane (#1002 · #920). Duplicating an entry with a subtree stopped
answering 500: every name is minted from one list read inside the transaction, so siblings created in
the same duplicate see each other (#996). A soft-deleted entry releases its slug and its URL key
(#858). A saved search may hold the filters its own surface declares, which it could not (#933). An
empty glossary PATCH no longer discards the translation memory (#985).

**W8.22–W8.25 · the write path and the list contract.** A field's position is ASSIGNED rather than
inherited from whatever the array happened to hold, and a lossless type widening is allowed where it
was refused (#1088 · #1089). An import preview survives one unwritable row — per-row isolation by
SAVEPOINT, because a `try` inside one transaction is not isolation, and the row failure names whether
the database refused the write or a service did (#1090). One UGC display switch answers one way on
every surface, and the spam mask holds: an author's own SPAM post is masked to what a CLEAN post in
THIS configuration would have been, which is the only masking that closes the oracle under both
moderation modes (#899 · #901). A list total counts what the page shows (#900 · #916), with a
registry pairing every list+count in the tree by model.

**W8.26–W8.29 · forms, threads, exports and cases.** An unpublished form is unpublished on every
surface, including the case write path that had been reading it through a different door (#926). A
UGC reply past the configured depth is refused rather than stored and hidden (#960). An export's
columns are the union of what was ANSWERED, so detaching a field relabels its column instead of
emptying it (#849). A case moved backwards — to `awaits_customer` — can be answered, which it could
not (#888).

**W8.30–W8.32 · the last three.** A single-use download grant is spent when the file is SERVED, not
when the gate is passed, so a reader whose file was quarantined between the form and the click keeps
their link (#927). The two assist actions that could not be accepted now write where the action says
— the `seo` COLUMN and a real term assignment, not a string in `data` — and the blanket
`content.*.edit` hook in front of the per-action capability check is gone from the two routes that
have one (#1000 · #1001). And a content-TYPE config rejection names the field it failed at: 422
`VALIDATION_FAILED` with `details.fields` carrying a path that reaches inside arrays, every offending
section at once, which is the half wave 7's #833 deliberately left behind (#1099).

## Things found that nobody reported

- **The scenario mocks the provider registry**, and the hand-copied `configFields` predated the new
  declaration, so the first run of the finished code was green for the wrong reason. Fixed on the
  mock **and** by a drift guard comparing it to `vi.importActual` of the real provider — which then
  reported the mock had also been missing `replyTo` for some time.
- **The issue named one model; the schema named three.** `PaymentMethod` and `AutomationProvider`
  hold the same pair of columns as `ShippingCarrier` and had the same defect. Found by deriving the
  population from `prisma/schema.prisma` rather than fixing what the issue reported; all three are
  guarded, and a fourth such model fails the census by name.
- **A registry that encodes "is this checked" as "does it call MY helper".** Closing #1092 with a
  rule that is not the shared one broke `asset-reference-guard.test.ts`'s definition of `guarded`.
  A row now names its rule and the assertion checks the site calls that — stronger than the string
  it replaced — plus one assertion that the shared rule still has a site.
- **The affected-suites run is not the gate.** Four tasks landed green on every suite they touched;
  the fifth task's full run found five failures they had left in the cross-cutting registries —
  a line-number-pinned exemption, an unscoped repository read, four routes throwing an undeclared
  422, and one stale status assertion. Written up in the lane contract: a registry's population is
  the whole tree, so it is affected by every change by construction.
- **Five unbound `{placeholder}`s**, each one a brace an operator would have been shown — a layout
  block type, a nesting depth, an upload policy key, an order-desk reference and an order-state key.
- **A branch is not a function.** `updateSettingForAdmin`'s organisation-override branch returns
  early, so a function-level reading of "does this write bust" saw the calls below it and called the
  write covered. Both override paths had been silent.
- **The delete guard and the orphan report had been asking different questions** about the same
  asset for as long as both have existed — one counted `Attachment` rows, the other five declared
  relations. Neither was wrong about itself.
- **A consistency check is blind to a question answered consistently wrong.** Wave 7's
  `named-reference-answers` rule asserts one error class per message key, so
  `collection.member_not_found` passed every run while being a 404 at every site for a value that
  comes from the request body. Filed as IDEA-8.6; the general form is in the lane contract.
- **A census enumerating a set an earlier test empties.** `registry.test.ts` unregisters
  `EMAIL_SMTP` and restored a **stub wearing the type**: the registry's shape back, its content gone.
  The `finally` now restores the real provider, and the census reads the provider modules instead of
  the mutable registry, with a companion rule that fails when a provider file ships that the census
  does not name. Written up as a new disguise of §4a-septvicies in the lane contract.
- **A detector that saw one of the two spellings a convention permits.** The reachability rule
  derived dynamic prefixes as `` `<prefix>.${ `` and missed `` `<prefix>_${ ``, so nine LIVE refusals
  — three `collection.arrangement_*`, four `tax.vat_id_*`, two `report.drill_through_*` — sat on a
  list whose documented default is _delete_. #1100's own text nominates one of them as a candidate
  for wiring; it is thrown on every malformed reorder.
- **A doc comment counted as a producer.** The same rule read sources with comments, so
  `transfer.saved_view_not_yours` survived on two comments that were both wrong about it. Comments
  are stripped now; that surfaced exactly one more key, which bounds the blindness.
- **A third wrong comment, same shape as #997's two.** `order-cancel.service.ts` claimed the
  withdrawal refusals "keep the same keys — a contract test asserts both". They do not: M40 T40.1f
  moved them to `claim.window_closed` / `claim.not_delivered`, which is how two of the fifty came to
  exist. Corrected in the same commit.
- **Seven more entity types stored and read by nothing.** `TRANSLATABLE`'s own header says a new
  entry needs "+ wiring its read path", and nothing checked it: `shippingZone`, `taxClass`, `taxZone`,
  `orderState`, `customerGroup`, `priceList`, `campaign`. #886 was the eighth. Filed as
  [#1101](https://gitlab.example.com/quarkino/themes/quarkino-core/-/issues/1101), declared in the new
  rule with a reason each. The naive count was nine — a seam called with a CONSTANT and a translation
  QUERIED rather than rendered are both readers, and both would have been a false accusation.

- **A coupling that inverted the rule it enforced.** `force` guards against overwriting a person's
  work; `staleOnly` operates only on fields "a machine wrote and no person has touched". The one
  operation that provably cannot overwrite somebody's work was the only one that required the flag
  guarding against it — so #993's coupling was dropped rather than documented.

- **Every multi-locale entry emitted an hreflang set the protocol rejects.** Self was excluded by
  construction on both surfaces — `if (sister.locale !== row.locale)` in the sitemap contributor and
  `id: { not: entry.id }` in the canonical service. Google's rule is that a set names all versions
  including itself and is reciprocal; a set naming only the others is "no return tags". That half of
  #948 has nothing to do with shared slugs and affected every instance with more than one locale.
- **The dedup the issue blames was right.** Keying it by locale would let the sitemap list one `<loc>`
  twice. The repair belongs where the sister group is known, so `assemble.ts` is untouched.

- **A test that pinned the defect.** `seo-sitemap.test.ts` asserted `sitemapUrl` **is**
  `http://localhost:3000/sitemap.xml` — the value that 404s. Written from the code rather than from
  what a crawler needs, it made the repair arrive as a test failure.

- **A guard that covered only the case the create already refuses.** The short-link entropy
  re-check read `row.isManual`, which is false for every GENERATED key — the exact case its own
  comment describes. It now asks about the key's entropy rather than about who chose it, which also
  lets the safe case through: a link minted while the entry was a draft may be repointed freely.
- **A third door to the same state, filed as
  [#1102](https://gitlab.example.com/quarkino/themes/quarkino-core/-/issues/1102).** Unpublishing the
  target entry puts a short key in front of unpublished content by a route this task does not close.
  Bounded — the resolver refuses a non-published target with the same `null` as a key that never
  existed — so what a guesser gains is the moment of publication.

- **The guard that exists is not evidence the others do.** The test-send endpoint read
  `channel.isActive` and neither `event.isEnabled` nor the route's — so a reviewer seeing the third
  switch a few lines down would reasonably read it as "the switches are checked here". All three are
  enumerated now, and the answer names which one stopped the send.

- **A guard one PATCH away from nothing.** The channel delete guard read `isDefault`, and PATCH
  clears a flag: demote, then delete. It reads reachability now — which enabled events would lose
  every channel they can reach — computed from the send's own resolution rather than a second
  opinion. The old `isDefault` refusal also refused the HARMLESS case and allowed the harmful one.
- **Delete and deactivate leave different states behind.** The route FK is `onDelete: SetNull`, so a
  delete UNBINDS the step and a deactivate does not. Simulating both as "absent" refused a delete
  that was safe.

- **A repair that refused the edit it exists to allow.** Validating the RESOLVED pattern rather than
  the supplied one reads as thorough and refuses a subject-only PUT on a row carrying a pattern,
  about a value the caller never sent. A carry-forward is not a submission.
- **The `patch-null-clears` registry caught the repair's own new fallback**, which is what the DoD
  meant by consulting it: `patternArgs` is declared with its reason, `patternRef` uses `patchedValue`.

- **A per-row `try` inside one transaction is not per-row isolation.** The import preview's
  row loop caught its own failures and carried on, but a failed statement had already poisoned the
  transaction, so every subsequent row failed too — and the preview reported them as data problems.
  SAVEPOINT per row, and the failure classified by probing the transaction rather than by reading
  the error's CLASS, which cannot tell you what the database did.
- **A mask is only a mask against what it claims to be.** Masking an author's own SPAM post to a
  hard-coded `PENDING` closes the oracle under `manual` moderation and opens its mirror image under
  `auto`, where a clean post is `APPROVED` and not editable — so the spam post would have been the
  only editable one. The mask now asks what a clean post in THIS configuration would have been.
- **A registry flagged a false positive, and reading the code first was the repair.** The
  list-total rule reported `activity-feed.service.ts`; the service was right and the rule truncated
  a `where` at its first comma and compared every count to the block's FIRST list. Fixed by pairing
  per model with a brace-aware scanner — not by "fixing" the code.
- **Four pieces of drift the same registries then caught**, including a bounded read moved into a
  helper that blinded the parent-scope guard reading it, and a stale exemption for a function that
  had been repaired.
- **My own repair put a 404 in reach of a validator.** Raising `NotFoundError` inside
  `getCaseFormFields` made it reachable from `validateCaseData`, which builds field errors. Split
  into three return values so each caller names its own refusal — caught by the registry the
  previous wave's #859 left behind.
- **A concurrency test that was green for the wrong reason.** The single-use download race passed
  with the guard removed. Measured directly: under sabotage the two HTTP requests answer `[200, 200]`
  — the race is real but flaky at the HTTP layer, failing 3 runs in 5. Rewritten to force the
  interleaving at the service level, where it fails 5 in 5.
- **Removing a blanket gate uncovered a route with no specific one.** `discard` carried the same
  `content.*.edit` hook and has no per-action check — it takes a `usageId`. Its hook stays, the
  asymmetry is written beside it, and the consequence is filed as
  [#1105](https://gitlab.example.com/quarkino/themes/quarkino-core/-/issues/1105).
- **A refactor emptied a registry, and it had happened before.** Funnelling 57 throws through a
  local `refuse(path, messageKey, params)` removed all 57 from `message-params-bound`'s population
  in one commit — and three modules were already in that state, because wave 7's #833 did the same
  thing to the same rule and nothing said so. The rule now recognises a keyed helper from its
  DECLARATION and pins the modules by name.
- **Eight refusals were shipping a brace to the panel.** `details.fields` values are localised with
  the ERROR's params, so a field whose reason interpolates something the banner never mentions
  reaches the reader as `Currency "{code}" was not found.` Neither half of the #974 guard could see
  it. Both now check the field map, and the static half found the sites nothing renders.
- **Two source files were invisible to grep.** A raw NUL used as a composite-key separator makes
  `file(1)` report a source as `data`, and grep then skips it in silence — with **no invocation of
  grep that reports the skip**: `grep -rIL ''` and `grep -rlP '\x00'` both come back empty. The CLI
  sweep looking for exactly this task's defect walked past one of them twice.
- **Two scenarios recorded a defect their own repair had already fixed.** Both were written as
  "TODAY it behaves like this", one with a note saying what to change when the issue closed, and
  both survived the task that closed it. They were red in the full suite and green in every
  targeted run — which is the argument for the wave-closing gate.

## Verification

Per task, not only at the end. W8.1: `typecheck` · `lint` · `format:check` · the three `gen:*:check`
· 42 endpoint tests (`notification-channels`) · 14 registry tests · four sabotages, each reddening a
named assertion and restored. W8.2: 152 tests across four suites; a no-op guard reddens all **13**
new assertions and nothing else; the census rules each redden under their own sabotage. W8.3: 56
tests across two suites plus the asset registry; three sabotages — the avatar predicate, the user
liveness check and the taxonomy half of the term check — each reddening a named scenario. W8.4: 250
tests across twelve suites; two previously-skipped scenarios flipped rather than weakened; five
sabotages — one per rule, plus both behavioural fixes — each reddening a named assertion. W8.5: the
**full** suite, 14 794 tests; the static params rule reproduces #974 under sabotage, naming file, key
and placeholder. W8.6: the reachability rule plus the catalogue parity test, sabotaged in three
steps — a dead key is named, **a key named only by a doc comment is still named** (green before this
change), a key named by a real literal passes — and the fifty deletions cross-checked against the
live dev database (70 text columns, 0 hits) before they were made. W8.7: 679 tests across 72 files;
the new reader rule reddens naming `specForm` when the reader is removed, and so does the endpoint
scenario — the rule and the behaviour are sabotaged separately because a rule that only passes when
the feature works is not a rule. W8.8: 503 tests across 70 files; a skipped scenario carrying the
expected answer is flipped, not weakened, and restoring the coupling reddens it. W8.9: 526 tests
across 72 files; three clauses sabotaged independently on the sitemap side and two on the canonical
side, each reddening a named assertion — after two first-attempt sabotages stayed green and had to be
re-aimed, which is what found a dead clause and, through it, a real `x-default` bug. W8.10: 505
tests across 71 files; restoring the old robots value reproduces the incident verbatim —
`robots advertises http://localhost:3000/sitemap.xml: expected 404 to be 200`. W8.11: 534 tests
across 73 files; a third skipped scenario flipped, and the scheduled path asserted through the
repository directly so what is pinned is the rule rather than the query that stops short of it.
W8.12: 568 tests across 74 files; three clauses sabotaged separately, each reddening its own test,
and AC4 answered by EXPLAIN rather than by argument — `LIKE` and `ILIKE` produce the same plan at the
same cost, so no migration is owed. W8.13: 527 tests across 74 files; every test-send scenario counts
the PROVIDER CALL and reads the body second, because the two failures that endpoint can have — a body
saying sent while nothing was, and one saying blocked while something was — are both invisible from
the body. W8.14: 549 tests across 73 files; three clauses sabotaged separately — the flag guard, the
deactivate door, and the SetNull modelling — each reddening its own scenario. W8.15: 490 tests across 74 files; the controller and the write
sabotaged separately, and one planned scenario found UNREACHABLE — the `patternArgs` guard needs an
SMS kind and no declared event declares an SMS channel — so it was removed with the reason recorded
rather than left as a skip with a misleading name.

W8.16–W8.31 continued the same shape, per task: the affected suites plus every registry, each repair
sabotaged separately and restored with `git checkout --`, and a sabotage that stays green treated as
information rather than as a pass. W8.23 measured two probes before choosing SAVEPOINT over a
per-row transaction. W8.25 surveyed all 38 list+count pairs before writing the rule that polices
them. W8.28 checked whether the frozen export fixture actually MOVES before unfreezing it — it does
not, so nothing was unfrozen. W8.30 measured the concurrent codes directly (`[200, 200]`) rather
than trusting a green test. W8.32 answered AC4 before the repair, as the AC required.

**Wave close:** the full ten-command gate. `typecheck` · `lint` · `build` · `format:check` ·
`gen:inventory:check` · `gen:bundles:check` · `gen:collection:check` · `gen:index:check` all pass;
`spec:diff` fails **by design** on the documented BREAKING rows below. Full suite: **14 900 tests
across 1 128 files**, 18 skipped. 755 endpoints, 755 with a scenario document, 755 with a test —
`gen:inventory:check` is in the gate, so that is a lock rather than a claim.

## Breaking changes

`docs/api-versioning.md` carries **32 wave-8 rows**, one per task, each naming the endpoint, the
state, the old answer and the new one — and each ending with the same line: **a client exists? No.**
As of 2026-09-20 nothing consumes this API.

**`spec:diff` fails the gate by design**, and on exactly four rows — the removal of
`replies[].emailedAt` from the four submission-detail responses (W8.16, #917 · #915). It was a
timestamp claiming a delivery the system could not know about; §6.11 weighed three answers and took
the removal, and the row explains why it could not be additive: keeping `emailedAt` beside
`queuedAt` would leave the field that lies in the response as the one a client already reads.

It also reports 42 additive changes and 4 it declines to classify — the three assist routes whose
capability gating changed and the translate route. Reviewed by hand: all four are request/response
documents gaining a status or a property, none removes or retypes anything. A green `spec:diff` was
never the goal; a documented row was.

Grouped by what actually changes for a caller:

| Shape of change                                      | Tasks                                                                |
| ---------------------------------------------------- | -------------------------------------------------------------------- |
| a write that used to succeed now refuses             | W8.1 (`200 → 422`), W8.2 (same, three surfaces), W8.11, W8.12, W8.27 |
| a refusal moves to the envelope that names the field | W8.3, W8.15, W8.32 (`400 → 422` + `details.fields`)                  |
| a refusal becomes an acceptance                      | W8.8, W8.29, W8.31                                                   |
| a status changes on an existing refusal              | W8.4 (`204 → 409`), W8.14 (both directions)                          |
| a VALUE changes, no shape does                       | W8.5, W8.9, W8.10, W8.16, W8.18, W8.21, W8.25, W8.28                 |
| additive only                                        | W8.6, W8.7, W8.13, W8.17, W8.20, W8.22, W8.23, W8.24, W8.26, W8.30   |

**The MR carries the `breaking-change` label.** Applied deliberately: every BREAKING row was read,
each was checked for whether it could be made additive instead, the row was written in
`docs/api-versioning.md` before the label went on, and the "a client exists?" question is answered
in each.

## Security 🔒

Four tasks are security repairs and are marked 🔒 in the table above.

- **W8.1 · #918** — a stored SMTP/Twilio credential could be replayed against a destination the
  operator had just changed: two requests, and somebody who cannot READ the password makes the
  instance offer it to a relay they control. Closed as a provider DECLARATION (`scopesSecret`), with
  two load-time registry rules. The bound is stated rather than implied: this closes the credential
  path, not the egress path — an outbound allowlist is IDEA-8.1.
- **W8.2 · #906** — a credential stored in the `settings` bag, which is served back verbatim beside
  the encrypted `credentials` blob. Refused by NAME shape at any depth, with the census run first.
- **W8.3 · #1092 · #1041** — an avatar could be any image in the instance; and a collection could
  take a soft-deleted, scrubbed user as a member, creating fresh personal data about somebody whose
  erasure had already run.
- **W8.31 · #1001** — not an escalation but its mirror: a blanket capability hook made the
  per-action check unreachable, so the repair had to prove the inner gate exists on every route it
  was removed from. It does not on `discard`, so the hook stays there and the gap is filed.

No new environment variable, no new secret, no change to authentication. W8.32 changes the STATUS of
refusals a client already received.

## Reviewer guide

Start here:

1. **`src/models/content/content-relations.config.ts`** and
   **`src/services/content/content-type-admin.service.ts`** — the shape half and the referential
   half of the last task, and the clearest example of the wave's recurring shape: one question
   answered two ways by two functions that never met.
2. **`test/endpoint/_meta/`** — 71 files, and the wave added to several. These are where a repair
   becomes a rule; `message-params-bound.test.ts` is worth reading for what happens when a refactor
   silently empties one.
3. **`docs/milestones/lane-contract.md`** — the catalogue of guards that were green for the wrong
   reason. Twenty-odd entries were added this wave, each with its incident.

## Migrations & ops

**None.** No Prisma migration, no backfill script, no configuration change, no new environment
variable. Everything in this wave is application code, tests and documentation.

## Refs

Closes #849 · #858 · #861 · #873 · #886 · #888 · #899 · #900 · #901 · #906 · #915 · #916 · #917 ·
#918 · #919 · #920 · #926 · #927 · #931 · #933 · #934 · #935 · #948 · #950 · #958 · #960 · #962 ·
#974 · #985 · #993 · #996 · #997 · #1000 · #1001 · #1002 · #1007 · #1008 · #1041 · #1088 · #1089 ·
#1090 · #1092 · #1099 · #1100

Filed during the wave, not fixed here: #1101, #1102, #1104, #1105. Breakdown:
`docs/milestones/wave8-content-notifications.md`.

## Checklist

- [x] All ACs met / DoD passed
- [x] Green gate — `typecheck` · `lint` · `build` · `format:check` · four `gen:*:check` · full test
      suite. `spec:diff` fails by design; every breaking row is written up.
- [x] Docs + OpenAPI + lane contract updated
- [x] No AI attribution anywhere — commits, code, comments, issues, this body. The author is the
      owner.
