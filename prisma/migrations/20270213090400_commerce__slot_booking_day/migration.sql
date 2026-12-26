-- depends-on: 00000000000000_baseline
-- The deliveries of a range of days are read by day and not by slot (#348).
-- lock-ok: one row per order that booked a delivery hour, written at checkout only; the build is brief.
CREATE INDEX "slot_bookings_slot_date_status_idx" ON "slot_bookings" ("slot_date", "status");
