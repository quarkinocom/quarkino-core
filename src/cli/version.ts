import { buildInfo } from "../version.js";
import { parse, type Command } from "./command.js";
import { EXIT } from "./reporter.js";

/** `quarkino version`: what `/admin/system/info` reports, read locally (T74.5). */
export const versionCommand: Command = (args, context) => {
  parse(args, {});
  const build = { ...buildInfo(context.env), node: process.version };
  context.reporter.say(
    `quarkino ${build.version} (${build.commit})` +
      (build.buildDate ? `, built ${build.buildDate}` : "") +
      `, Node ${build.node}`,
  );
  return { exitCode: EXIT.ok, result: build };
};
