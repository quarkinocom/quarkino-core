---
kind: migration
action: none
---

Three migrations (M81 T81.17). None reads or rewrites an existing row, and nothing is asked of an
instance that upgrades.

- `20261012231748_broadcasts` creates `broadcasts`, empty after the upgrade, and adds
  `notification_deliveries.broadcast_id`, nullable with no default: every delivery already written
  is a message nobody broadcast, and stays null. Its foreign key is added `NOT VALID`.
- `20261012231758_notification_deliveries_broadcast_index` builds the index on
  `(broadcast_id, status, id)`, `CONCURRENTLY`, alone in its migration. On a large delivery log it
  takes as long as reading the table once, and blocks no write while it does.
- `20261012231808_notification_deliveries_broadcast_validated` validates the foreign key, which
  reads the table without blocking a write to it.

**What they are for.** An operator sends one message to an audience of accounts, sees it first and
reads afterwards how many it reached. [`docs/broadcasts.md`](../broadcasts.md) is the page.

**Nothing is sent by the upgrade.** There is no broadcast until an operator drafts one, and a draft
reaches nobody until it is sent.

**Who can send one.** `/admin/broadcasts` is behind a new capability, `broadcasts:manage`. The
`developer` and `super_admin` roles hold it from the first request after the upgrade
(`docs/api-versioning.md`); no other system role does, and a custom role holds it only once an
operator grants it (`PUT /admin/roles/{id}/capabilities`). Sending also asks for a fresh step-up.

**What is new for a client of the API.** Eight operations, `experimental`, under
`/admin/broadcasts`. `admin.capabilities[]` may now carry `broadcasts:manage`. Three notification
events appear in the back office's list: `broadcasts.service` and `broadcasts.marketing`, whose
templates are the copy around an operator's text, and `broadcasts.finished`, sent to the operator
who sent a broadcast. A person's notification preferences now show the `account_updates` and
`marketing` groups on every kind of channel, since an announcement may come through any.

**What changes for the worker.** One new queue, `broadcast-fan-out`, consumed by the same worker
process. The delivery worker now puts a message back as delayed when its channel is at its rate,
where it used to fail the job's attempt: a message that met a full window three times is no longer
left queued with nothing to send it. No setting changes.

**For a module's author.** A slot, `broadcastAudiences` (`docs/broadcasts.md`). Two optional parts
of a channel provider: `pricePerUnit`, read for a broadcast's estimate, and `retryAfterMs` on a
`ChannelSendError`, which the worker obeys (`docs/notification-channel-providers.md`).

**Rollback.** The previous release does not read `broadcasts` or `broadcast_id`. A broadcast that
is being sent when the core is rolled back stops where it is: its deliveries already on the queue
are sent by the previous release's worker like any other, the rest are never written, and its row
stays `SENDING`. Cancel a broadcast in flight before rolling back.
