import { parseArgs, type ParseArgsOptionsConfig } from "node:util";
import type { PrismaClient } from "../generated/prisma/client.js";
import type { ModuleChoice, ModuleSelection } from "../modules/selection.js";
import type { PreflightDeps } from "./preflight/run.js";
import type { ExitCode, Reporter } from "./reporter.js";

/** What every command is given (M74 T74.6). */
export interface CommandContext {
  reporter: Reporter;
  env: NodeJS.ProcessEnv;
  cwd: string;
  /** The database, opened on first use: `version` and `secrets:bootstrap` never open it. */
  client(): Promise<PrismaClient>;
  /** The modules. Default: what `QUARKINO_MODULES` selects. */
  modules?: ModuleChoice | ModuleSelection;
  /** Whether `install` applies the migrations first. Off only where a test has migrated already. */
  migrate: boolean;
  /**
   * Preflight's probes and files, where a test replaces one; `false` where a
   * test has set up what it checks, and `install` skips it.
   */
  preflight?: Partial<PreflightDeps> | false;
  /** This build's migrations. Default: `prisma/migrations`; a test names its own folder. */
  migrations?: string;
}

export interface CommandOutcome {
  exitCode: ExitCode;
  /** What `--json` carries as `result`. Never a password: those go through `Reporter.secret`. */
  result?: unknown;
}

export type Command = (
  args: readonly string[],
  context: CommandContext,
) => CommandOutcome | Promise<CommandOutcome>;

/** A command line the CLI cannot read: exit 3, with the usage. */
export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UsageError";
  }
}

/** `util.parseArgs`, strict, its refusals turned into usage errors. */
export function parse<T extends ParseArgsOptionsConfig>(args: readonly string[], options: T) {
  try {
    return parseArgs({ args: [...args], options, allowPositionals: true, strict: true });
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error));
  }
}

/** Each command's line of the usage, here so printing it loads no command. */
export const INSTALL_USAGE =
  "install [--owner-email <e>] [--developer-email <e>] [--site-name <n>] [--default-locale <l>] " +
  "[--base-currency <c>] [--recipe <id|file>]… [--profile dev] [--input [<recipe>.]<name>=<value>]… [--allow-demo]";

export const RECIPE_USAGE =
  "recipe list | plan <id|file> [--input name=value]… | apply <id|file> [--input name=value]… [--allow-demo] | remove <id> | draft (--prompt <text> | --prompt-file <path>) --out <file> [--repair-rounds <0-5>]";

export const PREFLIGHT_USAGE =
  "preflight install | upgrade [--backup-file <path>] [--backup-confirmed]";

export const EVENTS_USAGE =
  "events dead [--handler <key>] | retry <deliveryId>… | retry --all [--handler <key>]";

export const ACCOUNT_USAGE = "account reset-password <email>";

export const MEDIA_USAGE = "media clean-svg [--dry-run]";

export const DIVISION_PACK_USAGE =
  "division-pack list | install <key> | uninstall <key> [--dry-run] [--locale <l>]";

export const UPGRADE_USAGE = "upgrade [--backup-file <path>] [--backup-confirmed]";
