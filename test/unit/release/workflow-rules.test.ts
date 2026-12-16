import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { decide, evaluate, globMatches, type Rule } from "../../helpers/gitlab-rules.js";

/**
 * Which pipelines `.gitlab-ci.yml` creates, and where the release job may be
 * pressed (M74 T74.2 AC10): the rules evaluated for each kind of ref, rather
 * than read and trusted.
 */

const CI = parse(readFileSync(join(import.meta.dirname, "../../../.gitlab-ci.yml"), "utf8")) as {
  workflow: { rules: Rule[] };
  release: { rules: Rule[]; interruptible: boolean; variables: Record<string, string> };
  "release:hygiene": { rules: Rule[]; script: string[]; needs: unknown[] };
  sbom: { rules: Rule[]; script: string[]; needs: unknown[]; artifacts: { paths: string[] } };
  sign_image: { rules: Rule[] };
  test_job: { rules: Rule[] };
  build_and_push_job: {
    rules: Rule[];
    needs: unknown[];
    script: string[];
    artifacts: { reports: { dotenv: string } };
  };
  ".stage_deploy": { script: string[] };
  deploy_stage: { needs: string[]; variables?: Record<string, string> };
  deploy_stage_tag: { needs: string[]; variables?: Record<string, string> };
  ".bundle_test": {
    rules: Rule[];
    image: string;
    needs: unknown[];
    timeout: string;
    retry: { max: number; when: string[] };
    variables: Record<string, string>;
    before_script: string[];
    script: string[];
    after_script: string[];
    artifacts: { when: string; reports: { junit: string } };
  };
  bundle_image: {
    extends: string;
    needs: unknown[];
    timeout: string;
    variables: Record<string, string>;
    artifacts: { reports: { dotenv: string } };
    after_script?: string[];
  };
  bundle_image_release: {
    extends: string;
    needs: unknown[];
    when: string;
    variables: Record<string, string>;
  };
  install_test: { extends: string; variables: Record<string, string> };
  upgrade_test: { extends: string; variables: Record<string, string> };
  rollback_test: { extends: string; variables: Record<string, string> };
  stages: string[];
};

const DEFAULT = { CI_DEFAULT_BRANCH: "main" };
const push = (branch: string) => ({
  ...DEFAULT,
  CI_PIPELINE_SOURCE: "push",
  CI_COMMIT_BRANCH: branch,
});
const tag = (name: string) => ({ ...DEFAULT, CI_PIPELINE_SOURCE: "push", CI_COMMIT_TAG: name });
const mergeRequest = {
  ...DEFAULT,
  CI_PIPELINE_SOURCE: "merge_request_event",
  CI_MERGE_REQUEST_ID: "7",
};
const creates = (vars: Record<string, string>) => decide(CI.workflow.rules, vars) !== null;

describe("the evaluator", () => {
  it("reads GitLab's operators, with && binding tighter than ||", () => {
    const vars = { A: "x", B: "y" };
    expect(evaluate('$A == "x" || $B == "z" && $A == "q"', vars)).toBe(true);
    expect(evaluate('($A == "x" || $B == "z") && $A == "q"', vars)).toBe(false);
    expect(evaluate("$MISSING", vars)).toBe(false);
    expect(evaluate("$MISSING == $ALSO_MISSING", vars)).toBe(true);
    expect(evaluate("$A =~ /^x$/", vars)).toBe(true);
    expect(evaluate("$MISSING =~ /.*/", vars)).toBe(false);
  });

  it("matches `changes` globs as GitLab does: `**/` any depth, none included; `*` inside one", () => {
    expect(globMatches("src/**/*", "src/a.ts")).toBe(true);
    expect(globMatches("src/**/*", "src/a/b/c.ts")).toBe(true);
    expect(globMatches("src/**/reference-data.ts", "src/reference-data.ts")).toBe(true);
    expect(globMatches("src/**/reference-data.ts", "src/x/y/reference-data.ts")).toBe(true);
    expect(globMatches("src/**/reference-data.ts", "src/x/reference-data.test.ts")).toBe(false);
    expect(globMatches("src/*.ts", "src/a/b.ts")).toBe(false);
    expect(globMatches("Dockerfile", "docs/Dockerfile")).toBe(false);
    expect(globMatches("package-lock.json", "package-lock.json")).toBe(true);
  });
});

describe("the pipelines the workflow creates (AC10)", () => {
  it("creates one for a merge request and for the default branch, as before", () => {
    expect(creates(mergeRequest)).toBe(true);
    expect(creates(push("main"))).toBe(true);
  });

  it("creates one for a release tag, stable or rc, and for no other tag", () => {
    for (const name of ["v1.2.3", "v10.0.0", "v1.0.0-rc.1", "v2.3.4-rc.12"]) {
      expect(creates(tag(name)), name).toBe(true);
    }
    for (const name of ["v1.2", "1.2.3", "v1.2.3-beta.1", "v1.2.3-rc", "release-1", "v1.2.3.4"]) {
      expect(creates(tag(name)), name).toBe(false);
    }
  });

  it("creates one for next and for an N.N.x branch, and for no other branch push", () => {
    for (const branch of ["next", "1.1.x", "12.34.x"])
      expect(creates(push(branch)), branch).toBe(true);
    for (const branch of [
      "feature/x",
      "1.x",
      "1.1.x-old",
      "next-thing",
      "x.1.x",
      "p1/m73-m74-data-release",
    ]) {
      expect(creates(push(branch)), branch).toBe(false);
    }
  });
});

describe("the release job", () => {
  const job = (vars: Record<string, string>) => decide(CI.release.rules, vars);

  it("is a manual, non-blocking button on main, next and N.N.x, and nowhere else", () => {
    for (const branch of ["main", "next", "1.1.x"]) {
      expect(job(push(branch)), branch).toEqual(
        expect.objectContaining({ when: "manual", allow_failure: true }),
      );
    }
    expect(job(mergeRequest)).toBeNull();
    expect(job(tag("v1.2.3"))).toBeNull();
    expect(job(push("feature/x"))).toBeNull();
  });

  it("runs last, uninterrupted, over the whole history", () => {
    expect(CI.stages.at(-1)).toBe("release");
    expect(CI.release.interruptible).toBe(false);
    expect(CI.release.variables.GIT_DEPTH).toBe("0");
  });
});

describe("release:hygiene (T74.3)", () => {
  const job = (vars: Record<string, string>) => decide(CI["release:hygiene"].rules, vars);

  it("runs on every merge request, at once, and on nothing else", () => {
    // A matching rule with no `when` runs the job when the stage's turn comes.
    expect(job(mergeRequest)).not.toBeNull();
    expect(job(mergeRequest)?.when ?? "on_success").toBe("on_success");
    for (const vars of [push("main"), push("next"), push("1.1.x"), tag("v1.2.3")]) {
      expect(job(vars), JSON.stringify(vars)).toBeNull();
    }
    expect(CI["release:hygiene"].needs).toEqual([]);
    expect(CI["release:hygiene"].script.at(-1)).toBe("npx tsx scripts/release/hygiene.ts");
  });
});

describe("sbom (#1224)", () => {
  const runs = (vars: Record<string, string>, changed?: string[]) =>
    decide(CI.sbom.rules, vars, changed) !== null;

  it("runs `npm run sbom` at once on a merge request that changes what the SBOM is made of", () => {
    for (const path of [
      "package.json",
      "package-lock.json",
      "scripts/sbom/tool/package-lock.json",
      "scripts/sbom/bom.ts",
      "scripts/licences/lib.ts",
      "scripts/release/sbom.mjs",
      ".releaserc.json",
    ]) {
      expect(runs(mergeRequest, [path]), path).toBe(true);
    }
    expect(CI.sbom.needs).toEqual([]);
    expect(CI.sbom.script.at(-1)).toBe("npm run sbom");
    expect(CI.sbom.artifacts.paths).toEqual(["sbom.cdx.json"]);
  });

  it("does not run on a merge request that changes none of it, nor on any push", () => {
    for (const path of ["src/app.ts", "docs/install.md", "test/unit/sbom.test.ts"]) {
      expect(runs(mergeRequest, [path]), path).toBe(false);
    }
    // The release job writes it on the default branch; nothing else does.
    for (const vars of [push("main"), push("next"), tag("v1.2.3")]) {
      expect(runs(vars, ["package-lock.json"]), JSON.stringify(vars)).toBe(false);
    }
  });
});

describe("sign_image (#1224)", () => {
  it("runs on a release tag, stable or rc, and on nothing else", () => {
    const job = (vars: Record<string, string>) => decide(CI.sign_image.rules, vars);
    for (const vars of [tag("v1.2.3"), tag("v1.2.3-rc.1")]) {
      expect(job(vars), JSON.stringify(vars)).not.toBeNull();
    }
    for (const vars of [mergeRequest, push("main"), push("next"), push("1.1.x"), tag("v1.2")]) {
      expect(job(vars), JSON.stringify(vars)).toBeNull();
    }
  });
});

describe("the image job and the deploys (T74.4)", () => {
  const image = (vars: Record<string, string>) => decide(CI.build_and_push_job.rules, vars);
  const tests = (vars: Record<string, string>) => decide(CI.test_job.rules, vars);

  it("builds on the default branch and on a release tag, and nowhere else", () => {
    for (const vars of [push("main"), tag("v1.2.3"), tag("v1.0.0-rc.1")]) {
      expect(image(vars), JSON.stringify(vars)).not.toBeNull();
    }
    for (const vars of [
      mergeRequest,
      push("next"),
      push("1.1.x"),
      push("feature/x"),
      tag("v1.2"),
    ]) {
      expect(image(vars), JSON.stringify(vars)).toBeNull();
    }
  });

  it("is created in a tag pipeline, where test_job does not run (AC10)", () => {
    expect(tests(tag("v1.2.3"))).toBeNull();
    expect(image(tag("v1.2.3"))).not.toBeNull();
    // …and, with nothing else to hold it back there, waits for its own image (#1306).
    expect(CI.build_and_push_job.needs).toEqual([
      { job: "test_job", optional: true },
      { job: "ci_images" },
    ]);
  });

  it("publishes through image.ts, and hands its digest to the deploy", () => {
    expect(CI.build_and_push_job.script).toEqual([
      "node --disable-warning=ExperimentalWarning scripts/release/image.ts publish",
    ]);
    expect(CI.build_and_push_job.artifacts.reports.dotenv).toBe("image.env");
    expect(CI.deploy_stage.needs).toEqual(["build_and_push_job"]);
  });

  it("deploys what deploy-target pins, and never a name (AC5)", () => {
    expect(CI[".stage_deploy"].script[0]).toBe(
      'DEPLOY_IMAGE="$(node --disable-warning=ExperimentalWarning scripts/release/image.ts deploy-target)"',
    );
    const deploys = JSON.stringify([CI[".stage_deploy"], CI.deploy_stage, CI.deploy_stage_tag]);
    expect(deploys).not.toMatch(/:(latest|edge)\b|LATEST_TAG|DEPLOY_TAG/);
    expect(deploys).toContain("export QUARKINO_IMAGE='$DEPLOY_IMAGE'");
  });

  it("runs the compose bundle on the box: backup, upgrade with it, then the stack (M74 T74.9)", () => {
    const script = CI[".stage_deploy"].script.join("\n");
    expect(script).toContain(
      'scp -i ~/.ssh/id_deploy deploy/compose/docker-compose.yml deploy/compose/docker-compose.stage.yml "$STAGE_HOST:$STAGE_PATH/"',
    );
    const order = [
      "pull --quiet",
      "run --rm -T backup",
      "run --rm -T upgrade --backup-file",
      "up -d",
    ];
    const at = order.map((step) => script.indexOf(step));
    expect(
      at.every((index) => index >= 0),
      JSON.stringify(at),
    ).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(script).not.toContain("docker-compose.stage.yml pull");
  });
});

describe("install, upgrade and rollback on the compose bundle (M74 T74.10)", () => {
  const JOBS = ["install_test", "upgrade_test", "rollback_test"] as const;
  const bundle = CI[".bundle_test"];
  const runs = (vars: Record<string, string>, changed?: string[]) =>
    decide(bundle.rules, vars, changed) !== null;

  it("are three jobs of one definition, each driving its own mode", () => {
    for (const name of JOBS) {
      expect(CI[name].extends, name).toBe(".bundle_test");
      expect(CI[name].variables, name).toEqual({ BUNDLE_TEST: name.replace("_test", "") });
    }
    expect(bundle.script).toEqual([
      'node --disable-warning=ExperimentalWarning scripts/ci/bundle-test.ts "$BUNDLE_TEST"',
    ]);
  });

  it("run on a merge request that touches what an install or an upgrade is made of (AC1)", () => {
    for (const path of [
      "prisma/migrations/20261001000000_x/migration.sql",
      "src/data/install.ts",
      "src/cli/upgrade.ts",
      "src/recipes/registry.ts",
      "src/modules/commerce/recipes/shop.recipe.json",
      "src/services/inventory/reference-data.ts",
      "deploy/compose/docker-compose.yml",
      "scripts/ci/smoke.ts",
      "Dockerfile",
      "package-lock.json",
    ]) {
      expect(runs(mergeRequest, [path]), path).toBe(true);
    }
  });

  it("do not run on a merge request that touches none of it", () => {
    for (const path of [
      "docs/install.md",
      "src/routes/admin/system.routes.ts",
      "src/services/inventory/stock.service.ts",
      "test/unit/compose-bundle.test.ts",
      "README.md",
    ]) {
      expect(runs(mergeRequest, [path]), path).toBe(false);
    }
  });

  it("always run on the default branch and on a release tag, and on no other branch push", () => {
    expect(runs(push("main"))).toBe(true);
    expect(runs(tag("v1.2.3"))).toBe(true);
    expect(runs(tag("v1.2.3-rc.1"))).toBe(true);
    expect(runs(push("feature/x"))).toBe(false);
  });

  it("each is its own project on the shared daemon, and cleans up whatever happened (AC6)", () => {
    expect(bundle.variables).toMatchObject({
      GIT_DEPTH: "0",
      COMPOSE_PROJECT_NAME: "qc-$CI_JOB_ID",
    });
    // The docker executor runs `after_script` in a new container from the job's
    // image: on pipeline 7781 the clean-up died with `node: not found`, because
    // only `before_script` had installed it. Node is in the image now (#1306),
    // so neither script installs anything, and the clean-up runs on what the
    // image holds.
    expect(bundle.after_script).toEqual([
      "node --disable-warning=ExperimentalWarning scripts/ci/bundle-test.ts clean",
    ]);
    expect(bundle.before_script.join("\n")).not.toMatch(/apk add/);
    expect(bundle.artifacts).toMatchObject({
      when: "always",
      reports: { junit: "bundle-test-report.xml" },
    });
    expect(bundle.image).toBe("$CI_REGISTRY_IMAGE/ci-docker:1");
  });

  it("run on the two images one job built for the pipeline, and build none themselves (#1299)", () => {
    const image = CI.bundle_image;
    expect(image.extends).toBe(".bundle_test");
    // It waits for its own image and nothing else (#1306), and the three wait
    // for it: its dotenv report is how they learn the names, and `needs:` is
    // what hands a report on.
    expect(image.needs).toEqual(["ci_images"]);
    expect(bundle.needs).toEqual(["bundle_image"]);
    expect(image.artifacts.reports.dotenv).toBe("bundle-images.env");
    // The tags are the PIPELINE's. Under the job's id, as the three name their
    // own stacks, no other job could know what this one built.
    expect(image.variables).toMatchObject({
      BUNDLE_TEST: "images",
      COMPOSE_PROJECT_NAME: "qc-p$CI_PIPELINE_ID",
    });
    // The clean-up is inherited, and the driver's `clean` keeps the images
    // when `BUNDLE_TEST` is `images`: the jobs after this one run on them.
    expect(image.after_script).toBeUndefined();
    const driver = readFileSync(
      join(import.meta.dirname, "../../../scripts/ci/bundle-test.ts"),
      "utf8",
    );
    expect(driver).toMatch(/if \(process\.env\.BUNDLE_TEST !== "images"\) \{\s+for \(const tag of/);
    expect(driver).toContain("BUNDLE_TEST_CURRENT_IMAGE=${current}");
  });

  it("leave no image behind: the pipeline untags its two when its three jobs are done", () => {
    const release = CI.bundle_image_release;
    expect(release.extends).toBe(".bundle_test");
    // After all three, whatever they answered: a failed job's image is as large as a passed one's.
    expect(release.needs).toEqual(
      ["install_test", "upgrade_test", "rollback_test"].map((job) => ({ job, artifacts: false })),
    );
    expect(release.when).toBe("always");
    // The same name `bundle_image` tagged under, so the inherited clean-up
    // untags the same two if the script itself was stopped.
    expect(release.variables).toMatchObject({
      BUNDLE_TEST: "release",
      COMPOSE_PROJECT_NAME: CI.bundle_image.variables.COMPOSE_PROJECT_NAME,
    });
    const driver = readFileSync(
      join(import.meta.dirname, "../../../scripts/ci/bundle-test.ts"),
      "utf8",
    );
    expect(driver).toMatch(/release: releaseJob/);
    // And the sweep's bound, for a pipeline that never reached its release, is
    // hours and not the six it was when nothing else removed an image.
    expect(driver).toMatch(/const STALE_AFTER_SECONDS = 2 \* 60 \* 60;/);
  });

  it("stop at the budget, with the clean-up's time kept inside the job's, and never retry it (AC5)", () => {
    const minutes = (text: string) => Number(/^(\d+)(?:m| minutes)$/.exec(text)?.[1] ?? NaN);
    const script = minutes(bundle.variables.RUNNER_SCRIPT_TIMEOUT!);
    const cleanUp = minutes(bundle.variables.RUNNER_AFTER_SCRIPT_TIMEOUT!);
    // 15 since the three build nothing (#1299). It was 25 while each built its
    // own images: 7.5 minutes a build on pipeline 7781, 24 to 27 for two cold
    // ones on 7919 (docs/performance-budget.md).
    expect(script).toBe(15);
    // The job that builds has the time two cold builds took on 7919, and more.
    const building = minutes(CI.bundle_image.variables.RUNNER_SCRIPT_TIMEOUT!);
    expect(building).toBe(35);
    expect(building + cleanUp).toBeLessThanOrEqual(minutes(CI.bundle_image.timeout));
    // Past the JOB timeout, `after_script` does not run and the stack stays up.
    expect(script + cleanUp).toBeLessThanOrEqual(minutes(bundle.timeout));
    expect(cleanUp).toBeGreaterThanOrEqual(2);
    expect(bundle.retry.when).not.toContain("stuck_or_timeout_failure");
    expect(bundle.retry.when).not.toContain("script_failure");
  });
});
