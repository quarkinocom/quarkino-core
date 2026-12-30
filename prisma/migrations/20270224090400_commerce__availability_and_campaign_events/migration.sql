-- depends-on: 20270223090300_entries_popular_index
-- #295, D-016: what `commerce.campaign.started`/`.ended` and `commerce.unit.availabilityChanged`
-- are stated from. The release before runs on this as it is: its campaigns take the defaults, and
-- its writes fill the pending table, which never holds more than one row for a unit.

-- What was last said of a campaign. A constant default rewrites no row.
ALTER TABLE "campaigns"
  ADD COLUMN "told_running" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "told_end_at" TIMESTAMP(3);

-- The campaigns there are now count as told, or the first run would state every edge there ever was.
UPDATE "campaigns"
   SET "told_running" = "is_active"
         AND ("starts_at" IS NULL OR "starts_at" <= (now() AT TIME ZONE 'UTC'))
         AND ("ends_at" IS NULL OR "ends_at" > (now() AT TIME ZONE 'UTC')),
       "told_end_at" = CASE WHEN "ends_at" <= (now() AT TIME ZONE 'UTC') THEN "ends_at" END;

CREATE TABLE "commerce_unit_offer_changes" (
    "product_unit_id" TEXT NOT NULL,
    "offered_before" TEXT,
    "changed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "commerce_unit_offer_changes_pkey" PRIMARY KEY ("product_unit_id")
);

ALTER TABLE "commerce_unit_offer_changes" ADD CONSTRAINT "commerce_unit_offer_changes_product_unit_id_fkey" FOREIGN KEY ("product_unit_id") REFERENCES "product_units"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- What a visitor is told a unit offers; null when it is not on offer. The rule of
-- `offeredAvailability` (src/utils/unit-on-offer-sql.ts) and of a product's variants: a test holds
-- the two to one answer. A plain SQL expression, so a trigger's condition runs it without a call.
CREATE FUNCTION product_unit_offer(
  p_availability TEXT, p_quantity INTEGER, p_stop_sell INTEGER, p_retired_at TIMESTAMP
) RETURNS TEXT LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE
    WHEN p_retired_at IS NOT NULL THEN NULL
    WHEN p_availability = 'in_stock' AND p_stop_sell IS NOT NULL AND p_quantity <= p_stop_sell THEN 'sold'
    ELSE p_availability
  END
$$;

-- Notes the unit, with what it offered before the first move not told yet. A unit is written in
-- some ten places, two of them raw SQL, and this is the one they all pass (#295). It states nothing
-- itself: the worker drains the table, finds the product and states one event for it.
CREATE FUNCTION product_unit_offer_changed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO public.commerce_unit_offer_changes (product_unit_id, offered_before)
  VALUES (
    NEW.id,
    CASE
      -- A new unit, or a product's own unit becoming its first variant: not offered as this before.
      WHEN TG_OP = 'INSERT' THEN NULL
      WHEN OLD.is_implicit AND NOT NEW.is_implicit THEN NULL
      ELSE public.product_unit_offer(OLD.availability, OLD.quantity, OLD.stop_sell_threshold, OLD.retired_at)
    END
  )
  ON CONFLICT (product_unit_id) DO NOTHING;
  RETURN NULL;
END
$$;

-- The conditions are the triggers', not the function's: a write that moves no offer, which is
-- nearly every row of a stock file, never calls it. A product's own unit is minted saying what the
-- product already said, so its insert is no news.
CREATE TRIGGER product_units_offer_changed_ins
  AFTER INSERT ON "product_units"
  FOR EACH ROW
  WHEN (NOT NEW.is_implicit AND NEW.retired_at IS NULL)
  EXECUTE FUNCTION product_unit_offer_changed();

CREATE TRIGGER product_units_offer_changed_upd
  AFTER UPDATE ON "product_units"
  FOR EACH ROW
  WHEN (
    product_unit_offer(OLD.availability, OLD.quantity, OLD.stop_sell_threshold, OLD.retired_at)
      IS DISTINCT FROM
    product_unit_offer(NEW.availability, NEW.quantity, NEW.stop_sell_threshold, NEW.retired_at)
    OR (OLD.is_implicit AND NOT NEW.is_implicit)
  )
  EXECUTE FUNCTION product_unit_offer_changed();
