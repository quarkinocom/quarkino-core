-- A second way to reach a device (M80, #1372): a phone's app, by its
-- registration token, beside a browser's subscription.
ALTER TYPE "channel_type" ADD VALUE 'PUSH_FCM';

-- Every existing row is a browser's, which the constant default says with no
-- rewrite. A token has no keys, so the two key columns may be null; dropping a
-- NOT NULL scans nothing.
ALTER TABLE "push_subscriptions" ADD COLUMN     "transport" TEXT NOT NULL DEFAULT 'webpush',
ALTER COLUMN "p256dh" DROP NOT NULL,
ALTER COLUMN "auth" DROP NOT NULL;
