-- Every entry about one record, newest first: the audit list's `targetId` filter.
-- CONCURRENTLY, and alone in its file: the table is written by every act of an
-- operator, and a plain CREATE INDEX would hold those writes while it builds.
CREATE INDEX CONCURRENTLY "audit_logs_target_id_created_at_idx" ON "audit_logs"("target_id", "created_at");
