-- depends-on: 20270108110001_entries_group_locale_unique
-- AlterTable
ALTER TABLE "tax_classes" ADD COLUMN     "is_active" BOOLEAN NOT NULL DEFAULT true;
