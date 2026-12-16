import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The runtime this repository runs on, declared once and checked (#754).
 *
 * It is declared TWICE — `.nvmrc` and `package.json`'s `engines.node` — and
 * until this existed it was enforced nowhere: `engines` is advisory without
 * `engine-strict`, and `.nvmrc` is read by `nvm` and by nothing else. So every
 * command ran on whatever Node the shell happened to have.
 *
 * ## Why this is worth a module rather than a line
 *
 * The wrong major does not present as a version error. It presents as **five
 * failing tests in three files that have nothing to do with the change under
 * test** — request-context isolation, a timeline sentinel, two memory
 * measurements — because `AsyncLocalStorage.enterWith` and the scheduling of
 * Fastify's `onResponse` differ between 22 and 24. Every one of those messages
 * is about something that is not wrong, and the same tree on 24 is 8251 tests
 * green. Diagnosing it cost a gate run and an investigation that first
 * suspected the change under review and then suspected `main`.
 *
 * So the value here is the MESSAGE, exactly as in #733. The check is four
 * lines.
 *
 * ## The two declarations are checked against each other
 *
 * `.nvmrc` and `engines.node` are two copies of one fact. A guard that reads
 * one while the other drifts is the next version of this issue, so this reads
 * both and refuses when they disagree — `node-version.test.ts` fails on that
 * without needing the wrong runtime to be installed.
 */

export interface NodeRequirement {
  /** The major from `.nvmrc`. */
  readonly nvmrc: number;
  /** The raw `engines.node` range, e.g. `">=24.0.0"`. */
  readonly engines: string;
  /** The minimum major `engines.node` admits. */
  readonly minimumMajor: number;
}

/** Read both declarations. Throws when they disagree, naming both. */
export function nodeRequirement(root = process.cwd()): NodeRequirement {
  const nvmrcRaw = readFileSync(join(root, ".nvmrc"), "utf8").trim();
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
    engines?: { node?: string };
  };
  const engines = pkg.engines?.node;
  if (engines === undefined) {
    throw new Error(
      "package.json declares no engines.node — the requirement has one source, not two",
    );
  }
  const nvmrc = Number(nvmrcRaw.replace(/^v/, "").split(".")[0]);
  const minimumMajor = Number(/(\d+)/.exec(engines)?.[1]);
  if (!Number.isInteger(nvmrc) || !Number.isInteger(minimumMajor)) {
    throw new Error(
      `cannot read a major from .nvmrc ("${nvmrcRaw}") and engines.node ("${engines}")`,
    );
  }
  if (nvmrc !== minimumMajor) {
    throw new Error(
      `.nvmrc says ${nvmrc} and package.json engines.node says "${engines}" — two copies of one ` +
        `fact, disagreeing. Fix both before anything else; a check that trusts either one is the ` +
        `defect this module exists to prevent.`,
    );
  }
  return { nvmrc, engines, minimumMajor };
}

/** The running major, or `undefined` when it cannot be read. */
export function runningMajor(version = process.version): number | undefined {
  const major = Number(/^v?(\d+)/.exec(version)?.[1]);
  return Number.isInteger(major) ? major : undefined;
}

export function isSupported(major: number | undefined, requirement: NodeRequirement): boolean {
  return major !== undefined && major >= requirement.minimumMajor;
}

/** What to print when the runtime is wrong. Exported so a test can read it. */
export function wrongNodeMessage(version: string, requirement: NodeRequirement): string {
  return [
    "",
    `  This repository runs on Node ${requirement.nvmrc}. You are on ${version}.`,
    "",
    `  .nvmrc says ${requirement.nvmrc} · package.json engines.node says "${requirement.engines}"`,
    "",
    "      nvm use          # reads .nvmrc",
    "",
    "  Nothing ran, deliberately. On the wrong major this suite does not fail as a version",
    "  error — it fails as five tests in three files that have nothing to do with your change:",
    "  request-context isolation, a timeline sentinel and two memory measurements, none of",
    "  which is actually broken. Reading those five is how an afternoon goes.",
    "",
  ].join("\n");
}

/** Refuse to continue on an unsupported runtime. */
export function assertSupportedNode(root = process.cwd()): void {
  const requirement = nodeRequirement(root);
  if (isSupported(runningMajor(), requirement)) return;
  console.error(wrongNodeMessage(process.version, requirement));
  process.exit(1);
}
