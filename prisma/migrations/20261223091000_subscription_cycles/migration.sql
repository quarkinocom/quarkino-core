-- F-159: a renewal cycle of a membership: its number, period, amount, status, the
-- attempts that tried to take its money, and the one invoice issued when it is paid.
CREATE TYPE "subscription_cycle_status" AS ENUM ('OPEN', 'PAID', 'FAILED');

CREATE TABLE "subscription_cycles" (
    "id" TEXT NOT NULL,
    "subscription_id" TEXT NOT NULL,
    "cycle_number" INTEGER NOT NULL,
    "period_key" TEXT,
    "period_start" TIMESTAMP(3) NOT NULL,
    "period_end" TIMESTAMP(3) NOT NULL,
    "net_minor" INTEGER NOT NULL,
    "tax_minor" INTEGER NOT NULL,
    "gross_minor" INTEGER NOT NULL,
    "currency_code" TEXT NOT NULL,
    "status" "subscription_cycle_status" NOT NULL DEFAULT 'OPEN',
    "paid_at" TIMESTAMP(3),
    "order_id" TEXT,
    "document_id" TEXT,
    "invoice_basis" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "subscription_cycles_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "subscription_charge_attempts" ADD COLUMN "cycle_id" TEXT;

CREATE UNIQUE INDEX "subscription_cycles_document_id_key" ON "subscription_cycles"("document_id");
CREATE UNIQUE INDEX "subscription_cycles_subscription_id_cycle_number_key" ON "subscription_cycles"("subscription_id", "cycle_number");
CREATE UNIQUE INDEX "subscription_cycles_subscription_id_period_key_key" ON "subscription_cycles"("subscription_id", "period_key");
CREATE UNIQUE INDEX "subscription_cycles_subscription_id_order_id_key" ON "subscription_cycles"("subscription_id", "order_id");
CREATE INDEX "subscription_cycles_status_created_at_idx" ON "subscription_cycles"("status", "created_at");
CREATE INDEX "subscription_cycles_order_id_idx" ON "subscription_cycles"("order_id");
-- lock-ok: renewal attempts are a handful per member per year, so the table is small and the build is brief; every existing row has a null here.
CREATE INDEX "subscription_charge_attempts_cycle_id_idx" ON "subscription_charge_attempts"("cycle_id");

ALTER TABLE "subscription_cycles" ADD CONSTRAINT "subscription_cycles_subscription_id_fkey" FOREIGN KEY ("subscription_id") REFERENCES "subscriptions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "subscription_cycles" ADD CONSTRAINT "subscription_cycles_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "subscription_cycles" ADD CONSTRAINT "subscription_cycles_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "legal_documents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- lock-ok: the same small table; every existing row has a null cycle, so there is nothing to check.
ALTER TABLE "subscription_charge_attempts" ADD CONSTRAINT "subscription_charge_attempts_cycle_id_fkey" FOREIGN KEY ("cycle_id") REFERENCES "subscription_cycles"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- A cycle's money is never negative, and a paid cycle says when.
ALTER TABLE "subscription_cycles" ADD CONSTRAINT "subscription_cycles_amounts_non_negative" CHECK ("net_minor" >= 0 AND "tax_minor" >= 0 AND "gross_minor" >= 0);
ALTER TABLE "subscription_cycles" ADD CONSTRAINT "subscription_cycles_paid_has_date" CHECK ("status" <> 'PAID' OR "paid_at" IS NOT NULL);
