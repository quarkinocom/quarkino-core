-- depends-on: 00000000000000_baseline
-- Where a vocabulary's term pages live, over the instance's term_path_pattern.
-- Nullable with no default: a catalogue change only, no row is rewritten.
ALTER TABLE "taxonomies" ADD COLUMN "path_pattern" TEXT;
