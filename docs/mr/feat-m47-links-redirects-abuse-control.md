# M47 — Links, Redirects & Abuse Control

## Summary

Four gaps, three of them security-shaped, and one of them the highest-value item in the
backlog.

**From:** nothing collected a not-found, and **there was no redirect table at all** — changing
an entry's slug silently discarded every link anybody had ever made to it, every printed URL
and all the accumulated search ranking, with nothing anywhere saying so. There were no short
links. Rate limiting and anti-automation worked but nothing **persisted** across windows, so
an attacker who waited accumulated no consequence. And `sitemap.service.ts` knew its sources
directly, so a new publicly-addressable thing was missing from the sitemap silently.

**To:** failing URLs collected in aggregate and turnable into redirects in one action;
redirects created automatically on a slug change, with chains collapsed and loops refused;
short links that measure without tracking; persistent blocks that escalate, expire and lift
quickly; and a sitemap that assembles itself from a contributor registry, splits across an
index, and can never disagree with its own HTML twin.

## Scope

All thirteen sub-tasks of the engineering breakdown, in dependency order:

| Group                    | Tasks          | What it delivers                                                                                                                                 |
| ------------------------ | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Broken links & redirects | T47.1a–T47.1d  | the not-found collector, the redirect record and its constraint, automatic redirects on a slug change, and resolution with loop and depth limits |
| Short links              | T47.2a, T47.2b | keys whose entropy follows the target's visibility, and aggregate-only measurement                                                               |
| Abuse control            | T47.3a–T47.3d  | per-action policies, cross-action accumulation, the early gate, and the operator surface                                                         |
| Sitemap                  | T47.4a–T47.4c  | the contributor registry, index splitting with locales and exclusions, and the HTML sitemap                                                      |

Breakdown: `docs/milestones/M47-links-redirects-abuse-control.md`. Thirteen commits; feature
commits and regenerated artefacts are kept separate.

## Key changes

### The redirect surface is an open-redirect surface, and is treated as one

The evasion corpus in `test/fixtures/open-redirect-corpus.ts` was written **before** the
validation, which is the only order that works — a corpus written afterwards tests the
implementation's own idea of what an attack looks like. Replacing `validateRedirectTarget`
with the naive check everyone writes first ("does it start with a slash?") lets **12 of its
entries through**, including every protocol-relative, backslash and tab-collapsing shape.

It is a fixture rather than a test file on purpose: short links are the same abuse surface with
another name, and their tests drive the **same** corpus. If a short link had needed a different
one, the constraint would have been implemented twice.

One corpus entry was **wrong** and was moved to the accepted list with its reasoning:
`/%2f%2fevil.example` does not leave our origin, because a browser does not decode `%2f`
before resolving. Keeping it would have forced the validator to refuse every legitimate path
containing an encoded slash — an over-strict rule bought with no security at all. Checked
against the URL parser, not assumed.

### The slug-change redirect is hooked at the write, not at the callers

T47.1c AC6 asks that _every_ path which can change a slug creates a redirect. Written as a list
of callers that assertion rots the moment somebody adds a seventh path, so the redirect is
created inside `updateEntry`'s transaction — the single place an entry's `slug` is written. The
admin editor, a bulk edit, a translation write and a restore all reach it, and a path added
next year inherits the behaviour. It also makes the move and its redirect atomic.

Chains are **collapsed**, not walked: six renames leave every historical path pointing straight
at the current one. A slug changed _back_ leaves no loop. A rule that would send visitors away
from a path content has just moved to is cleared — the one place an operator's own rule is
discarded, so it is logged and says why.

### Measurement that refuses to become a tracker

The precedent stores `ip`, `os`, `browser` and `user_agent` **per click** in `forwarder_logs`,
and the same four in `rates` for a different feature — a habit rather than a slip. Here a
thousand clicks are one row that says a thousand. The short-link resolver is not given the
request, so there is no address or user agent in scope to store even by accident, and the leak
tests assert the absence against a request carrying all four **and** against the schema, so a
column added later fails rather than leaks.

### The abuse control closes the gap the existing controls cannot see

Every existing control is untouched and still runs. What none of them can do is remember, so an
attacker distributing attempts just under each threshold accumulates no consequence. The
cross-action aggregate is the answer: nine payment attempts, twenty sign-ins and fourteen OTP
requests trip nothing individually and are forty-three hostile acts in an hour. The test
constructs exactly that.

Because false positives here are **certain** rather than possible — corporate NAT and mobile
carriers share addresses — the design is built around surviving them: `expires_at` is NOT NULL
so a permanent block cannot be written even out of band; a lift takes effect on the _next_
request; an authenticated session is never refused by an address rule; and the refusal returns
the same code an ordinary rate limit does, so a blocked address cannot tell which it is.

D47.2 is implemented as decided — the counter degrades to a bounded local one at
`limit / EXPECTED_INSTANCES`, neither open nor closed — and its test drives a **real** ioredis
client at a genuinely closed port, because a fallback only ever exercised through a mock is a
fallback nobody has run.

### The sitemap assembles itself, and both formats share one exclusion

Contributors declare their URLs with per-URL last-modified, change frequency and priority.
`buildSitemap` — the endpoint the storefront already reads — now goes through the same
assembly, so three formats cannot disagree about what the site publishes. Its response contract
is unchanged.

D47.4's shared predicate is the security-critical part: a sitemap listing a restricted URL
discloses it permanently, to everyone, in a document we do not control the caching of. There is
one predicate, and the test drives one corpus through both formats. The M48 entitlement hook
**exists and excludes** even though M48 has not landed — an absent hook is one M48 would have
to remember to add, and forgetting it is the disclosure.

D47.1's materialisation: a queued rebuild writes each shard, the route serves what is stored,
and a miss builds exactly **one** missing shard so a cold instance answers correctly rather
than 404ing until a job has run.

## Testing & verification

| Gate                                        | Result                                        |
| ------------------------------------------- | --------------------------------------------- |
| `typecheck`                                 | clean                                         |
| `lint`                                      | clean, `--max-warnings=0`                     |
| `format:check`                              | clean                                         |
| `gen:inventory:check` / `gen:bundles:check` | up to date                                    |
| Full suite                                  | **531 files, 4797 tests, 0 failures**, exit 0 |

Test count **4551 → 4797** (+246), across 520 → 531 files. Endpoints **546 → 567**.

The last ten come from a guard added after review, at the coordinator's request: M40 found
that classifying a NOT NULL column for nulling rolls the erasure back and leaves a person's
data **entirely** un-erased. `personal-data.test.ts` now derives the columns the erasure would
actually write NULL to — `columns` under `scrub`/`detach`, plus the `link.via` under `detach` —
and checks each against schema nullability, so that bug cannot be committed again.

Every guard in this branch was **watched failing against the broken code**, and the exercise
found three tests that were not testing what they claimed:

- the sitemap set-comparison compared two derivations of one array — trivially equal, proving
  nothing. It now parses the URLs back out of the **rendered** documents, and breaking the HTML
  renderer fails it.
- the debounce test drove `prisma.entry.create` directly, which never asks for a regeneration.
  It now drives the real write path, and removing the debounce fails it.
- the shadowing-rule guard in the redirect mirror had no test at all; the case is now covered.

Breaks that were confirmed to fail: the naive same-origin check (12 corpus entries), awaiting
the not-found write (404 goes from instant to 1022ms), removing the collector's eviction (41
rows under a cap of 10), adding a `userAgent` column, dropping the chain collapse, a
synchronous redirect hit-count, a synchronous click count, one key length for all short-link
targets, and skipping validation on the redirect UPDATE path.

## Behavior / compatibility

- `GET /seo/sitemap` keeps its response contract exactly; only its source changed. It now also
  includes static routes and taxonomy terms, which it did not before, because it knew one source.
- The 404 response is unchanged in shape. A path with a live redirect now returns 301/302 before
  the 404 is composed.
- No existing rate limiter, lockout or anti-automation behaviour changed. T47.3 is additive.

## Migrations & ops

Five migrations, all in this lane's assigned `202608317xxxxx` band:

| Migration                        | Adds                                                          |
| -------------------------------- | ------------------------------------------------------------- |
| `20260831700000_not_found_paths` | `not_found_paths`                                             |
| `20260831710000_redirects`       | `redirects`, with a CHECK on the status code                  |
| `20260831720000_short_links`     | `short_links`, `short_link_click_days`                        |
| `20260831730000_abuse_control`   | `ip_blocks` (NOT NULL expiry, target CHECK), `abuse_counters` |
| `20260831740000_sitemap_shards`  | `sitemap_shards`                                              |

Every migration is **hand-written**. `prisma migrate diff` wanted to fold in three statements
belonging to the pre-existing drift filed as #571 — the `entry_prices` DROP INDEX, three
`profile_field_definitions` DROP DEFAULTs and a `stock_waitlist_entries` RenameIndex — and none
of them are here. `prisma format` was never run, so the schema diff is one appended M47 block
and nothing else.

**New env var:** `EXPECTED_INSTANCES` (default 1), in `src/config/env.schema.ts` and
`.env.example`. Read **only** when the shared limiter store is unreachable; it is D47.2's
divisor. A deployment leaving it at 1 behind four instances gets four times the intended limit
during an outage.

**New settings** (no migration; they are rows): `not_found_max_paths`,
`not_found_resurface_after_hits`, `redirect_allowed_hosts`.

### For the coordinator

- **Pinned count:** the notification event registry goes **70 → 71**. Both numbers were read by
  _executing_ the registry, never by adding to a literal. Reconcile on the merged tree.
- `security.ip_block.created` deliberately **omits** `transactional`, which does not exist in
  `NotificationEventDefinition` on this base and is a `tsc` error rather than a no-op. Its value
  is `true` and a comment where the property goes says so.
- `RESERVED_BY_ANOTHER_LANE` reserves 90–99 for M40 and M41; clear what has landed.
- **T30.13 gives up its `seo` area** to the new T30.102. It kept SEO while SEO was three
  read-only reads; M47 makes it a surface with an index, shards and two formats, and leaving it
  there took that bundle to thirteen endpoints — over the cap.
- Bundles added: **T30.100** (broken-link queue and redirects), **T30.101** (short links),
  **T30.102** (sitemap and robots).

## Security 🔒

- **Open redirect** is the headline risk and has an evasion corpus, one validator shared by
  redirects and short links, and an allow-list that lives in **settings** rather than in the
  `links` permission — extending it is the actual lever, and it belongs with settings
  administration rather than with the person who edits pages.
- **Short-link entropy follows the target's visibility.** A published page gets a printable
  7-character key; anything else gets 130 bits. An operator cannot hand-pick a short key for a
  non-public target, so the rule is not one form field away from being switched off.
- **Enumeration**: every short-link refusal is byte-identical — disabled, expired, deleted
  target and never-existed are indistinguishable.
- **No address book.** Blocks store an HMAC keyed with the instance secret; a CIDR is in the
  clear only because a hash cannot be range-matched. Nothing raw reaches the table, the audit
  log or the ops alert — all three asserted.
- **Sitemap disclosure**: one exclusion predicate, both formats, asserted per reason and per
  format.
- Two bugs found by the tests rather than confirmed by them: `parseCidr` accepted an **empty
  prefix** (`Number("")` is 0, so `203.0.113.0/` parsed as `/0` — a block matching every address
  on the internet), and an operator could point a short link at **another organisation's** entry
  and learn it existed from the refusal.

## Reviewer guide

Start here, in this order:

1. `src/services/seo/redirect-target.ts` with `test/fixtures/open-redirect-corpus.ts` — the
   security core of the first half, and the file most worth disagreeing with.
2. `src/services/seo/sitemap/exclusion.ts` — one predicate, and the argument for why it is one.
3. `src/services/security/sensitive-actions.ts` and `degradable-counter.ts` — the policy
   registry and D47.2's trade.
4. `src/services/seo/entry-redirect.service.ts` — the highest-value behaviour in the milestone,
   and the one hooked at a repository write rather than at callers.

## Refs

Closes #112. Closes #483. Closes #484. Closes #485. Closes #486. Closes #487. Closes #488.
Closes #489. Closes #490. Closes #491. Closes #492. Closes #493. Closes #494. Closes #495.
Closes #108. Closes #109. Closes #110. Closes #111.

Decisions implemented: D47.1 (materialised shards), D47.2 (bounded local counter), D47.3
(this lands before M44 T44.5b), D47.4 (one exclusion predicate).

Ideas left out of scope, already filed: IDEA-47.1 … IDEA-47.10 (#496–#505).

## Deliberately not done

- **T47.1c AC7** — descendants of a moved parent. Composed URLs are M44 T44.5b and do not exist
  on this base, so no descendant's URL can change when a parent moves. Per D47.3 this lands
  first, so what M47 owes M44 is the **mechanism**: `recordPathMoves` takes many moves in one
  operation, collapsing and de-looping exactly as a single move does, and its bulk path is
  tested directly with fifty moves. M44 hands its descendants here rather than writing
  redirects its own way.
- **Short links are not a sitemap contributor**, despite the breakdown listing them. A short
  link is a 302; listing redirects in a sitemap means listing URLs that are not pages, and at
  worst makes the short path compete with the real one as duplicate content. The pages those
  links point at are already contributed by `content.entries`.
- **Performance budgets are recorded as measured-in-test, not benchmarked.** The cost
  assertions are query counts and write counts rather than latency numbers, which is the
  stronger claim for these particular ACs; a benchmark run belongs to the serial harness.

## Checklist

- [x] All ACs met, or reported unmet with the reason (see _Deliberately not done_)
- [x] Green gate: typecheck · lint · format · generated artefacts · full suite
- [x] Every new guard watched failing against the broken code
- [x] Registries reached: personal-data · scoped-tables · retention (+ purge job) · copy
      behaviour · permission catalog · audit vocabulary · notification events · both message
      catalogues · endpoint inventory · bundle map
- [x] Docs + OpenAPI updated
- [x] No AI trace
