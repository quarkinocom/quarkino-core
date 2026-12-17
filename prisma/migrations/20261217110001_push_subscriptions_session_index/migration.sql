-- Alone in its migration, so it is built without blocking a registration (F-064).
CREATE INDEX CONCURRENTLY "push_subscriptions_session_id_idx" ON "push_subscriptions"("session_id");
