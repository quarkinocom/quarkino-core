import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { INSTALL_USAGE, PREFLIGHT_USAGE, UPGRADE_USAGE } from "../../src/cli/command.js";
import { COMMAND_NAMES } from "../../src/cli/run.js";
import { firstPartyRecipes } from "../../src/recipes/first-party.js";
import { composeFirstParty } from "../helpers/composition.js";
import { trackedFiles } from "../helpers/tracked-files.js";

// The recipe kinds are the units' (M76 D76.9): this file lists recipes with no app.
await composeFirstParty();

/**
 * The operator's pages, `docs/install.md` and `docs/upgrade.md`, read as an
 * operator follows them (M74 T74.11 AC3): every command is the bundle's or
 * the CLI's, never a raw `prisma` or `npm run` step, and every service,
 * command, flag and recipe a command names exists. A page that drifts from
 * the bundle fails here, not on somebody's host.
 */

const ROOT = join(import.meta.dirname, "../..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
const OPERATOR = ["docs/install.md", "docs/upgrade.md"];
/** Pages whose links an operator follows from the two above. */
const LINKED = [
  ...OPERATOR,
  "docs/support-policy.md",
  "docs/production-checklist.md",
  "deploy/compose/README.md",
];

/** Every command of a page's `bash` blocks, comments dropped. */
function commands(page: string): string[] {
  return [...read(page).matchAll(/```bash\n([\s\S]*?)\n```/g)]
    .flatMap((block) => block[1]!.split("\n"))
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"));
}

/** A command's words, a quoted argument kept whole. */
const words = (command: string) => command.match(/'[^']*'|"[^"]*"|\S+/g) ?? [];

/** Flags that take the next word as their value, in the calls the pages make. */
const VALUED = new Set(["-f", "--entrypoint", "-e", "-u", "-w"]);

interface ComposeCall {
  sub: string;
  options: string[];
  /** For `run` and `exec`: the service, then what is passed to it. */
  service?: string;
  args: string[];
  /** For the other subcommands: the services named. */
  services: string[];
}

function composeCall(command: string): ComposeCall {
  const all = words(command);
  let at = 2; // "docker compose"
  while (all[at] === "-f") at += 2;
  const sub = all[at++]!;
  const options: string[] = [];
  const rest: string[] = [];
  for (; at < all.length; at += 1) {
    const word = all[at]!;
    if (word === ">") break;
    if (rest.length === 0 && word.startsWith("-")) {
      options.push(word);
      if (VALUED.has(word)) options.push(all[(at += 1)]!);
    } else {
      rest.push(word);
    }
  }
  return sub === "run" || sub === "exec"
    ? { sub, options, service: rest[0], args: rest.slice(1), services: [] }
    : { sub, options, args: [], services: rest };
}

const flagsOf = (usage: string) => new Set([...usage.matchAll(/--[a-z-]+/g)].map((m) => m[0]));

const SERVICES = new Set(
  ["deploy/compose/docker-compose.yml", "deploy/compose/docker-compose.stage.yml"].flatMap((file) =>
    Object.keys((parse(read(file)) as { services: object }).services),
  ),
);

describe("the operator's pages (M74 T74.11 AC3)", () => {
  const all = OPERATOR.flatMap((page) => commands(page).map((command) => ({ page, command })));

  it("have commands to check", () => {
    for (const page of OPERATOR) expect(commands(page).length, page).toBeGreaterThan(3);
  });

  it("run the bundle, and nothing else but a copy of `.env` and a look at the API", () => {
    const other = all.filter(
      ({ command }) =>
        !command.startsWith("docker compose ") &&
        command !== "cp .env.example .env" &&
        !command.startsWith("curl -fsS http://127.0.0.1:4000/"),
    );
    expect(other).toEqual([]);
  });

  it("have no raw prisma, npm or tsx step, and run node only as the CLI", () => {
    for (const page of OPERATOR) {
      expect(read(page), page).not.toMatch(
        /\bnpm (run|exec)\b|\bnpx\b|\bprisma (migrate|db|generate)\b|\btsx\b/,
      );
    }
    const node = all.filter(({ command }) => /\bnode\b/.test(command));
    for (const { page, command } of node) {
      expect(command, page).toMatch(/--entrypoint node \S+ dist\/cli\.js /);
    }
  });

  it("name only the bundle's services, through the subcommands an operator needs", () => {
    for (const { page, command } of all.filter(({ command }) => command.startsWith("docker "))) {
      const call = composeCall(command);
      expect(["run", "exec", "up", "stop", "logs", "pull", "ps"], `${page}: ${command}`).toContain(
        call.sub,
      );
      for (const service of call.service ? [call.service] : call.services) {
        expect([...SERVICES], `${page}: ${command}`).toContain(service);
      }
    }
  });

  it("give the CLI only the commands and flags it has", () => {
    let checked = 0;
    for (const { page, command } of all.filter(({ command }) => command.includes(" run "))) {
      const call = composeCall(command);
      const entrypoint = call.options[call.options.indexOf("--entrypoint") + 1];
      let usage: string | undefined;
      let args = call.args;
      if (entrypoint === "node") {
        expect(args[0], `${page}: ${command}`).toBe("dist/cli.js");
        expect(COMMAND_NAMES, `${page}: ${command}`).toContain(args[1]);
        usage = args[1] === "preflight" ? PREFLIGHT_USAGE : undefined;
        args = args.slice(2);
      } else if (call.service === "install") {
        usage = INSTALL_USAGE;
      } else if (call.service === "upgrade") {
        usage = UPGRADE_USAGE;
      }
      if (usage === undefined) continue;
      const known = flagsOf(`${usage} --json --help`);
      const given = args.filter((arg) => arg.startsWith("--"));
      expect(
        given.filter((flag) => !known.has(flag)),
        `${page}: ${command}`,
      ).toEqual([]);
      checked += 1;
    }
    expect(checked).toBeGreaterThanOrEqual(4);
    for (const page of OPERATOR) {
      const named = [...read(page).matchAll(/`quarkino ([a-z:-]+)/g)].map((match) => match[1]!);
      expect(
        named.filter((command) => !COMMAND_NAMES.includes(command)),
        page,
      ).toEqual([]);
    }
  });

  it("name only first-party recipes, and list every one of them", () => {
    const recipes = [...firstPartyRecipes().keys()].sort();
    const named = all.flatMap(({ command }) =>
      [...command.matchAll(/--recipe (\S+)/g)].map((match) => match[1]!),
    );
    expect(named.length).toBeGreaterThan(0);
    expect(named.filter((id) => !recipes.includes(id))).toEqual([]);
    const install = read("docs/install.md");
    const section = install.slice(install.indexOf("## 4. The install"), install.indexOf("## 5."));
    const listed = [...section.matchAll(/^\| `([a-z-]+)` /gm)].map((match) => match[1]!).sort();
    expect(listed).toEqual(recipes);
  });

  it("restore by recreating the database first, never with `pg_restore --clean`", () => {
    const restores = all.filter(({ command }) => command.includes("pg_restore"));
    expect(restores.map(({ page }) => page)).toEqual(["docs/upgrade.md"]);
    const [restore] = restores.map(({ command }) => command);
    const order = ["dropdb --force", "createdb", "pg_restore --exit-on-error"].map((step) =>
      restore!.indexOf(step),
    );
    expect(
      order.every((index) => index >= 0),
      restore,
    ).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(all.filter(({ command }) => /pg_restore[^|&]*--clean/.test(command))).toEqual([]);
  });
});

/** A heading's anchor, as GitLab and GitHub make it. */
const slug = (heading: string) =>
  heading
    .toLowerCase()
    .replace(/[`*_]/g, "")
    .replace(/[^\p{L}\p{N} -]/gu, "")
    .trim()
    .replace(/ /g, "-");

const anchors = (path: string) =>
  new Set([...read(path).matchAll(/^#{1,6} (.+)$/gm)].map((match) => slug(match[1]!)));

describe("the links an operator follows", () => {
  it.each(LINKED)("resolve in %s, to a file and to a heading", (page) => {
    const broken: string[] = [];
    for (const [, target] of read(page).matchAll(/\]\(([^)\s]+)\)/g)) {
      if (/^(https?:|mailto:)/.test(target!)) continue;
      const [path, anchor] = target!.split("#");
      const file = path ? join(dirname(page), path) : page;
      if (!existsSync(join(ROOT, file))) {
        broken.push(`${target}: no such file`);
        continue;
      }
      if (anchor && file.endsWith(".md") && !anchors(file).has(anchor)) {
        broken.push(`${target}: no such heading`);
      }
    }
    expect(broken).toEqual([]);
  });

  it("never lead to the retired DEPLOY-STAGE.md (T74.11)", () => {
    expect(existsSync(join(ROOT, "DEPLOY-STAGE.md"))).toBe(false);
    // `-z`: a path outside ASCII comes back as it is, not quoted.
    const pages = trackedFiles(["*.md"], ROOT).filter(
      (path) => path !== "" && !/^docs\/(milestones|mr)\//.test(path),
    );
    const linking = pages.filter((path) => /\]\([^)]*DEPLOY-STAGE\.md[^)]*\)/.test(read(path)));
    expect(linking).toEqual([]);
  });
});
