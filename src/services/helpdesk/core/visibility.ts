import { Prisma } from "../../../generated/prisma/client.js";
import { sqlForOrg, whereForOrg } from "../../authz/scope.js";
import type { OperatorScope } from "./operator-scope.js";

/**
 * Which conversations an operator may see (#182 C2, D-011 §8.2), in three
 * forms built from one predicate:
 *
 * ```
 * canSee(scope, c) :=
 *       (c.organizationId = scope.orgId OR scope.allOrgs)
 *   AND ( scope.oversee
 *      OR c.assigneeId = scope.userId
 *      OR ( scope.work
 *           AND ( c.departmentId IN scope.departmentIds
 *              OR (c.departmentId IS NULL AND scope.unroutedVisible) ) ) )
 * ```
 *
 * The organisation clause wraps the whole disjunction, the assignee branch
 * included: a conversation assigned to the operator in another organisation is
 * not theirs to see from this one.
 *
 * `test/integration/helpdesk-visibility.test.ts` runs every form over the same
 * rows and holds them equal; a change to one form without the others fails it.
 */

/** The fields the predicate reads. */
export interface ConversationAccess {
  organizationId: string;
  departmentId: string | null;
  assigneeId: string | null;
}

const orgScopeOf = (scope: OperatorScope) => (scope.allOrgs ? "all_orgs" : "own_org");

/** The pure form, for a conversation already in hand (a socket recheck, a mention). */
export function canSee(scope: OperatorScope, c: ConversationAccess): boolean {
  if (!scope.allOrgs && c.organizationId !== scope.orgId) return false;
  if (scope.oversee) return true;
  if (c.assigneeId !== null && c.assigneeId === scope.userId) return true;
  if (!scope.work) return false;
  if (c.departmentId === null) return scope.unroutedVisible;
  return scope.departmentIds.includes(c.departmentId);
}

/** The Prisma form, for `findMany`, `count` and `findFirst`. Combine it with `AND`, never a spread. */
export function conversationWhere(scope: OperatorScope): Prisma.HelpdeskConversationWhereInput {
  const org = whereForOrg(orgScopeOf(scope), scope.orgId);
  if (scope.oversee) return org;

  const reach: Prisma.HelpdeskConversationWhereInput[] = [{ assigneeId: scope.userId }];
  if (scope.work) {
    if (scope.departmentIds.length > 0) {
      reach.push({ departmentId: { in: [...scope.departmentIds] } });
    }
    if (scope.unroutedVisible) reach.push({ departmentId: null });
  }
  return { AND: [org, { OR: reach }] };
}

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * The raw-SQL form, for reads Prisma cannot express (counts by group, search,
 * reports). `alias` names the `helpdesk_conversations` row in the caller's
 * query; without it the columns are unqualified.
 */
export function conversationSql(scope: OperatorScope, alias?: string): Prisma.Sql {
  if (alias !== undefined && !IDENTIFIER.test(alias)) {
    throw new Error(`conversationSql: "${alias}" is not a plain SQL identifier`);
  }
  const column = (name: string) => Prisma.raw(alias ? `"${alias}"."${name}"` : `"${name}"`);

  const org = sqlForOrg(orgScopeOf(scope), scope.orgId, column("organization_id"));
  if (scope.oversee) return org;

  const reach: Prisma.Sql[] = [Prisma.sql`${column("assignee_id")} = ${scope.userId}`];
  if (scope.work) {
    if (scope.departmentIds.length > 0) {
      reach.push(Prisma.sql`${column("department_id")} = ANY(${[...scope.departmentIds]}::text[])`);
    }
    if (scope.unroutedVisible) reach.push(Prisma.sql`${column("department_id")} IS NULL`);
  }
  return Prisma.sql`(${org} AND (${Prisma.join(reach, " OR ")}))`;
}
