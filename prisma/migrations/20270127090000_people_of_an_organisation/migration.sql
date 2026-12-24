-- Which organisation's operator entered an account that nobody held before.
-- Empty after the upgrade: nothing recorded it until now.
CREATE TABLE "person_introductions" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "email" TEXT,
    "phone" TEXT,
    "introduced_by_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "person_introductions_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "person_introductions_organization_id_idx" ON "person_introductions"("organization_id");

CREATE UNIQUE INDEX "person_introductions_user_id_organization_id_key" ON "person_introductions"("user_id", "organization_id");

ALTER TABLE "person_introductions" ADD CONSTRAINT "person_introductions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "person_introductions" ADD CONSTRAINT "person_introductions_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Where a note on an account was written. Every note there is stays the instance's.
ALTER TABLE "remarks" ADD COLUMN "organization_id" TEXT;

ALTER TABLE "remarks" ADD CONSTRAINT "remarks_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
