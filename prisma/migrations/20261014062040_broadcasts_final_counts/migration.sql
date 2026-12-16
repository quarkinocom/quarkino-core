-- The counts a broadcast ended with, on its own row (the M81 review's Q8):
-- its deliveries are purged by age and the broadcast is kept. Nullable with no
-- default, so no row is rewritten and the release before reads the table as
-- it did; null is "not kept yet", and the code then counts the deliveries.
ALTER TABLE "broadcasts" ADD COLUMN     "final_failed" INTEGER,
ADD COLUMN     "final_sent" INTEGER,
ADD COLUMN     "final_skipped" INTEGER,
ADD COLUMN     "final_total" INTEGER;

-- A broadcast that had already ended keeps the counts of the deliveries still
-- there, by the rule the code keeps them by: ended (`SENT`, `CANCELLED` or
-- `FAILED`) and none of its deliveries waiting. One still waiting is kept by
-- the code when its last delivery settles. `broadcasts` arrives in the same
-- release, so no instance has one old enough for its deliveries to have been
-- purged, and none is given counts of zero for that reason.
UPDATE "broadcasts" AS b
   SET ("final_total", "final_sent", "final_failed", "final_skipped") = (
         SELECT count(*),
                count(*) FILTER (WHERE d."status" = 'SENT'),
                count(*) FILTER (WHERE d."status" = 'FAILED'),
                count(*) FILTER (WHERE d."status" = 'SKIPPED')
           FROM "notification_deliveries" AS d
          WHERE d."broadcast_id" = b."id"
       )
 WHERE b."status" IN ('SENT', 'CANCELLED', 'FAILED')
   AND b."final_total" IS NULL
   AND NOT EXISTS (
         SELECT 1 FROM "notification_deliveries" AS q
          WHERE q."broadcast_id" = b."id" AND q."status" = 'QUEUED'
       );
