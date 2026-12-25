-- depends-on: 20270202090000_commerce__gift_packaging
-- An order event's text is made when it is read, in the reader's language
-- (#312): a row keeps the catalogue key and its values, and an operator's note
-- in a column of its own (F-065). Three nullable columns; no row is read or
-- rewritten, and a row stored before keeps its English `message` as it is.

-- AlterTable
ALTER TABLE "order_events" ADD COLUMN "message_key" TEXT,
ADD COLUMN "params" JSONB,
ADD COLUMN "note" TEXT;
