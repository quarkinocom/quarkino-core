-- depends-on: 20270112100400_helpdesk__core
-- #182 C4 (D-011 §4.3): the helpdesk's ticket and its per-organisation
-- counter. Two new tables and two enums; nothing existing is read or rewritten.

-- CreateEnum
CREATE TYPE "helpdesk_ticket_status" AS ENUM ('NEW', 'OPEN', 'PENDING', 'ON_HOLD', 'SOLVED', 'CLOSED');
-- CreateEnum
CREATE TYPE "helpdesk_priority" AS ENUM ('LOW', 'NORMAL', 'HIGH', 'URGENT');
-- CreateTable
CREATE TABLE "helpdesk_tickets" (
    "conversation_id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "subject" TEXT NOT NULL,
    "status" "helpdesk_ticket_status" NOT NULL DEFAULT 'NEW',
    "priority" "helpdesk_priority" NOT NULL DEFAULT 'NORMAL',
    "source_type" TEXT,
    "source_id" TEXT,
    "first_response_at" TIMESTAMP(3),
    "solved_at" TIMESTAMP(3),
    "closed_at" TIMESTAMP(3),
    "reopen_count" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "helpdesk_tickets_pkey" PRIMARY KEY ("conversation_id")
);
-- CreateTable
CREATE TABLE "helpdesk_counters" (
    "organization_id" TEXT NOT NULL,
    "next_number" INTEGER NOT NULL DEFAULT 1,
    CONSTRAINT "helpdesk_counters_pkey" PRIMARY KEY ("organization_id")
);
-- CreateIndex
CREATE INDEX "helpdesk_tickets_organization_id_status_priority_idx" ON "helpdesk_tickets"("organization_id", "status", "priority");
-- CreateIndex
CREATE INDEX "helpdesk_tickets_status_solved_at_idx" ON "helpdesk_tickets"("status", "solved_at");
-- CreateIndex
CREATE INDEX "helpdesk_tickets_source_type_source_id_idx" ON "helpdesk_tickets"("source_type", "source_id");
-- CreateIndex
CREATE UNIQUE INDEX "helpdesk_tickets_organization_id_number_key" ON "helpdesk_tickets"("organization_id", "number");
-- AddForeignKey
ALTER TABLE "helpdesk_tickets" ADD CONSTRAINT "helpdesk_tickets_conversation_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "helpdesk_conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "helpdesk_counters" ADD CONSTRAINT "helpdesk_counters_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- A ticket's number and an organisation's next one count from 1.
ALTER TABLE "helpdesk_tickets" ADD CONSTRAINT "helpdesk_tickets_number_positive" CHECK ("number" > 0);
ALTER TABLE "helpdesk_counters" ADD CONSTRAINT "helpdesk_counters_next_number_positive" CHECK ("next_number" > 0);
