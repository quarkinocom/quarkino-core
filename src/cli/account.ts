import { runInComposition } from "../modules/composed.js";
import { parse, UsageError, type Command } from "./command.js";
import { instanceComposition } from "./instance-composition.js";
import { EXIT } from "./reporter.js";

/**
 * `quarkino account reset-password <email>` (#190): a new password for a
 * back-office account, shown once, for an instance that sends no mail or an
 * operator who missed the first one in the log.
 *
 * The password goes through `Reporter.secret`, as `install`'s do: framed on
 * stderr, or in `credentials` under `--json`. It is changed at the first sign-in.
 */
export const accountCommand: Command = async (args, context) => {
  const [action, email, ...rest] = parse(args, {}).positionals;
  if (action !== "reset-password") throw new UsageError("`account` takes `reset-password`");
  if (!email || rest.length > 0) {
    throw new UsageError("`account reset-password` takes one email address");
  }

  const { resetAdminPasswordFromConsole } =
    await import("../services/auth/admin-password-reset.service.js");
  // The mail that tells the holder is an event the instance's modules declare.
  const password = await runInComposition(instanceComposition(context.env).composition, () =>
    resetAdminPasswordFromConsole(email),
  );
  if (password === null) {
    context.reporter.error(`✖ ${email} is not an active back-office account of this instance`);
    return { exitCode: EXIT.failed };
  }
  context.reporter.say(
    `✓ ${email} has a new password, and every session of theirs has ended. ` +
      "They are asked to change it when they sign in.",
  );
  context.reporter.secret({ account: "account", email, password });
  return { exitCode: EXIT.ok, result: { email } };
};
