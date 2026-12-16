-- M81 T81.15: the two checks of 20261012173756_channel_type_as_text, validated.
-- `VALIDATE CONSTRAINT` reads the table without blocking a write to it.
ALTER TABLE "notification_channels" VALIDATE CONSTRAINT "notification_channels_provider_type_check";
ALTER TABLE "notification_deliveries" VALIDATE CONSTRAINT "notification_deliveries_provider_type_check";
