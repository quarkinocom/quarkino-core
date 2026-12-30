-- depends-on: 20270224090400_commerce__availability_and_campaign_events
-- Where a cart's search for its next wallet hold key starts. Null on every cart there is: its first
-- checkout with store credit walks its chain once and notes the end. The release before ignores it.
ALTER TABLE "carts" ADD COLUMN "wallet_hold_key" TEXT;
