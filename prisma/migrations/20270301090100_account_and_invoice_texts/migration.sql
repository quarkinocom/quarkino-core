-- #356: these three may now go as a text. On a gateway that sends approved patterns
-- they go as one, as the order's and the return's do. The routes themselves are seeded
-- off. A form an operator chose is left alone: one that is not the old default, or a
-- default they went back to, which the audit log says. The reference data keeps to the
-- same rule for a row nobody has edited; this also reaches one whose switch was edited
-- and whose form was not.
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
