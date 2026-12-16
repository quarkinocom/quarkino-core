import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  documentProblems,
  NULLABLE_RULE,
} from "../../scripts/endpoint-inventory/document-rules.js";
import {
  operationsOf,
  PROJECT_DOCUMENT,
  renderInstanceDocument,
  staleOperations,
} from "../../scripts/project/openapi.js";
import { PROJECT_MODULES } from "../../src/projects/index.js";
import { meteredLookupModule } from "../fixtures/modules/metered-lookup/module.js";

/**
 * A project's own API document (M82 T82.3, D82.3): the whole document of the
 * instance it deploys, rendered as the core renders its own and held to the
 * same rules, so that a merge request's `spec:diff` and a front end's client
 * have something of the project's to read.
 *
 * Composed here with the reference module in memory, as a fork composes its
 * own; the command itself, run in a fork, is the proof's
 * (`scripts/project/prove-gate.ts`). Asserted on the document's operations,
 * not its bytes.
 */

const ROOT = process.cwd();

describe("the document of an instance the project file describes", () => {
  let document: {
    paths: Record<string, Record<string, unknown>>;
    servers: unknown;
    "x-error-keys": string[];
    info: { version: string };
  };
  let text: string;
  beforeAll(async () => {
    text = await renderInstanceDocument(["wallet", meteredLookupModule]);
    document = JSON.parse(text) as typeof document;
  }, 60_000);

  it("holds the project's routes and the core's of the modules named, and no other module's (AC1)", () => {
    const operations = [...operationsOf(document).keys()];
    expect(operations).toEqual(
      expect.arrayContaining(["POST /me/lookups/", "GET /admin/lookups/", "GET /auth/me"]),
    );
    // The wallet is named; commerce and content are not.
    expect(operations.some((operation) => operation.includes("/me/wallets"))).toBe(true);
    expect(operations.some((operation) => / \/admin\/products/.test(operation))).toBe(false);
    expect(operations.some((operation) => / \/admin\/content-types/.test(operation))).toBe(false);
  });

  it("keeps every rule a committed document keeps", async () => {
    expect(await documentProblems(document)).toEqual([]);
  });

  it("lists the project's error keys beside the core's (AC6)", () => {
    expect(document["x-error-keys"]).toEqual(
      expect.arrayContaining(["metered_lookup.provider_failed", "error.not_found"]),
    );
  });

  it("🔒 carries no secret and no setting value: placeholders, and a placeholder server (AC7)", () => {
    for (const name of ["JWT_SECRET", "COOKIE_SECRET", "ENCRYPTION_KEY", "OTP_PEPPER"]) {
      const value = process.env[name];
      if (value && value.length >= 8) expect(text.includes(value), name).toBe(false);
    }
    expect(document.servers).toEqual([expect.objectContaining({ url: "{baseUrl}" })]);
  });

  it("states the contract's version, as the core's document does (#1353)", () => {
    const core = JSON.parse(
      readFileSync(join(ROOT, "docs/endpoints/openapi.json"), "utf8"),
    ) as typeof document;
    expect(document.info.version).toBe(core.info.version);
  });
});

describe("a stale document names what changed (AC3)", () => {
  const doc = (paths: Record<string, Record<string, unknown>>) => ({ openapi: "3.1.0", paths });
  it("names each operation added, changed or removed", () => {
    const before = doc({
      "/me/lookups": { get: { operationId: "listLookups" }, post: { operationId: "startLookup" } },
      "/me/old": { delete: { operationId: "dropOld" } },
    });
    const after = doc({
      "/me/lookups": {
        get: { operationId: "listLookups", summary: "now with a summary" },
        post: { operationId: "startLookup" },
        parameters: [],
      },
      "/me/new": { get: { operationId: "readNew" } },
    });
    expect(staleOperations(before, after)).toEqual([
      "changed: GET /me/lookups",
      "added: GET /me/new",
      "removed: DELETE /me/old",
    ]);
    expect(staleOperations(after, after)).toEqual([]);
  });
});

describe("the rules every committed document keeps", () => {
  it("🔴 refuses a schema with `nullable`, in the words the core's test uses (AC4)", async () => {
    const planted = {
      openapi: "3.1.0",
      info: { title: "t", version: "1.0.0" },
      paths: {
        "/me/lookups": {
          get: {
            operationId: "listLookups",
            responses: {
              200: {
                description: "ok",
                content: {
                  "application/json": {
                    schema: {
                      type: "object",
                      properties: { note: { type: "string", nullable: true } },
                    },
                  },
                },
              },
            },
          },
        },
      },
    };
    const problems = await documentProblems(planted);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(NULLABLE_RULE);
    expect(problems[0]).toMatch(/^\$\.\/me\/lookups\.get\.responses\.200/);
    expect(await documentProblems({ ...planted, openapi: "3.0.3" })).toEqual(
      expect.arrayContaining(["declares openapi 3.0.3, not 3.1.0"]),
    );
  });
});

describe("the command in the core's own checkout (AC2)", () => {
  // A fork runs this file in its gate, where the command is meant to work:
  // the refusal is the core's, which ships no project and no project file.
  it.skipIf(PROJECT_MODULES.length > 0)(
    "refuses, and writes nothing",
    () => {
      const ran = spawnSync(join(ROOT, "node_modules/.bin/tsx"), ["scripts/project/openapi.ts"], {
        cwd: ROOT,
        encoding: "utf8",
      });
      expect(ran.status).toBe(2);
      expect(ran.stderr).toContain("project:openapi: no projects/project.json");
      expect(existsSync(join(ROOT, PROJECT_DOCUMENT))).toBe(false);
    },
    30_000,
  );
});

describe("spec:diff on the project's document (AC5)", () => {
  // The core's own comparison, pointed at the project's file: two commits of
  // it in a scratch repository, the second dropping a field of a 200.
  let repo: string;
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.test", ...args], {
      cwd: repo,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  const withField = (fields: Record<string, unknown>) => ({
    openapi: "3.1.0",
    info: { title: "trial", version: "1.0.0" },
    paths: {
      "/me/trial-lookups/{id}": {
        get: {
          operationId: "getTrialLookup",
          responses: {
            200: {
              description: "ok",
              content: {
                "application/json": {
                  schema: { type: "object", required: Object.keys(fields), properties: fields },
                },
              },
            },
          },
        },
      },
    },
  });
  let base: string;
  beforeAll(() => {
    repo = mkdtempSync(join(tmpdir(), "project-spec-diff-"));
    git("init", "--quiet");
    mkdirSync(join(repo, "docs/projects"), { recursive: true });
    const file = join(repo, PROJECT_DOCUMENT);
    writeFileSync(
      file,
      JSON.stringify(withField({ id: { type: "string" }, answer: { type: "string" } })),
    );
    git("add", PROJECT_DOCUMENT);
    git("commit", "--quiet", "-m", "the document");
    base = git("rev-parse", "HEAD");
    writeFileSync(file, JSON.stringify(withField({ id: { type: "string" } })));
  });
  afterAll(() => rmSync(repo, { recursive: true, force: true }));

  const diff = (...extra: string[]) =>
    // tsx from this checkout: the scratch repository has no node_modules.
    spawnSync(
      join(ROOT, "node_modules/.bin/tsx"),
      [
        join(ROOT, "scripts/spec-diff/run.ts"),
        "--file",
        PROJECT_DOCUMENT,
        "--base",
        base,
        ...extra,
      ],
      { cwd: repo, encoding: "utf8" },
    );

  it("🔴 refuses a branch that removes a field from a project route's 200, naming the operation", () => {
    const ran = diff();
    expect(ran.status).not.toBe(0);
    expect(`${ran.stdout}${ran.stderr}`).toContain("/me/trial-lookups/{id}");
  });

  it("passes it with the breaking-change label, and says why", () => {
    const ran = diff("--accepted-by=breaking-change");
    expect(ran.status).toBe(0);
    expect(`${ran.stdout}${ran.stderr}`).toMatch(/breaking-change/);
  });
}, 30_000);
