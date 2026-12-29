-- #210: a fresh install starts with a channel of people's in-app inbox, switched on. An instance that
-- is already running has routes to the inbox that never delivered, and an upgrade must send nothing new
-- by itself: there the channel is written here, switched off, and the reference data leaves it as it is.
-- An operator switches it on. A new database has an empty ledger at this point and gets nothing here.
INSERT INTO "notification_channels" ("id", "name", "provider_type", "config", "is_active", "is_default", "updated_at")
SELECT gen_random_uuid()::text, 'In-app inbox', 'INBOX', '{}'::jsonb, false, true, CURRENT_TIMESTAMP
WHERE EXISTS (SELECT 1 FROM "reference_data_ledger")
  AND NOT EXISTS (SELECT 1 FROM "notification_channels" WHERE "provider_type" = 'INBOX')
ON CONFLICT ("name") DO NOTHING;
