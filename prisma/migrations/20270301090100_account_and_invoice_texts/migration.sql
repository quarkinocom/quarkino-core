-- #356: these three may now go as a text. On a gateway that sends approved patterns
-- they go as one, as the order's and the return's do. They had no text before, so
-- no operator has chosen a form for theirs. The routes themselves are seeded off.
UPDATE "notification_events"
SET "sms_form" = 'pattern'
WHERE "key" IN ('account.welcome', 'auth.new_device', 'invoice.overdue');
