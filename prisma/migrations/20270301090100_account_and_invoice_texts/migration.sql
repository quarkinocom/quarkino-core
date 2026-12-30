-- #356: these three may now go as a text. On a gateway that sends approved patterns
-- they go as one, as the order's and the return's do. The routes themselves are seeded
-- off. A form an operator chose is left alone: one that is not the old default, or a
-- default they went back to, which the audit log says.
UPDATE "notification_events" AS e
SET "sms_form" = 'pattern'
WHERE e."key" IN ('account.welcome', 'auth.new_device', 'invoice.overdue')
  AND e."sms_form" = 'either'
  AND NOT EXISTS (
    SELECT 1 FROM "audit_logs" AS a
    WHERE a."action" = 'notification_event.update'
      AND a."target_type" = 'notification_event'
      AND a."target_id" = e."key"
      AND a."metadata" ? 'smsForm'
  );

-- The reference data's sync, which runs next, moves a row that still holds the default it
-- last wrote. One whose operator went back to that default looks the same to it, so its
-- ledger entry forgets the hash, which is how the sync knows a row it must leave alone.
UPDATE "reference_data_ledger" AS l
SET "hash" = NULL
WHERE l."definition" = 'notifications.events'
  AND l."row_key" IN ('account.welcome', 'auth.new_device', 'invoice.overdue')
  AND EXISTS (
    SELECT 1 FROM "notification_events" AS e
    WHERE e."key" = l."row_key" AND e."sms_form" = 'either'
  );
