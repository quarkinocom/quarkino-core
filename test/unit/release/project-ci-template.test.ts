import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { DENYLIST } from "../../../scripts/neutrality/policy.js";
import {
  CORE_STEPS,
  PROJECT_GATE,
  PROJECT_GROUPS,
  type ProjectGroup,
} from "../../../scripts/project/gate.js";
import { decide, type Rule } from "../../helpers/gitlab-rules.js";

/**
 * The CI template a project built as a fork includes (M82 T82.7, D82.5):
 * which jobs a fork's pipeline creates for each kind of ref, evaluated with the
 * rule evaluator the core's own pipeline is held by, not read and trusted; and
 * that every command a job runs names a script or a file the core has, every
 * group of the project gate is run by a job, and nothing reaches the core's
 * GitLab project.
 *
 * What this cannot hold is that the jobs pass, nor that GitLab merges the two
 * files the way `merged()` does: the trial's pipelines are that test (T82.8,
 * docs/project-gate.md).
 */

const ROOT = join(import.meta.dirname, "../../..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
/** The company's source host, as the neutrality policy holds it (the policy is the one place that knows it). */
const COMPANY_HOST = DENYLIST.find((term) => term.id === "company-source-host")?.sample;
const TEMPLATE_PATH = "ci/project.gitlab-ci.yml";
const STARTER_PATH = "ci/project-starter.gitlab-ci.yml";
const TEMPLATE_TEXT = read(TEMPLATE_PATH);
const STARTER_TEXT = read(STARTER_PATH);

type Need = string | { job: string; optional?: boolean };
interface Job {
  extends?: string | string[];
  stage?: string;
  image?: string;
  needs?: Need[];
  services?: unknown[];
  variables?: Record<string, string>;
  before_script?: string[];
  script?: string[];
  rules?: Rule[];
  interruptible?: boolean;
  timeout?: string;
  artifacts?: { paths?: string[]; reports?: { dotenv?: string } };
}
type Config = Record<string, unknown> & {
  workflow: { rules: Rule[] };
  stages: string[];
  default: { interruptible?: boolean; retry?: { when: string[] }; tags?: string[] };
  variables: Record<string, string>;
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** GitLab's merge of an included file and of `extends`: hashes deeply, everything else replaced. */
function deepMerge(base: unknown, over: unknown): unknown {
  if (!isObject(base) || !isObject(over)) return over;
  const out: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(over)) out[key] = deepMerge(base[key], value);
  return out;
}

const TEMPLATE = parse(TEMPLATE_TEXT) as Config;
const STARTER = parse(STARTER_TEXT) as Record<string, unknown>;

/** The starter with the template it includes, as GitLab composes the fork's configuration. */
function merged(): Config {
  const { include: _include, ...rest } = STARTER;
  return deepMerge(TEMPLATE, rest) as Config;
}
const CONFIG = merged();

const RESERVED = new Set(["workflow", "stages", "default", "variables", "include"]);
const JOB_NAMES = Object.keys(CONFIG).filter((key) => !RESERVED.has(key) && !key.startsWith("."));

function resolved(name: string): Job {
  const job = CONFIG[name] as Job;
  const parents = job.extends === undefined ? [] : [job.extends].flat();
  let out: unknown = {};
  for (const parent of parents) out = deepMerge(out, resolved(parent));
  const { extends: _extends, ...own } = job;
  return deepMerge(out, own) as Job;
}
const JOBS = new Map(JOB_NAMES.map((name) => [name, resolved(name)]));
const job = (name: string): Job => {
  const found = JOBS.get(name);
  if (!found) throw new Error(`the template has no job ${name}`);
  return found;
};

const DEFAULT = { CI_DEFAULT_BRANCH: "main" };
const mergeRequest = {
  ...DEFAULT,
  CI_PIPELINE_SOURCE: "merge_request_event",
  CI_MERGE_REQUEST_ID: "3",
  CI_COMMIT_REF_NAME: "feature",
};
const push = (branch: string) => ({
  ...DEFAULT,
  CI_PIPELINE_SOURCE: "push",
  CI_COMMIT_BRANCH: branch,
});
const tag = (name: string) => ({ ...DEFAULT, CI_PIPELINE_SOURCE: "push", CI_COMMIT_TAG: name });

type Vars = Record<string, string>;
const pipelineFor = (vars: Vars) => decide(CONFIG.workflow.rules, vars) !== null;

/** The jobs a pipeline for `vars` holds, each with how it starts. */
function jobsFor(vars: Vars): Map<string, string> {
  const out = new Map<string, string>();
  if (!pipelineFor(vars)) return out;
  for (const [name, definition] of JOBS) {
    if (definition.rules === undefined) {
      out.set(name, "on_success");
      continue;
    }
    const rule = decide(definition.rules, vars);
    if (rule !== null) out.set(name, rule.when ?? "on_success");
  }
  return out;
}

const GATE_JOBS = ["gate:static", "gate:database", "gate:suite"];

/** Every line a job runs, its own and its parents'. */
const linesOf = (definition: Job): string[] => [
  ...(definition.before_script ?? []),
  ...(definition.script ?? []),
];

describe("the pipelines a fork's configuration creates (AC1–AC3)", () => {
  it("one for a merge request and the default branch; none for a branch alone, as in the core", () => {
    expect(pipelineFor(mergeRequest)).toBe(true);
    expect(pipelineFor(push("main"))).toBe(true);
    expect(pipelineFor(push("feature"))).toBe(false);
  });

  it("one for the project's own tag, and none for a core tag the fork carries (AC3)", () => {
    expect(pipelineFor(tag("trial-v1.0.0"))).toBe(true);
    expect(pipelineFor(tag("trial-v2.0.0+build.4"))).toBe(true);
    for (const core of ["v2.0.0", "v2.0.0-rc.1", "v1.0.1"]) {
      expect(pipelineFor(tag(core)), core).toBe(false);
    }
  });

  it("a merge request runs the check, the three gate groups and the contract, and no image (AC1)", () => {
    expect([...jobsFor(mergeRequest).keys()].sort()).toEqual(
      ["check", ...GATE_JOBS, "contract"].sort(),
    );
  });

  it("the default branch runs them and builds the image; deploy is absent until its variables are set (AC2, AC8)", () => {
    const main = jobsFor(push("main"));
    expect([...main.keys()].sort()).toEqual(
      ["check", ...GATE_JOBS, "contract", "ci_images", "project_image"].sort(),
    );
    const withHost = jobsFor({ ...push("main"), PROJECT_DEPLOY_HOST: "deploy@host" });
    expect(withHost.get("deploy")).toBe("manual");
    expect(jobsFor({ ...mergeRequest, PROJECT_DEPLOY_HOST: "deploy@host" }).has("deploy")).toBe(
      false,
    );
  });

  it("a project tag is checked and imaged, not re-gated: its commit was gated on the default branch", () => {
    expect([...jobsFor(tag("trial-v1.0.0")).keys()].sort()).toEqual(
      ["check", "ci_images", "project_image"].sort(),
    );
    // The image waits for the gate wherever the gate runs, and a tag
    // pipeline, which has none, can still create it.
    const needs = job("project_image").needs ?? [];
    for (const gate of [...GATE_JOBS, "contract"]) {
      expect(needs).toContainEqual({ job: gate, optional: true });
    }
  });
});

describe("every job is a job to GitLab", () => {
  it("is named by no word GitLab reads at the top level as a keyword", () => {
    // A job called `image` was the first version of this file: GitLab read it
    // as the deprecated global `image:` and refused the whole configuration
    // ("image config contains unknown keys: stage, …"), which no rule above
    // could see. Found by GitLab's own lint on the trial's project (T82.8).
    const KEYWORDS = [
      "default",
      "include",
      "stages",
      "variables",
      "workflow",
      "image",
      "services",
      "cache",
      "before_script",
      "after_script",
      "types",
      "pages",
    ];
    for (const name of JOB_NAMES) expect(KEYWORDS, name).not.toContain(name);
    expect(JOB_NAMES.length).toBeGreaterThanOrEqual(8);
  });
});

describe("the check comes first, and stops the rest (AC4)", () => {
  it("starts at once and runs the check group", () => {
    expect(job("check").needs).toEqual([]);
    expect(job("check").script).toContain("npm run project:gate -- --group check");
    expect(job("check").variables?.GIT_DEPTH).toBe("0");
  });

  it("every other job of a merge request or the default branch waits for it", () => {
    const waitsForCheck = (name: string, seen = new Set<string>()): boolean => {
      if (seen.has(name)) return false;
      seen.add(name);
      return (job(name).needs ?? []).some((need) => {
        if (typeof need !== "string" && need.optional) return false;
        const target = typeof need === "string" ? need : need.job;
        return target === "check" || (JOBS.has(target) && waitsForCheck(target, seen));
      });
    };
    const started = new Set([
      ...jobsFor(mergeRequest).keys(),
      ...jobsFor({ ...push("main"), PROJECT_DEPLOY_HOST: "deploy@host" }).keys(),
    ]);
    for (const name of started) {
      if (name === "check" || name === "ci_images") continue;
      expect(waitsForCheck(name), `${name} can start before the check is done`).toBe(true);
    }
  });
});

describe("the project gate, by group", () => {
  const invoked = (): Map<string, ProjectGroup[]> => {
    const byJob = new Map<string, ProjectGroup[]>();
    for (const [name, definition] of JOBS) {
      for (const line of linesOf(definition)) {
        for (const match of line.matchAll(/npm run project:gate -- --group ([a-z:-]+)/g)) {
          byJob.set(name, [...(byJob.get(name) ?? []), match[1] as ProjectGroup]);
        }
      }
    }
    return byJob;
  };

  it("runs every group of the project gate in exactly one job, and names no group it does not have", () => {
    const groups = [...invoked().values()].flat();
    expect([...groups].sort()).toEqual(Object.keys(PROJECT_GROUPS).sort());
    for (const group of groups) expect(Object.hasOwn(PROJECT_GROUPS, group), group).toBe(true);
  });

  it("puts every step of the project gate in a group, and leaves no group empty", () => {
    for (const step of PROJECT_GATE) {
      expect(Object.hasOwn(PROJECT_GROUPS, step.group), step.id).toBe(true);
    }
    for (const group of Object.keys(PROJECT_GROUPS)) {
      expect(
        PROJECT_GATE.some((step) => step.group === group),
        `${group} has no step`,
      ).toBe(true);
    }
  });

  it("gives Postgres to the jobs whose steps apply migrations or run the suite, and to no other", () => {
    const postgres = (name: string) =>
      JSON.stringify(job(name).services ?? []).includes("postgres:17-alpine");
    expect(postgres("gate:database")).toBe(true);
    expect(postgres("gate:suite")).toBe(true);
    for (const name of ["check", "gate:static", "contract"])
      expect(postgres(name), name).toBe(false);
    // The document is rendered by booting the app, which opens Redis.
    expect(JSON.stringify(job("gate:static").services)).toContain("redis:7-alpine");
    expect(PROJECT_GATE.find((step) => step.id === "project:openapi:check")?.group).toBe("static");
  });

  it("keeps the typed client as an artifact (D82.4)", () => {
    expect(job("contract").script).toContain(
      "npm run project:gate -- --group contract -- --out client",
    );
    expect(job("contract").artifacts?.paths).toEqual(["client/"]);
  });
});

describe("spec:diff on the project's document (AC6)", () => {
  it("runs the project gate's merge-request decision, with the core's two labels", () => {
    const decision = CORE_STEPS.find((step) => step.core === "spec:diff");
    expect(decision?.as).toBe("merge-request");
    const script = (job("contract").script ?? []).join("\n");
    if (decision?.as !== "merge-request")
      throw new Error("spec:diff has no merge-request decision");
    expect(script).toContain(`${decision.command} $ALLOW`);
    expect(script).toContain('*,breaking-change,*) ALLOW="--accepted-by=breaking-change"');
    expect(script).toContain('*,gate-override::spec-diff,*) ALLOW="--accepted-by=false-positive"');
    expect(script).toMatch(/if \[ -n "\$CI_MERGE_REQUEST_DIFF_BASE_SHA" \]/);
    // It comes before the client, so a refusal is the first thing the job says.
    expect(script.indexOf("spec:diff")).toBeLessThan(script.indexOf("--group contract"));
  });
});

describe("every command names something the core has", () => {
  const PACKAGE = JSON.parse(read("package.json")) as { scripts: Record<string, string> };

  it("each `npm run` names a script of package.json", () => {
    const named = new Set<string>();
    for (const definition of JOBS.values()) {
      for (const line of linesOf(definition)) {
        for (const match of line.matchAll(/npm run ([a-z][a-z0-9:-]*)/g)) named.add(match[1]!);
      }
    }
    expect(named.size).toBeGreaterThanOrEqual(2);
    for (const script of named) expect(PACKAGE.scripts[script], script).toBeDefined();
  });

  it("each file a job runs or copies is in the core's tree, or is the project's own", () => {
    const paths = new Set<string>();
    for (const definition of JOBS.values()) {
      for (const line of linesOf(definition)) {
        for (const match of line.matchAll(/(?:^|[\s"'])((?:scripts|ci|deploy)\/[\w./-]+)/g)) {
          paths.add(match[1]!);
        }
      }
    }
    expect([...paths]).toEqual(
      expect.arrayContaining([
        "scripts/ci/images.sh",
        "scripts/release/image.ts",
        "deploy/compose/docker-compose.yml",
      ]),
    );
    for (const path of paths) expect(existsSync(join(ROOT, path)), path).toBe(true);
  });

  it("names its one CI image at the version ci/images.txt records, and builds only that one", () => {
    const recorded = new Map(
      read("ci/images.txt")
        .split("\n")
        .filter((line) => line.trim() !== "" && !line.startsWith("#"))
        .map((line) => line.split(" ") as [string, string]),
    );
    const named = new Set<string>();
    for (const [name, definition] of JOBS) {
      const own = /^\$CI_REGISTRY_IMAGE\/ci-([a-z]+):(.+)$/.exec(definition.image ?? "");
      if (!own) continue;
      expect(recorded.get(own[1]!), `${name} names ${definition.image}`).toBe(own[2]);
      named.add(own[1]!);
    }
    expect(job("ci_images").script).toEqual([`sh scripts/ci/images.sh ${[...named].join(" ")}`]);
    expect([...named]).toEqual(["docker"]);
  });
});

describe("nothing reaches the core's GitLab project (AC7)", () => {
  it("names neither the core's project, its registry, nor its variables", () => {
    for (const [file, text] of [
      [TEMPLATE_PATH, TEMPLATE_TEXT],
      [STARTER_PATH, STARTER_TEXT],
    ] as const) {
      const code = text
        .split("\n")
        .filter((line) => !line.trimStart().startsWith("#"))
        .join("\n");
      for (const forbidden of [
        "quarkino/themes",
        "quarkino-core",
        // The company's host is a private term: a public checkout has none to look for.
        ...(COMPANY_HOST ? [COMPANY_HOST] : []),
        "STAGE_",
        "GITLAB_TOKEN",
        "COSIGN_",
        "CI_JOB_TOKEN",
      ]) {
        expect(code.includes(forbidden), `${file} names ${forbidden}`).toBe(false);
      }
    }
  });

  it("includes nothing but the template, from the fork's own tree", () => {
    expect(TEMPLATE).not.toHaveProperty("include");
    expect(STARTER.include).toEqual([{ local: TEMPLATE_PATH }]);
  });

  it("runs none of the core's own jobs: no release, no signing, no stage deploy, no sharded suite", () => {
    for (const core of ["release", "sign_image", "deploy_stage", "deploy_stage_tag", "test_job"]) {
      expect(JOBS.has(core), core).toBe(false);
    }
    expect(TEMPLATE_TEXT).not.toMatch(/semantic-release|scripts\/gate\/run\.ts|parallel:/);
  });
});

describe("the deploy job (AC8)", () => {
  const deploy = () => job("deploy");

  it("is manual, on the default branch, and only once the project has set its host", () => {
    expect(CONFIG.deploy).toBeDefined();
    expect(deploy().rules).toEqual([
      {
        if: "$CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH && $PROJECT_DEPLOY_HOST",
        when: "manual",
        allow_failure: true,
      },
    ]);
    expect(deploy().interruptible).toBe(false);
    expect(deploy().needs).toEqual(["project_image"]);
  });

  it("prints no variable's value, and trusts only the host key the project recorded", () => {
    const lines = linesOf(deploy());
    const text = lines.join("\n");
    for (const line of text.split("\n")) {
      if (/\becho\b/.test(line)) expect(line, line).not.toMatch(/\$\{?PROJECT_DEPLOY_/);
    }
    expect(text).not.toMatch(/set -x|ssh-keyscan|StrictHostKeyChecking=no/);
    expect(text).toContain("printf '%s\\n' \"$PROJECT_DEPLOY_KNOWN_HOSTS\" > ~/.ssh/known_hosts");
    expect(text.match(/StrictHostKeyChecking=yes/g)?.length).toBe(2);
    // Each variable it needs is checked by name before anything is written.
    for (const name of [
      "PROJECT_DEPLOY_PATH",
      "PROJECT_DEPLOY_SSH_KEY",
      "PROJECT_DEPLOY_KNOWN_HOSTS",
      "PROJECT_DEPLOY_HEALTH_URL",
    ]) {
      expect(lines[0]).toContain(name);
    }
    // A digest from this pipeline's build, never a tag (D-005 §3).
    expect(text).toContain("scripts/release/image.ts deploy-target");
    expect(text).toContain('upgrade --backup-file \\"\\$backup\\"');
  });
});

describe("the defaults a fork inherits", () => {
  it("every job is interruptible but the deploy, and retried on the infrastructure only", () => {
    expect(CONFIG.default.interruptible).toBe(true);
    expect(CONFIG.default.retry?.when).not.toContain("script_failure");
    for (const [name, definition] of JOBS) {
      if (name !== "deploy") expect(definition.interruptible, name).not.toBe(false);
    }
  });

  it("the starter adds the runner and the mirror, and nothing the template decides", () => {
    expect(Object.keys(STARTER).sort()).toEqual(["default", "include", "variables"]);
    expect(STARTER.default).toEqual({ tags: ["your-runner-tag"] });
    expect(Object.keys(STARTER.variables as object)).toEqual(["NPM_CONFIG_REGISTRY"]);
    // Merged, the template's defaults survive beside the starter's tag.
    expect(CONFIG.default.tags).toEqual(["your-runner-tag"]);
    expect(CONFIG.default.interruptible).toBe(true);
  });

  it("is not read by the core's own workflows (AC9)", () => {
    for (const name of readdirSync(join(ROOT, ".github/workflows")))
      expect(read(`.github/workflows/${name}`), name).not.toContain("project.gitlab-ci.yml");
  });
});

describe("scripts/ci/images.sh with names", () => {
  // A Docker CLI that answers "not in the registry" and records what it is asked.
  const run = (...names: string[]) => {
    const dir = mkdtempSync(join(tmpdir(), "ci-images-"));
    const log = join(dir, "docker.log");
    const docker = join(dir, "docker");
    writeFileSync(
      docker,
      `#!/bin/sh\necho "$*" >> "${log}"\n[ "$1" = manifest ] && exit 1\nexit 0\n`,
    );
    chmodSync(docker, 0o755);
    const result = spawnSync("sh", ["scripts/ci/images.sh", ...names], {
      cwd: ROOT,
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${dir}:${process.env.PATH}`,
        CI_REGISTRY_IMAGE: "registry/fork",
      },
    });
    const calls = existsSync(log) ? readFileSync(log, "utf8") : "";
    return { ...result, calls };
  };
  const built = (calls: string) =>
    [...calls.matchAll(/^push registry\/fork\/ci-([a-z]+):/gm)].map((match) => match[1]);

  it("builds only the images it is named", () => {
    const result = run("docker");
    expect(result.status, result.stderr).toBe(0);
    expect(built(result.calls)).toEqual(["docker"]);
  });

  it("builds every image without names, as the core's pipeline runs it", () => {
    const result = run();
    expect(result.status, result.stderr).toBe(0);
    expect(built(result.calls)).toEqual(["node", "docker", "sign"]);
  });

  it("refuses a name ci/images.txt does not record, and builds nothing", () => {
    for (const name of ["nope", "#", "."]) {
      const result = run(name);
      expect(result.status, name).toBe(1);
      expect(result.stderr).toContain(`ci/images.txt records no image called ${name}.`);
      expect(result.calls).toBe("");
    }
  });
});
