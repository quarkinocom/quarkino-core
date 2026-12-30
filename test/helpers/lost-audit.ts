import { vi } from "vitest";
import { prisma } from "./db.js";

/** Lose every audit row of one action from here on, as a database that hiccups would. Undone by `vi.restoreAllMocks()`. */
export function loseAuditRowsOf(action: string): void {
  const write = prisma.auditLog.create.bind(prisma.auditLog) as (args: unknown) => unknown;
  vi.spyOn(prisma.auditLog, "create").mockImplementation(((args: { data: { action: string } }) =>
    args.data.action === action
      ? Promise.reject(new Error("the row is lost"))
      : write(args)) as never);
}
