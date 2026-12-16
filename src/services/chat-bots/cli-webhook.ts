import { parse, UsageError, type Command } from "../../cli/command.js";
import { EXIT } from "../../cli/reporter.js";
import { NotABotChannelError, setChatWebhook } from "./webhook-registration.js";

/**
 * `quarkino chat:webhook:set <channelId>` (M81 T81.16): tell a messenger where
 * to post a bot's updates, with a new secret. Running it again rotates the
 * secret.
 *
 * The command is this module's, contributed in its manifest (`commands`): an
 * instance that does not run the module has no such command.
 *
 * `--base-url` is this API's public address where it is not `PUBLIC_APP_URL`.
 * The secret is never printed: stdout carries the address without it.
 */
export const chatWebhookCommand: Command = async (args, context) => {
  const { values, positionals } = parse(args, { "base-url": { type: "string" } });
  const [channelId, ...rest] = positionals;
  if (!channelId || rest.length > 0) {
    throw new UsageError("`chat:webhook:set` takes one channel id");
  }
  const baseUrl = values["base-url"];
  if (baseUrl !== undefined && !/^https:\/\/[^\s/]+/.test(baseUrl)) {
    throw new UsageError("--base-url is an https address: a messenger posts to nothing else");
  }

  try {
    const set = await setChatWebhook(channelId, baseUrl !== undefined ? { baseUrl } : {});
    context.reporter.say(
      `✓ ${set.dialect} posts the updates of ${set.channelId} to ${set.url}` +
        (set.proof === "path" ? "/<secret> (the secret is the path's last segment)" : ""),
    );
    return { exitCode: EXIT.ok, result: set };
  } catch (error) {
    // Its own message: the module's errors name a method and a class of
    // refusal, never the token or the address the token is in.
    const said =
      error instanceof NotABotChannelError || error instanceof Error ? error.message : "failed";
    context.reporter.error(`✖ ${said}`);
    return { exitCode: EXIT.failed };
  }
};
