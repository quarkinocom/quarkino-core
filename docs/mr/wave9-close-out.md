# Wave 9 — the close-out

Branch `wave9/close-out`, based on `origin/main` at the wave-8 merge (`5574e759`).
Breakdown: [`docs/milestones/wave9-the-close-out.md`](../milestones/wave9-the-close-out.md). Every
open issue the wave-9 plan held was read against the code and sized, from the last `critical` down
to the M30 epics.

**Status:** complete. 98 commits before this document · **71 issues closed** by commit message ·
10 migrations · 244 rows added to `docs/api-versioning.md` · `breaking-change`.

## Summary

Wave 9 closes the boundary. It opened with the last `critical` in the tracker, #957, and 8 of the 11
remaining highs, every one of them a place where somebody reaches or leaks what they should not.
Verifying the breakdown against the code found **eight more** tenant-isolation defects of the same
shape (#1110–#1117, four of them `critical`). They were proved at runtime with two organisations,
fixed, and pinned by the censuses that now cover the whole class.

The three issues that were blocked on an **owner decision** (#957, #1006, #1076) were decided with
product and technical reasoning under the standing instruction, then built. The rest of the wave is
the platform and tooling backlog (the gate is now eleven commands), then the parked P3 items: the
restore surface, the stock-ledger import, report freshness, the commerce performance pass, and the
typed-client spike. M30 closes with its last bundle.

## Commits

| #   | Commit     | Closes      | What                                                                                                                 |
| --- | ---------- | ----------- | -------------------------------------------------------------------------------------------------------------------- |
| 1   | `80d099ed` | —           | docs(wave9): every open issue, read against the code and sized                                                       |
| 2   | `e2b65d4d` | #955 · #813 | fix(exports): one place builds a CSV, and it neutralises                                                             |
| 3   | `cb21e5c9` | #893        | fix(cases): deleting a case document deletes the document                                                            |
| 4   | `cb005312` | #1034       | fix(uploads): the signature is checked before the body is read                                                       |
| 5   | `c97c5174` | —           | test(uploads): an untouchable stream, written as an iterator                                                         |
| 6   | `c41110f3` | #812        | fix(settings): the overridable set is read from every seed file, not one                                             |
| 7   | `a038a567` | #810        | fix(settings): the public boundary is a declared list, not a writable column                                         |
| 8   | `d946f47f` | #811        | fix(settings): a secret edited in the settings form stays a secret                                                   |
| 9   | `13ceb5c9` | #814        | fix(audit): a file of personal data leaves a record behind                                                           |
| 10  | `91ea6b7a` | #815        | test(conformance): a response schema may not declare credential material                                             |
| 11  | `318bdf57` | —           | fix(cases): a file another record still needs does not fail the delete                                               |
| 12  | `e7ccb51e` | #1093       | fix(shipping): a reference may not point from a wider scope into a narrower one                                      |
| 13  | `c3ee44d8` | #1091       | fix(payments): the receipt has a door of its own, and only that door's files                                         |
| 14  | `7e8da2f7` | #839        | fix(coupons): switching the feature off stops the discounting                                                        |
| 15  | `b6addc63` | —           | test(meta): spending a receipt's upload intent busts nothing, and says why                                           |
| 16  | `5b3209fc` | #1097       | fix(authz): a route's organisation reach comes from the permission it gates on                                       |
| 17  | `e4479b11` | #971        | fix(organizations): a key, once used, belongs to that organisation for ever                                          |
| 18  | `dd6838d8` | #970        | fix(organizations): deleting a tenant is deliberate, and its audit log outlives it                                   |
| 19  | `2dd65825` | #1086       | fix(account): a phone number is proved before it signs anyone in                                                     |
| 20  | `22fc93c9` | #989        | fix(authz): a role can grant a scope, and every route asks in the right vocabulary                                   |
| 21  | `02029008` | —           | test(account): the three pins the phone change moved, found by the full gate                                         |
| 22  | `83755a12` | —           | test(meta): two censuses learn the forms #989 introduced                                                             |
| 23  | `1fea884f` | —           | test(roles): a scope survives the role API, a scope change, and the cache                                            |
| 24  | `50183e7c` | #1065       | test(meta): an exempt read an operator can reach says how the operator is kept in                                    |
| 25  | `d084440b` | #1110       | fix(orders): the money routes under an order resolve it in the caller's organisation                                 |
| 26  | `f5349a20` | #1111       | fix(media): an asset by id is read in the organisation the operator acts in                                          |
| 27  | `c6fbaaf0` | #1114       | fix(cases): an operator reaches the documents of their own organisation's cases                                      |
| 28  | `24a557d6` | #1115       | fix(orders): a product named at the desk belongs to the order's organisation                                         |
| 29  | `6cb7392d` | #1113       | fix(audit): a tenant reads its own audit log, and the instance still reads all of it                                 |
| 30  | `e1a21df3` | #1116       | fix(authz): the permission explainer answers only for organisations the caller may see                               |
| 31  | `b247a564` | #1117       | fix(forms): the panel describes its own organisation's form by slug, not another's                                   |
| 32  | `de7c433b` | #1112       | fix(references): an instance-wide record names the instance's files and forms                                        |
| 33  | `05594c12` | —           | docs: regenerate the endpoint inventory and the issue index                                                          |
| 34  | `b2084053` | —           | test(orders): the #707 desk-draft pin sells the acting organisation's own stock                                      |
| 35  | `ef57acfc` | #1108       | fix(security): the CAPTCHA provider's secret is encrypted at rest                                                    |
| 36  | `1d5ce785` | #1102       | test(short-links): a short key in front of a re-drafted entry is a bound, and pinned as one                          |
| 37  | `8ab65d10` | #807        | fix(dashboard): a widget whose feature is off does not exist at any door                                             |
| 38  | `d020cb13` | #1105       | fix(assist): a discard is gated by the capability of the action that produced the answer                             |
| 39  | `69c86aa4` | #1104       | fix(ugc): a caught post is masked by its own surface's moderation, everywhere                                        |
| 40  | `ec18454f` | #1107       | feat(settings): the settings DTO says whether a key may be published at all                                          |
| 41  | `39bfef3b` | —           | docs(api-versioning): the rows the wave-9 isolation fixes and the CAPTCHA secret owed                                |
| 42  | `234ee942` | #1109       | fix(openapi): the published document defines every schema it references                                              |
| 43  | `4e6ac2e1` | #1101       | fix(i18n): seven translatable types that nothing read — one wired, six removed                                       |
| 44  | `ee8df2ff` | —           | test(authz): re-point the stored-authz exemption the workflow edit moved                                             |
| 45  | `0301d99c` | #1098       | fix(api): a fault in the instance's own configuration is not the caller's error                                      |
| 46  | `1782db2d` | —           | test(api-contract): the two lookup-reached stored refusals point at their issue                                      |
| 47  | `4069a719` | #907        | fix(forms): a lead's status audit records where it came from                                                         |
| 48  | `e8273e5b` | —           | test(i18n): the unread-translations migration deletes exactly the six departed types                                 |
| 49  | `5edf4675` | #1023       | fix(seo): a dismissal made by redirecting a 404 is audited under the path it removed                                 |
| 50  | `db8da7f7` | #1087       | fix(shipping): a converted fee says when its rate was observed, and one that cannot be converted is not offered      |
| 51  | `a753ea47` | —           | test(meta): two source walkers stop reading the scaffold tests' scratch directory                                    |
| 52  | `58101206` | #1044       | fix(retention): a dry-run row predicts what its own job will find, and reports what a cascade takes                  |
| 53  | `49f27691` | —           | fix(retention): the cascade subtraction follows one hop, and a chain is refused at boot                              |
| 54  | `42d825e7` | #1045       | feat(retention): the retention report says what it cannot see, as the dry-run beside it does                         |
| 55  | `8c6ba25c` | #1046       | fix(retention): a run whose count is not on record reads as unknown, not as zero                                     |
| 56  | `d3787999` | #1056       | fix(remarks): a thread asked with a reply's id answers the whole thread                                              |
| 57  | `f8a5056b` | #1057       | docs(remarks): the comment above the author check says what it does, and why                                         |
| 58  | `c363e23b` | —           | fix(shipping): an instance with no currency takes a fee as entered rather than offering nothing                      |
| 59  | `68900975` | —           | test(ugc): the spam mask is asserted against a clean post, not as a fixed "pending"                                  |
| 60  | `87575706` | #1058       | fix(api): a PATCH that names no field is refused, on every route, and a rule holds it there                          |
| 61  | `6f62350d` | —           | test(conformance): the empty-PATCH predicate is pinned on every spelling it reads                                    |
| 62  | `194187db` | #878        | refactor(orders): every customer-facing order read takes its order through the one loader                            |
| 63  | `52f62e00` | —           | test(meta): findOrderById's pinned callers lose the three reads #878 moved to the loader                             |
| 64  | `5e1e63b9` | #1076       | fix(coupons): a code is looked up in its basket's organisation, so another shop's code is an unknown code            |
| 65  | `4e44e8c3` | #957        | fix(ugc): a public profile is moderated by the instance, not by any tenant                                           |
| 66  | `91dc4e99` | #1006       | fix(links): a short link belongs to an organisation; its key stays the instance's                                    |
| 67  | `4737441c` | —           | test(links): the #1006 integration file's content-type helper takes a JSON object                                    |
| 68  | `0bd74512` | #1094       | test(meta): a guard that sweeps a population reports all of it, not its first offender                               |
| 69  | `d7c4bac7` | #1040       | test(history): the tracked-write guard reads its models from the registry, so ClaimItem and Subscription are guarded |
| 70  | `211af72e` | #944        | test(conventions): three single-endpoint suites name their endpoint instead of claiming to be cross-cutting          |
| 71  | `ae2cbc6e` | #1013       | docs(meta): no pinned count restated in prose beside the list that holds it                                          |
| 72  | `a8e3ad43` | #1067       | test(endpoints): the two POST-as-query endpoints prove they write nothing                                            |
| 73  | `19ce6323` | #995        | fix(tooling): issue-status refuses to claim finished work — closed, in review or done                                |
| 74  | `60160cd2` | #1037       | test(conventions): the round-trip rule wants a read-back CALL, not the word prisma, and can see an object            |
| 75  | `d0f4841e` | #748        | fix(ci): a spec:diff false positive has its own label, and must cite its defect                                      |
| 76  | `9fffd5a3` | #749        | feat(gate): a licence step reads the lockfile and each package's own licence file                                    |
| 77  | `8a53abec` | #802        | fix(tooling): milestone documents are checked against the tracker, and issues are matched by task id                 |
| 78  | `00a2c4e2` | #820        | test(tooling): no backtick in an unquoted heredoc, so worktree provisioning stays silent                             |
| 79  | `6aec59cc` | #818        | fix(tooling): remove.sh cleans up a worktree whose directory is already gone                                         |
| 80  | `ad73082d` | —           | test(tooling): remove.sh is run for real against a worktree whose directory is gone                                  |
| 81  | `7b4c2475` | —           | fix(test): the credential-free import scan reads import specifiers, not mentions                                     |
| 82  | `754c7356` | #1096       | fix(api): every unfiltered response node says why, and the fixed ones are declared                                   |
| 83  | `f284bb03` | —           | test(conformance): the open-response walk's $ref resolution has a floor of its own                                   |
| 84  | `412feda8` | #1095       | test(meta): a route declares no status its handler chain cannot answer                                               |
| 85  | `dd67b543` | #880        | fix(tooling): every task issue carries its document's acceptance criteria, and the gate checks it                    |
| 86  | `59147a17` | #1127       | fix(api): six lists apply the filters their querystring declares                                                     |
| 87  | `454a9c45` | #708        | feat(api): every date-ranged list takes dateCalendar                                                                 |
| 88  | `a9f37d94` | #1103       | feat(content): a deleted entry can be listed and put back                                                            |
| 89  | `f1910d30` | —           | fix(content): two restores at once bring an entry back once                                                          |
| 90  | `dd22f8e2` | —           | test(content): the concurrent-restore case holds the row, so it interleaves                                          |
| 91  | `3567750d` | —           | docs(tracker): T30.116 carries the restore criterion its bundle gained                                               |
| 92  | `5dc124de` | #758        | feat(inventory): the stock ledger exports and imports, with its cost                                                 |
| 93  | `a3fb3d9d` | #407        | feat(reports): every answer promises when its figures are from                                                       |
| 94  | `6eec293a` | #11         | perf(commerce): every catalogue sort reads an index, and the VAT report stops parsing whole snapshots                |
| 95  | `9f632ac2` | #13         | docs(api-contract): the panel's client is generated by hey-api, once the document is fit to generate from            |
| 96  | `285e2263` | #1125       | test(profile): the identifier-change bundle asserts what its documents already claimed                               |
| 97  | `143bd800` | —           | style(inventory): the stock-movement import test is formatted                                                        |
| 98  | `f17aa094` | —           | docs(collection): the API collection carries the restore endpoint                                                    |

## Key changes

### The tenant boundary 🔒

- **Found by this wave, proved with two organisations, fixed:**
  - #1110: an operator could take payments against another organisation's order.
  - #1111: another organisation's media could be read, edited and deleted by id.
  - #1114: another organisation's customer identity documents could be downloaded.
  - #1115: the order desk could sell another organisation's product.
  - #1113: a tenant could read every organisation's audit log. The rows are now filed under the
    **acting** organisation.
  - #1116: the permission explainer answered for any organisation.
  - #1117: forms, drafts included, could be read through field metadata.
  - #1112: an instance-wide record could name one organisation's asset or form.
- **The vocabulary that could not express the rule:**
  - #989: a role can grant a scope (`:own`, `:all_orgs`).
  - #1097: a route's organisation reach comes from the permission it gates on.
  - #1065: an exempt read an operator can reach must say how the operator is kept in.
- **Organisations as records:**
  - #971: a key, once used, belongs to its organisation for ever (`OrganizationKeyClaim`).
  - #970: deleting a tenant is deliberate, and its audit log outlives it.

### The three owner decisions, decided and built

- **#957:** a public profile is moderated by the **instance** (root or `:all_orgs`); a tenant gets 403.
  `PublicProfile` stays global by design.
- **#1006:** a short link belongs to an organisation (`ShortLink.organizationId`, backfilled). Its key
  stays instance-unique. Filed #1124 (a deleted link frees its key).
- **#1076:** a coupon is looked up in its **basket's** organisation, so another shop's code is an
  unknown code. The storefront-resolution half is #1106. #1123 was closed as its duplicate, and its
  Medusa/Saleor research was carried over.
- #1102 was decided the same way: accept the bound and pin it.

### Secrets, personal data and exports 🔒

- #810: the public settings boundary is a declared list, not a writable column.
- #811: a secret edited in the form stays a secret.
- #812: the overridable set is read from every seed file.
- #815: a conformance rule forbids credential material in response schemas.
- #955 / #813: one place builds a CSV, and it neutralises formula injection.
- #814: exporting personal data leaves an audit record.
- #1108: the CAPTCHA secret is encrypted at rest.
- #1086: a phone number is proved by SMS before it signs anyone in. This is the two-phase change, and
  it is the only write to `phoneVerifiedAt`.

### Files and money

- #1034: an upload's signature is checked before the body is read.
- #893: deleting a case document deletes the document.
- #1091: a payment receipt has its own upload door.
- #1093: a reference may not point from a wider scope into a narrower one.
- #839: switching coupons off stops the discounting.
- #1087: a converted shipping fee states when its rate was observed. A fee that cannot be converted
  is not offered; this reverses #851's fallback, and #1120 is filed for the operator alert.

### The API contract

- #1109: the document defines every schema it references (the `spec-dangling-ref` rule).
- #1098: 503 / 500 for the instance's own configuration faults.
- #1058: a PATCH naming no field is refused on every route (43 bodies, the `spec-empty-patch` rule).
- #1095: a route declares no status its handler chain cannot answer (23 removed).
- #1096: every open response node says why.
- #1127: six lists apply the filters they declare.
- #708: `dateCalendar` on every date-ranged list.
- #1107: the settings DTO says whether a key may be published.

### Features and behaviour

- #1103: a deleted entry can be listed (`deleted=only`) and put back. It returns as a draft, under its
  own names if they are free and `-2`, `-3`… if not. Two concurrent restores bring it back once:
  the precondition is in the write, and the race test holds the row with `FOR UPDATE` so the
  requests really interleave.
- #758: the stock ledger exports and imports, cost columns gated on `inventory_cost.view` both ways.
  Imports are idempotent by movement id. Serial rows are refused, and #1128 is filed for them.
- #407: every report answer states when its figures are from (`cacheMeta` fully required).
- #1101: one unread translatable type wired, six removed. **The migration deletes their rows.**
- Also in this group: #1104, #1105, #807, #907, #1023, #1044–#1046 (retention), #1056 and #1057
  (remarks), and #878 (one order loader).

### Tooling and the gate

- The gate is **eleven commands**; #749 added `licences:check`.
- #1094: a guard sweeping a population reports all of it.
- #880: every task issue carries its document's acceptance criteria, and a parity test holds them.
- Also here: #1040, #944, #1013, #1067, #995, #1037, #748 (`gate-override::spec-diff`), #802, #818
  and #820.

### P3: performance, the client decision, and M30

- **#11, the commerce performance pass.**
  - A partial listing index plus one index per sort. The catalogue went from p95 98 ms to 27 ms,
    and the price sort from 55 ms to 24 ms.
  - The VAT and sales loader now projects the seven snapshot values it reads instead of parsing
    whole snapshots: a cold year went from 142 ms to about 85 ms in-process. It is recorded honestly
    as **warn**: 109 ms against a 100 ms budget, and 21 ms from cache.
  - The perf seed is now realistic.
- **#13:** the panel's client will be generated by **@hey-api/openapi-ts**; orval is the runner-up.
  The finding that matters is that three of four generators refuse our document, which is #1131.
  The decision record is [`M31-typed-api-client-decision.md`](../milestones/M31-typed-api-client-decision.md).
- **#1125:** the last M30 bundle. #29 and #120 close with this merge (see Post-merge), and M30's
  performance half moves to #1134, re-scoped by who waits.

## Testing & verification

**The gate: ten of eleven green**, at `f17aa094`, with `spec:diff` failing by design on the
breaking changes this MR labels (below):

- typecheck, lint, build and `licences:check`;
- `format:check`;
- `gen:inventory:check`, `gen:bundles:check`, `gen:collection:check` and `gen:index:check`;
- the full suite: **1 151 files, 15 253 tests passed**, 11 skipped. Wave 8 ended at 14 882.

The first run failed twice: an unformatted test file, and the API collection not regenerated for
the restore endpoint. Both were misses of mine, fixed in commits 97 and 98, and the gate was re-run
from the top.

**Coverage** (v8, full suite):

|     |       lines | statements | functions | branches |
| --- | ----------: | ---------: | --------: | -------: |
|     | **93.82 %** |    91.92 % |   94.03 % |  82.91 % |

- Every defect in the boundary group was proved at runtime **before** its fix, with two
  organisations.
- Every guard added was sabotaged after its commit and restored with `git checkout --`. Examples:
  - reverting `SORTS.featured` fails the planner test;
  - dropping `reverseCharge` from the projection fails the bucket test;
  - a distinguishable 422 fails S8b.
- New files were intent-added before each deciding run, because 23 guards build their corpus from
  `git ls-files`. A guard reading the index could not see the restore race until the file was added,
  and that lesson is now in `docs/milestones/lane-contract.md`.

## Behaviour / compatibility

**`breaking-change`.** Every behavioural change has its row in `docs/api-versioning.md` (244 rows
added). `spec:diff` against `5574e759` reports **25 BREAKING**, all intended, all with rows:

- **23 `response-removed`** (#1095): `409`/`422` responses declared on claims, field-sets and tax
  routes that no handler chain can answer. `declared-status-reach.test.ts` proves each is
  unreachable before it goes.
- **2 `response-property-enum-value-added`** (#1103): a version's `event` may now be `RESTORE`.

**142 lines "unclassified — review by hand"** were reviewed by diffing the base and head documents
operation by operation:

| lines | what changed                                                                                                                       | from                                                          |
| ----: | ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
|    91 | descriptions and summaries only                                                                                                    | throughout                                                    |
|    32 | `minProperties: 1` on a PATCH body, some with text                                                                                 | #1058 (rows exist; the comparator's blindness to it is #1122) |
|     7 | a download declares the binary it returns (`*/*`, `application/pdf`, `format: binary`) instead of JSON with an empty schema        | #1096                                                         |
|     7 | open nodes annotated with why they are open (coupon rulebooks, translatable values, settings), and the menu tree typed recursively | #1096                                                         |
|     2 | `cacheMeta` fields required, with `format: date-time`, on the report and the report run                                            | #407                                                          |
|     2 | `x-permission` on `references/incoming` and the assist discard                                                                     | #1097, #1105 (rows exist)                                     |
|     1 | a case's `statuses` items typed                                                                                                    | #1096                                                         |

None of them changes the wire for a conforming client, apart from the ones that already carry rows.

## Migrations & ops

Ten hand-written migrations, applied in order by `prisma migrate deploy`:

| migration                                         | what                                                                                                                            | note                                                                                           |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `20260920120000_payment_receipt_policy`           | #1091: the receipt's upload policy                                                                                              | seeds one SYSTEM row                                                                           |
| `20260920140000_organization_key_claims`          | #971: every key ever in use, and its holder                                                                                     | backfilled from current keys                                                                   |
| `20260920150000_audit_log_survives_tenant_delete` | #970: `audit_logs` no longer cascades from `organizations` — its rows fall back to the column default (`ON DELETE SET DEFAULT`) | FK change                                                                                      |
| `20260920160000_pending_phone_change`             | #1086: the two-phase phone columns                                                                                              | additive                                                                                       |
| `20260920170000_role_capability_scope`            | #989: a grantable scope on role capabilities                                                                                    | additive                                                                                       |
| `20260921120000_drop_unread_translations`         | #1101: removes translations of six types nothing read                                                                           | 🔴 **deletes rows**, irreversibly; they were never served                                      |
| `20260921130000_refile_redirect_dismissals`       | #1023: re-files dismissals under the target they describe                                                                       | data UPDATE                                                                                    |
| `20260921140000_short_link_organization`          | #1006: `short_links.organization_id`, backfilled (entry's org → audited creator's org → root)                                   | backfill                                                                                       |
| `20260922100000_entry_version_restore_event`      | #1103: the `RESTORE` version event                                                                                              | enum value                                                                                     |
| `20260922110000_entries_published_listing_index`  | #11: four partial indexes on `entries`                                                                                          | plain `CREATE INDEX`, which holds writes on `entries` for the build (a moment at current size) |

No new environment variables. No step needs consent at deploy.

## Security 🔒

This is the security wave. It holds the last `critical` in the tracker (#957), four `critical`s it
found itself (#1110, #1111, #1114, #1115), and every remaining `area::security` issue from the plan.
Each boundary fix is held by a census, not only by its own test: the organisation-scope reads, the
stored-authorisation exemptions and the verification stamps. So the next route of the same shape
fails on the day it is written.

## Reviewer guide

Start with:

- `src/services/authz/scope.ts` and the `_meta` organisation-scope censuses (the boundary);
- `src/services/content/entry-restore.service.ts` (#1103: a feature with a real race);
- `src/repositories/reports/report.repository.ts` plus the #11 migration (performance with a
  correctness constraint: the scope stays stated once).

## Follow-ups filed during the wave

| issue                  | what                                                                                              |
| ---------------------- | ------------------------------------------------------------------------------------------------- |
| #1106 (existing, high) | a public request resolves no organisation. #1123 was merged into it                               |
| #1118, #1119           | campaign badge translation; two stored-side 404s                                                  |
| #1120, #1121, #1122    | the unconvertible-rate alert; an unpinnable remark; spec:diff blind to `minProperties` / nullable |
| #1124, #1126           | a freed short-link key; an operator-surface profile answer                                        |
| #1128, #1129           | serial pieces by import; client-supplied video posters                                            |
| #1130                  | M2's price-cast indexes refuse any non-integer price, of any content type                         |
| **#1131** (high)       | the OpenAPI document is invalid for its declared version; M31's first prerequisite                |
| #1132, #1133           | `operationId`s; shared schemas as components                                                      |
| #1134                  | M30's performance half, re-scoped by who waits                                                    |

Still open by decision, not by oversight:

- #535: the stage box. Blocked on provisioning a VPS and four CI variables; the steps are on the issue.
- #128: TypeScript 7. typescript-eslint 8.70.1 still declares `<6.1.0`.
- #406: deferred to M32, with a design.

## Merge steps

1. Before merging: `closes-audit check <this MR>` then `snapshot <this MR>`. GitLab's
   `closes_issues` must list the 71.
2. After merging: `closes-audit verify <this MR>`. Every one of the 71 must read back `closed` and
   `status::done`.
3. **Close #29 and #120 by hand.** Their closing notes are already posted, and they are not in any
   commit's `Closes`.

## Checklist

- [x] Every issue's ACs met or explicitly deferred with a filed issue
- [x] Green gate: eleven commands
- [x] Docs, OpenAPI, inventory, the issue index and memory updated
- [x] No AI attribution anywhere — commits, code, comments, issues, this body. The author is the owner.
