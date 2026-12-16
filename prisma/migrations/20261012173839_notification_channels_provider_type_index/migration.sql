-- M81 T81.15: the index the kind's candidate lookup reads (`type IN (...)`),
-- on the text column. Built without blocking a write, alone in its migration.
CREATE INDEX CONCURRENTLY "notification_channels_provider_type_idx" ON "notification_channels" ("provider_type");
