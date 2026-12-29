-- #65: what the catalogue's `best_selling` and `popular` sorts read, worked out by the
-- worker. A constant default is kept in the catalogue, so no row is rewritten, and the
-- release before writes entries without knowing the columns.
ALTER TABLE "entries"
  ADD COLUMN "units_sold" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "favourite_count" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "rating_hundredths" INTEGER;
