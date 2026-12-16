# A domain event delivery is dead

A module reacts to a domain event in a handler. A handler that throws is retried five times, with
backoff. After the fifth the delivery is **dead**: it stays in the queue's failed set, nothing
retries it, and ops are told once by the notice `system.event_delivery_failed`, which names the
event, the handler, the delivery's id and the error's first line. It never carries the payload.

Nothing is lost while it is dead. The fact the event states is committed; what has not happened is
that one handler's reaction to it.

## 1. See what is dead

```bash
quarkino events dead
quarkino events dead --handler engagement.thanks
quarkino events dead --json
```

One line per dead delivery: its id, the event and the handler, how many attempts it used, when the
last one failed, and the error's first line. Exit 0 whatever it finds.

## 2. Fix what broke it

The error says which: a provider that was down, a row the handler expected, a defect in the handler.
A delivery retried before the cause is gone uses its one more attempt and is dead again.

## 3. Run it again

```bash
quarkino events retry <deliveryId> [<deliveryId>…]
quarkino events retry --all
quarkino events retry --all --handler engagement.thanks
```

A retried delivery goes back on the queue **under the same id**. A handler keys its effect on that
id, so one that had half-run does not do the first half twice. It has one more attempt: if that
fails, it is dead again and ops are told again.

`retry` exits 1 when an id it was given is not a dead delivery (unknown, already retried, or a
dispatch job), having retried the ones that were.

## What it does not do

- It does not re-state an event. An event is stated by the transaction that makes its fact true,
  and never by hand.
- It does not show a payload. Read the record the event names, with the access that record needs.
- It reads the first 500 of the failed set. With more than that dead, retry and list again.
