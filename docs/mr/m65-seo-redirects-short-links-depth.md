# M65 — SEO, Redirects & Short Links Depth

**Branch:** `feat/m65-seo-redirects-short-links-depth` · **Base:** `afc2fddc` (M64's merge)
**Breakdown:** [`docs/milestones/M65-seo-redirects-short-links-depth.md`](../milestones/M65-seo-redirects-short-links-depth.md)

## Summary

M47 built routing that is exact, inbound and self-contained. M65 is where each of those stops being
one of those things: a rule instead of a row, a campaign instead of a count, a decided position on
crawling, and — for the first time in this codebase — an outbound request.

## Scope

| task                                       | issue | state   |
| ------------------------------------------ | ----- | ------- |
| T65.1 — pattern redirects                  | #497  | ✅ done |
| T65.2 — one canonical answer               | #505  | ✅ done |
| T65.3 — campaign attribution               | #499  | ✅ done |
| T65.4 — QR codes                           | #498  | ✅ done |
| T65.5 — `safeFetch` + the smallest checker | #503  | ✅      |

#504 was **declined during breakdown** (D65.3) — the sitemap ping endpoint returns 404 from Google
and 410 from Bing, so built as written its only effect would be a log line.

---

## T65.1 — Pattern redirects (#497)

**Commit:** `54a372df`

One rule for a whole moved section, as a second matching mode on the table that already holds
redirects — `match_kind` (`exact` | `pattern`) plus `sort_order`, defaulted so every existing row
keeps exactly the meaning it has today.

### The decisions that cost thought

- **The syntax is restricted, and never compiled** (D65.1a). Prefix, suffix, one `*`. Matching is
  `startsWith` + `endsWith` over two strings, so there is nothing to backtrack over and no
  evaluation timeout is needed — the absence of runtime risk is structural rather than bounded.
  Metacharacters are refused at save with a message naming the supported form, because patterns run
  on the 404 path and an operator-authored regex there is a denial of service one save away.
- **AC 8 read through D65.1a.** The AC is written in regex terms ("a replacement referencing `$3`
  when the pattern has two groups"); the restricted syntax has exactly one capture, so `$1`, `$2`
  and `$3` are all refused with one message naming `*` as the form that works.
- 🔴 **AC 5 is decided algebraically, not by probing.** A probe capture answers "does THIS value come
  back"; the question is "does ANY value come back". With one wildcard the two ends of the output
  can be decided independently, and then a second, separate question decides whether it is a LOOP or
  just a chain: the capture's length changes by `(|head| − |prefix|) + (|tail| − |suffix|)` per pass,
  a constant. Negative terminates. Zero or positive never shortens, and that is the loop.
  **This second half was added after the first version refused `/*.html` → `/*`** — a legitimate
  extension-stripping rule whose output re-enters and always shrinks.
- **AC 4 needed no new mechanism and gained a reason to exist.** `bustRedirects` already drops the
  whole cache on every redirect write; D65.2 is what makes that bluntness load-bearing rather than
  merely tidy, since a new pattern turns an unknown number of cached misses into matches and there
  is no key to invalidate.
- **A disabled EXACT rule still stops the walk** (the M47 rule, unchanged) — so disabling one exact
  rule is how an operator carves an exception OUT of a pattern. A disabled PATTERN is skipped and
  the next rule answers, because that is what "disabled" means in an ordered list. The asymmetry is
  deliberate and commented.

### 🔒 Security

- **The capture is attacker-controlled and is spliced into a URL.** The expanded target goes back
  through `validateRedirectTarget` — the same validator every stored target passes, not a cheaper
  approximation — with the stored target's own host as the allow-list. A rule the save path
  ACCEPTS (`/o*` → `/*`) becomes an open redirect for the request `/o/evil.example`: the capture
  carries a leading slash, and `/` + `/evil.example` is `//evil.example`. Sabotage confirmed it
  serves a 301 to another site without the guard.
- **An external target's wildcard may only sit in the path.** `https://ok.example*` with a capture
  of `.evil.example/x` would let the capture write the host. The host allow-list refuses this first
  in the ordinary case; the guard is what holds when an operator pastes a starred entry into the
  allow-list itself. Both layers are asserted.

### Sabotage — every guard verified against broken code

| break                                      | result                                                                  |
| ------------------------------------------ | ----------------------------------------------------------------------- |
| self-match check disabled                  | 3 unit tests fail (AC 5)                                                |
| `bustRedirects()` removed from create      | the cached-miss test fails: 404 where 301 was expected (AC 4)           |
| expanded-target guard disabled             | the open-redirect test fails: **301 to `//evil.example`**               |
| `matchKind === "exact"` check removed      | ordering is bypassed — `/first/*` served where `/second/*` was expected |
| `matchKind` dropped from the pattern query | **PASSED — see below**                                                  |

🔴 **The fifth sabotage passed, and that is the finding of this task.** Removing
`where: { matchKind: "pattern" }` turns the pattern query into a full-table read, and the evaluation
counter did not move: every exact row fails to parse as a pattern and is dropped _before_ it can be
evaluated. "Rules evaluated" and "rows read" are two numbers and only one of them is the cost. A
second seam, `patternRowsLoaded()`, now measures the read — and the same sabotage fails **53 vs 3**.

Also confirmed the hard way: **`git checkout --` restores from the INDEX**, and it silently reverted
the counter I had written but not staged. Re-applied, then staged before every later break.

### Registries and shared files touched

- `prisma/schema.prisma` + migration `20260908150000_redirect_pattern_rules` — two columns, one
  index, one CHECK. **No new model**, so no registry entries are owed.
- `src/i18n/messages/{en,fa}/links.ts` — nine pattern refusals, both locales.
- `src/i18n/messages/{en,fa}/transfer.ts` — one import cell error, both locales.
- Export + import definitions for redirects: `matchKind` and `sortOrder` are **writable columns**,
  because a file that could not carry them would re-import `/old/*` as an exact redirect from a
  literal path nothing requests — silent data loss in the one file whose purpose is moving rules
  between instances.
- `docs/endpoints/openapi.json` regenerated.

### Acceptance criteria

All ten met. AC 1 asserted before and after — and the instrument was **widened**, because patterns
added a second way to read the redirect table and the old spy watched only `findUnique`.

### Contract

`spec:diff` against the merge base: **12 additive changes, no breaking changes.** No
`breaking-change` label and no `docs/api-versioning.md` row are owed for this task.

### Deliberately not done

- Write-time ring detection does **not** walk pattern rules. A pattern's source is a rule rather
  than a path, so no walk between rows can arrive at it; the fixed point inside one rule is refused
  at save (AC 5) and a ring built across rules is caught at resolution by `MAX_CHAIN_DEPTH` (AC 6).
- `MAX_PATTERN_RULES = 100`, enforced at the write **and** as the resolver's `take`. Not in the ACs;
  added because the pattern pass is an ordered scan on the 404 path, so an unbounded rule table is
  an unbounded scan on the traffic least worth spending anything on.

---

## T65.2 — One answer to "what is the canonical URL for this" (#505)

**Commit:** `75288752`

### 🔴 The finding: the breakdown said two readers. There were five

F7 predicted "a third reader is where they start to disagree". Reading the code
first found **five** hand-written copies of `canonicalPath ?? /{slug}` — four in
TypeScript and one in raw SQL:

| where                                       | what it decided                                     |
| ------------------------------------------- | --------------------------------------------------- |
| `entry-redirect.service.ts`                 | where an automatic redirect POINTS after a move     |
| `sitemap/contributors.ts`                   | which URL is PUBLISHED for an entry                 |
| `sitemap/registry.ts`                       | whether a routable type is missing from the sitemap |
| `content/seo/entry-jsonld.ts`               | the `url` a search engine indexes the page AS       |
| `repositories/content/search.repository.ts` | the `path` a search hit carries                     |

And they had **already disagreed**, in the way that hides: they agreed on the
RULE and differed on the TREATMENT. Only the redirect mirror normalised, so an
entry whose `canonicalPath` was typed `/Shoes/` produced `/shoes` from one reader
and `/Shoes/` from the other four — a canonical naming a URL that redirects,
which is the exact defect a canonical exists to prevent. It also made
`sitemap/registry.ts`'s coverage guard compare a normalised path against an
un-normalised set, so it could report a covered type as missing.

All five now call `canonicalPathOf`, or interpolate `CANONICAL_PATH_SQL` from the
same module. `test/unit/canonical-url.test.ts` scans `src/` and fails naming any
file that states the rule itself — with a non-vacuity control asserting the
detector finds the real implementation.

### The rule is now enforced at the WRITE as well

`validateSeo` stores `canonicalPath` already normalised. A value corrected at
every reader is a value each new reader can forget to correct; correcting it once
where it is written is what makes the readers agree by construction. Rows written
before this task are still answered correctly on read — only the reverse lookup
("what is the canonical for this path") cannot find such a row by its normalised
form, and rewriting existing operator content is a bigger decision than this task.

### The surface — `GET /seo/canonical`

D65.4: this is a headless API, so the deliverable is not a tag. Three mutually
exclusive ways in — `?path=`, `?typeKey=&slug=`, `?typeKey=&urlKey=` — one answer
out: the canonical path and absolute URL, the locale alternates, and whether the
requested path _redirects_ to the canonical rather than being it.

- **AC 7 is the one worth reading.** A path that redirects is resolved through
  `resolveRedirect` FIRST, and the test asserts the answer is a path that does
  not itself redirect — not merely that it differs from the request.
- **Not cacheable**, unlike its `/seo` neighbours: the answer depends on the
  caller. A shared cache would serve one member's answer to everybody.

### 🔒 Security

- The gate is `whereFor(PUBLIC_VIEWER)` in the query plus `isVisible` per row —
  **the same two the public entry read applies**, not a second pair. The first
  draft had only the second, so a role-restricted entry and an authoring
  TEMPLATE were both answerable here while being 404s from `/content`.
- A refusal is the SAME 404 as a path that does not exist, asserted by comparing
  the two response bodies rather than the two status codes.
- Alternates are gated per sister, so a translation the caller may not read is
  absent rather than listed — listing it discloses that it exists.

### Sabotage — every guard verified against broken code

| break                                                   | result                                      |
| ------------------------------------------------------- | ------------------------------------------- |
| `whereFor(PUBLIC_VIEWER)` removed                       | restricted entry answers 200 instead of 404 |
| `canonicalPathOf` stops normalising                     | `/Shoes/` answered instead of `/shoes`      |
| the redirect is not followed                            | the moved path 404s instead of answering    |
| a second copy of the rule restored in `contributors.ts` | the structural test names the file          |
| the per-row entitlement gate removed                    | members-only entry answers 200              |
| the per-SISTER gate removed                             | **PASSED first time — see below**           |

🔴 **The sister gate's sabotage passed, and the test was green for the wrong
reason.** The restricted-sister test used a ROLE restriction, which
`whereFor(PUBLIC_VIEWER)` already excludes in the query — so it proved the query
predicate and never reached `isVisible`. An ENTITLEMENT is invisible to the query
and can only be caught per row; with that case added the sabotage fails. Two
mechanisms wear one word ("restricted"), and a test that picks the wrong one
measures the wrong guard.

### Registries and pinned counts

- `test/endpoint/_meta/organization-scope-reads.test.ts` — three entries in
  `DELIBERATELY_UNSCOPED`, with the reason: a public canonical answer has no
  acting organisation to narrow by, is narrowed by publication, and is gated by
  the same predicate as the read it describes.
- `test/endpoint/_meta/list-pagination-contract.test.ts` — one `EXEMPT` entry:
  the alternates array is bounded by the instance's enabled locales.
- **Pinned count: 735 → 736 endpoints** (`docs/endpoints/*`,
  `docs/milestones/M30-endpoint-qa-performance.md`, the Bruno collection). One
  new public route.

### Contract

`spec:diff`: **13 additive changes, no breaking changes.**

### Acceptance criteria

All seven met. AC 6 is met by _not_ building something, and is asserted anyway:
a short link answers 404, and `canonical-url.ts` records why — a short link is
always a 302 and never serves content, so #505's premise ("duplicate content
across composed URLs **and short links**") is half wrong.

---

## T65.3 — Campaign attribution that stays aggregate (#499)

**Commit:** `cb81342b`

A campaign is a **dimension on the daily counter**, not a table. `ShortLinkClickDay` gains
`campaign` and its unique key becomes `(shortLinkId, day, campaign)` — one more column on the row
that already existed, which is what #499's "it stays aggregate" means in this codebase.

### 🔴 The column is NOT NULL with an empty-string default, and that is the design

A nullable campaign is the obvious shape and it is the trap: in PostgreSQL two nulls are not equal,
so the unique key would not constrain the no-campaign rows at all — the counter's upsert would
insert a new row on **every flush** and the count would silently stop accumulating. The empty string
is also exactly what every pre-M65 row means, so the backfill is the default rather than an UPDATE.

### 🔒 What the resolver is now given, and the two independent bounds

Following a short link used to be handed the key and nothing else — a stronger guarantee than a
rule, because there was nothing in scope to store by accident. This widens it by one thing, the
request's query string, and bounds it **twice, independently**:

- `readUtmParams` reads five `utm_*` keys and looks at nothing else;
- `appendUtmParams` iterates the five declared keys rather than whatever it was handed.

Sabotaging one leaves the other holding: widening the reader alone still does not forward an ad
network's `fbclid` to the destination. Both are asserted, and only `utm_campaign` is ever stored.

### D65.6a — stored AND appended, destination wins

The campaign is recorded for our counting and appended so the storefront's analytics sees it — with
the destination's own value standing where it already carries the parameter. Without that rule a
short link silently rewrites somebody's campaign, and **their** report becomes wrong rather than
ours, which is worse because we never find out.

### AC 8 — the cap is measured against what is STORED

An unbounded dimension is a table that grows with traffic: the per-click table this feature refuses
to build, arriving by the back door. Fifty distinct campaigns per link per day, and everything past
it counted under `(other)` rather than dropped.

Two details that are decisions rather than details:

- **the cap is applied at the FLUSH, against the database**, not in the buffer. A buffer-side cap is
  per-process and resets on every deploy, which is not a bound on a table;
- **`(other)` cannot be produced by `normaliseCampaign`** — the parentheses are outside the slug
  charset — so the bucket means exactly one thing and cannot be confused with a campaign somebody
  named "other". Neither declared bucket consumes a cap slot.

### 🔴 A reader the dimension would have broken

`shortLinkClickSeries` (the `/clicks` endpoint) did a `findMany` over the table. With a campaign
column it would have returned **the same day several times, each with a fraction of its clicks** —
a chart quietly lying. It now sums across campaigns, and a test asserts one point per day.

### AC 7 — the report is a definition, not an endpoint

`links.short_link_campaigns` in M43's registry: a definition file, one registry line, and a new
`report` action on the existing `links` resource. No route, controller, response schema, permission
check, cache strategy or export path — each of which would have been a second implementation of
something that already works. `content:manage` expands to every action on `links`, so the new
permission is reachable rather than a gate nobody can pass (#691's shape).

### Sabotage — every guard verified against broken code

| break                                                            | result                                                |
| ---------------------------------------------------------------- | ----------------------------------------------------- |
| the cardinality cap removed                                      | 60 named campaigns stored where 50 was the bound      |
| the cap measured against an empty set instead of the stored rows | same failure — the bound is the table, not the buffer |
| the destination stops winning a UTM collision                    | the request's campaign overwrites the deliberate one  |
| `readUtmParams` returns the whole query                          | the unit bound fails                                  |
| `appendUtmParams` forwards what it was handed                    | `fbclid` reaches the destination                      |
| the per-day series stops summing                                 | two points for one day                                |

🔴 **Sabotaging the reader alone did NOT fail the privacy endpoint test**, and that is information
rather than a pass: only `utm_campaign` is stored, so widening the reader cannot change what is in
the table. The observable consequence is on the _append_ path, so that is where the second assertion
now is. One sabotage, two bounds, two separate guards.

### Registries and pinned counts

- **Pinned count: 15 → 16 registered reports** (`test/unit/report-definition-cost.test.ts`), raised
  in the same commit as the definition, which is what that pin exists for.
- `src/services/authz/catalog.ts` — `links` gains the `report` action.
- `src/services/reports/registry.ts` — one line.
- Migration `20260908160000_short_link_campaign`: one column, one unique key replaced, one index.

### Contract

`spec:diff`: additive only, **no breaking changes**. The `/s/:key` route deliberately declares no
querystring schema — a short link comes back from the wild carrying whatever a mail client appended,
and a schema refusing unknown properties would turn `?fbclid=…` into a 400 on a link that works
everywhere else.

### Acceptance criteria

All eight met.

---

## T65.4 — QR codes for short links (#498)

**Commit:** `84aec0dc`

`GET /admin/links/short-links/:id/qr` answers an **SVG**, not the JSON envelope: the caller is a
print workflow or a download button, and a base64 payload inside JSON is a step every consumer
would implement slightly differently. Vector rather than raster because a code that goes on a box is
scaled by whoever lays out the box, and a resampled raster stops scanning at the size somebody
actually needed.

### ⚠️ A NEW RUNTIME DEPENDENCY — `qrcode-generator@2.0.4`

**MIT, zero dependencies of its own, pinned exactly rather than by range.** Flagging it explicitly
because #749 is open precisely because the gate does not check dependency licences, and because the
GPL finding (#711) came from reading rather than from tooling.

Writing the encoder by hand was the alternative and it is the worse one, for a reason specific to
this format: **a QR code with a subtle Reed-Solomon bug still looks like a QR code.** It renders, it
has finder patterns, it passes any test asserting its shape — and it does not scan. Verifying an
encoder properly means decoding its output, which means writing a decoder, which would be a second
implementation of the same misunderstanding.

The **exact pin** is about print, not tidiness. Mask selection and version choice are implementation
decisions a patch release is entitled to change. Both codes would scan; they would not be the same
picture — and the picture is on ten thousand boxes. The pin is what makes AC 6 true across a deploy
rather than only within one.

### The decisions

- 🔒 **AC 2, local, asserted on the SOURCE not the output.** A test scans `short-link-qr.ts` for
  `fetch(`, `http.request`, `axios` — an output-only assertion cannot see a module that fetches the
  matrix and then draws it locally. A third-party image service would be told every short link,
  including the long unguessable ones that exist because their targets are not public.
- 🔒 **AC 5, a dead link's code requires an explicit ask.** Refusing outright is wrong — an operator
  reprinting packaging needs the code already on the boxes. Generating silently is the more
  expensive mistake: ten thousand boxes carrying a URL that 404s. So an inactive link is a **409
  naming which state it is** (disabled and expired need different decisions), and generates on
  `?includeInactive=true`. The response header `x-short-link-live` carries the state so a download
  button can warn without parsing the file.
- **One `<path>`, not one `<rect>` per module.** A 33×33 code is a thousand modules; one path is the
  same picture in a fraction of the bytes and arrives in a layout program as a single object.
- **The quiet zone is painted, not transparent.** A code on a dark panel with no white ground does
  not read, and that is not the layout's job to remember.
- **AC 6 cacheable, `private` not `public`** — the encoded URL may be an unguessable key for an
  unpublished target, and a shared cache in front of an admin surface serves one operator's request
  to another. The ETag is built from what decides the picture; a click does not bust it.

### Sabotage

| break                                 | result                                     |
| ------------------------------------- | ------------------------------------------ |
| the dead-link gate removed            | a disabled link answers 200 instead of 409 |
| the code stops being deterministic    | the byte-identity test fails               |
| the URL stops coming from the setting | **PASSED first time — see below**          |

🔴 **The AC 4 sabotage passed, and the test was a tautology.** It compared the endpoint's output
against `qrSvgFor(shortLinkPublicUrl(...))` — the same function being sabotaged — so both sides moved
together. A test that asks the subject what the answer is has asserted nothing. The expected URL is
now built by hand in the test, with a second assertion that the wrong address really would produce a
different document. The sabotage then fails in both the endpoint test and the unit one.

### Contract

`spec:diff`: `/admin/links/short-links/{id}/qr` is a new path. Additive, **no breaking changes**.
Pinned endpoint count moves again with the new route.

### Acceptance criteria

All six met.

---

## T65.5 — 🔒 `safeFetch`, and the smallest checker that can use it (#503)

**Commit:** `5ced6bc0`

Two deliverables, and the first is the durable one. `src/lib/http/safe-fetch.ts` is a **server-side
request forgery boundary**: the one sanctioned way out of this process. The link checker is its first
consumer and is deliberately minimal.

### 🔴 The breakdown's premise was wrong, and this is the finding

F5 said _"no outbound HTTP to arbitrary hosts anywhere"_. Reading the tree found **ten raw `fetch(`
call sites**. Six take a compiled-in host — VIES, the ECB rate feed, Stripe, Twilio, ZarinPal, and the
captcha verifier's closed provider map — and no input can steer any of them. **Four take a host an
operator configures, and are existing SSRF surfaces**:

| Call site                                                        | Host comes from                  |
| ---------------------------------------------------------------- | -------------------------------- |
| `lib/queue/workers/content-revalidation.worker.ts`               | the revalidation webhook setting |
| `services/automation/providers/http-json.provider.ts`            | the automation `endpoint`        |
| `services/automation/providers/http-json-generation.provider.ts` | the automation `endpoint`        |
| `services/automation/providers/http-json-vision.provider.ts`     | the automation `endpoint`        |

**None of the four was converted here, deliberately.** The revalidation webhook is the reason: an
instance whose storefront revalidation endpoint sits on a private network is a normal deployment, and
routing it through `safeFetch` would refuse it. That is a decision about what deployments are
supported, which is the owner's, not a refactor that belongs inside an unrelated milestone. So all ten
are named in an **exemptions registry** with the reason each host cannot be steered, the four are
filed as **#757**, and nothing can be added to the list by accident.

### 🔴 The first version of the boundary was bypassable by the plainest input there is

The tests found it on their first run, and it is worth stating plainly because the code looked right:

> `http.request` calls its `lookup` function **only for a hostname**. Given
> `http://169.254.169.254/`, the host is already an address, there is nothing to resolve, and it
> connects directly — so `guardedLookup`, the entire boundary, never runs.

`http://169.254.169.254/latest/meta-data/` went straight through and **answered 200** on the
development machine. `http://10.0.0.1/` "failed" only because it timed out. The single most valuable
target in the whole range table was reachable by the most obvious input anybody would try.

The fix judges a literal before the request, alongside the lookup for hostnames — same table, same
reasons. It is still rule 1 and not a retreat to string matching: **for a literal, the string is the
resolved address.** Together the two leave no third way for a host to become a socket.

### The three rules, and where each lives

| Rule                                                             | Where                                                                           |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| 1. The check is on the **resolved address**, never on the string | `guardedLookup`, plus the literal pre-check in `oneHop`                         |
| 2. It runs **inside the connection's own DNS lookup**            | `lookup:` on `http.request` — there is no second resolution to disagree with it |
| 3. It runs on **every hop**                                      | redirects are followed here, manually, so each hop re-enters rule 2             |

`fetch` cannot do this: it has no lookup seam, so vetting an address and then handing it the URL
re-resolves — rule 2 lost — and pinning the address by connecting to the IP with a `Host` header
breaks TLS SNI and certificate validation. `http.request` gives the socket its address and keeps the
hostname for TLS, which is the only combination that is both safe and correct.

`ip-range.ts` is a pure table and a pure predicate, separate so the ranges are driven by a **corpus of
forty addresses** rather than by however many an HTTP test can reach. `169.254.169.254/32` gets its
own row rather than being covered silently by the link-local range around it, so the operator's report
can say _the cloud metadata service_ rather than _link-local_. **IPv4-mapped IPv6**
(`::ffff:169.254.169.254`) is judged by the **IPv4** table — the classic bypass, and the form a
dual-stack resolver actually hands back. An address that cannot be parsed is **refused**: failing
closed costs a request that would probably have failed anyway; failing open costs whatever is
listening on the address nobody could read.

### The checker (ACs 7–12), deliberately small

An operator asks → it runs once on the queue → it reports. Four outcomes, and **`REFUSED` is not a
kind of `BROKEN`** (AC 11): telling an operator that an editor's link is dead, when what actually
happened is that this server declined to connect to a private address, sends them to fix a link that
is fine — and hides the far more interesting fact that a page here points at the internal network. It
is a separate counter, a separate filter value, and it carries the refusal's own reason.

🔒 **AC 10 is enforced by what the model does not have.** `LinkCheckResult` has no body column, no
excerpt, no title. A checker that stored what it read would be a crawler with a database, and the
table would quietly fill with other people's pages — retained under our policy, exported under our
exports. The test fetches a **real body from a real server** and asserts the whole serialised row
against it, so a "helpful" excerpt column added later fails here rather than in a privacy review a
year from now.

**AC 9 — entry bodies only, said where an operator reads it.** The report carries a `coverage`
sentence naming what was looked at, because a surface silently omitted reads as a surface with no
broken links. Menus, layout blocks, taxonomy descriptions and settings are **not** checked.

**AC 12 — our own storefront is not external**, resolved through `getStorefrontUrl()` (#712). ⚠️ Still
instance-wide: an instance serving two storefronts sees only the configured one as its own, and the
`coverage` sentence says so.

### 🔴 Deferred, not missing

Named here so the next reader meets a decision rather than a gap: **scheduling** (no cron — an
operator triggers it), **per-host rate limiting** (the fixed sequential delay is the cheap version of
the same property), **`robots.txt`**, **retries** (`attempts: 1`; a half-finished run retried from the
top would re-request every URL it already asked about), **a classification taxonomy** (four outcomes,
not a redirect-chain analysis), and **further surfaces** (menus, blocks, taxonomy, settings). D65.5
scoped the checker to the smallest thing that could use `safeFetch` honestly; a checker that quietly
acquired a scheduler would also acquire a crawler's obligations.

### What the guards actually catch

| Sabotage                                                 | Result                                                                                                                                                                                                    |
| -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Judge the URL **string** instead of the resolved address | ✅ AC 1 fails — and on the **reason**, not the refusal: a string check refuses `localhost` only by accident (the string is not an address), while `evil.example` pointing at 127.0.0.1 would sail through |
| Check only the **first** request                         | ✅ AC 2 fails — the 302 into `169.254.169.254` is followed                                                                                                                                                |
| Add a raw `fetch` to an undeclared file                  | ✅ AC 5 fails, naming the file                                                                                                                                                                            |
| Pass `deniedRanges` from a `src/` file                   | ✅ fails — the escape cannot become a production habit                                                                                                                                                    |
| Fold `REFUSED` into `BROKEN`                             | ✅ AC 11 fails                                                                                                                                                                                            |
| Drop the storefront check                                | ✅ AC 12 fails                                                                                                                                                                                            |
| Drop the inter-request delay                             | ✅ AC 8 fails on the recorded sleeps                                                                                                                                                                      |
| Accumulate the response body and store it                | ✅ AC 10 fails on the whole serialised row                                                                                                                                                                |

### Registries this task moved

- `test/endpoint/_meta/organization-scope-reads.test.ts` — `checkOneRun` is `DELIBERATELY_UNSCOPED`: a
  queue job has a run id and **no actor**, so it narrows by its own run's organisation, which is the
  scope the operator's request established.
- `test/endpoint/_meta/list-filter-contract.test.ts` — the runs list is in `NO_FILTERS`: a run has a
  date, a status and five counters, and nothing anybody would search on.
- `test/endpoint/_meta/bundle-map.test.ts` — **T30.201** joins the under-floor allowlist. The
  ten-endpoint **cap** forced the split (T30.100 would have reached twelve) and it earns it on
  subject: T30.100 is _404s coming in_, and this is the only surface that makes this server connect
  outward.
- 🔴 `list-pagination-contract.test.ts` caught something real: the findings were nested in the run's
  detail response. A run reads up to 500 entries contributing up to 200 links each, so that was an
  unpaginated array whose size is set by how much content the instance has. They are now their own
  list at `/checks/:id/results`, narrowable by `outcome` — which is also where AC 11 reaches the
  operator rather than stopping at the database.
- The new-model checklist: `scoped-tables.ts`, `personal-data.ts`, `retention/policy.ts`, and a row
  factory in `organization-leakage-matrix.test.ts` (which fired, on cue).
- Queue registration in all four places: `queue-names.ts`, `queues.ts`, `worker.ts`, and **both**
  entries in `test/helpers/queue-mocks.ts`.

### Contract

`POST /admin/links/checks` (202) · `GET /admin/links/checks` · `GET /admin/links/checks/:id` ·
`GET /admin/links/checks/:id/results`. Migration
`20260908170000_link_check_runs` — two new tables, no changes to existing ones. New `outbound.*` and
`link_check.*` message keys in **both** `en/links.ts` and `fa/links.ts`.

### ACs

All twelve met. ACs 1, 2 and 5 by tests, ACs 1 and 2 against addresses that really are in the refused
ranges.

---

## Notes for the reviewer

**Start here**, in this order:

1. `src/lib/http/safe-fetch.ts` — the boundary, and the one file in this branch where a mistake is a
   vulnerability rather than a bug. Its doc comment carries the three rules and why each is where it
   is. `ip-range.ts` beside it is the table.
2. `src/services/seo/redirect-pattern.ts` — the whole restricted syntax, the self-match proof and the
   expansion guard, with the reasoning in the doc comments. Then the pattern pass in
   `redirect-resolver.ts`.
3. `src/services/seo/canonical-url.ts` — small, and the point of T65.2: five implementations became
   one, and a structural test keeps it that way.

## Testing & verification

**The ten-command gate: 10 of 10 green**, each command unpiped with its own exit code read.

| command                                                                          | result                                                                  |
| -------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| typecheck (four tsconfigs) · lint · build · format:check                         | ✓                                                                       |
| gen:inventory:check · gen:bundles:check · gen:collection:check · gen:index:check | ✓                                                                       |
| spec:diff                                                                        | ✓ — **no breaking changes**, and green without `--allow-breaking`       |
| test                                                                             | ✓ — **857 files, 8,824 passed**, 8 skipped, ~15 min at `TEST_WORKERS=4` |

New coverage in this branch: `ip-range.test.ts` (40-address corpus), `safe-fetch.test.ts` (the
boundary plus the structural registry), `link-check.test.ts` (the checker's ACs 7–12), and the
per-task suites for T65.1–T65.4.

🔴 **Every new guard was verified by breaking the code and watching it fail.** Each task's sabotage
table is in its section above. Three sabotages **passed** on the first attempt, and each one was a
finding rather than a pass — a weak test instrument, fixed:

| task  | what passed that should not have                                                                                                                                                                                                           |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| T65.1 | removing the `matchKind` filter made the query a full-table read while "rules evaluated" stayed at 6 — exact rows fail to parse and are dropped before evaluation. Rows READ and rules EVALUATED are two numbers and only one is the cost. |
| T65.2 | the restricted-sister test used a ROLE restriction, which the query's own filter already excludes — so it proved the query and never reached `isVisible`. Re-written against an entitlement, which the query cannot see.                   |
| T65.4 | the QR test compared the endpoint's output against the same function it was sabotaging, so both sides moved together. A test that asks the subject what the answer is has asserted nothing.                                                |

🔴 **The gate itself caught four more registries** that the tasks' own suites could not see: a model
pointing at `entries` owes a copy behaviour, a date-ranged contract owes a line in the calendar debt
map, a new admin list owes the demo instance a reason it is empty, and bundle ids are contiguous
integers. Fixed in `90550c2d`.

## Behaviour & compatibility

`spec:diff` reports **no breaking changes** across the milestone. Every schema change is additive and
defaulted:

- `Redirect.match_kind` defaults to `'exact'` and `sort_order` to `0`, so every existing row keeps
  exactly the meaning it has today.
- `ShortLinkClickDay.campaign` defaults to `''`, and the old `(short_link_id, day)` unique key is
  replaced by `(short_link_id, day, campaign)` — existing rows land in the empty-campaign bucket,
  which is where a link shared without parameters belongs.
- `canonicalPath` is now stored normalised. Existing unnormalised values still READ correctly,
  because the readers normalise on the way out too; the storage change stops the two from ever
  disagreeing again.

## Migrations & ops

| migration                               | what                                                               |
| --------------------------------------- | ------------------------------------------------------------------ |
| `20260908150000_redirect_pattern_rules` | `match_kind`, `sort_order`, an index and a CHECK on the closed set |
| `20260908160000_short_link_campaign`    | `campaign`, the replaced unique key, and a `(campaign, day)` index |
| `20260908170000_link_check_runs`        | two new tables for the link checker                                |

**New dependency:** `qrcode-generator@2.0.4` — MIT, zero dependencies of its own, pinned exactly
rather than by range. The pin is about print: mask and version selection are implementation
decisions a patch release may change, both codes scan, and they are not the same picture — which
matters when the picture is on ten thousand boxes.

**New queue:** `link-check`, registered in `queue-names.ts`, `queues.ts`, `worker.ts` and both
entries in `test/helpers/queue-mocks.ts`. `concurrency: 1`, `attempts: 1`.

No one-off scripts. No environment variables. Nothing to run by hand.

## Security 🔒

- 🔴 **A new outbound boundary, and the reason this milestone has a security section at all.** See
  T65.5 above: the resolved-address check, inside the connection's own DNS lookup, on every hop, plus
  the IP-literal case that bypassed the first version entirely.
- 🔴 **Four pre-existing SSRF surfaces found and filed as #757**, not silently converted — the
  revalidation webhook's private-network deployment case is the owner's decision.
- **No operator-authored regex reaches the 404 path.** T65.1's syntax is restricted and never
  compiled, so a catastrophically-backtracking pattern cannot be written, let alone saved.
- **No pattern rule can be saved whose output matches its own input**, and the runtime chain bound
  still catches the rings write-time checks cannot see.
- **No visitor address is stored** by anything added here. The campaign dimension is a column on an
  aggregate day-row, never a per-click row.
- **Asking for an entry's canonical does not disclose its existence** — the gate is the query's
  published/routable/visible filter plus a per-row and per-sister entitlement check.
- **The QR generator is local.** A third-party image service would disclose every short link,
  including the long unguessable ones whose targets are not public.

## Refs

Closes #497 · Closes #505 · Closes #499 · Closes #498 · Closes #503

Filed by this milestone: **#757** (route the four operator-configured `fetch` call sites through
`safeFetch`). #504 was declined during breakdown — see D65.3.

Related: **#712** (the storefront address as a per-organisation setting) is the open half behind both
the QR code's encoded URL and the checker's "our own storefront" test. Both state the limitation
where a reader meets it rather than hiding it.

## Checklist

- [x] All ACs met / DoD passed
- [x] Green gate: ten commands, each unpiped, its own exit code read
- [x] Docs + OpenAPI + endpoint collection regenerated
- [x] Every new guard verified against deliberately broken code
- [x] No AI trace
