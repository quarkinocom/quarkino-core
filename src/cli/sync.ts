import { syncReferenceData } from "../data/reference/sync.js";
import { parse, type Command } from "./command.js";
import { describeSync } from "./describe.js";
import { EXIT } from "./reporter.js";

/**
 * `quarkino data:sync [--only <key>,<key>]` (M71 T71.2, M74 T74.6): the
 * reference data of the modules this instance runs, applied. Exits 1 when any
 * definition failed or was skipped, so a deploy that runs it stops there
 * (D-003).
 */
export const syncCommand: Command = async (args, context) => {
  const { values } = parse(args, { only: { type: "string" } });
  const only = values.only?.split(",").filter(Boolean);
  const report = await syncReferenceData(await context.client(), {
    ...(only ? { only } : {}),
    ...(context.modules !== undefined ? { modules: context.modules } : {}),
  });
  for (const line of describeSync(report)) context.reporter.say(line);
  const result = {
    ok: report.ok,
    definitions: report.definitions.map((definition) => ({
      definition: definition.definition,
      owner: definition.owner,
      rows: definition.rows,
      created: definition.created.length,
      converged: definition.converged.length,
      defaultUpdated: definition.defaultUpdated.length,
      customised: definition.customised.length,
      deletedByOperator: definition.deletedByOperator.length,
      unchanged: definition.unchanged.length,
    })),
    failed: report.failed,
    skipped: report.skipped,
  };
  if (!report.ok) {
    context.reporter.error("Reference data did not sync. Nothing after the failure was applied.");
    return { exitCode: EXIT.failed, result };
  }
  context.reporter.say(`Reference data synced: ${report.definitions.length} definitions.`);
  return { exitCode: EXIT.ok, result };
};
