import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

/**
 * Install, upgrade and rollback, run on the compose bundle (M74 T74.10):
 *
 *   bundle-test.ts images | install | upgrade | rollback | clean
 *
 * - `install`: the image under test installs three ways (no recipe;
 *   `corporate-site`; `corporate-site` and `shop`), and each serves the smoke
 *   checks (`scripts/ci/smoke.ts`).
 * - `upgrade`: the previous release installs with both recipes and takes
 *   data through the API: a guest's order, a form submission, an edited
 *   setting. The image under test upgrades it from a backup, and the data
 *   reads back unchanged, the edited setting included (#1149 AC6).
 * - `rollback`: the same install and upgrade, then the previous release's
 *   API and worker start on the upgraded database, serve the smoke reads, and
 *   are still running, never restarted (#1149 AC8, D-005 §6). A migration
 *   that drops what the previous release reads fails it.
 *
 * Each job ends with its API and worker checked the same way.
 * - `clean`: removes the job's containers, volumes and images, whatever
 *   happened before (`after_script`).
 *
 * The previous release is `scripts/ci/previous-release.ts`'s answer, named in
 * the log and in the JUnit report (`bundle-test-report.xml`, the pipeline's
 * test summary). When it answers that there is none (the first release, on
 * GitHub, where no commit stands in), `upgrade` and `rollback` are skipped:
 * they say so in the log, as a skipped case in the report, and in the GitHub
 * job summary, and pass. A release that exists and cannot be pulled fails. Each job is its own Compose project, `COMPOSE_PROJECT_NAME`,
 * with nothing published on the shared host (`docker-compose.ci.yml`).
 *
 * Every line the job prints goes through here: the passwords and secrets it
 * handles are registered as they appear, and a line that would hold one is
 * printed without it and fails the job. The container logs are searched for
 * them at the end of every run, a failed one too.
 *
 * `BUNDLE_TEST_CURRENT_IMAGE` and `BUNDLE_TEST_PREVIOUS_IMAGE` name images
 * already built. In a pipeline they are `bundle_image`'s (#1299): the `images`
 * mode builds both once, on the daemon every job of the runner shares, and
 * hands their names on in `bundle-images.env`. Nothing is pushed: a registry
 * would keep an image per pipeline, and the per-commit tag the build job once
 * pushed left 15 GB behind. A job given an image its daemon does not hold
 * builds it as it did before, and says so.
 *
 * Runs in `docker:28-cli` with Alpine's Node, so it imports nothing but
 * Node's own modules.
 */

const ROOT = process.cwd();
const PROJECT = process.env.COMPOSE_PROJECT_NAME ?? "";
const WORK = join(tmpdir(), `bundle-test-${PROJECT}`);
const REPORT = join(ROOT, "bundle-test-report.xml");
const IMAGES_ENV = join(ROOT, "bundle-images.env");
/** On every image this driver builds, with the second it was built: what the sweep reads. */
const BUILT_AT = "team.quarkino.ci.bundle.built-at";
/**
 * A pipeline's `bundle_image_release` untags its two when its three jobs are
 * done. This is for the pipeline that never got there (cancelled, its runner
 * lost): no bundle stage lasts two hours, so an image older is nobody's.
 */
const STALE_AFTER_SECONDS = 2 * 60 * 60;
const OWNER = "owner@ci.example.test";
const BOTH = ["corporate-site", "shop"];

interface Case {
  name: string;
  ok: boolean;
  detail: string;
  seconds: number;
  skipped?: boolean;
}
const cases: Case[] = [];
const secrets = new Set<string>();
let printedASecret = false;

class Abort extends Error {}

function redact(text: string): string {
  let out = text;
  for (const secret of secrets) {
    if (secret.length >= 8 && out.includes(secret)) {
      out = out.split(secret).join("[secret]");
      printedASecret = true;
    }
  }
  return out;
}

function say(text: string): void {
  process.stdout.write(`${redact(text).replace(/\n$/, "")}\n`);
}

function record(name: string, ok: boolean, detail: string, started: number): void {
  const clean = redact(detail);
  cases.push({ name, ok, detail: clean, seconds: (Date.now() - started) / 1000 });
  say(`${ok ? "✓" : "✖"} ${name}${clean ? ` — ${clean}` : ""}`);
}

/** A check that does not apply to this run: passed, and reported as skipped, never silently. */
function skip(name: string, why: string): void {
  cases.push({ name, ok: true, detail: why, seconds: 0, skipped: true });
  say(`- ${name}: SKIPPED. ${why}`);
  const summary = process.env.GITHUB_STEP_SUMMARY;
  if (summary) appendFileSync(summary, `**${name}: skipped.** ${why}\n`);
}

/** A step that must pass for the rest to mean anything: recorded, and the run stops on failure. */
function step<T>(name: string, run: () => T): T {
  const started = Date.now();
  try {
    const value = run();
    record(name, true, typeof value === "string" ? value : "", started);
    return value;
  } catch (error) {
    record(name, false, (error as Error).message, started);
    throw new Abort(name);
  }
}

interface Ran {
  status: number;
  stdout: string;
  stderr: string;
}

/** A command, with its output passed on line by line through `say`; `stdout` is kept, not printed, when it is data. */
function run(
  command: string,
  args: readonly string[],
  options: {
    input?: string;
    env?: Record<string, string>;
    keepStdout?: boolean;
    cwd?: string;
  } = {},
): Ran {
  const result = spawnSync(command, args, {
    cwd: options.cwd ?? ROOT,
    input: options.input,
    env: { ...process.env, ...options.env },
    encoding: "utf8",
    maxBuffer: 512 * 1024 * 1024,
  });
  const ran = {
    status: result.status ?? 1,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
  };
  const shown = options.keepStdout ? ran.stderr : `${ran.stdout}\n${ran.stderr}`;
  for (const line of shown.split("\n")) if (line.trim()) say(`    ${line}`);
  return ran;
}

function ok(ran: Ran, what: string): Ran {
  if (ran.status !== 0) throw new Error(`${what} exited ${ran.status}`);
  return ran;
}

// --- images ----------------------------------------------------------------------

function build(tag: string, context: string): void {
  const label = `${BUILT_AT}=${Math.floor(Date.now() / 1000)}`;
  // Plain progress, kept and shown only when the build fails: `--quiet` leaves
  // out the output of the step that failed, and pipeline 7974 said `npm ci`
  // exited 1 with nothing of why.
  const args = ["build", "--progress=plain", "--label", label, "-t", tag, context];
  const ran = spawnSync("docker", args, { encoding: "utf8", maxBuffer: 512 * 1024 * 1024 });
  if (ran.status !== 0) {
    for (const line of (ran.stderr ?? "").split("\n").slice(-120)) say(`    ${line}`);
    throw new Error(`docker build of ${context} failed`);
  }
}

/** Is `image` on this daemon, or can it be pulled to it? */
function held(image: string): boolean {
  const inspect = (): boolean =>
    spawnSync("docker", ["image", "inspect", image], { encoding: "utf8" }).status === 0;
  if (inspect()) return true;
  // A name with a registry in it may be pulled; a local tag is here or nowhere.
  if (!image.includes("/")) return false;
  return spawnSync("docker", ["pull", "--quiet", image], { encoding: "utf8" }).status === 0;
}

function currentImage(): string {
  const given = process.env.BUNDLE_TEST_CURRENT_IMAGE;
  let tag = given ?? `${PROJECT}:current`;
  step("the image under test", () => {
    if (given && held(given)) return `given: ${given}`;
    tag = `${PROJECT}:current`;
    build(tag, ROOT);
    return given
      ? `${tag}, built from this commit: the given ${given} is not on this daemon`
      : `${tag}, built from this commit`;
  });
  return tag;
}

/** The previous release's image, or null when there is none to start from (it says why). */
function previousImage(): string | null {
  const given = process.env.BUNDLE_TEST_PREVIOUS_IMAGE;
  if (given && held(given)) {
    step("the previous release", () => `given: ${given}`);
    return given;
  }
  if (given) say(`    the given ${given} is not on this daemon: finding the previous release here`);
  const answer = ok(
    run(
      process.execPath,
      ["--disable-warning=ExperimentalWarning", "scripts/ci/previous-release.ts"],
      {
        keepStdout: true,
      },
    ),
    "previous-release.ts",
  );
  const previous = JSON.parse(answer.stdout) as
    | { kind: "release"; tag: string; commit: string; image: string }
    | { kind: "stand-in"; commit: string; why: string }
    | { kind: "none"; why: string };
  if (previous.kind === "none") {
    skip("the previous release", `there is none to upgrade from: ${previous.why}`);
    return null;
  }
  if (previous.kind === "release") {
    step(`the previous release: ${previous.tag}`, () => {
      ok(run("docker", ["pull", "--quiet", previous.image]), `docker pull ${previous.image}`);
      return `${previous.image}, commit ${previous.commit.slice(0, 12)}`;
    });
    return previous.image;
  }
  // D74.6: before the first release, a commit stands in, and the report says which.
  const tag = `${PROJECT}:previous`;
  step(`the previous release: a stand-in, commit ${previous.commit.slice(0, 12)}`, () => {
    const source = join(WORK, "previous-source");
    rmSync(source, { recursive: true, force: true });
    ok(run("git", ["worktree", "add", "--detach", source, previous.commit]), "git worktree add");
    try {
      build(tag, source);
    } finally {
      run("git", ["worktree", "remove", "--force", source]);
    }
    return `no release to start from (${previous.why}); built as ${tag}`;
  });
  return tag;
}

// --- the bundle ----------------------------------------------------------------------

let smokeImage = "";

function compose(
  args: readonly string[],
  image: string,
  options: Parameters<typeof run>[2] = {},
): Ran {
  return run(
    "docker",
    [
      "compose",
      "--project-directory",
      WORK,
      "-f",
      join(WORK, "docker-compose.yml"),
      "-f",
      join(WORK, "docker-compose.ci.yml"),
      ...args,
    ],
    {
      ...options,
      env: {
        COMPOSE_PROJECT_NAME: PROJECT,
        QUARKINO_IMAGE: image,
        QUARKINO_SMOKE_IMAGE: smokeImage,
        ...options.env,
      },
    },
  );
}

function setEnv(text: string, key: string, value: string): string {
  const line = new RegExp(`^${key}=.*$`, "m");
  return line.test(text) ? text.replace(line, `${key}=${value}`) : `${text}\n${key}=${value}\n`;
}

/** The bundle and a fresh `.env`, its secrets generated by the image under test. */
function prepare(current: string): void {
  step("the bundle, and its secrets", () => {
    rmSync(WORK, { recursive: true, force: true });
    mkdirSync(WORK, { recursive: true });
    copyFileSync(join(ROOT, "deploy/compose/docker-compose.yml"), join(WORK, "docker-compose.yml"));
    copyFileSync(
      join(ROOT, "scripts/ci/docker-compose.ci.yml"),
      join(WORK, "docker-compose.ci.yml"),
    );
    const example = setEnv(
      readFileSync(join(ROOT, "deploy/compose/.env.example"), "utf8"),
      "ADMIN_EMAIL",
      OWNER,
    );
    // The bundle's `secrets` service mounts its directory, which the host's
    // daemon cannot see from inside this job: the same command reads the file
    // on stdin and writes it back on stdout, and no container keeps it.
    const ran = ok(
      run(
        "docker",
        [
          "run",
          "--rm",
          "-i",
          "--network",
          "none",
          "--entrypoint",
          "sh",
          current,
          "-c",
          "cat > /tmp/bundle.env && BOOTSTRAP_ENV_FILE=/tmp/bundle.env node dist/cli.js " +
            "secrets:bootstrap --postgres-password >&2 && cat /tmp/bundle.env",
        ],
        { input: example, keepStdout: true },
      ),
      "secrets:bootstrap",
    );
    for (const key of [
      "POSTGRES_PASSWORD",
      "JWT_SECRET",
      "COOKIE_SECRET",
      "OTP_PEPPER",
      "ENCRYPTION_KEY",
    ]) {
      const value = new RegExp(`^${key}=(.+)$`, "m").exec(ran.stdout)?.[1];
      if (!value) throw new Error(`secrets:bootstrap left ${key} empty`);
      secrets.add(value);
    }
    writeFileSync(join(WORK, ".env"), ran.stdout, { mode: 0o600 });
  });
}

/** `install --json`: the owner's one-time password is kept, never printed. */
function install(image: string, recipes: readonly string[]): string {
  let password = "";
  const which = recipes.length > 0 ? recipes.join(" + ") : "no recipe";
  step(`install, ${which}`, () => {
    const ran = compose(
      [
        "run",
        "--rm",
        "-T",
        "install",
        "--json",
        ...recipes.flatMap((recipe) => ["--recipe", recipe]),
      ],
      image,
      { keepStdout: true },
    );
    const document = JSON.parse(ran.stdout || "{}") as {
      ok?: boolean;
      exitCode?: number;
      errors?: unknown;
      credentials?: Array<{ account: string; password: string }>;
    };
    for (const credential of document.credentials ?? []) secrets.add(credential.password);
    if (!document.ok)
      throw new Error(`exit ${document.exitCode}: ${JSON.stringify(document.errors)}`);
    password =
      document.credentials?.find((credential) => credential.account === "owner")?.password ?? "";
    if (!password) throw new Error("install printed no owner password");
  });
  return password;
}

function up(image: string, args: readonly string[] = []): void {
  step(`start ${args.length > 0 ? args.join(" ") : "the stack"} on ${image}`, () => {
    ok(compose(["up", "-d", ...args], image), "docker compose up");
  });
}

function fresh(): string {
  const password = `${randomBytes(18).toString("base64url")}Qk7`;
  secrets.add(password);
  return password;
}

/** The smoke checks, each its own case. Returns what `write` printed as state. */
function smoke(
  label: string,
  mode: string,
  args: readonly string[],
  image: string,
  password: string,
  newPassword: string,
): Record<string, unknown> {
  const started = Date.now();
  const ran = compose(
    [
      "run",
      "--rm",
      "-T",
      "--no-deps",
      "-e",
      "SMOKE_OWNER_EMAIL",
      "-e",
      "SMOKE_OWNER_PASSWORD",
      "-e",
      "SMOKE_NEW_PASSWORD",
      "smoke",
      mode,
      ...args,
    ],
    image,
    {
      keepStdout: true,
      env: {
        SMOKE_OWNER_EMAIL: OWNER,
        SMOKE_OWNER_PASSWORD: password,
        SMOKE_NEW_PASSWORD: newPassword,
      },
    },
  );
  let state: Record<string, unknown> = {};
  let checks = 0;
  for (const line of ran.stdout.split("\n")) {
    if (!line.trim()) continue;
    let parsed: { check?: string; ok?: boolean; detail?: string; state?: Record<string, unknown> };
    try {
      parsed = JSON.parse(line) as typeof parsed;
    } catch {
      say(`    ${line}`);
      continue;
    }
    if (parsed.state) state = parsed.state;
    if (parsed.check) {
      checks += 1;
      record(`${label}: ${parsed.check}`, parsed.ok === true, parsed.detail ?? "", started);
    }
  }
  if (ran.status !== 0 || checks === 0) {
    if (checks === 0)
      record(`${label}: the smoke checks`, false, `exit ${ran.status}, no check ran`, started);
    throw new Abort(label);
  }
  return state;
}

function backup(image: string): string {
  return step("a backup, with the bundle's backup service", () => {
    const ran = ok(compose(["run", "--rm", "-T", "backup"], image, { keepStdout: true }), "backup");
    const file = ran.stdout.trim().split("\n").at(-1) ?? "";
    if (!/^\/backups\/.+\.dump$/.test(file))
      throw new Error(`no archive path: ${ran.stdout.slice(-200)}`);
    return file;
  });
}

function upgrade(image: string, file: string): void {
  step(`quarkino upgrade to ${image}, with that backup`, () => {
    const ran = compose(["run", "--rm", "-T", "upgrade", "--json", "--backup-file", file], image, {
      keepStdout: true,
    });
    const document = JSON.parse(ran.stdout || "{}") as {
      ok?: boolean;
      exitCode?: number;
      errors?: unknown;
      result?: { status?: string; migrationsApplied?: string[]; notification?: string };
    };
    if (!document.ok)
      throw new Error(
        `exit ${document.exitCode}: ${JSON.stringify(document.errors ?? document.result)}`,
      );
    const result = document.result ?? {};
    return `${result.status}; migrations applied: ${(result.migrationsApplied ?? []).length}`;
  });
}

/** AC7: no password and no secret in any line the job printed, or in any container's log. */
function nothingLeaked(image: string): void {
  step("no password or secret in any container log", () => {
    const logs = spawnSync(
      "docker",
      [
        "compose",
        "--project-directory",
        WORK,
        "-f",
        join(WORK, "docker-compose.yml"),
        "-f",
        join(WORK, "docker-compose.ci.yml"),
        "logs",
        "--no-color",
      ],
      {
        encoding: "utf8",
        maxBuffer: 512 * 1024 * 1024,
        env: {
          ...process.env,
          COMPOSE_PROJECT_NAME: PROJECT,
          QUARKINO_IMAGE: image,
          QUARKINO_SMOKE_IMAGE: smokeImage,
        },
      },
    );
    const text = `${logs.stdout ?? ""}${logs.stderr ?? ""}`;
    const found = [...secrets].filter(
      (secret) => secret.length >= 8 && text.includes(secret),
    ).length;
    if (found > 0) throw new Error(`${found} of ${secrets.size} found in the logs`);
    return `${secrets.size} searched for, in ${text.length} bytes`;
  });
}

/**
 * The API and the worker, still running and never restarted. The smoke checks
 * reach the API only, and the bundle restarts a process that dies, so a
 * worker that crashes on the schema would otherwise pass as "running".
 */
function stillRunning(label: string, image: string): void {
  step(`${label}: the API and the worker are running, and never restarted`, () => {
    const ids = ok(
      compose(["ps", "--all", "--quiet", "api", "worker"], image, { keepStdout: true }),
      "docker compose ps",
    )
      .stdout.split("\n")
      .filter((id) => id.trim() !== "");
    if (ids.length !== 2) throw new Error(`${ids.length} of the 2 containers found`);
    const states = ok(
      run(
        "docker",
        ["inspect", "--format", "{{.Name}} {{.State.Status}} {{.RestartCount}}", ...ids],
        { keepStdout: true },
      ),
      "docker inspect",
    )
      .stdout.split("\n")
      .filter((line) => line.trim() !== "")
      .map((line) => line.replace(/^\/\S*-(api|worker)-\d+/, "$1"));
    const wrong = states.filter((state) => !/ running 0$/.test(state));
    if (wrong.length > 0) throw new Error(`status and restarts: ${wrong.join("; ")}`);
    return states.join("; ");
  });
}

/**
 * `job`, then the logs searched whatever it did, once there is a stack to read
 * them from: a job that fails half-way has printed as much as one that passes.
 * The job's own failure is the one that propagates.
 */
function searchingLogsAfter(image: string, job: () => void): void {
  let failure: unknown;
  try {
    job();
  } catch (error) {
    failure = error;
  }
  if (existsSync(join(WORK, "docker-compose.yml"))) {
    try {
      nothingLeaked(image);
    } catch (error) {
      failure ??= error;
    }
  }
  if (failure !== undefined) throw failure;
}

function down(image: string): void {
  compose(["down", "-v", "--remove-orphans"], image);
}

// --- the jobs --------------------------------------------------------------------------

function installJob(): void {
  const current = currentImage();
  smokeImage = current;
  for (const recipes of [[], ["corporate-site"], BOTH]) {
    const label = recipes.length > 0 ? recipes.join(" + ") : "no recipe";
    try {
      searchingLogsAfter(current, () => {
        prepare(current);
        const password = install(current, recipes);
        up(current);
        smoke(label, "install", ["--recipes", recipes.join(",")], current, password, fresh());
        stillRunning(label, current);
      });
    } finally {
      down(current);
    }
  }
}

/** The previous release installed, its owner's password changed: the start of both upgrade jobs. */
function installPrevious(current: string, previous: string): { password: string } {
  prepare(current);
  const generated = install(previous, BOTH);
  up(previous);
  return { password: generated };
}

function upgradeJob(): void {
  const previous = previousImage();
  if (previous === null) return skip("upgrade", "the first release has nothing to upgrade from");
  const current = currentImage();
  smokeImage = current;
  searchingLogsAfter(current, () => {
    const { password } = installPrevious(current, previous);
    const chosen = fresh();
    const state = smoke("before the upgrade", "write", [], previous, password, chosen);
    const file = backup(previous);
    upgrade(current, file);
    up(current);
    smoke("after the upgrade", "verify", ["--state", JSON.stringify(state)], current, chosen, "");
    stillRunning("after the upgrade", current);
  });
}

function rollbackJob(): void {
  const previous = previousImage();
  if (previous === null)
    return skip("rollback", "the first release has no older release to roll back to");
  const current = currentImage();
  smokeImage = current;
  searchingLogsAfter(previous, () => {
    const { password } = installPrevious(current, previous);
    const chosen = fresh();
    smoke("the previous release", "reads", [], previous, password, chosen);
    const file = backup(previous);
    upgrade(current, file);
    up(current);
    smoke("upgraded", "reads", [], current, chosen, "");
    // D-005 §6: the older release on the newer schema. `upgrade` refuses a
    // downgrade, so the two processes start without it (deploy/compose/README.md).
    up(previous, ["--no-deps", "api", "worker"]);
    smoke(
      "rolled back: the previous release on the upgraded database",
      "reads",
      [],
      previous,
      chosen,
      "",
    );
    stillRunning("rolled back", previous);
  });
}

function clean(): void {
  if (existsSync(join(WORK, "docker-compose.yml"))) {
    compose(["down", "-v", "--remove-orphans"], "unused", {
      env: { QUARKINO_SMOKE_IMAGE: "unused" },
    });
  }
  // `bundle_image`'s two are the pipeline's: the jobs that need it run after
  // this, and the next pipeline's sweep removes them.
  if (process.env.BUNDLE_TEST !== "images") {
    for (const tag of [`${PROJECT}:current`, `${PROJECT}:previous`]) {
      spawnSync("docker", ["image", "rm", tag], { encoding: "utf8" });
    }
  }
  run("git", ["worktree", "prune"]);
  rmSync(WORK, { recursive: true, force: true });
}

// --- the report ------------------------------------------------------------------------

const escape = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function junit(suite: string, seconds: number): string {
  const failures = cases.filter((test) => !test.ok).length;
  const skipped = cases.filter((test) => test.skipped).length;
  const body = cases
    .map((test) => {
      const inner = test.skipped
        ? `<skipped message="${escape(test.detail.slice(0, 500))}"/>`
        : test.ok
          ? test.detail
            ? `<system-out>${escape(test.detail)}</system-out>`
            : ""
          : `<failure message="${escape(test.detail.slice(0, 500))}">${escape(test.detail)}</failure>`;
      return `    <testcase classname="${escape(suite)}" name="${escape(test.name)}" time="${test.seconds.toFixed(1)}">${inner}</testcase>`;
    })
    .join("\n");
  return (
    `<?xml version="1.0" encoding="UTF-8"?>\n<testsuites>\n` +
    `  <testsuite name="${escape(suite)}" tests="${cases.length}" failures="${failures}" skipped="${skipped}" time="${seconds.toFixed(1)}">\n` +
    `${body}\n  </testsuite>\n</testsuites>\n`
  );
}

/**
 * Untag the images of pipelines that are over (#1299). `bundle_image` removes
 * nothing of its own, since the jobs after it run on what it built, so each
 * run sweeps what the runs before it left: every tag this driver built more
 * than two hours ago. An image a container still runs is refused by the
 * daemon and stays.
 */
function sweepStaleImages(): void {
  step("images of pipelines that are over", () => {
    const listed = spawnSync(
      "docker",
      ["image", "ls", "--filter", `label=${BUILT_AT}`, "--format", "{{.Repository}}:{{.Tag}}"],
      { encoding: "utf8" },
    );
    const tags = (listed.stdout ?? "").split("\n").filter((tag) => tag && !tag.includes("<none>"));
    const now = Date.now() / 1000;
    let removed = 0;
    for (const tag of tags) {
      const read = spawnSync(
        "docker",
        ["image", "inspect", "--format", `{{index .Config.Labels "${BUILT_AT}"}}`, tag],
        { encoding: "utf8" },
      );
      const builtAt = Number((read.stdout ?? "").trim());
      if (!Number.isFinite(builtAt) || now - builtAt < STALE_AFTER_SECONDS) continue;
      if (spawnSync("docker", ["image", "rm", tag], { encoding: "utf8" }).status === 0)
        removed += 1;
    }
    return `${removed} of ${tags.length} tag(s) removed`;
  });
}

/** A container of a Compose project on the daemon, as `docker ps` lists it. */
export interface ListedContainer {
  readonly id: string;
  /** Its `com.docker.compose.project` label. */
  readonly project: string;
  /** When it was created, in seconds. */
  readonly createdAt: number;
}

/** An image tag on the daemon. */
export interface ListedTag {
  readonly tag: string;
  /** When the tag was last put on an image, in seconds. */
  readonly taggedAt: number;
}

/**
 * The Compose project of one of this driver's jobs: `qc-<job id>`, or
 * `qc-p<pipeline id>` since the image is built once. Nothing else on the
 * shared daemon is named so, and nothing that is not named so is touched.
 */
export const isBundleProject = (name: string): boolean => /^qc-p?\d+$/.test(name);

/** No job runs this long (its timeout is 40 minutes), so a stack older than it is no running job's. */
export const STACK_STALE_AFTER_SECONDS = 2 * 60 * 60;

/**
 * The projects among `containers` that are this driver's and are over: every
 * container of the project was created more than two hours before `now`. A
 * project with one newer container is a job that is running, and is left.
 */
export function staleProjects(containers: readonly ListedContainer[], now: number): string[] {
  const newest = new Map<string, number>();
  for (const container of containers) {
    if (!isBundleProject(container.project)) continue;
    newest.set(
      container.project,
      Math.max(newest.get(container.project) ?? 0, container.createdAt),
    );
  }
  return [...newest]
    .filter(([, createdAt]) => now - createdAt > STACK_STALE_AFTER_SECONDS)
    .map(([project]) => project)
    .sort();
}

/**
 * The tags among `tags` that a job of this driver built and left: named
 * `qc-<id>:current` or `:previous`, and tagged more than two hours before
 * `now`. The age is the tag's, not the image's: an image built from a cache
 * is as old as its last layer, and would look stale the second it was built.
 */
export function staleTags(tags: readonly ListedTag[], now: number): string[] {
  return tags
    .filter(({ tag, taggedAt }) => {
      const [repository, name] = tag.split(":");
      return (
        isBundleProject(repository ?? "") &&
        (name === "current" || name === "previous") &&
        now - taggedAt > STACK_STALE_AFTER_SECONDS
      );
    })
    .map(({ tag }) => tag)
    .sort();
}

/**
 * The second a `docker image inspect` `LastTagTime` names, or NaN where it
 * names none. The daemon prints Go's form, `2026-10-05 21:03:35.1 +0330 +0330`:
 * the date, the time and the offset are what a Date reads.
 */
export function tagTime(text: string): number {
  const [date, time, offset] = text.trim().split(" ");
  if (!date || !time || !/^[+-]\d{4}$/.test(offset ?? "")) return Number.NaN;
  const zone = `${offset!.slice(0, 3)}:${offset!.slice(3)}`;
  return Math.floor(new Date(`${date}T${time.slice(0, 8)}${zone}`).getTime() / 1000);
}

const lines = (text: string | null | undefined) => (text ?? "").split("\n").filter(Boolean);
const docker = (args: readonly string[]) => spawnSync("docker", args, { encoding: "utf8" });
const seconds = (iso: string) => Math.floor(new Date(iso).getTime() / 1000);

/**
 * Take down what jobs that never cleaned up left on the daemon (#1299).
 *
 * A job stopped at its JOB timeout skips `after_script`, so its stack stays:
 * the API, the worker, Postgres with its volume, the network and both images.
 * On the night this was written five such jobs had been stopped, and the next
 * pipeline's database could not create a directory: the runner's disk was
 * full. Nothing else ever removes them, so the job that runs first in every
 * pipeline does: the containers and volumes of each project that is this
 * driver's and is over, its network, and the tags it built.
 */
function sweepStaleStacks(): void {
  step("stacks of jobs that never cleaned up", () => {
    const now = Date.now() / 1000;
    const listed = lines(
      docker([
        "ps",
        "--all",
        "--no-trunc",
        "--filter",
        "label=com.docker.compose.project",
        "--format",
        '{{.ID}}\t{{.Label "com.docker.compose.project"}}',
      ]).stdout,
    ).map((line) => line.split("\t"));
    const containers: ListedContainer[] = [];
    for (const [id, project] of listed) {
      if (!id || !project || !isBundleProject(project)) continue;
      const created = docker(["inspect", "--format", "{{.Created}}", id]).stdout;
      containers.push({ id, project, createdAt: seconds((created ?? "").trim()) });
    }
    const projects = staleProjects(containers, now);
    for (const project of projects) {
      const ids = containers.filter((c) => c.project === project).map((c) => c.id);
      docker(["rm", "--force", "--volumes", ...ids]);
      const scoped = ["--filter", `label=com.docker.compose.project=${project}`, "--quiet"];
      const volumes = lines(docker(["volume", "ls", ...scoped]).stdout);
      if (volumes.length > 0) docker(["volume", "rm", ...volumes]);
      const networks = lines(docker(["network", "ls", ...scoped]).stdout);
      if (networks.length > 0) docker(["network", "rm", ...networks]);
    }

    const tags: ListedTag[] = [];
    for (const tag of lines(
      docker(["image", "ls", "--format", "{{.Repository}}:{{.Tag}}"]).stdout,
    )) {
      if (!isBundleProject(tag.split(":")[0] ?? "")) continue;
      const at = docker(["image", "inspect", "--format", "{{.Metadata.LastTagTime}}", tag]).stdout;
      const taggedAt = tagTime(at ?? "");
      if (Number.isFinite(taggedAt)) tags.push({ tag, taggedAt });
    }
    const untagged = staleTags(tags, now).filter(
      // A tag a container still runs on is refused by the daemon, and stays.
      (tag) => docker(["image", "rm", tag]).status === 0,
    );
    const free = lines(docker(["system", "df", "--format", "{{.Type}} {{.Size}}"]).stdout).join(
      ", ",
    );
    return (
      `${projects.length} stack(s) taken down${projects.length > 0 ? ` (${projects.join(", ")})` : ""}, ` +
      `${untagged.length} tag(s) removed; on the daemon now: ${free}`
    );
  });
}

/** Build the pipeline's two images once, and name them for the jobs that need this one (#1299). */
function imagesJob(): void {
  sweepStaleStacks();
  sweepStaleImages();
  const current = currentImage();
  // Never null here: GitLab's pipeline lets a commit stand in (D74.6).
  const previous = previousImage() ?? "";
  writeFileSync(
    IMAGES_ENV,
    `BUNDLE_TEST_CURRENT_IMAGE=${current}\nBUNDLE_TEST_PREVIOUS_IMAGE=${previous}\n`,
  );
  step("the names, for the jobs that need this one", () => `${current}, ${previous}`);
}

/**
 * Untag the pipeline's two images, once the jobs that ran on them are done.
 *
 * `bundle_image` kept them for the next pipeline's sweep to remove, six hours
 * later. Three pipelines in three hours left six images on a runner whose
 * disk was already short, and the test jobs beside them answered `No space
 * left on device` (7939). They are the pipeline's, so the pipeline removes
 * them; a job retried after this builds its own, as it does on a daemon that
 * never held them.
 */
function releaseJob(): void {
  step("the pipeline's two images", () => {
    const removed = [`${PROJECT}:current`, `${PROJECT}:previous`].filter(
      (tag) => docker(["image", "rm", tag]).status === 0,
    );
    const left = lines(docker(["system", "df", "--format", "{{.Type}} {{.Size}}"]).stdout);
    return `${removed.length} of 2 untagged; on the daemon now: ${left.join(", ")}`;
  });
}

const JOBS: Record<string, () => void> = {
  images: imagesJob,
  release: releaseJob,
  install: installJob,
  upgrade: upgradeJob,
  rollback: rollbackJob,
};

// Run as the job's script, and only then: a test imports the rules above.
if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const mode = process.argv[2] ?? "";
  if (mode === "clean") {
    clean();
  } else if (!JOBS[mode] || !/^[a-z0-9][a-z0-9_-]*$/.test(PROJECT)) {
    say(
      "usage: COMPOSE_PROJECT_NAME=<name> bundle-test.ts images | install | upgrade | rollback | release | clean",
    );
    process.exit(3);
  } else {
    const started = Date.now();
    let failed = false;
    try {
      JOBS[mode]!();
    } catch (error) {
      failed = true;
      if (!(error instanceof Abort)) say(`✖ ${(error as Error).stack ?? String(error)}`);
    }
    if (printedASecret) {
      failed = true;
      record(
        "the job printed no password or secret",
        false,
        "a line held one; it was printed without it",
        started,
      );
    } else {
      record("the job printed no password or secret", true, `${secrets.size} registered`, started);
    }
    const seconds = (Date.now() - started) / 1000;
    writeFileSync(REPORT, junit(`bundle-test ${mode}`, seconds));
    failed ||= cases.some((test) => !test.ok);
    say(
      `bundle-test ${mode}: ${failed ? "failed" : "passed"} in ${seconds.toFixed(0)} s, ${cases.length} checks`,
    );
    process.exit(failed ? 1 : 0);
  }
}
