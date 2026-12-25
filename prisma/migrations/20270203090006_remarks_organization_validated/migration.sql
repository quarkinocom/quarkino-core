-- depends-on: 20270203090000_people_of_an_organisation
-- Checks the rows there are, without blocking a write.
ALTER TABLE "remarks" VALIDATE CONSTRAINT "remarks_organization_id_fkey";
