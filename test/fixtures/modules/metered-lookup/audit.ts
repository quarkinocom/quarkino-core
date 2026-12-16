import { defineAuditAction } from "../../../../src/services/audit/define.js";

/**
 * What the module does that is worth recording.
 *
 * The audit log takes an action somebody declared and no other: one the
 * kernel never heard of is refused where it would be written, said in the log
 * and not thrown into the act. So a module declares each action it records,
 * `<module id>.<subject>.<verb>`, contributes it (`auditActions` in
 * `module.ts`), and passes the declaration's `key` to `recordAudit`. An
 * operator then finds the rows at `GET /admin/audit-logs?action=<key>`.
 *
 * The purge is the module's one act nobody asked for by name: rows a person
 * paid for are deleted, by a schedule. That is what an audit log is for.
 */
export const LOOKUPS_PURGED = defineAuditAction({
  key: "metered_lookup.lookups.purged",
  label: "Old lookups purged",
});

/** The `targetType` of the module's audit rows: the module's own word, not a kernel list. */
export const LOOKUP_AUDIT_TARGET = "metered_lookup";
