# M53 (3 of 3) — the developer loop

The tail of M53, behind `feat/m53-suite-economics` (MR 2). MR 2 carried the harness change that had
to land in front of the four lanes; this one carries the work that can land whenever.

Read `docs/milestones/M53-test-suite-economics.md` for the breakdown and the decisions.

---

## T53.11 — the README (#9)

It needed more than de-branding. The feature section stopped at roughly M22, so a reader was told
this backend owns "identity, the newsletter and a form engine" — no orders, payments, inventory,
notifications, organisations or reporting — under a title naming one client.

- The title and first paragraph now say what this is: a Fastify/Prisma/PostgreSQL backend with a
  content engine and a commerce engine, built to be white-labelled (AC 1).
- **What is NOT in this repository** is its own section: a client's delivery is a separate
  repository, the frontend is separate, and per-module documentation lives in `docs/` (AC 9).
- The twenty paragraphs of feature prose are replaced by a capability map and pointers. The
  argument is AC 7's: `docs/endpoints/INVENTORY.md` is generated and cannot go stale, and
  `docs/milestones/` is the account — a README that restates them is a README that drifts, which is
  exactly what had happened.
- **The 5435/6385 remap gets its own warned section**, not a footnote (AC 4), with the symptom
  named: `.env.example` carries the default ports, so `cp .env.example .env` and nothing else
  points at a database that is not there — and if you happen to run another PostgreSQL on 5432, it
  connects to that one and migrates it.
- All seven gate commands, each with what it catches, plus the two asymmetries: CI does not run
  `format:check`, and CI does run `build` (AC 5). The no-piping rule and "read the exit code" are
  stated where a reader will meet them.
- A `src/` map that says which directory answers a question rather than listing files, with a note
  on the two directories whose names mislead — `test/endpoint/_meta/` (fail-closed structural
  registries) and `test/harness/` (tests of the harness itself) (AC 6).
- A documentation index, so the links AC 7 asks for are in one place (AC 7).
- No secret, no real host, no customer name (AC 8) — the one example host in the old header is gone.

### AC 3 — the setup was executed, and it did not work

The steps were run from a fresh clone into `/tmp`, against the running containers with a
throwaway database name so no lane's data was touched. **Two of them failed, and both are fixed
here rather than written down as intended behaviour.**

| Step                        | Result                                                                                                                                                                                                             |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `nvm use`                   | executed — v24.19.0, matching `.nvmrc`                                                                                                                                                                             |
| `docker compose up -d`      | **not executed** — the containers were already up from this worktree's own stack, and starting a second one would have collided on 5435/6385. The ports it publishes were read from the running containers instead |
| `npm ci`                    | executed — exit 0                                                                                                                                                                                                  |
| `cp .env.example .env`      | executed — and it confirmed AC 4 live: the file ships `5432`/`6379` while compose publishes `5435`/`6385`                                                                                                          |
| `npm run prisma:generate`   | executed — exit 0                                                                                                                                                                                                  |
| `npm run prisma:migrate`    | executed — exit 0, 192 migrations                                                                                                                                                                                  |
| `npm run prisma:seed`       | **FAILED** — `ENCRYPTION_KEY is not set — cannot encrypt or decrypt secrets`                                                                                                                                       |
| `npx vitest run` (a subset) | executed after the fixes — 7 files, 90 tests, exit 0                                                                                                                                                               |

**Defect 1 — the setup was missing a step, and the failure looks like a late one.** The seed
encrypts the database-stored secrets, so it needs `ENCRYPTION_KEY`, and `.env.example` ships it
empty. Nothing in the README, and nothing in the seed, said to run the provisioning script first.
Worse, the seed fails _partway_: it has already written the admin, printed a one-time developer
password and created the forms before it stops, so it reads as something going wrong late rather
than a step never taken. The README now has it as step 5, before the seed, with that consequence
spelled out.

**Defect 2 — the script's own documented invocation does not work.** Its header said
`node scripts/bootstrap-secrets.ts`. It is a TypeScript file importing `.js` specifiers, so bare
`node` fails with `ERR_MODULE_NOT_FOUND` — and the exit code of the failing command was masked in
the shape it was written. There is now an `npm run bootstrap:secrets` script, and the header points
at it and says why `node` is not enough. Verified idempotent: a second run reports
`All env secrets already present — nothing to do.`

Neither defect is new and neither is exotic. Both survived because the setup guide had never been
executed from a clean checkout — which is the entire argument for AC 3.

## T53.7 — run only the tests a diff can affect (#22)

`npm run test:impacted`, and `--base <ref>` to narrow to a branch. It walks the import graph from
every test file and runs the ones that can reach something the working tree changed.

**Over-selecting is free; under-selecting is a false green**, so every judgement resolves toward
running more: a change to a shared utility, a plugin, the i18n catalogue, authz, a test helper, the
schema, a migration or the seed gives up and runs everything, names the file that made it give up,
and every run prints how many files it skipped and why. When `gen:inventory:check` fails it refuses
to select at all rather than select from a stale description of the routes (AC 7).

**The honest finding, and it is a negative one.** The first version did not traverse `src/app.ts`,
on the argument that a composition root registering every route makes every endpoint test depend on
every service. It narrowed beautifully — and skipped **106 test files**, because an endpoint test's
only edge into `src/` is `await import("../../../src/app.js")` and it never names the service it
exercises. `test/endpoint/order/claim-locale.test.ts` is the clean case: it exists to catch a
specific defect in `claim.service.ts`, and under the cut a change to that service selected nothing.

The cut is gone and the consequence is stated in the tool's own header rather than hidden: **for a
change under `src/`, this tool will usually select most of the suite.** Where it saves real time is
a diff touching only tests, scripts, documentation or fixtures — which here is most commits. That is
not what the issue imagined, and a tool that admits it cannot beat the full suite for a given diff
is worth more than one that looks principled and quietly skips a sixth of it.

**CI is deliberately unchanged** (AC 6). A test a merge request never runs is worse than a slow one.

The selection is a pure function (`selectImpacted`) with 12 unit tests, most of them on the rules
that make it give up — including one whose fixture's only edge into `src/` is the composition root,
which is the regression that killed the first version.

## T53.6 — the remaining Redis doubles (#668)

25 of the 26 remaining hand-rolled doubles now build from `makeRedisDouble()`; 16 of them were
byte-for-byte identical objects. Every hand-rolled double is an independent claim about Redis that
nothing checks, and they had drifted — #664 found seven deficient ones, six missing `scan`. That
matters because every cache bust is wrapped in `catch {}`: a double without `scan` does not throw,
it makes the bust silently not run, and the test that believed it was exercising an invalidation
passes.

The survivor is **declared with its reason** rather than left as an absence:
`queue-lazy.test.ts`'s double IS its fixture — it reproduces the cache-shaped stand-in BullMQ
mistook for connection options in BUG-TESTING-01, and the test asserts BullMQ now refuses it by
name. A stand-in that works is not the thing being tested.

The 21 files passing `createRedisConnection: () => null` are deliberately left: they are not
doubles, they claim there is no Redis — which the cache layer must tolerate — so they assert nothing
and omit nothing.

**#668 AC 5 is deliberately NOT met.** It asks the shared double to grow expiry, `incr`, `SETNX`,
list, zset and lock semantics. The production code calls none of them, so implementing them would
add untested claims to the double — which is precisely the defect #664 closed. Stated as unmet
rather than quietly dropped.

🔴 **PINNED COUNT MOVED** — `test/endpoint/_meta/test-doubles.test.ts`. Was
`expect(doublesChecked).toBeGreaterThan(20)`; now `expect(filesScanned).toBeGreaterThan(20)` plus
`expect(handRolled).toEqual([])`. The old assertion was sound while the answer was "dozens", but
driving that number to zero is the issue's entire purpose, so the guard forbade its own goal and
fired the moment the consolidation landed. **A corpus assertion pins the instrument's REACH, never
the QUANTITY of what it finds.** The new pair keeps the reach and adds a ratchet: no undeclared
hand-rolled double may exist at all.

## T53.10 — the commerce capstone, over HTTP (#10)

`test/integration/commerce-rules-e2e.test.ts`. One order carrying a currency pair, a tax zone and
an EXCLUSIVE tax behaviour, a price list, a campaign, two stacked coupons, a wallet, a card, an
admin-built order workflow, an invoice and a refund — every one of them created through its own
admin endpoint, `prisma.create` nowhere in the chain.

**AC 2 is the point of the file and it was not weakened.** After the order is placed, the tax rate
drops to 10%, the list price moves, the campaign doubles, a coupon is withdrawn and the exchange
rate changes. The order's seven money figures and the invoice's totals, tax breakdown and refund
figure must all be byte-identical afterwards. They are.

The paired case is what makes that mean anything: an OPEN cart on a second piece, read before and
after the same five changes, must differ. Without it, "nothing moved" is equally consistent with
none of the changes having applied.

| AC                                                               | Status | Where                                                  |
| ---------------------------------------------------------------- | ------ | ------------------------------------------------------ |
| 1 — the whole chain over HTTP, admin-seeded workflow             | met    | the four builders + the chain                          |
| 2 — every rule changed afterwards, order and invoice unchanged   | met    | `moneyOf` + the invoice `toEqual`s                     |
| 3 — a cart under the changed rules differs                       | met    | the open cart, read twice                              |
| 4 — a disabled feature hidden from the read AND refused on write | met    | asserted separately, see below                         |
| 5 — exact minor-unit integers only                               | met    | `Number.isInteger` over every figure, plus `total > 0` |
| 6 — the refund figure and the refund attempt agree               | met    | `OrderRefundAttempt` vs the invoice                    |

### Five things the flow taught, that are now comments in the file

1. **A workflow built through the API is structurally valid and semantically empty by default.**
   The transition to `paid` needs `effect.mark_paid`; without it the order reaches `paid`, `paidAt`
   is never stamped, and the invoice — which guards on `paidAt`, not on the state — refuses an
   order the panel shows as paid.
2. **The refund needs both halves, in two different lists.** `effect.mark_refunded` records that
   money went back; `pre.refund_payment` is what sends it. With only the first, the order reads
   REFUNDED, the invoice reports `refundedCents: 0`, and no attempt row exists — the books say a
   refund happened and the ledger says nothing left. A `pre.*` key placed in `effectKeys` is
   rejected as _"Unknown workflow effect"_, which is true of that list and misleading about the key.
3. **A piece is one-of-one.** Checkout marks it `sold` and the cart refuses it forever after, so
   AC 3 needs a second piece rather than a second cart.
4. **The invoice must be re-read after the refund.** The one issued before it reports
   `refundedCents: 0` by simple chronology, and the invoice number is asserted to be the same
   across both reads — a refund must not re-issue the document.
5. **An entry with an empty `data` is refused by the cart as "no longer available"**, which reads
   like a stock problem and is a missing field.

### Guards verified by breaking the code — six sabotages, and the two that taught something

| #   | The break                                                          | Result                                                                     |
| --- | ------------------------------------------------------------------ | -------------------------------------------------------------------------- |
| 1   | `featureGated("wallet", …)` removed from `routes/index.ts`         | **did NOT redden** — see below                                             |
| 2   | the public-config filter drops `states[key] !== false`             | red: _a disabled feature is still advertised to the storefront_            |
| 3   | `updateTaxRateForAdmin` writes `vatCents: 0` to placed orders      | red: _a rule change reached a placed order…_                               |
| 4   | the same, on `netCents`, with the invoice reading `order.netCents` | red: _the invoice re-priced itself_                                        |
| 5   | the cart read endpoint caches its view                             | red: _the same open cart priced identically before and after…_             |
| 6   | the refund attempt records `amountMinor - 1`                       | red: _the invoice and the refund ledger disagree about how much went back_ |

**Sabotage 1 is the finding.** The AC 4 write probe was `POST /me/wallets/{id}/deposits` asserting
`>= 400`. The body carried one field too many for a schema with `additionalProperties: false`, so
it was a 400 whether the feature was on or off — and the assertion passed with the feature gate
deleted, which is the single thing it exists to catch. It is now a wallet ADJUSTMENT (no payment
gateway involved), the same call is made twice with only the switch changed between them, it is
asserted to SUCCEED while the feature is on, and the refusal is asserted as **404 exactly** —
`featureGated` answers "the module does not exist", not "it exists and refuses". Sabotage 1 was
re-run against the corrected assertion on `routes/admin/index.ts` and reddens.

Sabotage 5 was first written as a cache inside `buildCartView`, which froze the buyer's cart before
its coupons were attached and tripped the _stacking_ assertion instead — the right red for the
wrong reason. Moving it to the read endpoint isolates the second read, which is what AC 3 asserts.

The invoice's stored `LegalDocument` cannot be sabotaged by writing to it at all: `BEFORE UPDATE`
and `BEFORE DELETE` triggers refuse. Its invariance has a second guard underneath the one asserted
here, which is why sabotage 4 had to come through a live READ instead.

## A defect that is not M53's, riding along (#696)

**The post-rebase gate went red on `test/integration/entry-version-repo.test.ts` — a file this
branch does not touch** — with `expected [5, 3] to deeply equal [5, 4]`. `main` at `215358f8` runs
green (660 files, 6553 tests), so the branch is what surfaced it.

It is #696, already open at `priority::high`, found independently in the round-6 merge rehearsal and
unclaimed. `pruneVersions` runs on every entry save and uses `orderBy: { createdAt: "desc" }` with
`take: keep` to choose which versions SURVIVE. `created_at` is `TIMESTAMP(3)`; five inserts in five
separate autocommit transactions on an idle instance produced **one distinct millisecond**, measured.
A tie across the `take` boundary therefore keeps an older version and deletes a newer one,
permanently, on a production path.

Fixed here because a branch cannot be pushed with a red gate, the fix is two `orderBy` lines, and
the issue already carried a reviewed decision on what they should say. Claimed as `in-progress`
before the edit; the reasoning is posted back on the issue.

- `orderBy: [{ versionNumber: "desc" }]` in `pruneVersions` and as the default in `listVersions` —
  total (`@@unique([entryId, versionNumber])`), monotonic, and served by that constraint's own index.
- **Appended** to a caller-supplied sort in `listVersions`, not merely defaulted: the service passes
  the list contract's `orderBy` through, so a caller sorting on a non-unique column would otherwise
  re-introduce the defect at the API surface.

**The issue records that a deterministic reproduction could not be obtained. It can.** On the
unfixed code, in isolation, at `TEST_WORKERS=1`, the existing test failed on every run and with a
_different_ wrong answer each time — `[4, 5]`, then `[5, 2]`. The likely difference from the earlier
attempt is the database, not the code: this worktree's test database has been through a full suite,
`resetDatabase` deletes rather than truncates, and a scan over a churned heap does not return rows
in insert order. Stated as an observation with a plausible mechanism, not a proven one — but it
means **a green run on a fresh database is not evidence**, which is the practical part.

Two tests added, both forcing the tie by writing `createdAt` explicitly rather than waiting for the
race. Both verified by removing the tiebreak: `[2, 1]` and `[1, 2, 3]`, twice each.

**#696 AC 5 is NOT met** — the prune records nothing about which versions it deleted, and adding an
audit trail to a content path is a larger change than the sort and not this branch's to decide.
**#697 (`password-policy.ts`, the same shape on an auth path) is deliberately untouched.**

## T53.9 (#12) — NOT RUN, and it needs the owner

`prisma migrate reset` is gated behind `PRISMA_USER_CONSENT_FOR_DANGEROUS_AI_ACTION`. The owner was
asked and did not grant it; the instruction was to inform the coordinator instead. So #12 is
**unrun**, not failed and not deferred for convenience — the one command its acceptance criteria are
written around cannot be issued. It stays `status::ready` and is deliberately absent from the
`Closes` lines below.

## The gate

Rebased onto `main` at `215358f8` (M56 and M68 merged in the interval, and MR 2 with them), then run
in full. **Every command unpiped, every exit code read.**

| command                         | exit                                      |
| ------------------------------- | ----------------------------------------- |
| `npm run typecheck`             | 0                                         |
| `npm run lint`                  | 0                                         |
| `npm run format:check`          | 0                                         |
| `npm run build`                 | 0                                         |
| `npm run gen:inventory:check`   | 0                                         |
| `npm run gen:bundles:check`     | 0                                         |
| `npm run gen:index:check`       | 0                                         |
| `TEST_WORKERS=5 npx vitest run` | **0** — 662 files, 6568 passed, 1 skipped |

`main` at the same commit was measured as the baseline: **660 files, 6553 passed, 1 skipped**. The
delta is **+2 files, +15 tests** — 1 capstone, 12 selector unit tests, 2 on the version sort.

Two things the rebase needed that a clean merge does not imply:

- **The generated Prisma client was stale.** M56 and M68 brought new models, so `typecheck`, `lint`
  and `build` all failed on `labelOperator` and `RefundRefSource` before `prisma:generate` and
  `prisma:migrate` were run. Nothing to do with this branch's code.
- **`package.json` was checked by hand afterwards** for all four scripts across the two merge
  requests — `gen:index`, `gen:index:check`, `bootstrap:secrets`, `test:impacted`. That file merges
  textually clean while dropping a line, and only reading it proves otherwise.

## Registries and shared files

| file                                                   | what changed                                                 |
| ------------------------------------------------------ | ------------------------------------------------------------ |
| `test/endpoint/_meta/test-doubles.test.ts`             | 🔴 pinned count moved — see #668 above                       |
| `package.json`                                         | two scripts added: `bootstrap:secrets`, `test:impacted`      |
| `src/repositories/content/entry-version.repository.ts` | the #696 sort — a shared repository, claimed before the edit |

No new model, endpoint, queue, permission, migration or message. `personal-data.ts`,
`scoped-tables.ts`, `retention/policy.ts`, `catalog.ts`, `model-copy.ts`, the i18n catalogues and the
leakage matrix are all untouched, because nothing here adds a thing they would have to classify.
`gen:inventory:check` and `gen:bundles:check` confirm no endpoint moved.

## Deliberately not done

- **#12** — see above. Needs the owner's consent, not a decision from here.
- **#668 AC 5** — the unused Redis semantics. Adding them would put untested claims back into the
  double.
- **#696 AC 5** — the prune records no audit of which versions it deleted. A larger change than the
  sort, on a content path, and not this branch's to decide.
- **#697** — `password-policy.ts` has the identical non-total sort on an auth path. It is a security
  consequence rather than lost content, it did not redden this gate, and it already carries a
  written fix. Left open.
- **#700**, filed from #10 rather than fixed here: a workflow authored through the admin API is
  structurally valid and semantically empty. A `paid` state whose transition lacks
  `effect.mark_paid` never stamps `paidAt`, so the invoice refuses an order the panel shows as paid;
  a `refunded` state whose transition lacks `pre.refund_payment` marks the order REFUNDED while no
  money moves and no `OrderRefundAttempt` row is written. The seeded default gets both right, so the
  exposure is entirely in workflows an admin authors. Deciding between a refusal and a panel warning
  is a contract call on a supported surface, not a test-economics lane's.

## A note for whoever merges

**`Closes` fires for at most four issues** (#699). This description declares five, ordered so
**#696 is first** — it is the `priority::high` data-loss path and the one that must not be left
open silently. The coordinator audits and hand-closes the remainder after the merge.

- **CI is not switched to `test:impacted`**, by AC 6 and on purpose.
