---
kind: migration
action: none
---

Three migrations make a notification channel's provider type text, so that a module can bring a
provider (`docs/notification-channel-providers.md`). This is the expand half of an expand and
contract; the contract ships a release later.

- `20261012173756_channel_type_as_text` adds `provider_type` (text) to `notification_channels` and
  `notification_deliveries` beside the enum columns (`type`, `channel_type`), drops `NOT NULL` from
  the two enum columns, creates a trigger on each table that keeps the two columns equal, fills
  `provider_type` from the enum, and adds a `NOT VALID` check that it is never empty. It also adds
  `notification_templates.buttons` (nullable).
- `20261012173835_channel_type_checks_validated` validates the two checks.
- `20261012173839_notification_channels_provider_type_index` builds the index on
  `notification_channels.provider_type`, `CONCURRENTLY`.

No column changes type and no table is rewritten. Measured on 1,000,000 deliveries (338 MB with its
indexes, a loaded development machine, Postgres 17): every statement that takes an exclusive lock
finished in under 3 ms; the fill of `notification_deliveries` took 30 s, holding row locks only (a
new delivery is inserted meanwhile; a delivery already in flight waits for the fill to finish before
its next status is written); `VALIDATE CONSTRAINT` took 0.25 s and blocks no write. The fill
rewrites every delivery row once, so the table roughly doubles on disk until autovacuum reclaims
it. On an instance with many millions of deliveries, upgrade at a quiet hour.

Nothing is asked of an instance that upgrades. Every row keeps its value: a channel that was
`SMS_TWILIO` is `SMS_TWILIO`.

**Rolling back.** The previous release runs on the upgraded database: it reads and writes the enum
columns, and the trigger fills the text from them. One exception: once a channel of a module's
provider exists (a type the enum never had), its enum column is null, and the previous release
cannot read that row. Delete such channels before running the previous release.

**What a later release removes** (the contract): the two enum columns, the two triggers and their
functions (`notification_channels_type_sync`, `notification_deliveries_type_sync`), the index
`notification_channels_type_idx`, and the type `channel_type`. Anything outside this codebase that
reads `notification_channels.type` or `notification_deliveries.channel_type` should read
`provider_type` from now on.

What else is new:

- `GET /admin/notifications/channels` orders channels by type alphabetically. It followed the
  enum's own order before, which was the order the values had been added in.
- A channel carries `available`: false where no module composed on the instance declares its type.
  Such a channel is kept, listed and sends nothing; the API and the worker name it in a warning at
  boot.
- A fifth channel kind, `chat`, behind the feature `chat_notifications` (off). The kernel ships no
  provider of it. The kind appears in the enums of the responses that name a kind
  (`docs/api-versioning.md`).
