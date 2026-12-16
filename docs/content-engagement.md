# Content engagement & statistics

How a read is counted, what the number means, and what it deliberately cannot know (M44).

## The view count

### What is recorded

One row in `entry_visits` per **distinct visitor, per entry, per deduplication window**:

| column         | what it holds                                                           |
| -------------- | ----------------------------------------------------------------------- |
| `entry_id`     | the locale row that was read                                            |
| `locale`       | copied onto the row, so the series survives the entry being deleted     |
| `dedupe_key`   | `u:<accountId>` for a signed-in reader, `v:<hash>` for an anonymous one |
| `user_id`      | the account, when there was one                                         |
| `window_start` | the deduplication bucket this read falls in                             |
| `is_bot`       | whether the read announced itself as a program - or NULL, see below     |
| `visited_at`   | when                                                                    |

**No IP address and no user agent is stored, anywhere, ever.** `is_bot` holds the VERDICT about the
software, never the string that produced it. The anonymous key is an HMAC of the
request address under a salt that rotates; the address itself is hashed in the worker and discarded.
`test/integration/content-visits.test.ts` asserts this against a request that carried both.

### The read path never writes

A read enqueues a small signal and returns. The hashing, the settings read and the insert all happen
in the `content-engagement` worker. Two properties follow, and both are asserted in
`test/performance/content-read-budget.test.ts`:

- switching counting on does not add a statement to the read, let alone a write; and
- the deduplication is a **unique index**, not a "have we seen this recently" query — so two
  concurrent readers cannot both find nothing and both insert.

### The rotating salt, and what it costs

`visitor_salts` holds the key the anonymous hash is taken under, sealed with the instance secret box
and minted automatically on first use. It rotates on `visit_salt_rotation_days` (default 30).

Rotation is what makes the anonymous half non-reversible in practice rather than only in principle:
a salted digest of an IPv4 address is enumerable in seconds, so a fixed salt would make "anonymous"
a claim rather than a property. Two consequences are real and are stated here rather than left to be
discovered:

1. **Deduplication cannot span a rotation.** A dedupe window configured longer than the rotation is
   clamped to it (`getVisitConfig`), because a longer one could not be honoured.
2. **The guest-to-account merge is bounded by the same clock.** Reads recorded under a retired salt
   cannot be attributed to an account, because the key that addressed them cannot be recomputed.

### The daily series and the cached total

A repeatable sweep folds **closed days only** into `entry_visit_daily`, one row per entry per locale
per day, and then rewrites `entries.view_count` from those rows.

- The day boundary is the shop's `reports_timezone` (#534) in the Gregorian calendar — the same
  answer the reports use, not a second one.
- A day is folded **once**, tracked by the `visit_aggregation_cursor` setting, and the write is
  absolute rather than incremental. A re-run is therefore a no-op and an interrupted run resumes
  without double-counting.
- The raw rows are purgeable (`visit_retention_days`, default 90) and the daily series is
  **retained**. That asymmetry is the design: the evidence that a read happened is short-lived, the
  measurement is permanent.
- Because only closed days are folded, **`view_count` does not include today.** An editor watching a
  number not move this morning is seeing the design, not a fault.

### What the count can and cannot know

It can say: how many distinct readers opened this entry, on this day, within the deduplication
window, in this locale — and the same figure summed across the translation group.

It cannot say: who they were, unless they were signed in; whether two reads either side of a
rotation were the same person; whether a reader was a crawler (IDEA-44.9); or how much of the piece
was actually read (IDEA-44.2).

## Crawlers, and the day the numbers changed meaning

Since M55, a read is classified at record time as a person or a program. **This is the one thing in
this document that is discontinuous** — every figure recorded before it exists was measured
differently from every figure recorded after — so it is described here rather than in a merge
request, which stops being read the moment it merges.

### How a read is classified

Two passes, in the order the IAB/ABC _International Spiders and Bots_ method uses.

1. **Does this even look like a browser?** The agent must carry the `Mozilla/5.0` lineage **and** a
   browser family token with a version — `Chrome/`, `CriOS/`, `Firefox/`, `FxiOS/`, `Gecko/`,
   `Version/… Safari/`, `OPR/`, `Edg…/`, `SamsungBrowser/`, `Trident/`, `MSIE`. **Anything matching
   neither half is a bot**, including an agent nobody has ever seen and a request with no agent at
   all.
2. **Is it a known crawler wearing a browser?** `isbot` (pinned at 5.2.2). This pass is not
   redundant: the evergreen Googlebot agent carries `Chrome/128` and `Safari/537.36` and passes the
   first outright.

The default answer for an unknown agent is therefore **bot**. A deny-list's default is _human_, and
its answer stays _human_ for every scraper written after its last update — an inflated figure with
nothing to say so. Being wrong the other way costs an undercount of people using a browser nobody
listed, which somebody can notice.

**What this cannot do.** A crawler that copies a real browser's user-agent exactly is
indistinguishable from a browser here, because a user-agent is a self-declaration. The figure means
_reads that did not announce themselves as programs_, not _reads by humans_.

### Reading a chart that bends

| figure                         | what it means                                                             |
| ------------------------------ | ------------------------------------------------------------------------- |
| `visits`                       | **all** recorded reads, crawlers included. Unchanged by M55.              |
| `bot_visits`                   | how many of them were programs. **`null` means NOT MEASURED, never zero** |
| `visits - bot_visits`          | the human figure, computed by the reader                                  |
| `entries.view_count`           | the cached total of `visits` across closed days. Basis unchanged.         |
| `engagement.botFilteringSince` | the first day measured, `YYYY-MM-DD`, or `null`                           |

Three rules follow, and each is a refusal of an easier option:

- **No historical number moved.** `visits` still counts every recorded read, so a series spanning
  the change is continuous in what it counts. The new fact arrived in a new column instead.
- **`bot_visits` is `null` for every day nobody measured** — including a day that straddles the
  deploy, where a single unclassified row makes the day's crawler figure unknowable. Backfilling
  those to `0` would produce a clean column that asserts no crawler ever visited before M55, which
  is not a thing anybody knows. A blank is what an unmeasured quantity looks like; the precedent is
  the blank rate on `returns_by_product`, where an empty denominator is not a rate of nothing.
- **The date travels with the figure.** Every public entry payload carries `botFilteringSince`
  beside its view counts, so a chart that bends carries its own explanation rather than needing one
  found elsewhere. It is recorded once, from the first day the DATA supports — not the day the code
  shipped, because an instance whose worker was down for a week began measuring when it came back —
  and never moves afterwards.

Bot reads are **recorded, not dropped**. Discarding them would make "no crawlers came" and "crawlers
came and we threw them away" the same number, which is the mistake the nullable column exists to
avoid in the first place.

## Two figures, never one

Every engagement number on a public read carries **both** of these, under names that cannot be
mistaken for one another:

```json
"engagement": {
  "views": { "thisLocale": 812, "translationGroup": 2140 },
  "reactions": {
    "up": { "thisLocale": 31, "translationGroup": 74 },
    "down": { "thisLocale": 2, "translationGroup": 5 },
    "mine": 1
  },
  "favourites": { "thisLocale": 12, "translationGroup": 29, "mine": true }
}
```

`mine` is `null` — not `0` and not `false` — for a caller we do not recognise. "I have not
reacted" and "you do not know who I am" are different answers, and a storefront rendering a toggle
needs to tell them apart.

"How many read the Italian version" and "how many read this piece" are different questions and both
are legitimate. A field called `views` would answer whichever the implementation happened to pick,
and an editor comparing two pieces would have no way to know which. Neither is called `views`.

The group figure is resolved **once per page**, not once per entry — asserted by query count, so a
list of twenty-four products cannot regress into twenty-four aggregates.

A composed page (`/content/{type}/{slug}/page`) is cached, so the figures it carries are as fresh as
that cache rather than as fresh as the last fold. The uncached entry read is the authority.

## Favourites, follows and watches

`user_relations` is one typed edge from a person to a thing:
`(userId, targetType, targetId, type)`, unique on all four. `SavedArticle` is gone — its rows
migrated to `type: "favourite"`, `targetType: "entry"`, keeping their original timestamps — and
`/me/saved-articles` is unchanged, because generalising the storage was never a reason to move the
endpoint.

Both vocabularies are **closed and code-owned**, in
[`src/services/user/user-relation.service.ts`](../src/services/user/user-relation.service.ts):

- `type` — `favourite`, `follow`, `watch`. Adding a verb is a line there, never a migration.
- `targetType` — `entry` today. A relation cannot point at a table nobody declared.

A write with either value undeclared is refused, and so is one against a target that does not
exist. The column is free-form; the write is not.

### What polymorphism costs here, and how it is paid

Postgres cannot cascade from `targetId`, so left alone this table would fill with edges pointing at
deleted things. That is paid for by a **DELETE trigger on `entries`**
(`entries_drop_user_relations`), not by application code — because the rows have to go for a delete
this codebase did not issue: a cascade from a content type, a statement typed during an incident, an
endpoint nobody has written yet. `test/integration/user-relations.test.ts` deletes an entry with raw
SQL precisely so it is testing the mechanism and not the service's memory.

Both directions are indexed and both are asserted **by query plan** against a seeded dataset —
"my list, newest first" and "how many people favourited this". A polymorphic table missing either is
a sequential scan waiting for its first popular product.

## Pinning, and the one ordering rule

`pinnedAt`, `pinnedBy`, `pinnedOrder` and `pinnedUntil` live on the entry — the precedent's exact
field set plus the expiry it lacks, which is why it has pins from 2021 still at the top of listings.

**The pin belongs to the piece, not to the locale row.** Every write applies to the whole
translation group in one statement, and the response says how many rows moved.

### The ordering rule, stated once

```
ORDER BY pinned_order ASC NULLS LAST, <the list's ordinary order>
```

- It applies only where the content type sets `engagement.pinning`. A type that does not pin orders
  exactly as it did before this milestone — asserted with the columns deliberately populated, so
  the gate is what holds the order rather than the absence of data.
- **A caller-supplied sort wins.** Somebody who named an order meant it. The pinned block leads the
  DEFAULT order, and that is the only interaction — decided once, here, rather than re-derived per
  endpoint.
- A `?q` search on the storefront keeps its pinned block: an editor who pinned something to the top
  of a listing meant the top of the listing, not "unless somebody searches".

The expression is a plain column on purpose. A `CASE ... pinned_until > NOW()` would be exact to the
millisecond in SQL and inexpressible in Prisma's `orderBy`, which would give the storefront one rule
and the panel another — the failure T44.4b AC2 names. So the expiry is enforced the way this
codebase already enforces every timed content transition: **the content-schedule sweep**, beside
`scheduledPublishAt` and `scheduledUnpublishAt`. A pin can outlive its expiry by up to one sweep,
identically on every surface.

### Reordering

Through the existing bulk registry (`entries:pin`), so twenty entries are one request and one
change-history batch. `params.order` takes either a single number for the whole selection or a
`{ entryId: order }` map, so a drag-and-drop sends the arrangement it produced rather than twenty
writes that can interleave with somebody else's.

Pinning is gated on `content.*.publish` rather than a new `pin` verb. Both decide what the public
sees and how prominently; adding a fifteenth action to a vocabulary shared by every resource in the
product — so `orders.pin` and `media.pin` appear in the permission matrix — is a worse trade than
reusing the verb that already means this.

## Hierarchies

`parentId`, `path` and `depth` on the entry, behind `config.hierarchy` — off by default, so a flat
type stays flat.

### The materialised path

`path` is `/`-delimited ancestor ids ending in the row's own id (`/hub/section/leaf/`), maintained
on every insert and move. A **BEFORE INSERT trigger** gives every row its root path, whoever
inserted it — a duplicate, a seed, an import, a test fixture — because a row with an empty path is
invisible to every descendant query in the product, which looks like missing content rather than
like a missing default.

What it buys:

| question                       | cost                                                                                  |
| ------------------------------ | ------------------------------------------------------------------------------------- |
| every ancestor of X            | a primary-key lookup over ids the row already carries — **no query against the tree** |
| every descendant of X          | one indexed prefix scan, at any depth                                                 |
| would this parent make a loop? | a string prefix test — no walk, at any chain length                                   |
| move a subtree                 | **one** `UPDATE` over the indexed range                                               |

The cycle check is the part worth reading twice. A cycle is exactly "the proposed parent sits at or
below me", which is `parent.path.startsWith(child.path)`. It cannot distinguish a two-node cycle
from a two-hundred-node one — which is the point, because the naive implementation gets the
two-node case right and nothing else.

### The guards, all at write time

Same content type, same locale, no loop, and within the type's `maxDepth` — measured against the
DEEPEST descendant, since a move takes the subtree with it. A consistency job that found cycles
afterwards would be finding them in a tree somebody has already been served from.

### Deleting a parent REPARENTS its children (D44.2)

Never cascades, never refuses. Refusing means an operator with a deep tree cannot delete anything
without hand-moving every descendant first; cascading means one confirm destroys an amount of work
that is invisible at the moment of deciding. A root's children become roots.

The delete answers **200 with `{ reparented }`** when it restructured the tree, and keeps its 204
when it did not — an operator who deleted a hub and moved eleven pages learns it from the response
rather than from the site.

### Composed URLs, and the debt to M47

`config.hierarchy.composedUrls` makes the public URL `/hub/section/leaf`. It is opt-in because it is
a consequence rather than a preference: a composed URL **changes when a parent moves**.

So a move computes which descendants' URLs changed and hands the list to M47's `recordPathMoves`
(D47.3). M44 does not write redirects its own way — M47's machinery collapses chains, deletes rules
that would shadow the new path, and refuses loops, and a second implementation would agree with it
only until it did not.

### Breadcrumbs, and the sister rule

A nesting type's breadcrumbs come from the tree — one query for the whole chain, however deep. A
flat type keeps the reference-field climb it has always used, byte-identical.

A parent in one locale resolves to its **sister** in another. Where there is no sister the chain
**stops**: it never borrows the English row, because a breadcrumb that mixed languages is a worse
answer than a short one, and a half-translated tree is the normal state of a multilingual site
rather than an edge case.

## The filter registry

Filtering was the last closed module in the content path: a new filter meant editing
`content-filter.ts` or `product-query.repository.ts`, a new content type could contribute nothing,
and the panel had no way to ask what a list supports. It is now the same `define`/`registry`/`types`
shape admin-search, bulk actions, widgets, features and sale rules use — the sixth, not a new idea.

A filter declares its key, its surfaces, the content types it applies to, whether it is public, its
parameter schema, how its query is served, and — where it has one — the facet it counts.

### Composition, stated once

1. **Different filters are ANDed.** `?brand=x&availability=y` means both.
2. **The same filter twice is the LAST value.** ORing would quietly widen a search somebody meant to
   narrow; refusing would break a client that appends rather than replaces. Last-wins is what a form
   does.
3. **`attribute` is one filter whose value is a list** (#1286). The catalogue's product type marks
   its own choice fields `facet: true`, and `?attribute=color:black&attribute=color:brown&attribute=material:wool`
   is black OR brown, AND wool: a second tick in the same box widens, a tick in another box narrows,
   as every faceted storefront reads them. The keys it may name arrive in the request's `fieldKeys`
   — the product type's facet fields the public may read — exactly as the content list's `fields`
   tree gets its type's keys, so an unmarked or unreadable field is refused as unknown.

The ambiguous combinations are the specification, so they are asserted: `price_min` above
`price_max` yields nothing rather than being helpfully swapped, and a toggle that is OFF is the
absence of a constraint rather than its negation — a facet nobody applied must not narrow the list.

A filter that does not exist, does not apply to this surface or this content type, or is not public
to a public caller is **refused**, never ignored. An ignored filter means a caller believes they
narrowed a list that they did not.

### The index declaration cannot lie

Every filter says how it is served, and there is no default:

- `{ kind: "index", name }` — checked at BOOT against the names the database declares, and checked
  again by `test/performance/filter-index-plans.test.ts` against a real `EXPLAIN` on a seeded,
  `ANALYZE`d catalogue. Both are needed: the first catches a renamed index, the second catches a
  predicate the planner will never use the index for.
- `{ kind: "unindexed", reason, maxRows }` — allowed, and BOUNDED. The bound is checked against
  `pg_class.reltuples` rather than a `COUNT(*)`, because a guard that cost a full count on every
  filtered request would be more expensive than the filter it protects against.

This is not theoretical. `on_sale` was declared indexed and the plan test refused it:
`compare_at_cents > price_cents` compares two expressions to each other, so there is no constant for
a btree to seek on. The declaration was true and useless, and is now honest.

### Discovery

`GET /content/{typeKey}/filters` (public) and `GET /admin/entries/filters` (panel) return the same
envelope M35 T35.3's field metadata uses — `{ surface, resource, [...] }` with a key, a label and a
value schema per entry — so a client reads one shape for fields and for filters.

The public document contains only public filters. Not merely because they would be refused anyway:
a document naming a filter the caller cannot use is an inventory of the panel's query surface. A
filter on an internal field is an **oracle** — even without returning the field, filtering by it
reveals its value one query at a time.

## Settings

| key                               | default | what it does                                              |
| --------------------------------- | ------- | --------------------------------------------------------- |
| `visit_dedupe_window_minutes`     | 720     | the deduplication bucket; clamped to the salt rotation    |
| `visit_salt_rotation_days`        | 30      | how often the anonymous key stops being reproducible      |
| `visit_aggregation_batch_days`    | 7       | how many days one sweep may fold, so a backlog is bounded |
| `visit_retention_days`            | 90      | how long a raw visit row lives (floor 1 day)              |
| `engagement_reactions_per_minute` | 20      | reactions one account may register per minute             |

## Privacy

`EntryVisit` is classified `personal` in `services/privacy/personal-data.ts`, linked by `user_id`,
exported in full and deleted on erasure. That reaches the **signed-in** rows. An anonymous row holds
no identifier a request could be matched against, by construction — which is why the raw table is
also purged on a clock rather than relying on anybody asking.

Every engagement action except the view count requires a signed-in account (D44.4). The view count
is the deliberate exception: it is a measurement rather than an action, and requiring sign-in to be
counted would make the measurement wrong. That is exactly why its key is a rotating hash and not an
identity — the one anonymous surface is the one that must not become identifying.
