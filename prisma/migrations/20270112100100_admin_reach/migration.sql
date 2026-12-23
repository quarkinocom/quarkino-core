-- #181 B2 (D-011 O2): when an accepted invitation opened the back office to an
-- account. Nullable with no default, so no row is rewritten.
ALTER TABLE "users" ADD COLUMN "admin_reach_since" TIMESTAMP(3);
