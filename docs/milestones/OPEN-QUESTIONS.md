# Open questions from the breakdown run — 2026-09-05

The owner's instruction: **collect them, and answer them all at once when every breakdown is done.**
This file is the collection. It is updated as each milestone is written and is the single place to
work through before any of these milestones is dispatched.

Nothing here blocks writing the remaining breakdowns. Several of them **do** block starting the task
they belong to, and those are marked 🔴.

---

## Cross-cutting — not owned by any one milestone

**#711 — 🔴 `country-state-city` is GPL-3.0 and sits in `dependencies`.**
The only copyleft runtime dependency in the tree, imported once in `prisma/seed/reference.ts`, seeding
the `countries` and `provinces` tables that `Country.isEu` — VAT treatment and EU-free shipping — reads
from. GPL-3.0's obligations attach on **distribution**, and the white-label programme distributes
instances. Three options on the issue, cheapest first: move it to `devDependencies`; generate the data
once and commit the output; source from an explicitly permissive dataset. The owner's M54 scope answer
(seed only to province) made the third cheap. **Owner deferred: "we'll look at it together before we
get to executing it."** M54 T54.9 AC 7 refuses to widen the exposure meanwhile.

---

## M52 — Curated Collections

**Q52.2 — ✅ ANSWERED by the owner, 2026-09-05: no fourth column. Variants are deliberately out.**

No acceptance criterion asks for one, and **a column with nothing behind it is #691 in its data
shape.** Curated rails show products — a card, an image, a price — and the case that genuinely wants
units, "back in stock", is an inventory QUERY rather than a hand-curated list; M52 is about what an
operator arranges by hand.

**The cost of waiting is close to zero because the change is additive**: a fourth nullable column
invalidates no existing row and needs no data migration, only one more branch in the exactly-one
check. The cost of adding it early is not zero — every one of the three references is carried through
five registries, the exactly-one tests and three cascade-delete scenarios, and a fourth enlarges all
of them for a capability nobody asked for.

**And a second question would have to be answered first anyway**: how a rail holding both products and
variants renders. Deciding the column before that question exists is deciding about a shape not yet
visible.

**The doc comment records the exclusion.** AC 12 already requires `CollectionItem` to explain why
typed nullable columns were chosen; it also says variants were **left out deliberately and are
additive**, so whoever meets the three columns later does not read them as an omission.

---

## M54 — Person & Place Data

**Q54.3 — 🔴 The licence question, which is #711 above.** T54.9 stops and reports rather than
reproducing the dependency if this is unanswered when the task starts.

_(Q54.1 depth and Q54.2 which countries were answered 2026-09-05: declare all six levels, seed to
PROVINCE, grow through the admin panel.)_

---

## M59 — Reporting Depth

_(Q59.1 answered 2026-09-05: #406 and #407 moved to M32. Nothing open.)_

---

## M63 — Membership & Composition Depth

**Q63.1 — ✅ ANSWERED by the owner, 2026-09-05: #474 declined and closed.**
Not because the need is unreal, but because it is already met — a `SINGLETON` content type fetched by
`GET /content/singletons/:key`, which the owner reached independently while three designs were being
weighed. **The decisive observation is that this was never a per-page editorial choice**: the banner
appears on every product page, which is a template-level design decision, so machinery for expressing
"these ninety and not those thirty" is machinery for a choice nobody is making.

`LayoutTemplate` was checked and does not answer it — applying one _copies_ structure into the entry,
so ninety pages get ninety copies again. **M46 T46.2a's one-time copy stays intact.** T63.4 was removed
and M63 is five tasks. See D63.5, and IDEA-63.5 for the one case that remains genuinely unbuilt.

**Q63.2 — ✅ ANSWERED by the owner, 2026-09-05: the user, and the second account is accepted in
writing.** Cancel-then-retake is closed by `userId`; two accounts with one card is accepted for now.

**This is an economics problem, not a security one** — the cost of abuse is one trial period, and the
cost of a guard being wrong is a real customer told they are not eligible who does not know why.
And the abuse rate is unknown because no trial exists yet, which is the same reason D64.5a declines to
guess at notification volume: **look at the numbers first.** Tightening later is cheap — `User.phone`
is already unique and verified, so it is one extra condition rather than a migration.

**But one thing is built now, and it is not a guard (D63.4b):** every trial is recorded against the
account that took it, so in three months _"how many people opened a second account"_ is answerable by
**counting** rather than by guessing again.

**Q63.3 — ✅ ANSWERED by the owner, 2026-09-05: priority joins the fulfilment queue's DEFAULT sort.**
There _is_ a queue and its ordering is declared — `orderListContract` refuses unsupported sorts — so
priority becomes `[priority desc, createdAt desc]` as the default, not merely an available sort the
operator may choose. The default is what delivers the benefit; an opt-in sort would mean _"members
come first if somebody decides they should"_. For a shop with no memberships the column is uniform and
the sort is a **no-op**.

That satisfies the registry's rule properly: the entitlement sets the flag, and the flag changes what
an operator sees first. **And what it does not promise must be in the entitlement's own description —
"seen sooner", not "shipped sooner"** — because an operator working from a printed sheet is
unaffected. See D63.6.

---

## M64 — Security & Session Assurance

**Q64.1 — ✅ ANSWERED by the owner, 2026-09-05: a second, narrower capability (option b).**
`impersonation.readonly` as a sub-resource with `impersonation_readonly:manage` of its own;
`impersonation:manage` expands to both, so a senior operator can still start the safe visit.

Additive and therefore free of migration — a role never given the new grant is not diminished by its
existence — and it is the split this codebase has made every previous time a narrower power came out
of a coarse one (`orders.reopen`, `coupons.release`, `order_desk.discounts`). **The rarer power gets
its own grant; the existing grant is never redefined underneath the roles that hold it.**

The fail-safe inversion — `impersonation:manage` meaning read-only, writing behind a second grant —
was refused rather than overlooked: it changes the meaning of a grant roles already hold, and `manage`
would then name a read power. Recorded in D64.2a as the road not taken.

**Q64.2 — ✅ ANSWERED by the owner, 2026-09-05: both, with two lifetimes.**
Permanent **volume counters** on the visit — records touched, customers reached, duration — which name
nothing and answer _"did this look like support or like browsing"_. Plus purgeable **read rows** for
three declared surfaces: personal-classified reads, case documents, and order history with addresses.

**The combination is not a compromise — it is `EntryVisit` / `EntryVisitDaily`**, whose own
declarations say _"that asymmetry IS the design: the evidence a read happened is short-lived, and how
many reads there were is permanent."_

It also shrinks the erasure conflict from _forever_ to _at most the retention window_, and what
survives names nobody. And the set is defined by **classification, not feature**, so the second client's
immigration files and user requests are already covered — `CaseDocument` and `FormSubmission` both
declare `holds: "personal"`.

**Q64.3 / Q64.4 — ✅ ANSWERED by the owner, 2026-09-05, and Q64.4 in a better form than it was posed.**

**Two response levels, by signal strength.** A _weak_ signal — first sign-in from this IP or device,
which happens to ordinary people constantly — **notifies and never blocks**. A _strong_ signal — a run
of failures then a success, meaning somebody was guessing and got it — **challenges**, with an emailed
one-time code as the fallback for an account holding no second factor. An account whose ordinary
sign-in already _is_ an email OTP degrades to notify: there is no second door, and pretending
otherwise is worse than admitting it.

**And the whole feature is a per-context setting** — `OFF | NOTIFY | CHALLENGE`, resolved per
`LoginAttempt.context` (`admin` | `customer`), through the instance `Setting` with its
`OrganizationSetting` override. So Q64.4's admin-versus-customer question is not hard-coded; it is a
dimension the schema already carries.

**🟡 One recommendation still needs the owner's nod (D64.5a): the defaults.** `admin: CHALLENGE` and
**`customer: OFF`** — and the customer default is about **notification volume**, not timidity. A weak
signal fires for nearly every user at least once, so turned on blind a busy shop mails a large
fraction of its customers in week one, they learn to ignore it, **and the notification is then worth
nothing while still costing money.** Same rule T59.3 and T63.3 state in their own domains.

---

## M65 — SEO, Redirects & Short Links Depth

**Q65.1 — ✅ ANSWERED by the owner, 2026-09-05: declined, and #504 closed.**
Search engines re-read the sitemap on their own schedule, and **a correct `lastmod` is what brings
them back** — which M47 already emits, with that exact argument written into
`sitemap/contributors.ts`: _"a sitemap entry with no lastmod gives a crawler no reason to come back."_
So the decline rests on something verified rather than hoped for.

IndexNow was weighed and not taken because **Google is not a participant** — it would pay the full
cost (a per-instance key file, a queue, rate discipline, and the rule that an unpublished URL must
never be announced) to tell Bing and Yandex a few hours earlier. **What is lost is latency, not
discovery.** And declining costs nothing later: if that ever changes, `safeFetch` — the hard part —
will already exist.

**Q65.2 — ✅ ANSWERED by the owner, 2026-09-05: build it, small, with the guard at full size.**
The checker ships minimal — operator-triggered, one attempt, reachable-or-not, entry bodies only. The
**SSRF guard does not shrink**, because everything else is additive and the guard is architectural:
ship a fetcher without it and every deployment in between is exposed while the feature looks like it
works, and the retrofit must find every call site — by which time IndexNow or a webhook may have
written its own `fetch`. **The guard is what makes "add to it later without damage" true**, not a
contradiction of it.

Built as a named `safeFetch` — the only sanctioned way out of the process, with a structural test
refusing a raw `fetch` to a variable host — so the cost is paid once and every later outbound feature
inherits it.

**And it turned up #712**: the public storefront address is an env var (`PUBLIC_WEB_URL`), which
twenty files depend on, needs a redeploy to change, and **cannot differ per organisation** — so a
multi-tenant instance cannot express two storefronts, and a link to the second one would be classified
external and fetched. Filed separately; not blocking.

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

---

## M66 — Engagement & Discovery Depth

**Q66.1 — ✅ ANSWERED by the owner, 2026-09-05: k = 5 distinct users, fixed.**
**And deliberately not a setting** — the one place in this round where configurability was argued
against. The costing method became a setting because two real businesses have two correct answers;
nothing equivalent is true here. **No business wants less privacy as a genuine requirement.** What
somebody will want is recommendations appearing on a four-user demo instance, and a settable floor
gets lowered for exactly that, by somebody who did not know what the number was for.

That real problem has its own right answer: **IDEA-66.4, content-based related items** by shared terms
and specs, which works on an empty instance by construction because it looks at no behaviour at all.
The two compose — behaviour where there is enough of it, content where there is not.

**Q66.2 — ✅ ANSWERED by the owner, 2026-09-05: `favourite` only.**
The three types mean three different things, and `watch` especially adds noise: two people both
waiting for a price drop on two expensive items **share no taste — they are both merely waiting.**
Merging them by default would be a choice nobody made. Adding the others later is one line, so start
at the narrowest meaning and widen when the data earns it.

**Q66.3 — ✅ ANSWERED by the owner, 2026-09-05: an account is required.**
Saving for somebody not signed in needs a durable identifier for them, which is a tracking surface
this product does not otherwise have. And the privacy argument is not the only one: **a guest's saved
search is worthless anyway** — they clear their cookies, everything vanishes, and they conclude the
feature is broken. A half-kept promise is worse than none.

**Q66.4 — ✅ ANSWERED by the owner, 2026-09-05: completion rate.**
Reading depth is **bimodal** — people leave in ten seconds or read to the end, and few stop in the
middle. **A mean over a bimodal population describes nobody**: half at 5% and half at 95% averages to
50%, a figure no reader experienced, telling an editor "average" when the truth is "polarised".

Completion rate — _what share of readers reached X%_ — answers the question an editor actually asks
(_"do they finish this?"_), works correctly on a bimodal distribution because it shows both peaks, and
is an honest number rather than a misleading summary. Where a single figure is unavoidable, the
**median** beats the mean.

---

## M67 — Inventory & Fulfilment Depth

**Q67.1 — 🔴 Which costing method: FIFO, weighted average, or standard cost?**
**The single most consequential question in this file.** It blocks three of M67's six tasks, and it is
a business decision rather than a technical preference: buy the same product at 100 and at 120, sell
one, and FIFO says 100, weighted average says 110, standard costing says whatever was declared. All
three are correct and they give **different margins, different stock valuations and different tax
positions**. Neither #247 nor #400 mentions it, and without it "cost of goods sold" is an arbitrary
number that will be reconciled against an accountant's and lose.

Weighted average is the usual default where simplicity and defensibility matter; FIFO is usual where
stock is serial-tracked or perishable — and **this system is serial-tracked**, which is a real argument
for FIFO. Ideally answered with whoever prepares the accounts.

**Q67.2 — 🔴 Do costs carry a currency column, or is a base currency enforced at write?**
`StockMovement.unitCostMinor` and `InventoryItem.acquisitionCostMinor` are both bare integers in a
multi-currency system. **This is #686 exactly** — the metered-spend alert that summed minor units
across currencies so a €1 charge and a $1 charge added to 200 — found and fixed one milestone ago, and
COGS is a summation over precisely these columns. Both answers are defensible; a bare integer that a
report sums is not.

**Q67.3 — ✅ ANSWERED by the owner, 2026-09-05: stock keeps moving, and the count reconciles against
the movements since the snapshot.** Freezing is simpler and **the business pays for it, not the
code** — a two-hour count means two hours of not selling, which for a shop trading around the clock
means never counting at all.

Reconciling is what the ledger was built for: it is append-only and `occurredAt` is deliberately
distinct from `createdAt` — _"when it HAPPENED, which is not always when it was recorded"_ — so every
movement during the count is already recorded and subtractable.
`adjustment = counted − (snapshot expected + movements since)`.

**Q67.4 — ✅ ANSWERED by the owner, 2026-09-05: `fragile` moves to the entry's `shipping` field group,
and `ProductUnit.fragile` is retired.**

The rate context is **pure** and reads from one `data` blob through `readShippingDims`; making it
query `ProductUnit` would break that on a hot path. Moving the flag instead costs one extra key read
and puts it **beside the dimensions and the weight, which are all shipping attributes** — `fragile`
is the only one that ended up elsewhere, so this is a correction rather than a migration.

And the old column is **retired, not merely superseded** — the M58 T58.8 rule this round applied to
`Province` as well: _a milestone that adds without retiring produces the duplicate it was meant to
remove._

---

## The run is complete

All eight breakdowns are written: **M52 · M54 · M59 · M63 · M64 · M65 · M66 · M67**, plus M58, M60 and
M62b which were already briefed. Every milestone in the backlog now has an artifact.

**Twenty-one questions — all twenty-one answered.** Every blocking question except
#711 is closed. ### Answered so far, 2026-09-05

|           |                                                                                                                                                                                   |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Q67.1** | the costing method is a **setting** — `WEIGHTED_AVERAGE \| FIFO`, per instance with a per-organisation override, default weighted average, **effective-dated** when changed       |
| **Q67.2** | a cost stores **amount + currency + base-currency equivalent**, with the rate row referenced; a manual rate belongs to that cost alone; the single-currency shop is asked nothing |
| **Q63.1** | **#474 declined** — the need is met by a `SINGLETON` the storefront fetches; M63 loses a task                                                                                     |

**Still blocking a task:** Q54.3/#711 _(owner deferred until just before execution)_, Q63.2, Q63.3,
Q64.2, Q64.3, Q65.1, Q65.2, Q66.1.
