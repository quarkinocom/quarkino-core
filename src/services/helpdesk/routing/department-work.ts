import { DEPARTMENT_WORK } from "../../../modules/kernel/public/department-work.js";
import { findOpenInDepartment } from "../../../repositories/helpdesk/routing.repository.js";
import { defineStrategy } from "../../strategies/define.js";
import { assign, settleMove, type AssignmentMove } from "./assignment.service.js";

/**
 * The helpdesk's answer to the kernel's `kernel.departments.work` (#182 C8):
 * its open conversations are the work a department holds. Deactivating a team
 * with any is refused unless the request names a team to move them to; then
 * each moves through the assignment service, in the kernel's transaction, as
 * the system's move: kept by its owner where they are on the new team,
 * otherwise in its queue, and routed there once the deactivation commits.
 */
export const helpdeskDepartmentWork = defineStrategy(DEPARTMENT_WORK, {
  key: "helpdesk",
  label: "Helpdesk conversations",
  implementation: {
    openIn: async (tx, organizationId, departmentId) =>
      (await findOpenInDepartment(tx, organizationId, departmentId)).length,
    moveOpen: async (tx, organizationId, fromDepartmentId, toDepartmentId) => {
      const moves: AssignmentMove[] = [];
      for (const id of await findOpenInDepartment(tx, organizationId, fromDepartmentId)) {
        moves.push(await assign(tx, id, { departmentId: toDepartmentId, by: "system" }));
      }
      return {
        moved: moves.filter((m) => m.changed).length,
        settle: async () => {
          for (const move of moves) await settleMove(move);
        },
      };
    },
  },
});
