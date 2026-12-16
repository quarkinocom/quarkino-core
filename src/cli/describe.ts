import type { BootstrapResult, BootstrappedAccount } from "../data/bootstrap/bootstrap.js";
import type { SyncReport } from "../data/reference/sync.js";
import type { ApplyReport, RecipePlan, RemoveReport } from "../recipes/engine.js";
import type { Reporter } from "./reporter.js";

/**
 * What a sync, a bootstrap and a recipe did, in words (M71 T71.10, moved here
 * from `scripts/data-lifecycle/` by M74 T74.6 so the compiled CLI can print
 * them). A generated password goes through `Reporter.secret`, never `say`.
 */

type Sink = Pick<Reporter, "say" | "warn" | "secret">;

export function describeSync(report: SyncReport): string[] {
  const lines: string[] = [];
  for (const definition of report.definitions) {
    const counts = (
      [
        "created",
        "converged",
        "defaultUpdated",
        "customised",
        "deletedByOperator",
        "unchanged",
      ] as const
    )
      .filter((outcome) => definition[outcome].length > 0)
      .map((outcome) => `${definition[outcome].length} ${outcome}`);
    lines.push(
      `✓ ${definition.definition} (${definition.owner}): ${definition.rows} rows` +
        (counts.length > 0 ? ` — ${counts.join(", ")}` : ""),
    );
  }
  for (const failure of report.failed) lines.push(`✖ ${failure.definition}: ${failure.error}`);
  for (const skip of report.skipped) {
    lines.push(`– ${skip.definition}: skipped, it needs ${skip.because}`);
  }
  // Kept, not deleted, and said (M72 T72.3): the data of a module this
  // instance does not run is where the module left it.
  for (const { module, kept } of report.kept ?? []) {
    lines.push(
      `○ kept for ${module}, which is not enabled: ` +
        kept.map(({ what, count }) => `${count} ${what}`).join(", "),
    );
  }
  return lines;
}

function announce(tier: string, account: BootstrappedAccount, sink: Sink): void {
  const who = `${tier}: ${account.email} (${account.roles.join(", ")})`;
  if (!account.generatedPassword) {
    sink.say(`✓ ${who}${account.created ? "" : ", an existing account"}`);
    return;
  }
  sink.say(`✓ ${who}, with a generated password`);
  sink.secret({ account: tier, email: account.email, password: account.generatedPassword });
}

/** What a bootstrap did; a generated password once. */
export function describeBootstrap(result: BootstrapResult, sink: Sink): void {
  if (result.alreadyBootstrapped) {
    sink.say(`Already bootstrapped on ${result.bootstrappedAt.toISOString()}. Nothing changed.`);
  } else {
    for (const line of describeSync(result.sync)) sink.say(line);
    announce("owner", result.owner, sink);
    if (result.developer) announce("developer", result.developer, sink);
    sink.say(`Bootstrapped on ${result.bootstrappedAt.toISOString()}.`);
  }
  for (const warning of result.warnings) sink.warn(`⚠ ${warning}`);
}

export function describePlan(plan: RecipePlan, sink: Sink, depth = 0): void {
  const pad = "  ".repeat(depth);
  for (const required of plan.requires) describePlan(required, sink, depth);
  sink.say(
    `${pad}${plan.recipeId} ${plan.version}${plan.status ? ` (${plan.status.toLowerCase()})` : ""}`,
  );
  for (const step of plan.steps) {
    sink.say(
      `${pad}  ${step.outcome.padEnd(8)} ${step.key}${step.reason ? ` — ${step.reason}` : ""}`,
    );
  }
}

/** What an apply did; each password a recipe minted, once. */
export function describeApply(report: ApplyReport, sink: Sink): void {
  for (const required of report.requires) describeApply(required, sink);
  const created = report.steps.filter((step) => step.outcome === "created").length;
  sink.say(
    `✓ ${report.recipeId}: ${created} steps applied, ${report.steps.length - created} already there`,
  );
  for (const { email, password } of report.credentials) {
    sink.secret({ account: `recipe ${report.recipeId}`, email, password });
  }
}

export function describeRemove(report: RemoveReport, sink: Sink): void {
  for (const record of report.removed) {
    sink.say(`  removed  ${record.step}: ${record.model} ${record.id}`);
  }
  for (const record of report.kept) {
    sink.say(`  kept (${record.reason})  ${record.step}: ${record.model} ${record.id}`);
  }
  sink.say(
    report.complete
      ? `✓ ${report.recipeId} removed.`
      : `${report.recipeId}: ${report.kept.length} kept; what is in use or was refused is tried again next time.`,
  );
}

/** An apply's report without its credentials: what `--json` carries as the result. */
export function applySummary(report: ApplyReport): unknown {
  return {
    recipeId: report.recipeId,
    requires: report.requires.map(applySummary),
    steps: report.steps,
  };
}
