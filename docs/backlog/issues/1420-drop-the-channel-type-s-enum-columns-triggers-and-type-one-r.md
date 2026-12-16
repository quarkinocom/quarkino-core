# Drop the channel type's enum columns, triggers and type one release after M81 (contract of M81 T81.15)

> Carried over from the previous tracker: issue 1420, opened 2026-10-14. Labels: area::database, area::notifications, priority::medium, type::chore.

## What

Drop the enum columns `M81 T81.15` left beside the text columns of the channel type, one release after M81: the contract half of an expand that made the channel type text (#1400).

## Why now

T81.15 could not change the column's type in place: `docs/migrations.md` forbids `ALTER COLUMN TYPE` on an existing table, and the release before filters on the enum. So each table gained `provider_type TEXT` beside the enum column, kept equal both ways by a trigger for one release. The trigger costs a write on every notification delivery, and the enum column is NULL for any module's channel type, which the release before cannot read. The release after M81 no longer has a rollback target that reads the enum.

## Scope

One contract migration, `-- contract-of:` naming M81's expand migrations (`20261012173756_channel_type_as_text`, `20261012173835_channel_type_checks_validated`, `20261012173839_notification_channels_provider_type_index`):

- [ ] Drop both triggers on `notification_channels` and `notification_deliveries`, and their functions.
- [ ] Drop the enum column of each table (declared `@ignore` in the Prisma schema today) and the index `notification_channels_type_idx`.
- [ ] `DROP TYPE channel_type`.
- [ ] Remove the `@ignore` fields from `prisma/schema`, and the trigger's description from `docs/notification-channel-providers.md` and `docs/upgrade-notes/channel-type-as-text.md`.
- [ ] `test/integration/channel-type-as-text.migration.test.ts`: its old-release writer case goes; the chain-cut case keeps naming what it sets aside.
- [ ] Upgrade note of `kind: migration`, and `ANALYZE` after the drop.
- [ ] `rollback_test` green: M81's code on this release's database (it reads `provider_type` only).

## Out of scope

- Anything about channel providers themselves; the contribution and the `chat` kind stay as M81 left them.
- Not in the same release as M81: its rollback target writes the enum column.

## Definition of Done

- [ ] Green gate: `npm run typecheck && npm run lint && npm run format:check && npm test && npm run build`
- [ ] `npm run db:check -- --base <merge-base>` passes, the contract migration alone in its file
- [ ] No AI trace
