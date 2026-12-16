-- The fixture module's table: an invoice a person owes, and what its payable
-- kind was told (M81 T81.8). `paid_count` and `closed_count` are how a test
-- reads that `onConfirmed` and `onClosed` ran, and how often.

CREATE TABLE IF NOT EXISTS "fixture_invoices" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "amount_minor" INTEGER NOT NULL,
    "currency_code" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "expires_at" TIMESTAMP(3),
    "paid_count" INTEGER NOT NULL DEFAULT 0,
    "closed_count" INTEGER NOT NULL DEFAULT 0,
    "paid_transaction_id" TEXT,
    "paid_by" TEXT,
    "paid_late" BOOLEAN,
    "close_reason" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "fixture_invoices_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "fixture_invoices_user_id_fkey" FOREIGN KEY ("user_id")
        REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
