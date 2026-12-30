# D-016 — Events for what no single write states: a campaign's edges, a unit's availability

- **Status:** accepted on 2026-12-30
- **Author:** Quarkino Core maintainers
- **Date:** 2026-12-30
- **Issue:** quarkinocom/quarkino-core#295

## The question

A shop front that keeps rendered pages rebuilds them on webhooks. A domain event is written in the transaction that
makes its fact true (M76). Two facts have no such place. A campaign's window opens and closes by the clock, and nothing
is written. A unit's stock is written in some ten places, two of them raw SQL. Where is each event stated, how late may
it be, and what is not told?

## The decision

**A campaign.** `commerce.campaign.started` and `commerce.campaign.ended` say what became true since the campaign was
last told. Two columns on `campaigns` hold what was told (`told_running`, `told_end_at`). A job each minute locks the
campaigns that differ and states the difference; an operator's create, change and delete ask the same question in their
own transaction, so a change across an edge is told with the change.

**A unit.** A trigger on `product_units` notes a unit whose offer moved in `commerce_unit_offer_changes`: one row for a
unit, with what it offered before the first move. A job each minute takes the rows, compares before with now, and states
one `commerce.unit.availabilityChanged` for each published page of the product, naming its units that differ.

Both are at most a minute behind, and the outbox's dispatch adds up to five seconds.

## Why

- **Compared, not listed.** The issue proposed a ledger keyed by campaign and edge time. An operator who moves the start
  of a running campaign from yesterday to last week makes a new edge that has passed, and the ledger would say "started"
  again; one who switches a campaign off in the middle makes no edge at all, and it would say nothing. What is true, held
  against what was said, answers both. The one thing a comparison cannot see is a window that opened and closed while no
  worker ran: it is told late, both edges, known by an end that was never told.
- **A trigger, but only to note.** An emit at each place is missed by the next place, and two are raw SQL already. A
  trigger that wrote the outbox would have to find the product, its languages and its address in SQL, hold the payload to
  its schema there, and write one event for each row of a bulk import. This one writes a key and a word; everything else
  is in the application, where it is tested.
- **A minute, and before against now.** A piece held and released between two runs offers what it offered, and nothing is
  said. However often its pieces are held, a product is told of once a minute at most. A hold that stays is told: the
  page does say "reserved".
- **One event for a page.** A product in three languages has three addresses, and the content events are one for each. So
  an event has the same five fields as theirs, and a receiver rebuilds it by the same code.

## What others do

- **Shopify** sends
  [`inventory_levels/update`](https://shopify.dev/docs/api/admin-rest/latest/resources/webhook) for each change of a
  level, with the item, the location and the quantity `available`. Quantities are not said here: what is on the shelf is
  the shop's. Its developers report two quick changes arriving with one and the same number, and advise each other to
  [treat the webhook as a notice, read the level again and debounce](https://community.shopify.dev/t/bug-property-available-is-merged-in-webhook-inventory-levels-update/32284).
  The joining is done before sending here.
- **commercetools** promises [at least once, in no promised order, usually within seconds and sometimes minutes
  late](https://docs.commercetools.com/api/projects/subscriptions), and advises a periodic reconciliation beside it. The
  same holds of these.
- The [transactional outbox](https://microservices.io/patterns/data/transactional-outbox.html) is what the events ride
  on: sent if and only if the transaction committed, perhaps more than once, so a receiver dedupes by the event's id. The
  pending table is the same idea one step earlier: the note commits with the stock.

## What it costs, and what holds

- **Writers and the drain.** The trigger adds nothing where a row is pending, so a drain that removed the row beside an
  uncommitted write would lose it. The drain therefore locks each unit with its row and skips one that is being written
  (`SKIP LOCKED`); the next run finds it. Writers of a unit wait only while a batch of fifty products commits.
- **A bulk write.** Measured in one transaction over 20,000 units on a shared development machine: about 10 µs a row where
  the offer does not move, 30 µs for a new unit, 65 µs where it moves. The condition is on the trigger, so a row that
  moves no offer never calls the function.
- **Nobody draining it** (the catalogue switched off, or the release before running on this database): one row for a unit
  at most, removed with its unit. The first run afterwards tells the net change.
- **The release before.** It ignores the columns and the table. An event of these keys still waiting when it takes over is
  stamped as dispatched and sent to nobody.

## Not told

- A sale season (`sale_from`, `sale_to`) opening or closing: it moves by the shop's calendar day, and the product's page
  carries its dates. A receiver rebuilds at midnight.
- A set's own availability, which is worked out from its parts; its parts are told of.
- A product that is not published: it has no page. `content.entry.published` tells of it when it does.
