-- M81 T81.17: the foreign key of 20261012231748_broadcasts, validated.
-- `VALIDATE CONSTRAINT` reads the table without blocking a write to it.
ALTER TABLE "notification_deliveries" VALIDATE CONSTRAINT "notification_deliveries_broadcast_id_fkey";
