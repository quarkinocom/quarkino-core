# Wave 10: the clean board

> **Status:** approved by the owner's standing instruction (2026-09-22): read every open issue against
> the code, close what is no longer valid, make every surviving issue's acceptance criteria and
> definition of done complete, then do them one at a time until the board is clear.
>
> Branch `wave10/clean-board`, base `main` @ `520d4503` (the wave-9 merge, !288).

## The count

**19 open issues** on 2026-09-22, read one by one against `main` @ `520d4503`.

| verdict                                    | issues                                                                                                                                     |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| **valid, done in this wave**               | #1135 #1131 #1122 #1106 #1124 #1130 #1120 #1121 #1126 #1118 #1128 #1129 #406 #1133 #1132 #1134 (16)                                        |
| **valid, blocked outside this repository** | #128 (upstream: TypeScript 7.1 plus a `typescript-eslint` release that admits it) · #535 (the owner: a server, DNS, and four CI variables) |
| **not valid**                              | #1119, found at execution: both refusals exist only in the static call graph (see W10.7)                                                   |

**Found in flight:** #1136. Main's first pipeline after the wave-9 merge (7657) failed on two
timeouts: the division seed made two round trips per row. It is fixed in this wave, before #1135 can
close.

🔴 **The triage read #1119's premise statically, and that was not enough.** Its two registry rows
exist, and each names a lookup that throws 404. But at runtime, neither call site can reach the
throw. The premise was only disproved by running it with the fixture the issue describes. The
triage's other premises were read in the code; each is proved at runtime before its fix, as the
standing definition of done requires.

#406's backend half is done here rather than left deferred. Its shape was already decided on the
issue (a saved view with `resource: "reports"` and a per-report reach check). The shape is small and
additive, and it is the only thing between the panel's report screen and a working favourite. The
panel screen itself is M32's.

The two blocked issues stay open with their unblock condition written on them. Closing a valid issue
to make a board look clean would make the board lie.

## Method

Every issue gets the same five things:

1. **Verified:** the premise, re-read in the code, with a `file:line`.
2. **Decision:** where the issue asks for one, taken with its reasoning and the wider practice cited
   (owner rule, 2026-08-22).
3. **Acceptance Criteria:** numbered, testable, and written under `## Acceptance Criteria` on the
   issue. That is the heading `scripts/gitlab/criteria.mjs` reads. Several of these issues used
   `## Acceptance criteria` or `## Acceptance`, which the parser does not see.
4. **Definition of Done:** the task-specific checks.
5. **Effort.**

The standing definition of done applies to every task and is not repeated below:

- tests written, and each new guard sabotaged after its commit and restored with `git checkout --`;
- two organisations wherever reach is involved;
- a `docs/api-versioning.md` row in the same commit for any change on the wire;
- `status::in-progress` before the first edit and `status::done` at close;
- one commit per issue, with `Closes #N` in its message;
- no AI attribution anywhere.

Two lessons from wave 9 are part of the method now. First, run `format:check` plus the three
generator checks before any commit that adds a route or rewrites a file by script. Second,
intent-add (`git add -N`) every new file before the run that decides a commit.

## Order

By engineering leverage, not by the order the issues were filed:

| #      | issue | why here                                                              | effort     |
| ------ | ----- | --------------------------------------------------------------------- | ---------- |
| W10.1  | #1135 | CI is the signal every later task is judged by                        | S (verify) |
| W10.1a | #1136 | found in flight: the division seed timed main's first pipeline out    | S          |
| W10.2  | #1131 | the document every client is generated from; M31's first prerequisite | M          |
| W10.3  | #1122 | the comparator that judges every contract change after it             | S          |
| W10.4  | #1106 | the last `high`; every non-root storefront waits on it                | L          |
| W10.5  | #1124 | a printed code can be re-pointed across tenants (`area::security`)    | M          |
| W10.6  | #1130 | a read index that refuses unrelated writes                            | S          |
| W10.7  | #1119 | two stored-side 404s                                                  | S          |
| W10.8  | #1120 | an operator is not told a delivery option vanished                    | S          |
| W10.9  | #1121 | a pin nobody can lift                                                 | S          |
| W10.10 | #1126 | what a person sees about themselves                                   | S          |
| W10.11 | #1118 | the badge a customer reads, in their language                         | M          |
| W10.12 | #1128 | serial pieces by import                                               | M          |
| W10.13 | #1129 | video posters                                                         | M          |
| W10.14 | #406  | report favourites, backend half                                       | S          |
| W10.15 | #1133 | named shared schemas                                                  | M          |
| W10.16 | #1132 | an `operationId` on every operation                                   | L          |
| W10.17 | #1134 | M30's performance half, re-scoped                                     | L          |

#1133 goes before #1132, so the operation names are chosen once the shared types exist. Both come
after #1131 and #1122, so every change they make to the document is validated and classified.

---

## W10.1: #1135, CI out of heap `effort:S`

**Verified.** Fixed on the wave-9 branch in `2eb31380`. Pipeline 7654 on !288 was green, the first
since 2026-09-15. What is left is the issue's own acceptance: a green pipeline on `main`, with
`build_and_push_job` running.

**Acceptance Criteria**

1. A pipeline on `main` in which `test_job 1/2` passes `typecheck` and `lint`.
2. `build_and_push_job` runs on `main` and pushes `:$CI_COMMIT_SHORT_SHA`.
3. The heap setting's comment records the measured figures. Already true in `.gitlab-ci.yml`.

**Definition of Done:** the pipeline id and the pushed tag recorded on the issue.

## W10.2: #1131, the OpenAPI document is valid for the version it declares `effort:M` · `new-dependency`

**Verified.**

- `docs/endpoints/openapi.json` declares `openapi: 3.0.3` while using 3.1 idioms: 4 221 nullable
  unions, `type: "null"`, `examples`, `propertyNames` and numeric `exclusiveMinimum`.
- `GET /checkout/return/{providerKey}` publishes `type` and `additionalProperties` as query
  parameters. The route's `paymentReturnQuerySchema` has no `properties`, so @fastify/swagger
  turned its keywords into parameters.
- `GET /media/{assetId}` declares a `variant` path parameter (`src/routes/media/media.routes.ts:25,30`).
- No step validates the document.

**Decision: declare 3.1.0, and validate with `@readme/openapi-parser`.**

- 3.1 is what the schemas are already written in. Every mainstream generator reads it (#13).
- The validator is a maintained fork of `@apidevtools/swagger-parser`. Beyond the schema, it checks
  what the schema cannot: duplicate parameters, invalid component names and duplicate
  `operationId`s ([readmeio/openapi-parser](https://github.com/readmeio/openapi-parser)). That last
  one is exactly the rule #1132 will need.
- `@seriousme/openapi-schema-validator` validates against the schema only
  ([seriousme/openapi-schema-validator](https://github.com/seriousme/openapi-schema-validator)).
  That catches the header and the keyword parameters, but it cannot see a path parameter missing
  from its template.
- The licence must pass `licences:check`.

**Acceptance Criteria**

1. The document declares `openapi: "3.1.0"`, and `@readme/openapi-parser`'s `validate` reports zero
   errors over the whole committed document.
2. The validation is a test in `test/endpoint/_conformance/` (or `_meta/`), so it runs in the gate's
   suite on every change.
3. `GET /checkout/return/{providerKey}` publishes no parameter named `type` or
   `additionalProperties`. The route still accepts arbitrary gateway query parameters, and its
   existing tests stay green.
4. `GET /media/{assetId}` publishes no `variant` parameter; `GET /media/{assetId}/{variant}` does.
5. openapi-typescript, @hey-api/openapi-ts and orval each generate from the committed document with
   no edits, and each output typechecks under `strict`. Recorded once on the issue with the #13
   harness.
6. Sabotage: a keyword-shaped parameter, and a path parameter absent from its template, each fail
   the validation test.

**Definition of Done:** a `docs/api-versioning.md` row for the header change, a document change with
no wire change; `new-dependency` on the issue; `licences:check` green.

## W10.3: #1122, `spec:diff` misses a request tightened and a response widened to null `effort:S`

**Verified.**

- `scripts/spec-diff/lib.ts` has no rule for `minProperties`, `maxProperties`, `nullable` or a
  `type` gaining `"null"`.
- Wave 9's re-run put #1058's 32 `minProperties` lines under "unclassified".

**Decision: follow oasdiff's rule set.** oasdiff classifies `request-body-min-properties-set` and
`response-property-became-nullable` as breaking
([oasdiff checks](https://www.oasdiff.com/docs/breaking-changes)). Loosening a request, or narrowing
a response, is additive.

**Acceptance Criteria**

1. On a request body or parameter, each of these is **breaking**:
   - `minProperties` added or raised, `maxProperties` added or lowered;
   - `minItems`, `minLength` or `minimum` raised; `maxItems`, `maxLength` or `maximum` lowered;
   - `required` gained a member;
   - `enum` lost a member.
2. On a response, a property whose `type` gains `"null"` (or which becomes `nullable`) is
   **breaking**.
3. The reverse directions are additive (`info`) and never `unclassified`.
4. `test/unit/spec-diff.test.ts` has a case for every rule in 1–3.
5. Re-run against `5574e759..520d4503`: the #1058 lines classify as breaking and the unclassified
   count drops by them. Both figures recorded on the issue.

**Definition of Done:** no rule makes a current `main`→branch comparison newly red without a row in
`docs/api-versioning.md`.

## W10.4: #1106, a public request resolves its organisation from a storefront key `effort:L`

**Verified.**

- `src/repositories/cart/cart.repository.ts:90,97,202` write `ROOT_ORGANIZATION_ID`.
- `src/repositories/catalog/product-query.repository.ts` applies no organisation predicate to a
  public listing.
- No code reads `request.hostname` or `headers.host`.

**Decision: a publishable storefront key, not the `Host` header.** This reverses the issue's proposed
shape, for a reason the issue did not have in front of it. The `Host` of an API request is the
**API's** host. It is the storefront's only when every storefront proxies the API through its own
domain, and a server-rendered storefront's calls carry no browser `Origin` either. Medusa scopes
every store request with a publishable key sent as `x-publishable-api-key`, and infers the sales
channel from it ([Medusa, publishable API keys](https://docs.medusajs.com/resources/storefront-development/publishable-api-keys)).
Saleor makes the channel an explicit storefront argument. Both resolve the storefront from something
the storefront **declares** and the server **validates**. The key is public by design: it names a
storefront, and grants nothing.

**Acceptance Criteria**

1. An organisation can hold storefront keys. There are admin endpoints to create, list and revoke
   them, gated on an organisation-management capability and narrowed to the caller's organisation.
   The key value is a random, non-secret identifier returned on create and on list.
2. A public request carrying `x-storefront-key: <live key>` resolves to that key's organisation. The
   resolution is a request decoration set once by a plugin; no handler reads the header.
3. A public request with **no** key resolves as today: the root organisation for writes, and no
   narrowing for reads. An instance that never creates a key behaves byte-identically. The existing
   public suites stay green unmodified.
4. 🔒 An unknown or revoked key is refused with `400 storefront.unknown_key` on every public route.
   It never falls back to root and never to "the first organisation". The answer is the same for a
   key that never existed and one that was revoked.
5. A cart created by a request with a resolved storefront carries that organisation. The three
   `ROOT_ORGANIZATION_ID` sites in `cart.repository.ts` are gone. #1076's basket-organisation coupon
   lookup then works for a non-root shop end to end: that shop's code applies on its own storefront,
   and another shop's code is `coupon.not_found`.
6. With a storefront resolved, the public catalogue and content reads narrow to its organisation:
   product listing, product detail, content listing and entry, and search. Asserted with two
   organisations each publishing a product and an entry: each storefront sees only its own.
7. The key → organisation lookup is cached, and revoking a key busts it. Asserted by revoking and
   re-reading in the same test.
8. A `_meta` census lists every public route that reads an organisation-scoped model
   (`scoped-tables.ts`), and fails on one that neither narrows by the resolved storefront nor states
   an exemption with a reason.

**Definition of Done:**

- a `docs/api-versioning.md` row: a new optional request header, and a new 400;
- the `storefront-url.ts` doc block rewritten, because it describes this work as open;
- #1076 re-read, and its remaining half restated or closed;
- the new model walked through [[new-model-registry-checklist]].

## W10.5: #1124, a retired short-link key stays retired `effort:M`

**Verified.**

- `deleteShortLink` (`src/services/seo/short-link.service.ts:367`) hard-deletes the row.
- `short_links_organization_id_fkey` cascades on an organisation delete (#1006).
- No tombstone exists.

**Decision.** A retired key is never reusable by another organisation, which is Bitly's rule for
back-halves
([Bitly](https://support.bitly.com/hc/en-us/articles/230558147-Can-I-use-the-same-back-half-in-multiple-groups-)).
The organisation that retired a key **may** re-claim it: the printed codes are its own, and pointing
them back at its own page harms nobody. An organisation that is deleted takes its right with it: the
claim's organisation becomes null and the key is gone for good. That is the `OrganizationKeyClaim`
precedent (#971). No operator may release a key.

**Acceptance Criteria**

1. Deleting a short link records a claim (`key`, `organizationId`, `retiredAt`) in the same
   transaction.
2. Deleting an organisation keeps its links' keys claimed, with a null organisation, in the same
   transaction as the delete.
3. `POST /admin/links/short-links { key }` naming a claimed key answers `409` with the same key as a
   live duplicate, **from another organisation**, and from any organisation once the claim's
   organisation is null.
4. The organisation that retired the key may create it again: `201`, and the claim is consumed.
5. The public resolver answers a claimed-but-dead key exactly as it answers an unknown one.
6. A migration backfills nothing, because a key deleted before this has no record. The docs say
   that, rather than claiming full history.

**Definition of Done:** two organisations in every test; `new-model-registry-checklist` walked for
the new table; an api-versioning row for the `409`.

## W10.6: #1130, the price indexes stop refusing unrelated writes `effort:S`

**Verified.**

- `entries_price_cents_idx` and `entries_compare_at_cents_idx` cast `::int` on every write of every
  entry (`prisma/migrations/20260806090000_catalog_indexes`).
- Proved at runtime on 2026-09-22.
- The NUMBER field's `valueSchema` is `{ type: "number" }`.

**Decision: both halves.**

- Give the product type's `price_cents` and `compare_at_cents` an integer config, so a decimal is a
  `422` on its field.
- Make every indexed price key a total expression:
  `CASE WHEN data->>'k' ~ '^-?[0-9]{1,9}$' THEN (data->>'k')::int END`. A non-product entry with a
  text `price_cents` then saves.
- The readers use the same expression, so the indexes still serve them: the price filters, the
  price sorts and `compare_at > price`.

**Acceptance Criteria**

1. A non-product entry with `data.price_cents = "on request"` saves: `201`/`200`.
2. A product saved with `price_cents: 1250.5` answers `422` naming `price_cents`, not `500`.
3. The price filters, the two price sorts and the on-sale filter still read an index. That is the
   `filter-index-plans.test.ts` and `catalog-sort-plan.test.ts` planner tests, re-pointed at the new
   expression.
4. The migration drops and recreates the four affected indexes. Its comment explains the lock it
   holds.

**Definition of Done:** sabotage by restoring the `::int` cast in one reader; the planner test fails.

## W10.7: #1119, closed as not valid `effort:S`

**Verified at runtime, 2026-09-22.** Neither refusal is reachable.

- **The order desk.** A draft whose currency the instance has since deactivated takes a free line
  with `201`. `compositionInputFor` calls `buildPriceContext` with no `currency`, so the `getCurrency`
  branch never runs, and the pinned-currency lookup is caught to null.
- **The shipping rate.** With no default currency, a rate write answers `201`.
  `shopDefaultCurrencyCode` catches `getDefaultCurrency`'s 404 to null, and #851 decided on purpose
  that a shop with no default is not checked (`shipping-admin.service.ts`, the comment above
  `assertRateCurrencyQuotable`).

The registry rows stay, because the static reach is real, and a row is what keeps the check honest.
Their reasons now say why neither lookup can answer, and each reason is pinned by a runtime test:
`order-desk-free-lines.test.ts` and `shipping-zones-and-rates.test.ts` S12b.

## W10.8: #1120, an operator hears when a shipping rate becomes unquotable `effort:S`

**Verified.** `runCommerceOpsAlerts` (`src/services/commerce/ops-alerts.service.ts:193`) sweeps stale
exchange rates, expiring tax rates, stock drift and low stock. Nothing sweeps a shipping rate whose
currency cannot be converted.

**Acceptance Criteria**

1. The sweep finds stored shipping rates whose `currencyCode` is not quotable to the default
   currency, and raises `commerce.shipping_rate.unquotable` naming the method, the zone and the
   currency.
2. It is deduplicated the way `commerce.exchange_rate.stale` is: a second sweep raises nothing new.
3. Once the rate becomes quotable again, the next sweep raises nothing, and a later break alerts
   again.
4. The event key is registered in the notification catalogue with its audience, like its siblings.
5. The #1087 api-versioning row's pointer to #1120 now reads as done.

**Definition of Done:** the scenario from the issue (authored, exchange rate removed, swept twice,
restored) as one integration test.

## W10.9: #1121, a pin belongs to the record `effort:S`

**Verified.** `updateRemark` applies `isPinned` under the author check
(`src/services/remarks/remark.service.ts:86`).

**Decision: option 1, a pin belongs to the record.** Slack treats pins as the channel's: anyone who
can pin can unpin a message someone else pinned
([Slack, pin messages](https://slack.com/help/articles/205239997-Pin-messages-and-bookmark-links)).
#1057's rule is about a remark's **words**, and it stays: only the author changes the body. A pin is
presentation, not words.

**Acceptance Criteria**

1. An operator who may read the target, and is not the author, can set `isPinned` alone: `200`. The
   change is audited.
2. The same operator changing `body`, alone or together with `isPinned`, is refused as today, and
   nothing is written.
3. Scenario: the author pins; the author is deactivated; a colleague lifts the pin; the body is
   untouched.
4. The scenario document states the rule and why it differs from #1057's.

**Definition of Done:** the existing "only the author edits" test narrowed to the body.

## W10.10: #1126, what a person sees about themselves `effort:S` · `type::spike`

**Verified.**

- `toProfileDTO` returns `users.metadata` whole (`src/services/account/profile.service.ts:82`).
- Surfaces decide who writes a field, not who reads it (`profile-fields/effective.ts:26`).

**Decision: option 1, readable by the person, and stated.** GDPR Art. 15 gives the person access to
data held about them, and `/me/data-export` already carries it. A per-field "hidden from the
subject" flag would hide in the UI what the law requires be disclosed on request, which is worse than
saying plainly that it is visible. The failure the issue names is an operator not **knowing**, so the
fix is to tell them.

**Acceptance Criteria**

1. The profile-field definition schema's `surfaces` description, and the create/update endpoint
   descriptions, say that every answer is returned to the person it is about, on `/me/profile` and
   in their data export.
2. `profile.metadata`'s open-response reason in `src/models/account/profile.schemas.ts` names the
   decision.
3. A test pins the behaviour: an operator-surface field's answer appears on the subject's own
   `GET /me/profile`.

**Definition of Done:** the decision recorded on the issue, which then closes.

## W10.11: #1118, the campaign badge in the reader's language `effort:M`

**Verified.** The `campaign` row was removed from `src/i18n/translatable.ts` by #1101 (comment at
`:109-114`). `price.service.ts:156` copies `price.campaign.badgeLabel` untranslated.

**Acceptance Criteria:** the issue's four (a `fa` reader sees the `fa` badge on the catalogue list,
product detail and content view; no cross-locale cache hit; the reader found by
`translatable-has-a-reader.test.ts`; one translation read per response), plus:

5. `campaign.badgeLabel` is registered in `TRANSLATABLE` with its `ENTITY_SOURCES` row
   (`coupons:manage`).
6. Every cache in front of a price payload is listed in the commit message, each with how the locale
   is handled (in the key, or resolved after the read).

**Definition of Done:** two readers, two locales, warm cache.

## W10.12: #1128, serial pieces arrive by import through their lifecycle `effort:M`

**Verified.** `transfer.import.stock_movement.serial_not_importable` is raised by
`src/services/import/definitions/stock-movements.import.ts`. `receiveItem` and `moveItem` exist in
`services/inventory/items.ts`.

**Acceptance Criteria**

1. A new `stock_in` row naming a serial the unit has not seen receives the piece through
   `receiveItem`, with the row's cost as its acquisition cost.
2. An outbound or returning row naming an existing piece moves it through `moveItem`. The target state
   is chosen from the kind; a kind with no transition is refused with its own key.
3. A serial-tracked unit's ledger exported and imported into an empty instance produces the same
   pieces, in the same states, with the same balances.
4. No serial movement is written without its piece's state change, in either direction.
5. `serial_not_importable` is removed, or narrowed to the kinds with no transition.

**Definition of Done:** the round trip asserted by comparing both instances' item tables.

## W10.13: #1129, a video carries a client-supplied poster `effort:M`

**Verified.** There is no `posterAssetId` in `prisma/schema.prisma`.

**Acceptance Criteria:** the issue's five (the link, private/public coupling, cross-organisation 404,
`SET NULL` on delete, both upload paths), plus:

6. The keyed refusals are: `media.poster_not_image`, `media.poster_not_video`,
   `media.poster_cycle` and `media.poster_visibility`.
7. The public media response for a video carries `poster: { url, variants? } | null`, declared in
   its schema.

**Definition of Done:** `new-model-registry-checklist` walked; two organisations.

## W10.14: #406, report favourites, the backend half `effort:S`

**Verified.** `SavedView` exists (M42 T42.1h). `ADMIN_RESOURCES` maps one resource to one capability,
and reports are gated per key.

**Acceptance Criteria**

1. A saved view with `resource: "reports"` stores `{ reportKey, …the report's own query }`.
   `isDefault` is the landing view, and `ROLE` scope shares it, as for every other resource.
2. Listing and reading a `reports` view re-runs **that report's own permission** for the caller. A
   view whose report the caller can no longer run is neither listed nor readable (`404`, as
   `transfer.unknown_definition`, #1004).
3. Creating a view naming a report key that does not exist, or one the caller cannot run, is
   refused `422` on `query.reportKey`.
4. Two actors: revoking `inventory_cost.report` hides the margin report's favourite from its owner
   on the next read.

**Definition of Done:** the panel half restated for M32 in the closing note; an api-versioning row
for the new `resource` value.

## W10.15: #1133, the repeated shapes become components `effort:M`

**Verified.** Six component schemas; the census (2026-09-22) finds 705 distinct object shapes and
1 029 repeated occurrences.

**Acceptance Criteria:** the issue's three, plus:

4. The census script is committed (`scripts/openapi/census.ts`), and its before and after figures
   are recorded on the issue.
5. #1131's validator stays at zero errors; `spec:diff` classifies the change as additive.

## W10.16: #1132, an `operationId` on every operation `effort:L`

**Decision:** camelCase `verbNoun`, unique, named for the operation rather than the path
([Redocly, operationId is API design](https://redocly.com/blog/operationid-is-api-design);
[APIMatic naming rule](https://docs.apimatic.io/rulesets/openapi-v3-syntax-linting/valid-operation-id-naming-conventions/)).
Verbs: `list`, `get`, `create`, `update`, `replace`, `delete`, plus a domain verb where the
operation is one (`restoreEntry`, `publishEntry`, `refundOrder`).

**Acceptance Criteria:** the issue's four, plus:

5. The convention is written in `docs/api-contract-standards.md`.
6. The proposal table (method + path + summary → name) is committed as the evidence, and reviewed
   before it is applied.
7. `@readme/openapi-parser` (W10.2) reports no duplicate `operationId`.

## W10.17: #1134, M30's performance half `effort:L`

**Acceptance Criteria:** the issue's five, plus:

6. `docs/endpoints/bench-manifest.json` grows to cover tier 1 and the tier-2 GETs, with real-id
   lookups for every parameterised path.
7. The batch runs against `perf:seed -- --products 2000 --orders 6000` on a running server, and its
   output is committed.

---

## Blocked outside this repository

- **#128, TypeScript 7.** `typescript-eslint` 8.70.1 still declares `typescript: >=4.8.4 <6.1.0`.
  Its tracking issue waits on TypeScript 7.1's programmatic API. Re-verified 2026-09-22.
  **Unblocked by:** a `typescript-eslint` release that admits 7.x.
- **#535, the stage box.** The repository half is in place and re-verified 2026-09-22. What is left is
  provisioning a VPS and DNS, then four protected CI variables (`STAGE_SSH_KEY`, `STAGE_HOST`,
  `STAGE_PATH`, `STAGE_HEALTH_URL`). **Unblocked by:** the owner. The steps are on the issue.
