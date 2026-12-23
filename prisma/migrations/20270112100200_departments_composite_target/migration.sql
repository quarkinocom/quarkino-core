-- #182 (D-004 rule 7): a department becomes a composite-key target, so a
-- module's row that routes to one is refused by the database when the two
-- organisations differ. An index on an existing table; no row is rewritten.
-- lock-ok: an organisation has a handful of teams, so the build is short, and it
-- ships before any module row refers to one.
CREATE UNIQUE INDEX "departments_organization_id_id_key" ON "departments"("organization_id", "id");
