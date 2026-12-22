-- A delivery slot may be offered on some days of the week only (#145).
-- ISO 8601 numbers, 1 = Monday ... 7 = Sunday; empty means every day.
ALTER TABLE "shipping_slots" ADD COLUMN "weekdays" INTEGER[] DEFAULT ARRAY[]::INTEGER[];
