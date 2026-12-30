import { runInComposition } from "../modules/composed.js";
import { parse, UsageError, type Command } from "./command.js";
import { instanceComposition } from "./instance-composition.js";
import { EXIT } from "./reporter.js";

/**
 * `quarkino media clean-svg [--dry-run]`: the SVGs already stored, cleaned
 * again by the sanitizer of this build.
 *
 * Exits 1 where a file could not be read or cleaned: it was left as it is, and
 * somebody has to look at it.
 */
export const mediaCommand: Command = async (args, context) => {
  const { values, positionals } = parse(args, { "dry-run": { type: "boolean", default: false } });
  if (positionals.length !== 1 || positionals[0] !== "clean-svg") {
    throw new UsageError("`media` takes `clean-svg [--dry-run]`");
  }
  const dryRun = values["dry-run"];
  const { recleanStoredSvgs, StorageMovingError } =
    await import("../services/media/svg-reclean.service.js");
  try {
    const report = await runInComposition(instanceComposition(context.env).composition, () =>
      recleanStoredSvgs({ dryRun }),
    );
    for (const id of report.cleaned) {
      context.reporter.say(`${dryRun ? "○ would clean" : "✓ cleaned"} ${id}`);
    }
    for (const { assetId, reason } of report.failed) {
      context.reporter.error(`✖ ${assetId} was left as it is: ${reason}`);
    }
    context.reporter.say(
      `${report.checked} SVG files read, ${report.cleaned.length} ${dryRun ? "to clean" : "cleaned"}, ` +
        `${report.failed.length} left as they are.`,
    );
    return { exitCode: report.failed.length > 0 ? EXIT.failed : EXIT.ok, result: report };
  } catch (error) {
    if (!(error instanceof StorageMovingError)) throw error;
    context.reporter.error(
      `✖ nothing was cleaned: ${error.message}. Run it again when it has ended.`,
    );
    return { exitCode: EXIT.failed };
  }
};
