---
kind: migration
action: none
---

`20261005093539_domain_event_outbox` adds one table, `domain_event_outbox`, and changes no existing
one. It holds the domain events a transaction stated, until the worker hands each to its handlers.

The worker runs a new queue, `domain-events`, and a scheduler on it, `domain-event-dispatch`, every
five seconds. Nothing is configured. An instance that runs the API without a worker writes events
and delivers none; they wait in the table and are delivered when a worker starts.

A dispatched row is removed by the retention sweep fourteen days after its dispatch. A row that was
never dispatched is never removed.
