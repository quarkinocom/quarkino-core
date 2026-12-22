-- contract-of: 1.0.0-rc.1
-- The CONTRACT half of M81 T81.15 (docs/upgrade-notes/channel-type-as-text.md): the enum columns,
-- the two triggers that kept them equal to `provider_type`, the index on the enum and the type go.
-- 1.0.0-rc.1, the oldest release an instance may upgrade from (release-policy.json), already ignores
-- the enum columns and reads and writes `provider_type` alone, so it still runs on this database.
--
-- Dropping a column and a type take ACCESS EXCLUSIVE locks but rewrite nothing; the short lock
-- timeout makes the migration give up (and be run again) rather than queue behind a long query and
-- hold up every send in the meantime.
SET lock_timeout = '5s';

DROP TRIGGER "notification_channels_type_sync" ON "notification_channels";
DROP TRIGGER "notification_deliveries_type_sync" ON "notification_deliveries";
DROP FUNCTION "notification_channels_type_sync"();
DROP FUNCTION "notification_deliveries_type_sync"();

DROP INDEX "notification_channels_type_idx";
ALTER TABLE "notification_channels" DROP COLUMN "type";
ALTER TABLE "notification_deliveries" DROP COLUMN "channel_type";
DROP TYPE "channel_type";

ANALYZE "notification_channels";
ANALYZE "notification_deliveries";
