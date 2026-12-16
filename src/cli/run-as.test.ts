import { describe, expect, it } from "vitest";
import { dropRoot } from "./run-as.js";

/** What was given up, in order, by a process started as `uid`. */
function run(argv: string[], env: Record<string, string | undefined>, uid = 0): string[] {
  const calls: string[] = [];
  dropRoot(argv, env, {
    getuid: () => uid,
    initgroups: (user, group) => void calls.push(`initgroups ${user} ${group}`),
    setgid: (group) => void calls.push(`setgid ${group}`),
    setuid: (user) => void calls.push(`setuid ${user}`),
  });
  return calls;
}
const IMAGE = { QUARKINO_RUN_AS: "node" };
/** The user is last: with it gone, the group can no longer be changed. */
const DROPPED = ["initgroups node node", "setgid node", "setuid node"];

describe("a command that writes media gives up root (B5 of #1467)", () => {
  it.each([[["install"]], [["install", "--recipe", "shop"]], [["recipe", "apply", "shop"]]])(
    "%j",
    (argv) => expect(run(argv, IMAGE)).toEqual(DROPPED),
  );

  it.each([
    [["upgrade"], "reads a backup only root may read"],
    [["secrets:bootstrap"], "writes the host's .env"],
    [["recipe", "draft"], "writes where it was started"],
    [[], "is the usage text"],
  ])("but not %j, which %s", (argv) => expect(run(argv, IMAGE)).toEqual([]));

  it("and only in the image, and only when it is root", () => {
    expect(run(["install"], {})).toEqual([]);
    expect(run(["install"], IMAGE, 1000)).toEqual([]);
  });
});
