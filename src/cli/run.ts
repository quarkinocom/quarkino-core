import { resolve } from "node:path";
import type { PrismaClient } from "../generated/prisma/client.js";
import type { ModuleChoice, ModuleSelection } from "../modules/selection.js";
import {
  ACCOUNT_USAGE,
  DIVISION_PACK_USAGE,
  EVENTS_USAGE,
  INSTALL_USAGE,
  MEDIA_USAGE,
  PREFLIGHT_USAGE,
  RECIPE_USAGE,
  UPGRADE_USAGE,
  UsageError,
  type Command,
  type CommandContext,
} from "./command.js";
import { EXIT, Reporter, type CliStreams, type ExitCode } from "./reporter.js";

/**
 * `quarkino <command>` (M74 T74.6, D74.1): the operator's one tool. Its
 * commands, flags and exit codes are a public surface, kept small.
 *
 * | Exit | Meaning                     |
 * | ---- | --------------------------- |
 * | 0    | done                        |
 * | 1    | failed                      |
 * | 2    | refused by preflight        |
 * | 3    | not a command line it reads |
 *
 * `--json`, on any command: stdout is one document (`output.schema.json`),
 * the human text goes to stderr.
 */

interface Entry {
  /** Loaded when it is run: `version` and `secrets:bootstrap` never load the database layer. */
  load(): Promise<Command>;
  /**
   * Whether `.env` is read into the environment first, as the server and the
   * worker read it. Not for `secrets:bootstrap`, which writes that file and
   * reads it as one: a value only the file holds is not one the environment
   * sets.
   */
  readsEnvFile: boolean;
}

const COMMANDS: Readonly<Record<string, Entry>> = {
  install: { load: async () => (await import("./install.js")).installCommand, readsEnvFile: true },
  preflight: {
    load: async () => (await import("./preflight/command.js")).preflightCommand,
    readsEnvFile: true,
  },
  "data:sync": { load: async () => (await import("./sync.js")).syncCommand, readsEnvFile: true },
  recipe: { load: async () => (await import("./recipe.js")).recipeCommand, readsEnvFile: true },
  upgrade: { load: async () => (await import("./upgrade.js")).upgradeCommand, readsEnvFile: true },
  doctor: { load: async () => (await import("./doctor.js")).doctorCommand, readsEnvFile: true },
  account: { load: async () => (await import("./account.js")).accountCommand, readsEnvFile: true },
  events: { load: async () => (await import("./events.js")).eventsCommand, readsEnvFile: true },
  media: { load: async () => (await import("./media.js")).mediaCommand, readsEnvFile: true },
  "division-pack": {
    load: async () => (await import("./division-pack.js")).divisionPackCommand,
    readsEnvFile: true,
  },
  version: { load: async () => (await import("./version.js")).versionCommand, readsEnvFile: false },
  "secrets:bootstrap": {
    load: async () => (await import("./secrets.js")).secretsCommand,
    readsEnvFile: false,
  },
};

/** The commands, by name: what a page naming `quarkino <command>` may name. */
export const COMMAND_NAMES: readonly string[] = Object.keys(COMMANDS);

export const USAGE = [
  "usage: quarkino <command> [--json]",
  "",
  `  ${INSTALL_USAGE}`,
  `  ${UPGRADE_USAGE}`,
  `  ${PREFLIGHT_USAGE}`,
  "  data:sync [--only <key>,<key>]",
  `  ${RECIPE_USAGE}`,
  `  ${ACCOUNT_USAGE}`,
  `  ${EVENTS_USAGE}`,
  `  ${MEDIA_USAGE}`,
  `  ${DIVISION_PACK_USAGE}`,
  "  doctor",
  "  version",
  "  secrets:bootstrap [--rotate <KEY>] [--force-encryption-key] [--postgres-password]",
  "",
  "A module this instance runs may add commands of its own (docs/modules.md).",
  "",
  "exit: 0 done · 1 failed · 2 refused by preflight · 3 usage",
].join("\n");

export interface CliContext {
  streams: CliStreams;
  env: NodeJS.ProcessEnv;
  cwd: string;
  /** The database. Default: the application's client (`DATABASE_URL`), opened on first use. */
  client?: PrismaClient;
  modules?: ModuleChoice | ModuleSelection;
  /** Whether `install` migrates first. Default true. */
  migrate?: boolean;
  /**
   * Whether `cwd`'s `.env` is read into `env` for a command that reads it
   * (`Entry.readsEnvFile`). The process entry's is; a test gives its whole.
   */
  envFile?: boolean;
  /** Preflight's probes and files, or `false` to skip it in `install` (`CommandContext.preflight`). */
  preflight?: CommandContext["preflight"];
  /** This build's migrations (`CommandContext.migrations`). */
  migrations?: string;
}

/** The environment a command reads: the process's, with `.env` read into it where asked. */
async function readEnvFile(context: CliContext): Promise<void> {
  if (!context.envFile) return;
  const { config } = await import("dotenv");
  config({ path: resolve(context.cwd, ".env"), processEnv: context.env, quiet: true });
}

/**
 * Run a command a module contributes (`commands` in its manifest, M81
 * T81.16), inside this instance's composition, as `quarkino recipe` runs in
 * it. Undefined where no module this instance runs has the command; where a
 * module it does NOT run has it, that is said and the exit is 1.
 */
async function runModuleCommand(
  name: string,
  rest: readonly string[],
  context: CliContext,
  reporter: Reporter,
): Promise<ExitCode | undefined> {
  await readEnvFile(context);
  const { MODULES_VARIABLE, moduleSelectionFor, resolveModuleSelection } =
    await import("../modules/selection.js");
  const selection =
    context.modules !== undefined
      ? moduleSelectionFor(context.modules)
      : resolveModuleSelection(context.env[MODULES_VARIABLE]);
  const owner = selection.modules.find((module) =>
    (module.commands ?? []).some((command) => command.name === name),
  );
  if (!owner) {
    const elsewhere = selection.disabled.find((module) =>
      (module.commands ?? []).some((command) => command.name === name),
    );
    if (!elsewhere) return undefined;
    reporter.error(
      `quarkino ${name}: the command is the ${elsewhere.id} module's, which this instance does ` +
        "not run. Name the module in QUARKINO_MODULES, restart, and run `quarkino upgrade`.",
    );
    reporter.finish(name, EXIT.failed);
    return EXIT.failed;
  }

  const { composeSelection } = await import("../modules/locales-unit.js");
  const { runInComposition } = await import("../modules/composed.js");
  const { LOCALES_DIR_VARIABLE } = await import("../i18n/locales-directory.js");
  const composition = composeSelection(selection, context.env[LOCALES_DIR_VARIABLE] || undefined);
  let opened: PrismaClient | undefined = context.client;
  try {
    const command = (await owner.commands!.find((entry) => entry.name === name)!.load()) as Command;
    const outcome = await runInComposition(composition, () =>
      command(rest, {
        reporter,
        env: context.env,
        cwd: context.cwd,
        client: async () => {
          opened ??= (await import("../database/prisma.js")).prisma;
          return opened;
        },
        modules: selection,
        migrate: context.migrate ?? true,
      }),
    );
    reporter.finish(name, outcome.exitCode, outcome.result);
    return outcome.exitCode;
  } catch (error) {
    const usage = error instanceof UsageError;
    reporter.error(`quarkino ${name}: ${error instanceof Error ? error.message : String(error)}`);
    if (usage) {
      const entry = owner.commands!.find((command) => command.name === name)!;
      context.streams.stderr(`usage: quarkino ${entry.usage}\n`);
    }
    reporter.finish(name, usage ? EXIT.usage : EXIT.failed);
    return usage ? EXIT.usage : EXIT.failed;
  } finally {
    if (opened && opened !== context.client) await opened.$disconnect();
  }
}

/** Run one command line; the exit code. The process entry is `src/cli.ts`. */
export async function runCli(argv: readonly string[], context: CliContext): Promise<ExitCode> {
  const json = argv.includes("--json");
  const args = argv.filter((arg) => arg !== "--json");
  const reporter = new Reporter(context.streams, json);
  const [name, ...rest] = args;
  const help = name === "help" || name === "--help" || rest.includes("--help");
  const entry = name === undefined ? undefined : COMMANDS[name];
  // Not one of the core's: it may be a module's (M81 T81.16). The modules are
  // loaded only now, so `version` and the rest still load none of them.
  if (!entry && !help && name !== undefined) {
    const ran = await runModuleCommand(name, rest, context, reporter);
    if (ran !== undefined) return ran;
  }
  if (!entry || help) {
    const unknown = !help && name !== undefined;
    if (unknown) reporter.error(`quarkino: no command "${name}"`);
    context.streams.stderr(`${USAGE}\n`);
    const code = help ? EXIT.ok : EXIT.usage;
    reporter.finish(name ?? "", code);
    return code;
  }
  if (context.envFile && entry.readsEnvFile) {
    const { config } = await import("dotenv");
    config({
      path: resolve(context.cwd, ".env"),
      processEnv: context.env,
      quiet: true,
    });
  }
  let opened: PrismaClient | undefined = context.client;
  try {
    const command = await entry.load();
    const outcome = await command(rest, {
      reporter,
      env: context.env,
      cwd: context.cwd,
      client: async () => {
        opened ??= (await import("../database/prisma.js")).prisma;
        return opened;
      },
      ...(context.modules !== undefined ? { modules: context.modules } : {}),
      migrate: context.migrate ?? true,
      ...(context.preflight !== undefined ? { preflight: context.preflight } : {}),
      ...(context.migrations !== undefined ? { migrations: context.migrations } : {}),
    });
    reporter.finish(name!, outcome.exitCode, outcome.result);
    return outcome.exitCode;
  } catch (error) {
    if (error instanceof UsageError) {
      reporter.error(`quarkino ${name}: ${error.message}`);
      context.streams.stderr(`${USAGE}\n`);
      reporter.finish(name!, EXIT.usage);
      return EXIT.usage;
    }
    reporter.error(`quarkino ${name}: ${error instanceof Error ? error.message : String(error)}`);
    reporter.finish(name!, EXIT.failed);
    return EXIT.failed;
  } finally {
    // Only a client this run opened is closed: a caller's is the caller's.
    if (opened && opened !== context.client) await opened.$disconnect();
  }
}
