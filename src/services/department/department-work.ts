import type { Prisma } from "../../generated/prisma/client.js";
import {
  DEPARTMENT_WORK,
  type DepartmentWork,
} from "../../modules/kernel/public/department-work.js";
import { defineStrategy } from "../strategies/define.js";
import { strategiesOf } from "../strategies/registry.js";

/**
 * The open work every enabled module holds in a department (#182 C8), through
 * `kernel.departments.work`. The kernel's own answer holds nothing, so where no
 * module routes to departments a deactivation is never refused.
 */

export const noDepartmentWork = defineStrategy(DEPARTMENT_WORK, {
  key: DEPARTMENT_WORK.defaultKey,
  label: "No work in departments",
  implementation: {
    openIn: () => Promise.resolve(0),
    moveOpen: () => Promise.resolve({ moved: 0, settle: () => Promise.resolve() }),
  },
});

const holders = (): DepartmentWork[] => strategiesOf(DEPARTMENT_WORK).map((s) => s.implementation);

/** How many open items every module holds in the department, in `tx`. */
export async function openWorkIn(
  tx: Prisma.TransactionClient,
  organizationId: string,
  departmentId: string,
): Promise<number> {
  let total = 0;
  for (const holder of holders()) total += await holder.openIn(tx, organizationId, departmentId);
  return total;
}

/** Move every module's open items to `toDepartmentId`, in `tx`; settle each after the commit. */
export async function moveOpenWork(
  tx: Prisma.TransactionClient,
  organizationId: string,
  fromDepartmentId: string,
  toDepartmentId: string,
): Promise<{ moved: number; settle: () => Promise<void> }> {
  const moves: Awaited<ReturnType<DepartmentWork["moveOpen"]>>[] = [];
  for (const holder of holders()) {
    moves.push(await holder.moveOpen(tx, organizationId, fromDepartmentId, toDepartmentId));
  }
  return {
    moved: moves.reduce((n, m) => n + m.moved, 0),
    settle: async () => {
      for (const m of moves) await m.settle();
    },
  };
}
