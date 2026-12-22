---
kind: migration
action: none
---

`20270109100000_channel_type_enum_contract` is the contract half of
`channel-type-as-text`: it drops the enum columns `notification_channels.type` and
`notification_deliveries.channel_type`, the two triggers that kept them equal to `provider_type`
(and their functions `notification_channels_type_sync` and `notification_deliveries_type_sync`),
the index `notification_channels_type_idx` and the type `channel_type`. `provider_type`, the text
column, is where a channel's and a delivery's type is, and has been the only one the code reads
and writes since `1.0.0-rc.1`.

Nothing is asked of an instance that upgrades from `1.0.0-rc.1`, the oldest release an upgrade
starts from (`release-policy.json`). Nothing is rewritten: the migration sets a 5 s `lock_timeout`
and takes short `ACCESS EXCLUSIVE` locks on two tables. If it gives up on one (a long query held
the table), Prisma marks it failed and some of its statements stay applied. Every statement can be
run again, so: `npx --no prisma migrate resolve --rolled-back 20270109100000_channel_type_enum_contract`,
then run the upgrade again at a quieter moment (`docs/migrations.md`, "A migration is applied
statement by statement").

**Rolling back.** `1.0.0-rc.1` runs on the upgraded database: its Prisma client leaves the enum
columns out (`@ignore`) and names `provider_type` alone, so the missing columns change nothing for
it. A release before `1.0.0-rc.1` cannot run on this database, as before.

Anything outside this codebase (a report, a view, a script) that reads `notification_channels.type`
or `notification_deliveries.channel_type` must read `provider_type`.
