-- F-427: a policy that ever granted an upload could not be deleted, because the
-- grant held it with RESTRICT and nothing removed grants. A grant is the record
-- of one upload window under one rule; it goes with the rule.
ALTER TABLE "upload_grants" DROP CONSTRAINT "upload_grants_upload_policy_id_fkey";
-- lock-ok: upload_grants holds short-lived upload windows that retention purges, so the table is small and the check is brief.
ALTER TABLE "upload_grants" ADD CONSTRAINT "upload_grants_upload_policy_id_fkey" FOREIGN KEY ("upload_policy_id") REFERENCES "upload_policies"("id") ON DELETE CASCADE ON UPDATE CASCADE;
