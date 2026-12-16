import { resolve } from "node:path";
import type { BootstrappedAccount } from "../data/bootstrap/bootstrap.js";
import { bootstrapInputsFromEnv, type BootstrapInputs } from "../data/bootstrap/inputs.js";
import { InstallFailedError, installInstance } from "../data/install.js";
import { LOCALES_DIR_VARIABLE } from "../i18n/locales-directory.js";
import { runInComposition } from "../modules/composed.js";
import { composeSelection } from "../modules/locales-unit.js";
import { moduleSelectionFor } from "../modules/selection.js";
import type { ApplyReport } from "../recipes/engine.js";
import { loadFirstPartyRecipe } from "../recipes/first-party.js";
import type { Recipe } from "../recipes/types.js";
import { parse, UsageError, type Command } from "./command.js";
import { preflight } from "./preflight/command.js";
import { applySummary, describeApply, describeBootstrap, describeSync } from "./describe.js";
import { appliedIn, applyMigrations, MigrationFailedError } from "./migrate.js";
import { inputsFrom, isRecipeFile, readRecipeFile, recipeFailure } from "./recipe.js";
import { EXIT } from "./reporter.js";

/**
 * `quarkino install` (M74 T74.6): preflight (T74.7), migrate, then
 * `installInstance` (the schema check, bootstrap, the reference data, the
 * instance's secrets, the recipes named).
 *
 * Bootstrap's inputs come from the flags, else from the environment
 * (`docs/data-lifecycle.md`); a password only ever from the environment, so it
 * is not in a shell's history or a process list. A generated password is shown
 * once (`Reporter.secret`). Run again, it changes nothing and says so:
 * `alreadyInstalled`.
 */

/** Named sets of recipes: `dev` is the four first-party ones `npm run prisma:seed` installs. */
export const PROFILES: Readonly<Record<string, readonly string[]>> = {
  dev: ["corporate-site", "shop", "showcase", "demo-users"],
};

const FLAGGED = {
  "owner-email": "owner.email",
  "developer-email": "developer.email",
  "site-name": "site.name",
  "default-locale": "site.defaultLocale",
  "base-currency": "site.baseCurrency",
} as const;

/** The flags over the environment; `from` names only the inputs the environment gave. */
function bootstrapInputs(
  flags: Partial<Record<keyof typeof FLAGGED, string>>,
  env: NodeJS.ProcessEnv,
): BootstrapInputs {
  const fromEnv = bootstrapInputsFromEnv(env);
  const flagged = new Set(
    (Object.keys(FLAGGED) as (keyof typeof FLAGGED)[])
      .filter((flag) => flags[flag] !== undefined)
      .map((flag) => FLAGGED[flag]),
  );
  return {
    owner: {
      email: flags["owner-email"] ?? fromEnv.owner?.email,
      password: fromEnv.owner?.password,
    },
    developer: {
      email: flags["developer-email"] ?? fromEnv.developer?.email,
      password: fromEnv.developer?.password,
    },
    site: {
      name: flags["site-name"] ?? fromEnv.site?.name,
      defaultLocale: flags["default-locale"] ?? fromEnv.site?.defaultLocale,
      baseCurrency: flags["base-currency"] ?? fromEnv.site?.baseCurrency,
    },
    from: Object.fromEntries(
      Object.entries(fromEnv.from ?? {}).filter(([input]) => !flagged.has(input as never)),
    ),
  };
}

/** `--input [<recipe>.]<name>=<value>`, by recipe; a bare name only when one recipe is named. */
function recipeInputs(
  pairs: readonly string[],
  recipes: readonly (string | Recipe)[],
): Record<string, Record<string, unknown>> {
  const ids = recipes.map((recipe) => (typeof recipe === "string" ? recipe : recipe.id));
  const byId = new Map<string, string[]>();
  for (const pair of pairs) {
    const name = pair.slice(0, Math.max(pair.indexOf("="), 0));
    const dot = name.indexOf(".");
    let id: string;
    if (dot > 0) {
      id = name.slice(0, dot);
      if (!ids.includes(id)) throw new UsageError(`--input ${pair}: no recipe "${id}" is named`);
    } else if (ids.length === 1) {
      id = ids[0]!;
    } else {
      throw new UsageError(
        `--input ${pair}: with ${ids.length === 0 ? "no" : "more than one"} recipe named, write ` +
          "--input <recipe>.<name>=<value>",
      );
    }
    byId.set(id, [...(byId.get(id) ?? []), dot > 0 ? pair.slice(dot + 1) : pair]);
  }
  const inputs: Record<string, Record<string, unknown>> = {};
  for (const [id, given] of byId) {
    const recipe = recipes.find((r) => typeof r !== "string" && r.id === id) as Recipe | undefined;
    const declared = recipe ?? loadFirstPartyRecipe(id);
    inputs[id] = declared
      ? inputsFrom(given, declared)
      : Object.fromEntries(
          given.map((p) => [p.slice(0, p.indexOf("=")), p.slice(p.indexOf("=") + 1)]),
        );
  }
  return inputs;
}

const createdAnything = (report: ApplyReport): boolean =>
  report.steps.some((step) => step.outcome === "created") || report.requires.some(createdAnything);

const accountSummary = (account: BootstrappedAccount | null) =>
  account && { email: account.email, created: account.created, roles: account.roles };

export const installCommand: Command = async (args, context) => {
  const { values, positionals } = parse(args, {
    "owner-email": { type: "string" },
    "developer-email": { type: "string" },
    "site-name": { type: "string" },
    "default-locale": { type: "string" },
    "base-currency": { type: "string" },
    recipe: { type: "string", multiple: true, default: [] },
    input: { type: "string", multiple: true, default: [] },
    profile: { type: "string" },
    "allow-demo": { type: "boolean", default: false },
  });
  if (positionals.length > 0) throw new UsageError(`unexpected ${positionals.join(" ")}`);
  const profile = values.profile === undefined ? [] : PROFILES[values.profile];
  if (!profile) {
    throw new UsageError(`no profile "${values.profile}": ${Object.keys(PROFILES).join(", ")}`);
  }
  const { reporter, env } = context;

  // Before anything is read or written: what the install must find (T74.7).
  if (context.preflight !== false) {
    const report = await preflight("install", context);
    if (!report.ok) return { exitCode: EXIT.refused, result: { preflight: report } };
  }

  // Inside the composition that holds the operator's languages, so a default
  // locale only the locales directory declares is one bootstrap accepts (#1218).
  // A recipe file is validated against the kinds of the units it composes
  // (M76 D76.9), so it is read there too, still before anything is written.
  const selection = moduleSelectionFor(context.modules);
  const composition = composeSelection(selection, env[LOCALES_DIR_VARIABLE] || undefined);

  let recipes: (string | Recipe)[];
  try {
    recipes = await runInComposition(composition, () =>
      Promise.all(
        [...profile, ...values.recipe].map((name) =>
          isRecipeFile(name) ? readRecipeFile(resolve(context.cwd, name)) : Promise.resolve(name),
        ),
      ),
    );
  } catch (error) {
    const code = recipeFailure(error, reporter);
    if (code === null) throw error;
    return { exitCode: code };
  }
  const inputs = recipeInputs(values.input, recipes);

  let migrated: string[] = [];
  if (context.migrate) {
    try {
      migrated = appliedIn(applyMigrations(env, context.migrations));
      reporter.say(
        migrated.length === 0
          ? "✓ Migrations: nothing pending."
          : `✓ Migrations: applied ${migrated.join(", ")}.`,
      );
    } catch (error) {
      if (!(error instanceof MigrationFailedError)) throw error;
      reporter.error("✖ migrate: the migrations did not apply. Nothing else was run.");
      for (const line of error.output.split("\n").filter((l) => l.trim() !== "")) {
        reporter.warn(`  ${line}`);
      }
      return { exitCode: EXIT.failed, result: { migrated } };
    }
  }

  const client = await context.client();
  try {
    const report = await runInComposition(composition, () =>
      installInstance(client, {
        bootstrap: bootstrapInputs(values, env),
        recipes,
        inputs,
        modules: selection,
        allowDemo: values["allow-demo"],
        ...(context.migrations ? { migrations: context.migrations } : {}),
      }),
    );
    describeBootstrap(report.bootstrap, reporter);
    if (report.sync) for (const line of describeSync(report.sync)) reporter.say(line);
    for (const key of report.secretsGenerated) reporter.say(`✓ generated the instance's ${key}`);
    for (const applied of report.recipes) describeApply(applied, reporter);
    const alreadyInstalled =
      report.bootstrap.alreadyBootstrapped &&
      migrated.length === 0 &&
      report.secretsGenerated.length === 0 &&
      !report.recipes.some(createdAnything);
    reporter.say(alreadyInstalled ? "Already installed: nothing changed." : "✓ Installed.");
    const bootstrap = report.bootstrap;
    return {
      exitCode: EXIT.ok,
      result: {
        alreadyInstalled,
        migrated,
        bootstrap: bootstrap.alreadyBootstrapped
          ? { alreadyBootstrapped: true, bootstrappedAt: bootstrap.bootstrappedAt }
          : {
              alreadyBootstrapped: false,
              bootstrappedAt: bootstrap.bootstrappedAt,
              owner: accountSummary(bootstrap.owner),
              developer: accountSummary(bootstrap.developer),
            },
        warnings: bootstrap.warnings,
        secretsGenerated: report.secretsGenerated,
        recipes: report.recipes.map(applySummary),
      },
    };
  } catch (error) {
    if (!(error instanceof InstallFailedError)) throw error;
    reporter.error(`✖ ${error.message}`);
    reporter.warn(
      error.phase === "schema"
        ? "Nothing was written."
        : "The phases before it are done. Fix the cause and run it again to continue.",
    );
    return { exitCode: EXIT.failed, result: { migrated, phase: error.phase } };
  }
};
