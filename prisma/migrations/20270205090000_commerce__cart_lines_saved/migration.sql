-- depends-on: 20270202090000_commerce__gift_packaging
-- Save for later: a basket line can be set aside without leaving the cart.
-- A constant default on Postgres 11+ is a catalogue change, not a table
-- rewrite, so every existing line reads as in the basket, as it was.

-- AlterTable
ALTER TABLE "cart_lines" ADD COLUMN "saved" BOOLEAN NOT NULL DEFAULT false;
