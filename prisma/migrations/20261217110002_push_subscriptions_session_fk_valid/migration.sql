-- The key added NOT VALID in 20261217110000, checked without blocking writes (F-064).
ALTER TABLE "push_subscriptions" VALIDATE CONSTRAINT "push_subscriptions_session_id_fkey";
