-- M81 T81.15: a channel's provider type becomes text, so a module's provider
-- is named like the kernel's. This is the EXPAND half (docs/migrations.md).
--
-- Each table gains `provider_type` beside its enum column; nothing is
-- rewritten and no column changes type, so no table is locked for longer than
-- a catalogue change. The enum columns (`notification_channels.type`,
-- `notification_deliveries.channel_type`) and the type `channel_type` stay
-- for one release, and the two triggers below keep both columns true whoever
-- writes: this release writes the text column alone, the release before
-- writes the enum column alone, and either reads what it knows. The contract
-- migration, a release later, drops the triggers, their functions, the two
-- enum columns, the index `notification_channels_type_idx` and the type.
--
-- A constant default adds no rewrite, and `DROP NOT NULL` scans nothing.
ALTER TABLE "notification_channels" ADD COLUMN "provider_type" TEXT NOT NULL DEFAULT '';
ALTER TABLE "notification_channels" ALTER COLUMN "type" DROP NOT NULL;

ALTER TABLE "notification_deliveries" ADD COLUMN "provider_type" TEXT NOT NULL DEFAULT '';
ALTER TABLE "notification_deliveries" ALTER COLUMN "channel_type" DROP NOT NULL;

-- The triggers, before the fill, so a row written while the fill runs is whole.
--
-- A writer that leaves the text column at its default and names the enum is
-- the release before: the text is taken from the enum. So is an update that
-- changes the enum alone. Every other write is this release's: the enum is
-- taken from the text where the enum has that value, and is null where it has
-- not (a module's provider), which the release before never reads because it
-- cannot have written it.
CREATE FUNCTION "notification_channels_type_sync"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."provider_type" = '' AND NEW."type" IS NOT NULL THEN
    NEW."provider_type" := NEW."type"::text;
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF NEW."type" IS NOT NULL AND NEW."type" IS DISTINCT FROM OLD."type"
       AND NEW."provider_type" = OLD."provider_type" THEN
      NEW."provider_type" := NEW."type"::text;
      RETURN NEW;
    END IF;
  END IF;
  NEW."type" := CASE
    WHEN NEW."provider_type" = ANY (enum_range(NULL::"channel_type")::text[])
    THEN NEW."provider_type"::"channel_type"
  END;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "notification_channels_type_sync"
  BEFORE INSERT OR UPDATE ON "notification_channels"
  FOR EACH ROW EXECUTE FUNCTION "notification_channels_type_sync"();

CREATE FUNCTION "notification_deliveries_type_sync"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."provider_type" = '' AND NEW."channel_type" IS NOT NULL THEN
    NEW."provider_type" := NEW."channel_type"::text;
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF NEW."channel_type" IS NOT NULL AND NEW."channel_type" IS DISTINCT FROM OLD."channel_type"
       AND NEW."provider_type" = OLD."provider_type" THEN
      NEW."provider_type" := NEW."channel_type"::text;
      RETURN NEW;
    END IF;
  END IF;
  NEW."channel_type" := CASE
    WHEN NEW."provider_type" = ANY (enum_range(NULL::"channel_type")::text[])
    THEN NEW."provider_type"::"channel_type"
  END;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "notification_deliveries_type_sync"
  BEFORE INSERT OR UPDATE ON "notification_deliveries"
  FOR EACH ROW EXECUTE FUNCTION "notification_deliveries_type_sync"();

-- The fill: every row's text is its enum's own label. Row locks only; a send
-- that inserts meanwhile is not held.
UPDATE "notification_channels" SET "provider_type" = "type"::text WHERE "provider_type" = '';
UPDATE "notification_deliveries" SET "provider_type" = "channel_type"::text WHERE "provider_type" = '';

-- No row without a type. NOT VALID here, so the table is not scanned under the
-- lock; the next migration validates both.
ALTER TABLE "notification_channels"
  ADD CONSTRAINT "notification_channels_provider_type_check" CHECK ("provider_type" <> '') NOT VALID;
ALTER TABLE "notification_deliveries"
  ADD CONSTRAINT "notification_deliveries_provider_type_check" CHECK ("provider_type" <> '') NOT VALID;

-- The buttons under a chat message, per template. Null everywhere today.
ALTER TABLE "notification_templates" ADD COLUMN "buttons" JSONB;

-- Every delivery was updated: the planner's statistics describe the table before.
ANALYZE "notification_channels";
ANALYZE "notification_deliveries";
