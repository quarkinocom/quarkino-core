import {
  parse,
  PREFLIGHT_USAGE,
  UsageError,
  type Command,
  type CommandContext,
} from "../command.js";
import { EXIT } from "../reporter.js";
import { PREFLIGHT_DEPS, runPreflight, type PreflightKind, type PreflightReport } from "./run.js";

/**
 * `quarkino preflight install|upgrade [--backup-file <path>] [--backup-confirmed]`
 * (M74 T74.7): the checks alone. Exit 0 when every one passes, with the plan;
 * 2 when one refuses, naming it and the fix. It writes nothing.
 */

const MARK = { ok: "✓", refused: "✖", skipped: "–" } as const;

/** The checks, one line each; a refusal and its fix as errors. */
export function describePreflight(
  report: PreflightReport,
  reporter: CommandContext["reporter"],
): void {
  reporter.say(`Preflight for ${report.kind}:`);
  const width = Math.max(...report.checks.map((check) => check.check.length));
  for (const check of report.checks) {
    const line = `  ${MARK[check.status]} ${check.check.padEnd(width)}  ${check.message}`;
    if (check.status === "refused") {
      reporter.error(line);
      reporter.error(`  ${" ".repeat(width + 2)}  → ${check.fix}`);
    } else {
      reporter.say(line);
    }
  }
  if (report.plan) {
    const { migrations, referenceData } = report.plan;
    reporter.say("Plan:");
    reporter.say(
      `  migrations to apply: ${migrations.length === 0 ? "none" : `${migrations.length}, ${migrations.join(", ")}`}`,
    );
    reporter.say(`  reference data to sync: ${referenceData.length}, ${referenceData.join(", ")}`);
  }
  const refused = report.checks.filter((check) => check.status === "refused").length;
  if (report.ok) reporter.say("✓ Preflight passed.");
  else {
    reporter.error(
      `✖ Preflight refused: ${refused} check${refused === 1 ? "" : "s"}. Nothing was written.`,
    );
  }
}

/** Run preflight for `kind` in this command's context; the report, said. */
export async function preflight(
  kind: PreflightKind,
  context: CommandContext,
  backup: { backupConfirmed?: boolean; backupFile?: string } = {},
): Promise<PreflightReport> {
  const report = await runPreflight(
    kind,
    {
      env: context.env,
      cwd: context.cwd,
      ...(context.modules !== undefined ? { modules: context.modules } : {}),
      ...backup,
    },
    {
      ...PREFLIGHT_DEPS,
      ...(context.migrations ? { migrations: context.migrations } : {}),
      ...(context.preflight || {}),
    },
  );
  describePreflight(report, context.reporter);
  return report;
}

export const preflightCommand: Command = async (args, context) => {
  const { values, positionals } = parse(args, {
    "backup-file": { type: "string" },
    "backup-confirmed": { type: "boolean", default: false },
  });
  const [kind, ...extra] = positionals;
  if ((kind !== "install" && kind !== "upgrade") || extra.length > 0) {
    throw new UsageError(`usage: quarkino ${PREFLIGHT_USAGE}`);
  }
  if (kind === "install" && (values["backup-file"] !== undefined || values["backup-confirmed"])) {
    throw new UsageError("a backup is asked of an upgrade, not an install");
  }
  const report = await preflight(kind, context, {
    backupConfirmed: values["backup-confirmed"],
    ...(values["backup-file"] !== undefined ? { backupFile: values["backup-file"] } : {}),
  });
  return { exitCode: report.ok ? EXIT.ok : EXIT.refused, result: report };
};
