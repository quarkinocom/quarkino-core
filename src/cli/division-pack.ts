import { resolveMessage } from "../i18n/message-catalog.js";
import { runInComposition } from "../modules/composed.js";
import { AppError } from "../utils/app-error.js";
import { instanceComposition } from "./instance-composition.js";
import { EXIT } from "./reporter.js";
import { parse, UsageError, type Command } from "./command.js";

/**
 * `quarkino division-pack list | install <key> [--adopt] | uninstall <key> [--dry-run]`
 * (the division packs proposal, §5.4): the panel's Packs tab at the command
 * line, for an operator with a shell and no browser, or a script.
 *
 * Unlike the panel, it does the work itself, in this process, and returns when
 * it is done: no worker needs to run. It is refused as the API is (a pack that
 * requires another not installed, one another pack still requires, one not
 * installed, one whose job is running), in the catalogue's words. `--dry-run`
 * says what uninstalling would delete and retire, and writes nothing.
 *
 * Its words are the message catalogue's, in `--locale` (default `en`), and
 * `--json`'s result carries each refusal's key and parameters.
 */

type Params = Record<string, string | number>;

export const divisionPackCommand: Command = async (args, context) => {
  const { positionals, values } = parse(args, {
    "dry-run": { type: "boolean", default: false },
    adopt: { type: "boolean", default: false },
    locale: { type: "string", default: "en" },
  });
  const [action, key, ...extra] = positionals;
  const locale = values.locale;
  const say = (messageKey: string, params?: Params) =>
    resolveMessage(messageKey, locale, { params });
  const takesKey = action === "install" || action === "uninstall";
  const readable =
    extra.length === 0 &&
    (action === "list" ? key === undefined : takesKey && key !== undefined) &&
    (!values["dry-run"] || action === "uninstall") &&
    (!values.adopt || action === "install");

  // The catalogue is the instance's composition's, so even a refusal of the
  // command line is said inside it. The database is opened only after.
  const { composition } = instanceComposition(context.env);
  return runInComposition(composition, async () => {
    if (!readable) throw new UsageError(say("division_packs.cli.usage"));
    const service = await import("../services/geo/packs/division-pack.service.js");
    if (action === "list") {
      const packs = await service.listDivisionPacksForAdmin(locale);
      for (const pack of packs) {
        const install = pack.install;
        const state = !install
          ? say("division_packs.cli.state.not_installed")
          : install.status === "INSTALLING"
            ? say("division_packs.cli.state.installing")
            : install.status === "UNINSTALLING"
              ? say("division_packs.cli.state.uninstalling")
              : install.status === "FAILED"
                ? say("division_packs.cli.state.failed", { error: install.error ?? "" })
                : install.updateAvailable
                  ? say("division_packs.cli.state.update_available", {
                      installed: install.version ?? "",
                      version: pack.version,
                    })
                  : say("division_packs.cli.state.installed");
        context.reporter.say(`${pack.key.padEnd(26)} ${pack.version.padEnd(11)} ${state}`);
      }
      context.reporter.say(say("division_packs.cli.listed", { count: packs.length }));
      return { exitCode: EXIT.ok, result: { packs } };
    }

    const packKey = key!;
    try {
      if (action === "install") {
        const outcome = await service.installDivisionPackNow(packKey, null, {
          adopt: values.adopt,
        });
        context.reporter.say(
          say("division_packs.cli.installed", { key: packKey, ...counts(outcome) }),
        );
        return { exitCode: EXIT.ok, result: { key: packKey, ...outcome } };
      }
      if (values["dry-run"]) {
        const preview = await service.previewDivisionPackUninstall(packKey);
        context.reporter.say(
          say("division_packs.cli.dry_run", {
            key: packKey,
            deleted: preview.deleted,
            retired: preview.retired,
            namesKept: preview.namesKept,
            ...preview.because,
          }),
        );
        return { exitCode: EXIT.ok, result: { key: packKey, dryRun: true, ...preview } };
      }
      const outcome = await service.uninstallDivisionPackNow(packKey, null);
      context.reporter.say(
        say("division_packs.cli.uninstalled", {
          key: packKey,
          deleted: outcome.deleted,
          retired: outcome.retired,
          namesKept: outcome.namesKept,
        }),
      );
      return { exitCode: EXIT.ok, result: { key: packKey, ...outcome } };
    } catch (error) {
      // A refusal the API would answer 404 or 409 with, in the same words.
      if (!(error instanceof AppError) || !error.messageKey) throw error;
      const params = error.messageParams ?? {};
      context.reporter.error(
        say("division_packs.cli.refused", {
          key: packKey,
          reason: say(error.messageKey, params),
        }),
      );
      return {
        exitCode: EXIT.failed,
        result: { key: packKey, refused: { messageKey: error.messageKey, params } },
      };
    }
  });
};

/** An install's counts, as its message names them. */
function counts(outcome: {
  version: string;
  created: number;
  updated: number;
  kept: number;
  dropped: number;
}): Params {
  const { version, created, updated, kept, dropped } = outcome;
  return { version, created, updated, kept, dropped };
}
