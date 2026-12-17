-- F-064: a push registration belongs to the session that made it. Signing out
-- left it behind, so the next person to use a shared browser was sent the first
-- person's notifications. Null on every existing row, which keeps today's
-- behaviour for them: there is no record of which session registered them.
ALTER TABLE "push_subscriptions" ADD COLUMN "session_id" TEXT;

-- NOT VALID: every existing row is null, and the check is made in its own step.
ALTER TABLE "push_subscriptions"
  ADD CONSTRAINT "push_subscriptions_session_id_fkey"
  FOREIGN KEY ("session_id") REFERENCES "refresh_tokens"("id")
  ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
