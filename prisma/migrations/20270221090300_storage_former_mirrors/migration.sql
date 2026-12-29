-- #346: the locations that were the mirror, so that a file deleted after the mirror
-- was switched off is deleted there too. A constant default: no table rewrite, and
-- the release before writes its row without naming the column.
ALTER TABLE "storage_config" ADD COLUMN "former_mirrors" TEXT[] DEFAULT ARRAY[]::TEXT[];
