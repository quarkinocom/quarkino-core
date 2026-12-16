-- depends-on: 20261011183245_attempt_receipt_poll
-- The poll's read: the attempts due to be asked about. Alone in its migration,
-- because Postgres refuses CONCURRENTLY inside a transaction block.
CREATE INDEX CONCURRENTLY "notification_attempts_receipt_next_check_at_idx" ON "notification_attempts"("receipt_next_check_at");
