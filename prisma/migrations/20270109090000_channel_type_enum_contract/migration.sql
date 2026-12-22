-- contract-of: 1.0.0-rc.1
-- The CONTRACT half of M81 T81.15 (docs/upgrade-notes/channel-type-as-text.md): the enum columns,
-- the two triggers that kept them equal to `provider_type`, the index on the enum and the type go.
-- 1.0.0-rc.1, the oldest release an instance may upgrade from (release-policy.json), already ignores
-- the enum columns and reads and writes `provider_type` alone, so it still runs on this database.
--
-- Dropping a column and a type take ACCESS EXCLUSIVE locks but rewrite nothing; the short lock
-- timeout makes the migration give up rather than queue behind a long query and hold up every send
-- in the meantime. A failure half-applies it (docs/migrations.md), and every statement is written
-- so that it can be run again: resolve it as rolled back, and deploy.
SET lock_timeout = '5s';

DROP TRIGGER IF EXISTS "notification_channels_type_sync" ON "notification_channels";
DROP TRIGGER IF EXISTS "notification_deliveries_type_sync" ON "notification_deliveries";
DROP FUNCTION IF EXISTS "notification_channels_type_sync"();
DROP FUNCTION IF EXISTS "notification_deliveries_type_sync"();

DROP INDEX IF EXISTS "notification_channels_type_idx";
ALTER TABLE "notification_channels" DROP COLUMN IF EXISTS "type";
ALTER TABLE "notification_deliveries" DROP COLUMN IF EXISTS "channel_type";
DROP TYPE IF EXISTS "channel_type";

RESET lock_timeout;

ANALYZE "notification_channels";
ANALYZE "notification_deliveries";
