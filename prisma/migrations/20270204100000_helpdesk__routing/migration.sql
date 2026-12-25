-- depends-on: 20270112100900_helpdesk__desk_writes
-- #182 C8 (`ticketing-technical.md` §2.6, `shared-foundations.md` §9): how a
-- department routes its helpdesk queue. One new table; nothing existing is read
-- or rewritten. A department with no row is manual.

-- CreateTable
CREATE TABLE "helpdesk_department_settings" (
    "department_id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "routing_strategy" TEXT NOT NULL DEFAULT 'manual',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "helpdesk_department_settings_pkey" PRIMARY KEY ("organization_id","department_id")
);
-- AddForeignKey
ALTER TABLE "helpdesk_department_settings" ADD CONSTRAINT "helpdesk_department_settings_organization_id_department_id_fkey" FOREIGN KEY ("organization_id", "department_id") REFERENCES "departments"("organization_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
