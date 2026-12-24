-- Every place that stopped a pack install, kept beside the error so the panel can list them all.
ALTER TABLE "division_pack_installs" ADD COLUMN "conflicts" JSONB;
