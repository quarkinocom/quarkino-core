-- M81 T81.12: which accounts were absorbed into one, read when a survivor is
-- itself absorbed and on an operator's view of a person. Built without
-- blocking a write, alone in its migration.
CREATE INDEX CONCURRENTLY "users_merged_into_id_idx" ON "users"("merged_into_id");
