# Milestone M65 — SEO, Redirects & Short Links Depth (task breakdown)

**Status:** ✅ **MERGED 2026-09-08** — !140, merge commit `c9027fa1`. Five tasks, five issues, one
commit each for the closing references; `closes-audit verify 140` reports 5 declared · 5 executed · 0
by hand, and **all five executed by COMMIT MESSAGE, none by the description** — which is why the
one-commit-per-issue rule exists (#699's description reach ends at four).
Approved by the owner 2026-09-05, with the other seven of its round.

**Deviations from this document, each with its reason:**

- 🔴 **F5 was wrong, and T65.5 is where that surfaced.** The breakdown says "no outbound HTTP to
  arbitrary hosts anywhere"; there are **ten** raw `fetch` call sites, four of them to a host an
  operator configures. Those four were **not** converted — routing the revalidation webhook through
  `safeFetch` would refuse a storefront deployed on a private network, which is a decision about
  supported deployments rather than a refactor. All ten are named in `RAW_FETCH_EXEMPTIONS` with
  their reasons; the four are filed as **#757**.
- **T65.5's report splits into two endpoints, not one.** The breakdown implies a run and its
  findings; `list-pagination-contract` caught that a run reads up to 500 entries contributing up to
  200 links each, so the findings are their own paginated list at `/checks/:id/results`, narrowable
  by `outcome`. That is also where AC 11 reaches the operator rather than stopping at the database.
- **T65.1 AC 5 needed a second half.** "Does the output re-enter the pattern" refused `/*.html` →
  `/*`, a legitimate extension-stripping rule. The criterion is "does it re-enter **without getting
  shorter**" — the capture's length changes by a constant per pass, and only a non-negative constant
  is a loop.
- **T65.2 found FIVE implementations of the canonical rule, not two**, and they had already diverged
  on normalisation (`/Shoes/` vs `/shoes`) — which also made the sitemap's coverage guard compare a
  normalised path against an un-normalised set.
  **Milestone:** `M65 — SEO, Redirects & Short Links Depth` (GitLab milestone id 466)
  **Issues:** #497, #498, #499, #503, #505 — **five.**
  **Closed during breakdown:** #504 (sitemap ping) — **declined by the owner, 2026-09-05**; the endpoint
  it targets is withdrawn by both engines, and `robots.txt` plus a correct `lastmod` already answers it.
  See D65.3.

---

## Recap — the goal, from → to

**The thesis.** M47 built routing that is **exact, inbound and self-contained**: a redirect matches one
path by key, a short link resolves one key, a sitemap is generated and served. **M65 is where each of
those stops being exact, inbound or self-contained** — a rule instead of a row, a campaign instead of
a count, an outbound request instead of a lookup.

Two of the six take this system **outside the process for the first time**, and that is the milestone's
real subject. Everything M47 does today is answerable from our own database.

**From.** A moved section is a row per URL. A short link counts clicks and nothing else. Nobody knows
which of our outbound links are dead. Nothing tells a search engine the sitemap moved.

**To.** One rule for a moved section, with the guards a rule needs; attribution on a link that stays
aggregate; a decided position on crawling; and search-engine notification **through the protocol that
actually exists in 2026**.

**Effort:** L. **Dependencies:** none blocking.

---

## What the code says — read before planning

### F1 — 🔴 #504 targets two endpoints that no longer exist

#504 asks to _"notify search engines when the sitemap changes."_ The mechanism it means — an HTTP ping
to a sitemap-submission URL — **has been withdrawn by both engines it was aimed at.**

- **Google deprecated the sitemaps ping endpoint in June 2023** and it now returns 404. Their stated
  reason: unauthenticated sitemap submissions were not useful, and the vast majority were spam.
  ([Google Search Central](https://developers.google.com/search/blog/2023/06/sitemaps-lastmod-ping))
- **Bing's `bing.com/ping` returns HTTP 410 Gone**, retired in favour of IndexNow.
  ([Ctrl blog](https://www.ctrl.blog/entry/sitemap-ping-indexnow.html))

The replacement is **IndexNow** — a different protocol with a different shape: it submits **changed
URLs**, not a sitemap; it authenticates with a key file hosted on the site; and one submission reaches
every participating engine.

**Building #504 as written would ship a feature whose only effect is a 404 in a log.** D65.3 reframes
it. This is what the research rule exists to catch, and it was catchable only by looking.

### F2 — 🔴 #505's short-link premise is wrong, and the code says why

#505 says _"duplicate content across composed URLs **and short links** needs canonicals."_

A short link **never serves content**:

> _"A short link is ALWAYS a 302. A 301 is cached by the browser, which would make an expiry
> unenforceable and a disable arrive too late… It also means the click count would stop counting after
> the first visit from each browser, which quietly makes the measurement wrong in the direction nobody
> checks."_

A 302 to the target creates **no duplicate content at all** — the short URL is never a page. Half of
#505's stated problem does not exist, and the half that does is entirely about **composed URLs**:
`slug`, `urlEncode` (M28's public url-key) and `seo.canonicalPath` are three ways to name one entry.

### F3 — 🟢 Locale alternates are already emitted

`sitemap/render.ts` writes `<xhtml:link rel="alternate" hreflang="…">` per URL, and
`sitemap/contributors.ts` groups sisters by `translationGroupId` to build them. The `xhtml` namespace
is declared unconditionally _"rather than only when an alternate is present: a shard whose namespaces
depend on its contents is a shard that breaks the day one has none."_ The hreflang half of canonical
management is done.

### F4 — 🔴 The redirect resolver has three documented properties, and #497 threatens two of them

```
It runs on the 404 path only.   — structural: a successful request never comes near this code
It caches both answers.         — a miss is cached, so a scanner asking for /wp-login.php a
                                  thousand times does not put a thousand queries behind itself
It bounds the walk.             — MAX_CHAIN_DEPTH = 3, the belt to write-time loop detection's
                                  brace: "A→B and B→C are both legal, and adding C→A closes a
                                  ring nobody's single write created"
```

`Redirect.sourcePath` is `@unique` with `@@index([enabled, sourcePath])`. **That is a keyed lookup, and
a pattern cannot use it** — a pattern must be _evaluated against_ the path, which is an ordered pass
over rules.

**And the cached-miss property is the subtle casualty.** Today a miss is cached by path, and adding
`/a → /b` invalidates exactly one key. **Adding a pattern rule can turn any number of already-cached
misses into matches**, and there is no key to invalidate — the paths it now covers are not known. A
pattern feature that does not address this ships a redirect that works for new visitors and not for
anybody whose 404 was cached.

### F5 — 🔴 #503 is an SSRF surface wearing a maintenance feature's clothes

_"Broken outbound links"_ means **our server fetching URLs found in our content**. Editors write those
URLs. A crawler that follows them will, on request, fetch `http://169.254.169.254/`, `http://localhost:*`,
and anything else inside the network the application can reach — which is the textbook server-side
request forgery vector, arriving through a feature that reads as housekeeping.

Nothing in this codebase makes outbound HTTP to arbitrary hosts today. The one allowlist that exists,
`redirect_allowed_hosts` (`redirect-target.ts:48`), governs where we may **send a visitor**, not where
we may **connect**. D65.5 treats this as the security task it is.

### F6 — 🟢 #499's aggregate discipline is already modelled, and already argued

`ShortLinkClickDay` is one row per link per day with a unique key making the counter an upsert rather
than a racy read-modify-write, and the day is midnight **UTC** _"so a series does not shift when
somebody changes a setting."_

Beside it, `IpBlock`'s header states the rule #499 must inherit: _"the address is HASHED, never stored
raw. Abuse control needs a key and an expiry, not an address book."_ #499's own text says _"it stays
aggregate"_ — the model and its neighbour already show what that means here.

### F7 — `canonicalPath` has two readers and a stated rule

`entry-redirect.service.ts:65` — _"The SAME rule `sitemap.service.ts` uses — `canonicalPath` when the
entry has one."_ Two readers agreeing by discipline. **A third reader is where they start to disagree**,
and #505 adds one.

---

## Technical research

| Finding                                                                                                                                                                                                                                                                                                                                                                                                               | What it decides                                                                               |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Google's sitemap ping endpoint was deprecated in June 2023 and now 404s; Bing's returns 410 Gone. **IndexNow** is the surviving mechanism — per-URL, key-authenticated, one call reaching every participating engine. ([Google](https://developers.google.com/search/blog/2023/06/sitemaps-lastmod-ping), [Ctrl blog](https://www.ctrl.blog/entry/sitemap-ping-indexnow.html))                                        | D65.3 — #504 becomes IndexNow or becomes nothing. Its old shape is unbuildable.               |
| The standard defence against SSRF in a link checker is **not** a URL denylist. It is resolving the hostname first and refusing private, loopback, link-local and metadata ranges **after resolution**, re-checking on every redirect hop, and refusing to follow redirects into those ranges — because a public hostname can resolve to a private address, and can change its answer between the check and the fetch. | D65.5, and it is why #503 is `effort:L` rather than the `effort:M` its issue guesses.         |
| Pattern-based redirect rules are conventionally kept **ordered, few and first-match-wins**, evaluated only after exact lookup fails — because an unordered rule set has no defined answer when two rules match, and because the exact table stays a keyed lookup that way.                                                                                                                                            | D65.1.                                                                                        |
| The recurring failure of pattern redirects is a rule whose **output matches its own input**, which write-time loop detection cannot enumerate: it is not a ring between rows but a fixed point inside one rule.                                                                                                                                                                                                       | T65.1 AC 5, and it is the discriminator between a correct implementation and a plausible one. |

---

## Decisions

### D65.1a — ✅ 🔒 The pattern syntax is **restricted**, not a regex

**Owner's decision, 2026-09-05.** Prefix, suffix and a single `*` — enough for `/old/*` → `/new/*`,
which is the moved-section case the issue exists for.

**A full regex was declined**, and the reason is where it runs: patterns are evaluated on the **404
path**, which is every request that matched no route — including every scanner probing for
`/wp-login.php`. An operator-authored regex there puts a catastrophically-backtracking pattern **one
save away** from that path. They can write it by accident, and a scanner will find it. That is a
denial of service the shop writes for itself.

The restricted syntax has **no runtime risk at all** — no backtracking, and no need for an evaluation
timeout to guard against one. And widening it later is additive, whereas narrowing a regex after
operators have written them is not.

**This is recorded as a declined alternative, not an omission**, because the first person who wants a
cleverer pattern will propose "just use a regex".

### D65.1 — Patterns are a **second, ordered pass**, after the exact table misses

Exact match stays a keyed lookup on `sourcePath` and is tried first — so the common case keeps the
index and the cost it has today. Only on a miss are pattern rules evaluated, in a declared order,
first match wins.

This preserves the resolver's first property untouched: **still only on the 404 path**, and a
successful request still costs nothing.

### D65.2 — 🔴 Adding, editing or enabling a pattern rule **invalidates the whole miss cache**

F4. There is no key to invalidate, because the paths a new pattern covers are unknown. The
alternative — leaving cached misses to expire — means a redirect that works for new visitors and not
for the people who already hit the 404, which is precisely the audience it was created for.

Blunt, and correct: pattern rules change rarely, and a cold miss cache costs one query per distinct
404 path.

### D65.3 — ✅ #504 **declined**. `robots.txt` and a correct `lastmod` already do the job.

**Owner's decision, 2026-09-05.** F1: the endpoint returns 404 from Google and 410 from Bing, so built
as written the feature's only effect is a log line — and, because nothing breaks, it would be believed
to work for months.

**IndexNow was weighed and not taken**, for one decisive reason: **Google is not a participant.** It
would pay the full cost — a per-instance key file, a queue, rate discipline, and the security-sensitive
rule that an unpublished or gated URL must never be announced — to tell Bing and Yandex a few hours
earlier. For a shop whose traffic comes from Google, that is close to nothing.

**And the owner's condition for declining is already met by design.** The argument was that engines
re-read the sitemap on their own, so a correct period in the sitemap makes the ping unnecessary. That
is exactly what M47 built and said:

```
render.ts:47-51   <lastmod> · <changefreq> · <priority>, per URL

contributors.ts:174   "The home page of a content site changes when its CONTENT does, so its
  last-modified is the newest published change rather than null. Saying 'we do not know' about the
  one URL a crawler checks most often is the answer least likely to be true — and a sitemap entry
  with no lastmod gives a crawler no reason to come back."
```

**What is lost by declining is latency, not discovery.**

**And declining now costs nothing later.** If Google ever joins IndexNow, or a client's traffic really
does depend on Bing, the work becomes small rather than large — `safeFetch` (D65.5) is the only hard
part of it and will already exist.

### D65.4 — Canonical is something the **backend answers**, not something it renders

This is a headless API; the storefront writes `<link rel="canonical">`. So the deliverable is not a
tag — it is that **for any URL we can serve or redirect to, the backend can say what the canonical is**,
from one implementation. F7: two readers agree by discipline today, and #505 adds a third.

Short links are **out of scope** for this, by F2 — they are 302s and produce no duplicate content.

### D65.5 — ✅ 🔒 The checker ships **small**, and the SSRF guard is the one part that does not shrink

**Answered by the owner, 2026-09-05:** build it in the simplest form that works, and add to it later.
Agreed — with one division that decides what "later, without damage" can mean.

The complexity splits cleanly, and only one side is deferrable:

| deferred to a later pass                                                                                                                                    | **not deferrable** |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| scheduling · per-host rate limiting · `robots.txt` · retry and flake handling · a failure-classification taxonomy · extraction across every content surface | **the SSRF guard** |

**Everything on the left is additive. The guard is architectural**, and the reason is specific rather
than dogmatic. Ship a fetcher without it and add it afterwards, and: every deployment in between is
exposed while the feature _looks_ like it works; and the retrofit must find every call site — by which
time #504's IndexNow submissions and any webhook may have written their own `fetch`.

**So the guard is what makes "add to it later without damage" true**, not a contradiction of it.
Without the guard, the later addition _is_ the damage.

And it is not the expensive half. Resolving a hostname and testing the resolved address against the
private ranges is a small function; the expensive half is the whole left-hand column.

#### The shape that ships

```
✂  scheduling            → operator-triggered; no scheduler
✂  per-host rate limiting → sequential with a fixed delay
✂  retry / flake handling → one attempt, report what happened
✂  failure taxonomy       → reachable / not, plus the status code
✂  extraction surfaces    → entry body only, and the merge request names it as the only one
✅  the SSRF guard        → in full: resolve, test the RESOLVED address, re-test on every hop
```

#### 🔴 And the guard is built as a named `safeFetch`, not inside the crawler

It is the **only sanctioned way out of this process**, with a structural test asserting that nothing
calls a raw `fetch` against a variable host. Then the cost is paid once and every later outbound
feature — IndexNow, webhooks, payment providers — inherits it rather than re-deciding it.

A guard buried inside a link checker is a guard the next outbound feature walks around without
noticing.

### D65.6a — ✅ UTM parameters are **both** stored and appended — and the destination wins a collision

**Owner's decision, 2026-09-05.** The campaign is recorded for our own counting **and** appended to
the destination, so the storefront's own analytics sees it too.

**With one rule:** if the destination URL **already carries** that parameter, **the destination's value
wins** and we do not overwrite it. Somebody who put a fully-formed UTM URL inside a short link did so
deliberately.

Without that rule a short link silently rewrites somebody's campaign, and **their** report becomes
wrong rather than ours — which is worse, because we never find out.

### D65.6 — Attribution stays aggregate, and no address is stored raw

F6. #499 says _"it stays aggregate"_, and `IpBlock`'s header says what that means in this codebase:
_abuse control needs a key and an expiry, not an address book._ A campaign dimension is a dimension on
a daily count, not a per-click row with a visitor in it.

---

## Entry criteria

- [ ] Worktree provisioned; databases and Redis allocated; harness green and naming this lane's database.
- [ ] Rebased onto `origin/main`; **`npm ci`, `prisma generate` and `node scripts/vendor/renderer.mjs`
      all re-run.**
- [x] **D65.5 answered, 2026-09-05** — the checker ships small; the guard ships whole, as `safeFetch`.
- [ ] 🟡 **#712** — the storefront address as a per-organisation setting. Not blocking: T65.5 AC 12 and
      T65.4 AC 4 state the single-`PUBLIC_WEB_URL` limitation until it lands.

---

## Exit criteria (the milestone DoD)

1. Every task's ACs covered by tests; every new guard verified against deliberately broken code, the
   break recorded in `docs/mr/<branch>.md`.
2. The ten-command gate green locally — each command unpiped, its own exit code read, nothing else
   running on the box.
3. 🔴 **A successful request still never touches redirect resolution.** The resolver's first
   documented property survives this milestone, asserted.
4. 🔴 **No pattern rule can be saved whose output matches its own input**, and the runtime bound still
   catches the rings write-time checks cannot see.
5. 🔒 **No outbound request this milestone adds can reach a private, loopback, link-local or metadata
   address** — checked after DNS resolution and on every redirect hop.
6. 🔒 **No visitor address is stored raw** by anything added here.
7. **One implementation answers "what is the canonical URL for this".** A third disagreeing reader is
   a milestone failure.
8. No AI trace.

---

## Task dependency order

```
T65.1  Pattern redirects (#497)            ── independent; the resolver task
T65.2  Canonical answers (#505)            ── independent
T65.3  Campaign attribution (#499)         ── independent
   └── T65.4  QR codes (#498)              ── deps T65.3 only for the campaign parameter
T65.5  safeFetch + the smallest checker (#503) ── independent; the security boundary
```

**Effort roll-up:** S×1 · M×3 · L×1 → **M**. #504 was declined and T65.6 shrank to M when the owner
scoped the checker down; what stayed at full size is the `safeFetch` boundary inside it.

---

### T65.1 — Pattern redirects, and the two properties they must not cost `effort:L` · deps: none

**Goal / why:** one rule for a moved section instead of a row per URL. The issue's own text says it
"needs its own guards"; F4 says which two, and one of them is not obvious.

**Personas:** 🏗️ architect · ⚡ performance · 🔒 security

**Current state:** `Redirect.sourcePath @unique`, `@@index([enabled, sourcePath])`,
`resolveRedirect` on the 404 path only, caching hits **and misses**, bounded at `MAX_CHAIN_DEPTH = 3`.

**Acceptance Criteria:**

1. **Given** a request that matches a route, **then** it never reaches redirect resolution — the
   resolver's first documented property, asserted **after** this task as it is before.
2. **Given** an exact redirect and a pattern that both match, **then** the **exact one wins** (D65.1),
   and the exact table is still a keyed lookup.
3. **Given** several patterns that match, **then** the declared order decides, first match wins, and
   the order is an operator-visible property of the rule — not insertion order by accident.
4. 🔴 **Given** a new, edited or enabled pattern rule, **then** the **miss cache is invalidated**
   (D65.2). Tested directly: cache a miss for `/old/thing`, add a pattern covering `/old/*`, and assert
   the next request redirects. **Without this AC the feature works only for visitors who have not
   already hit the 404** — which is the audience it exists for.
5. 🔴 **Given** a pattern whose replacement matches its own source, **then** saving it is **refused**.
   A rule mapping `/old/(.*)` to `/old/$1-new` maps its own output; that is a fixed point inside one
   rule, and write-time ring detection between rows cannot see it. This AC is the discriminator
   between a correct implementation and a plausible one.
6. **Given** a ring built across several rules, **then** `MAX_CHAIN_DEPTH` still serves the 404 and
   says so loudly — the existing belt, asserted to still work with patterns in the chain.
7. 🔒 **Given** an operator-supplied pattern, **then** the syntax is the **restricted** one (D65.1a) —
   prefix, suffix, one `*` — and anything resembling a regex metacharacter is **refused at save** with
   a message naming the supported forms. No evaluation timeout is needed because no pattern can be
   slow, and a test asserts a known catastrophic-backtracking string is rejected rather than compiled.
8. **Given** capture groups, **then** the replacement's use of them is validated at save — a
   replacement referencing `$3` when the pattern has two groups is refused with a specific message.
9. **Given** the pattern pass, **then** its cost is bounded by the rule count and not by the redirect
   table's size, and a test asserts the number of rules evaluated.
10. **Given** an existing exact redirect, **then** nothing about it changes.

**Definition of Done:**

- [ ] All ACs verified; AC 4 and AC 5 by direct tests; AC 1 asserted before and after.
- [ ] Sabotage: skip the miss-cache invalidation and watch AC 4 fail; remove the self-match check and
      watch AC 5 fail.
- [ ] The doc comment records D65.1 and D65.2 with their reasons, in the resolver's own idiom.
- [ ] No AI trace.

**Risks:** AC 7. "Let operators write regexes" is the obvious implementation and it puts a
catastrophically-backtracking pattern one save away from the 404 path.

---

### T65.2 — One answer to "what is the canonical URL for this" `effort:M` · deps: none

**Goal / why:** F2 removed half the problem; F7 named the real risk. Two readers agree by discipline
today, and this task adds a third.

**Acceptance Criteria:**

1. **Given** an entry, **then** **one** function answers its canonical path, and
   `entry-redirect.service.ts`, `sitemap.service.ts` and anything added here all call it. A structural
   test asserts there is one implementation.
2. **Given** `seo.canonicalPath` set, **then** it wins; **given** it unset, **then** `/{slug}` — the
   existing rule, unchanged, asserted by the existing behaviour still holding.
3. **Given** the same entry reachable by `urlEncode` and by `slug`, **then** the canonical is the same
   for both, and the API can be asked which it is.
4. 🔒 **Given** an entry the caller may not see, **then** asking for its canonical does not disclose
   its existence.
5. **Given** locale sisters, **then** the canonical is per-entry and the **alternates** are the sisters
   — reusing what `sitemap/contributors.ts` already builds rather than a second grouping (F3).
6. **Given** a short link, **then** it is **out of scope** and the doc comment says why: it is always a
   302 and never serves content (F2), so it has no canonical to state.
7. **Given** a redirect target, **then** the canonical of the destination is what a client should use —
   asserted, because a canonical pointing at a redirecting URL is the defect this feature exists to
   avoid.

---

### T65.3 — Campaign attribution that stays aggregate `effort:M` · deps: none

**Acceptance Criteria:**

1. **Given** a short link with campaign parameters, **then** clicks are counted **per campaign per
   day**, extending `ShortLinkClickDay`'s shape rather than replacing it.
2. **Given** the day boundary, **then** it stays midnight **UTC**, for the reason already in the model:
   a series must not shift when somebody changes a timezone setting.
3. **Given** the counter, **then** it stays an **upsert on a unique key** — not a read-modify-write two
   workers can race, which is what the existing unique key is for.
4. 🔒 **Given** a click, **then** **no per-click row and no visitor address** is stored (D65.6). The
   issue says "it stays aggregate"; `IpBlock`'s header says what that means here — _a key and an
   expiry, not an address book._
5. **Given** UTM parameters on the target, **then** whether they are appended to the destination,
   stored only, or both, is an explicit decision with its reason.
6. **Given** an unknown or absent campaign, **then** clicks still count, under a declared bucket — a
   link shared without parameters must not vanish from the totals.
7. **Given** the report, **then** it is a definition in M43's registry, not a bespoke endpoint.
8. **Given** high cardinality — a campaign parameter an attacker or a careless integration varies per
   click — **then** it is bounded, and what happens past the bound is declared. **An unbounded
   dimension is a table that grows with traffic**, and it will be found.

---

### T65.4 — QR codes for short links `effort:S` · deps: none

**Acceptance Criteria:**

1. **Given** a short link, **then** a QR code for it can be produced in a vector format suitable for
   print.
2. **Given** the generator, **then** it is **local** — no third-party image service. A QR endpoint that
   calls out discloses every short link to a third party and adds an availability dependency to
   printed material.
3. **Given** error-correction level and size, **then** they are choosable within declared bounds,
   because print and packaging have real requirements.
4. **Given** the encoded URL, **then** it is the short link's public URL, built from the instance's
   configured web URL — not a hostname guessed from the request. **#712** makes that value a
   per-organisation setting; until it lands the single `PUBLIC_WEB_URL` is used and the limitation is
   stated.
5. 🔒 **Given** a disabled or expired short link, **then** whether a QR can still be generated is an
   explicit decision. Printed material outlives the link, and generating a code for something already
   dead is a decision, not an accident.
6. **Given** the response, **then** it is cacheable — the same link produces the same code.

---

### T65.5 — 🔒 `safeFetch`, and the smallest checker that can use it `effort:M` · deps: none

**Goal / why:** F5 and D65.5. Two deliverables and the first is the durable one: a sanctioned outbound
boundary. The link checker is its first consumer and is deliberately minimal.

**Personas:** 🔒 security · ⚡ performance · 🎛️ admin

**Current state:** no outbound HTTP to arbitrary hosts anywhere. `redirect_allowed_hosts`
(`redirect-target.ts:48`) governs where a **visitor** may be sent, not where **we** may connect — a
different question with a different answer.

**Sub-tasks:**

- [ ] `safeFetch` — the guard, with its own tests, independent of any caller.
- [ ] A structural test refusing a raw `fetch` to a variable host anywhere in `src/`.
- [ ] Extraction of external URLs from entry bodies.
- [ ] An operator-triggered check and a report of the results.

**Acceptance Criteria — the boundary:**

1. 🔴 **Given** a URL whose hostname **resolves** to a private, loopback, link-local or
   cloud-metadata address, **then** the fetch is refused — checked **after DNS resolution**, never by
   inspecting the string. Tested with a hostname resolving to `127.0.0.1` and one resolving into
   `169.254.0.0/16`.
2. 🔴 **Given** a redirect from a public URL into such an address, **then** it is refused **on that
   hop**. One check before the first request is not enough, and this has its own test.
3. **Given** a scheme other than `http` or `https`, **then** it is refused.
4. **Given** any fetch, **then** timeout, response-size cap and redirect count are declared and
   enforced, so one hostile target cannot hold a worker or fill a disk.
5. 🔴 **Given** the whole of `src/`, **then** a structural test asserts **no raw `fetch` to a variable
   host** outside `safeFetch`. This is what makes the boundary durable rather than a habit — and it is
   the AC that pays for itself when IndexNow or a webhook is added.
6. 🔒 **Given** `safeFetch`, **then** its doc comment states that it is an **SSRF boundary**, not a
   convenience wrapper, so nobody "simplifies" the resolution step away.

**Acceptance Criteria — the checker (deliberately small):**

7. **Given** an operator triggering a check, **then** it runs on the queue and reports reachable or
   not, with the status code. **No scheduler, no retry, no classification taxonomy** (D65.5).
8. **Given** several links to one host, **then** requests are sequential with a fixed delay — enough
   that checking two hundred links to one domain does not read as an attack, without a per-host
   limiter.
9. **Given** the extraction, **then** it covers **entry bodies only**, and the merge request says so
   explicitly — a surface silently omitted reads as a surface with no broken links.
10. 🔒 **Given** the results, **then** they record the URL and the outcome, **never the fetched
    content**.
11. **Given** a link refused by the guard, **then** it is reported as **refused by policy** and not as
    broken. They are different facts and an operator will act differently on each.
12. **Given** a link to one of our own storefronts, **then** it is **not** treated as external —
    which needs **#712** (the storefront address as a per-organisation setting). Until #712 lands,
    the single `PUBLIC_WEB_URL` is used and the limitation is stated in the report.

**Definition of Done:**

- [ ] All ACs verified; ACs 1, 2 and 5 by tests, AC 1 and 2 using hostnames that actually resolve into
      the refused ranges.
- [ ] Sabotage: check the URL string instead of the resolved address and watch AC 1 fail; check only
      the first request and watch AC 2 fail; add a raw `fetch` and watch AC 5 fail.
- [ ] The deferred half is listed in the merge request as **deferred, not missing** — scheduling,
      per-host limiting, `robots.txt`, retries, classification, further surfaces.
- [ ] No AI trace.

**Risks:** the pressure will be to fold `safeFetch` into the crawler because it has one caller today.
That is exactly the shape that makes the second caller unsafe.

---

## Candidate ideas (pending owner approval — NOT in scope)

- **IDEA-65.1: Turn a collected 404 into a pattern rule.** `NotFoundPath` already collects what is
  being hit, and normalises paths the same way redirects do — suggesting a pattern from a cluster of
  related 404s is the natural next step once T65.1 exists. · effort:M
- **IDEA-65.2: A canonical-conflict report.** Once T65.2 has one implementation, asking it about every
  entry finds the ones with two live URLs. · effort:S
- **IDEA-65.3: QR codes for anything with a URL**, not only short links — a product, a page. Trivial
  once T65.5 exists and deliberately not folded in. · effort:S
- **IDEA-65.4: Outbound link health as a signal on the entry that holds it**, so an editor sees it
  where they would fix it rather than in a report. · effort:M

---

## Risks & open questions

**Q65.1 — 🔴 D65.3: does #504 become IndexNow, or is it declined?** Its original mechanism is gone from
both engines. IndexNow is a real feature with a key file and a rate discipline; declining costs
latency, not discovery, because `robots.txt` still advertises the sitemap.

**Q65.2 — 🔴 D65.5 / T65.6: is the crawler in scope given what it is?** #503 is priced as maintenance
and is a server-side request forgery boundary. It is buildable and the defences are well understood —
but it should be taken deliberately, not because "check for broken links" sounded small.

**Q65.3 — ✅ ANSWERED by the owner, 2026-09-05: restricted.** Prefix, suffix, one `*`. A full regex
was declined because patterns run on the **404 path** — every request matching no route, including
every scanner — so an operator-authored regex puts a catastrophically-backtracking pattern **one save
away** from it, writable by accident and findable by a scanner. Widening later is additive; narrowing a
regex after operators have written them is not. Recorded as a **declined alternative, not an
omission**, because the first person wanting a cleverer pattern will propose "just use a regex". See
D65.1a.

**Q65.4 — ✅ ANSWERED by the owner, 2026-09-05: both — and the destination wins a collision.** Stored
for our counting and appended so the storefront's own analytics sees it, **except** where the
destination URL already carries that parameter, in which case its value stands. Without that rule a
short link silently rewrites somebody's campaign and **their** report becomes wrong — which is worse
than ours being wrong, because we never find out. See D65.6a.

**R65.1 — T65.1 AC 4 is invisible until somebody complains.** A pattern redirect that works for new
visitors and not for the ones who already hit the 404 passes every manual test, because the tester's
first request is the one that populates the cache.

**R65.2 — #504 will be re-proposed.** "Tell search engines the sitemap changed" is an obvious thing to
want and the withdrawal is not widely known. D65.3 records it as **declined with evidence**, so the
next reader meets a decision rather than a gap.
