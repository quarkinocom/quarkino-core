import type { Prisma } from "../../../generated/prisma/client.js";
import { defineStrategySlot } from "../../../services/strategies/define.js";

/**
 * What a module still has open in a department (#182 C8). Part of the kernel's
 * public entry: departments are the kernel's (#181), and a module routes work
 * to them (the helpdesk's conversations), so the kernel asks before it
 * deactivates one and the module answers from these types alone.
 *
 * Both calls run inside the kernel's transaction, with the department's row
 * locked `FOR UPDATE`. A row routed to it before the lock is counted (the lock
 * waits for its commit); one routed to it after waits on the lock (its foreign
 * key takes a share of the row) and lands once the deactivation commits, in a
 * team that is now inactive. That residue is the module's to notice.
 */
export interface DepartmentWork {
  /** How many open items this module holds in the department. */
  openIn(
    tx: Prisma.TransactionClient,
    organizationId: string,
    departmentId: string,
  ): Promise<number>;
  /**
   * Move every open item to another department of the same organisation, in
   * `tx`. `settle` runs after the kernel's commit: whatever the move owes the
   * world outside the transaction (a publish, an audit, a routing pass).
   */
  moveOpen(
    tx: Prisma.TransactionClient,
    organizationId: string,
    fromDepartmentId: string,
    toDepartmentId: string,
  ): Promise<{ moved: number; settle: () => Promise<void> }>;
}

/**
 * Who holds work in departments: every module that contributes under its own
 * key is asked, and the kernel's `none` holds nothing.
 */
export const DEPARTMENT_WORK = defineStrategySlot<DepartmentWork>({
  id: "kernel.departments.work",
  since: "1.0.0",
  contractTest: "test/integration/department-deactivation.test.ts",
  description:
    "The open work a module has routed to a department: counted before the department is deactivated, and moved to another one when the deactivation names it.",
  defaultKey: "none",
  implements: (candidate) => {
    const c = candidate as Partial<DepartmentWork> | null;
    return typeof c?.openIn === "function" && typeof c.moveOpen === "function";
  },
});
