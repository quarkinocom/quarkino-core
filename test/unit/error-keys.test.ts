import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  buildErrorKeys,
  keysOfSource,
  renderMarkdown,
  renderModule,
  type BuildInput,
} from "../../scripts/error-keys/render.js";
import {
  buildModuleErrorKeys,
  moduleFolders,
  seamThrows,
} from "../../scripts/error-keys/modules.js";
import { ERROR_KEY_SEAMS } from "../../src/modules/error-key-seams.js";
import { scanErrorKeys, type ScanResult, type ThrowSite } from "../../scripts/error-keys/scan.js";

/**
 * The list of error keys (M80 T80.6): the scan that reads a key at its throw,
 * and the builder that refuses to write a list it cannot vouch for. The page
 * itself is the gate's `gen:error-keys:check`; this holds the two readers to
 * the shapes this codebase actually throws in, on a tree small enough to read.
 */

const FILES: Record<string, string> = {
  "tsconfig.json": JSON.stringify({
    compilerOptions: { target: "ES2023", module: "NodeNext", strict: true, skipLibCheck: true },
    include: ["src/**/*.ts"],
  }),
  "src/utils/app-error.ts": `
    export const ERROR_CODES = { NOT_FOUND: "NOT_FOUND", CONFLICT: "CONFLICT", INVALID: "INVALID" } as const;
    export interface Init { message?: string; messageKey?: string; details?: unknown; params?: Record<string, string> }
    export class AppError extends Error {
      constructor(
        public statusCode: number, public code: string, message: string,
        public details?: unknown, public messageKey?: string,
      ) { super(message); }
    }
    export class NotFoundError extends AppError {
      constructor(init?: string | Init) {
        const o = typeof init === "string" ? { message: init } : (init ?? {});
        super(404, ERROR_CODES.NOT_FOUND, o.message ?? "Not found.", undefined, o.messageKey);
      }
    }
    export class ConflictError extends AppError {
      constructor(init?: string | Init) {
        const o = typeof init === "string" ? { message: init } : (init ?? {});
        super(409, ERROR_CODES.CONFLICT, o.message ?? "Conflict.", undefined, o.messageKey);
      }
    }
    export class ValidationError extends AppError {
      constructor(fields: Record<string, string>, init?: Init) {
        super(422, ERROR_CODES.INVALID, init?.message ?? "Invalid.", { fields }, init?.messageKey);
      }
    }
  `,
  "src/shapes.ts": `
    import { AppError, ConflictError, ERROR_CODES, NotFoundError, ValidationError } from "./utils/app-error.js";

    export class SoldOutError extends ConflictError {}
    export class FixedError extends ConflictError {
      constructor() { super({ messageKey: "shape.fixed_in_the_class" }); }
    }

    const TABLE = { a: "shape.table_a", b: "shape.table_b" };
    const CONSTANT = "shape.constant";
    type Reason = "shape.union_one" | "shape.union_two";
    interface Sizes { small: string; large: string }
    const SIZES: Sizes = { small: "shape.small", large: "shape.large" };

    function refuse(path: string, messageKey: string): never {
      throw new ValidationError({ [path]: messageKey }, { messageKey });
    }
    function sized(messages: Sizes, bytes: number): { messageKey: string } {
      if (bytes > 10) return { messageKey: messages.large };
      return { messageKey: messages.small };
    }
    function pick(flag: boolean): string | null {
      return flag ? "shape.returned" : null;
    }

    export function all(flag: boolean, reason: Reason, row: keyof typeof TABLE, data: { why: string }) {
      if (flag) throw new NotFoundError({ messageKey: "shape.literal" });
      if (flag) throw new NotFoundError("A sentence, and no key.");
      if (flag) throw new NotFoundError();
      if (flag) throw new ConflictError({ messageKey: flag ? "shape.either" : "shape.or" });
      if (flag) throw new ConflictError({ messageKey: reason });
      if (flag) throw new ConflictError({ messageKey: CONSTANT });
      if (flag) throw new ConflictError({ messageKey: TABLE[row] });
      if (flag) throw new ConflictError(sized(SIZES, 3));
      if (flag) throw new SoldOutError({ messageKey: "shape.subclass" });
      if (flag) throw new FixedError();
      if (flag) throw new AppError(404, ERROR_CODES.NOT_FOUND, "Gone.", undefined, "shape.positional");
      if (flag) refuse("a", "shape.helper_one");
      if (flag) refuse("b", "shape.helper_two");
      const chosen = pick(flag);
      if (chosen) throw new ConflictError({ messageKey: chosen });
      throw new ConflictError({ messageKey: data.why });
    }
  `,
  // The keys a refusal puts on a field (#349), and the ways this code builds the map.
  "src/fields.ts": `
    import { AppError, ConflictError, ERROR_CODES, ValidationError } from "./utils/app-error.js";
    const OWN = { messageKey: "shape.either" };
    const resolveMessage = (key: string) => key + "!";
    function check(input: string[]): { ok: boolean; errors: Record<string, string> } {
      const errors: Record<string, string> = {};
      const refuse = (field: string, key: string) => { errors[field] = key; };
      if (input.length) refuse("a", "shape.field_closure");
      return { ok: false, errors };
    }
    class Named extends ValidationError {}
    class Owed extends AppError {
      constructor(init: { messageKey: string }) {
        super(422, ERROR_CODES.INVALID, "Owed.", { fields: { owed: init.messageKey } }, init.messageKey);
      }
    }
    const detailsOf = (key: string) => ({ fields: { rules: key }, more: 1 });
    const refuse = (details: Record<string, unknown>) => new ConflictError({ messageKey: "shape.either", details });
    export const owed = () => { throw new Owed({ messageKey: "shape.field_owed" }); };
    export const built = () => { throw refuse(detailsOf("shape.field_built")); };
    export const named = () => { throw new Named({ name: "shape.field_named" }, OWN); };
    function fill(into: Record<string, string>) { into.x = "shape.field_filled"; }
    export function fields(flag: boolean, names: string[], data: { why: string }) {
      if (flag) throw new ValidationError({ name: "shape.field_literal" }, OWN);
      if (flag) throw new ValidationError({ name: flag ? "shape.field_yes" : "shape.field_no" }, OWN);
      if (flag) throw new ConflictError({ messageKey: "shape.either", details: { fields: { key: "shape.field_in_details" } } });
      const gathered: Record<string, string> = {};
      for (const name of names) gathered[name] = "shape.field_gathered";
      fill(gathered);
      if (flag) throw new ValidationError(gathered, OWN);
      const { errors } = check(names);
      if (flag) throw new ValidationError(errors, OWN);
      if (flag) throw new ValidationError(Object.fromEntries(names.map((n) => [n, "shape.field_entries"])), OWN);
      if (flag) throw new ValidationError({ name: resolveMessage("shape.rendered") }, OWN);
      if (flag) throw new ValidationError({ name: "A sentence, and no key." }, OWN);
      throw new ValidationError({ name: data.why }, OWN);
    }
  `,
  // A module that is not part of the core (#1381): its folder is outside `src/`.
  "outside/lookups/module.ts": `export const lookups = { id: "lookups" };`,
  "outside/lookups/service.ts": `
    import { ConflictError, NotFoundError } from "../../src/utils/app-error.js";
    export function refusals(flag: boolean, data: { why: string }) {
      if (flag) throw new ConflictError({ messageKey: "lookups.provider_failed" });
      if (flag) throw new NotFoundError({ messageKey: "shape.literal" });
      if (flag) throw new NotFoundError("A sentence, and no key.");
      if (flag) throw new ConflictError({ messageKey: "lookups.no_message" });
      if (flag) throw new ConflictError({ messageKey: "shape.not_the_cores" });
      throw new ConflictError({ messageKey: data.why });
    }
  `,
  "outside/lookups/nested/module.ts": `export const inner = { id: "inner" };`,
  "outside/lookups/service.test.ts": `
    import { NotFoundError } from "../../src/utils/app-error.js";
    export const inATest = () => { throw new NotFoundError({ messageKey: "lookups.only_in_a_test" }); };
  `,
  "outside/plain/helper.ts": `export const nothing = 1;`,
  "src/shapes.test.ts": `
    import { NotFoundError } from "./utils/app-error.js";
    export const inATest = () => { throw new NotFoundError({ messageKey: "shape.only_in_a_test" }); };
  `,
};

let repo: string;
let scan: ScanResult;

beforeAll(() => {
  repo = mkdtempSync(join(tmpdir(), "error-keys-"));
  for (const [path, source] of Object.entries(FILES)) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), source);
  }
  scan = scanErrorKeys(repo);
}, 60_000);
afterAll(() => rmSync(repo, { recursive: true, force: true }));

const keysAt = (text: string): ThrowSite => {
  const line = FILES["src/shapes.ts"]!.split("\n").findIndex((row) => row.includes(text)) + 1;
  const site = scan.sites.find((at) => at.file === "src/shapes.ts" && at.line === line);
  if (!site) throw new Error(`no site on the line containing: ${text}`);
  return site;
};

describe("the scan reads a key where it is thrown", () => {
  it.each([
    ['messageKey: "shape.literal"', ["shape.literal"]],
    ['flag ? "shape.either" : "shape.or"', ["shape.either", "shape.or"]],
    ["messageKey: reason", ["shape.union_one", "shape.union_two"]],
    ["messageKey: CONSTANT", ["shape.constant"]],
    ["messageKey: TABLE[row]", ["shape.table_a", "shape.table_b"]],
    ["sized(SIZES, 3)", ["shape.large", "shape.small"]],
    ['"shape.positional"', ["shape.positional"]],
    ["messageKey: chosen", ["shape.returned"]],
    ['super({ messageKey: "shape.fixed_in_the_class" })', ["shape.fixed_in_the_class"]],
  ])("%s", (text, keys) => {
    expect([...(keysAt(text).keys ?? ["(unread)"])].sort()).toEqual(keys);
  });

  it("follows a key through a helper's parameter to every call that passes one", () => {
    const site = keysAt("throw new ValidationError({ [path]: messageKey }, { messageKey })");
    expect([...(site.keys ?? [])].sort()).toEqual(["shape.helper_one", "shape.helper_two"]);
    expect(site).toMatchObject({ status: 422, code: "INVALID", className: "ValidationError" });
  });

  it("answers [] for a site that names no key, and null for one it cannot read", () => {
    expect(keysAt('new NotFoundError("A sentence, and no key.")').keys).toEqual([]);
    expect(keysAt("throw new NotFoundError();").keys).toEqual([]);
    const unread = keysAt("messageKey: data.why");
    expect(unread.keys).toBeNull();
    expect(unread.expression).toBe("data.why");
  });

  it("takes a subclass's status and code from the class that sets them", () => {
    expect(keysAt('"shape.subclass"')).toMatchObject({
      className: "SoldOutError",
      status: 409,
      code: "CONFLICT",
    });
    expect(scan.classes).toContainEqual({ name: "SoldOutError", status: 409, code: "CONFLICT" });
  });

  describe("on a field (#349)", () => {
    const fieldsAt = (text: string): ThrowSite => {
      const line = FILES["src/fields.ts"]!.split("\n").findIndex((row) => row.includes(text)) + 1;
      const site = scan.sites.find((at) => at.file === "src/fields.ts" && at.line === line);
      if (!site) throw new Error(`no site on the line containing: ${text}`);
      return site;
    };

    it.each([
      ['{ name: "shape.field_literal" }', ["shape.field_literal"]],
      ['flag ? "shape.field_yes"', ["shape.field_no", "shape.field_yes"]],
      ["shape.field_in_details", ["shape.field_in_details"]],
      ["ValidationError(gathered", ["shape.field_filled", "shape.field_gathered"]],
      ["ValidationError(errors", ["shape.field_closure"]],
      ["Object.fromEntries", ["shape.field_entries"]],
      ["new Named(", ["shape.field_named"]],
      ['super(422, ERROR_CODES.INVALID, "Owed."', ["shape.field_owed"]],
      ['"shape.either", details }', ["shape.field_built"]],
      ['resolveMessage("shape.rendered")', []],
    ])("%s", (text, keys) => {
      expect(fieldsAt(text)).toMatchObject({ fieldKeys: keys, fieldsUnread: [] });
    });

    it("names a value it cannot read", () => {
      expect(fieldsAt("name: data.why").fieldsUnread).toEqual(["data.why"]);
    });
  });

  it("reads no test file", () => {
    expect(scan.sites.some((site) => site.file.endsWith(".test.ts"))).toBe(false);
    expect(scan.sites.flatMap((site) => site.keys ?? [])).not.toContain("shape.only_in_a_test");
  });
});

describe("the list is built only when it can be vouched for", () => {
  const registered = () =>
    new Set(
      scan.sites
        .flatMap((site) => [...(site.keys ?? []), ...(site.fieldKeys ?? [])])
        .concat(["shape.declared_one", "shape.declared_two", "shape.prefixed_x"]),
    );
  const input = (over: Partial<BuildInput> = {}): BuildInput => ({
    repo,
    scan,
    declared: [
      {
        file: "src/shapes.ts",
        expression: "data.why",
        from: [{ keys: ["shape.declared_one"] }],
        why: "a fixture",
      },
    ],
    defaults: {
      NOT_FOUND: "error.not_found",
      CONFLICT: "error.conflict",
      INVALID: "error.invalid",
      INTERNAL: "error.internal",
    },
    defaultNamespace: "error",
    handler: [{ key: "error.internal", status: 500, code: "INTERNAL" }],
    registered: registered(),
    owners: new Map([["shape", "kernel"]]),
    ...over,
  });

  it("lists each key once, with every status and code it arrives with", () => {
    const { rows, problems } = buildErrorKeys(input());
    expect(problems).toEqual([]);
    const keys = rows.map((row) => row.key);
    expect(keys).toEqual([...keys].sort());
    expect(new Set(keys).size).toBe(keys.length);
    expect(rows.find((row) => row.key === "shape.literal")).toEqual({
      key: "shape.literal",
      unit: "kernel",
      statuses: [404],
      codes: ["NOT_FOUND"],
    });
    // A site that names no key answers with its class's default, and only a
    // class that has such a site is listed: nothing throws a bare ValidationError.
    expect(keys).toContain("error.not_found");
    expect(keys).not.toContain("error.invalid");
    expect(keys).toContain("shape.declared_one");
    expect(renderMarkdown(rows)).toContain("| `shape.literal`");
  });

  it("lists a key sent on a field, marked, and keeps it out of the document's list (#349)", () => {
    const { rows, problems } = buildErrorKeys(
      input({ handlerFields: [{ key: "shape.literal", status: 422, code: "INVALID" }] }),
    );
    expect(problems).toEqual([]);
    const row = (key: string) => rows.find((each) => each.key === key);
    expect(row("shape.field_literal")).toEqual({
      key: "shape.field_literal",
      unit: "kernel",
      statuses: [422],
      codes: ["INVALID"],
      in: ["field"],
    });
    expect(row("shape.literal")?.in).toEqual(["key", "field"]);
    expect(row("shape.constant")).not.toHaveProperty("in");
    expect(rows.map((each) => each.key)).not.toContain("A sentence, and no key.");
    expect(renderModule(rows)).toContain('"shape.literal"');
    expect(renderModule(rows)).not.toContain("shape.field_literal");
    expect(renderMarkdown(rows)).toMatch(/`shape\.field_literal` \| 422 \| `INVALID` \| field \|/);
  });

  it("🔴 refuses a field it cannot read, a field key with no message, and a stale declaration", () => {
    const at = { file: "src/fields.ts", why: "a fixture" };
    const read = { ...at, expression: "data.why", from: [{ keys: ["shape.declared_two"] }] };
    const good = buildErrorKeys(input({ fieldsDeclared: [read] }));
    expect(good.problems).toEqual([]);
    expect(good.rows.find((row) => row.key === "shape.declared_two")?.in).toEqual(["field"]);
    expect(buildErrorKeys(input({ fieldsDeclared: [] })).problems.join("\n")).toMatch(
      /^src\/fields\.ts:\d+: .*sends `data\.why` on a field/,
    );
    const stale = { ...at, expression: "gone.away", from: [{ keys: [] }] };
    expect(buildErrorKeys(input({ fieldsDeclared: [read, stale] })).problems.join("\n")).toMatch(
      /names the field value `gone\.away`/,
    );
    const unregistered = registered();
    unregistered.delete("shape.field_literal");
    expect(buildErrorKeys(input({ registered: unregistered })).problems.join("\n")).toMatch(
      /"shape\.field_literal" has no message/,
    );
  });

  it("🔴 refuses a site whose key it cannot read and nobody declared, and names it", () => {
    const { problems } = buildErrorKeys(input({ declared: [] }));
    expect(problems, problems.join("\n")).toHaveLength(1);
    expect(problems[0]).toMatch(/^src\/shapes\.ts:\d+: .*`data\.why`/);
  });

  it("🔴 refuses a declaration that matches no unreadable site", () => {
    const { problems } = buildErrorKeys(
      input({
        declared: [
          ...input().declared,
          { file: "src/shapes.ts", expression: "gone.away", from: [{ keys: [] }], why: "stale" },
        ],
      }),
    );
    expect(problems.join("\n")).toMatch(/names `gone\.away` in src\/shapes\.ts/);
  });

  it("🔴 refuses a key with no message, a sentence thrown as a key, and a squatter on `error.`", () => {
    const unregistered = registered();
    unregistered.delete("shape.literal");
    expect(buildErrorKeys(input({ registered: unregistered })).problems.join("\n")).toMatch(
      /"shape\.literal" has no message/,
    );

    const sentence: ThrowSite = { ...keysAt('"shape.literal"'), keys: ["the id set must match"] };
    expect(
      buildErrorKeys(input({ scan: { ...scan, sites: [...scan.sites, sentence] } })).problems.join(
        "\n",
      ),
    ).toMatch(/"the id set must match" is not a key/);

    const squatter: ThrowSite = { ...keysAt('"shape.literal"'), keys: ["error.made_up"] };
    expect(
      buildErrorKeys(input({ scan: { ...scan, sites: [...scan.sites, squatter] } })).problems.join(
        "\n",
      ),
    ).toMatch(/"error\.made_up" is in the `error\.` namespace, which is reserved/);
  });

  it("reads a declared source four ways, and says when one is empty", () => {
    const at = { repo, registered: registered() };
    expect(keysOfSource({ keys: ["a.b"] }, at)).toEqual({ keys: ["a.b"] });
    expect(keysOfSource({ prefix: "shape.prefixed_" }, at).keys).toEqual(["shape.prefixed_x"]);
    expect(keysOfSource({ prefix: "nothing." }, at).problem).toMatch(/no registered message/);
    expect(keysOfSource({ property: "messageKey", under: ["src/shapes.ts"] }, at).keys).toContain(
      "shape.literal",
    );
    expect(keysOfSource({ call: "nothing", under: ["src/shapes.ts"] }, at).problem).toMatch(
      /no `nothing\("…"\)` is written/,
    );
    expect(keysOfSource({ call: "resolveMessage", under: ["src/fields.ts"] }, at).keys).toEqual([
      "shape.rendered",
    ]);
    // The test file beside it is not read: its key is never thrown by the app.
    expect(keysOfSource({ property: "messageKey", under: ["src"] }, at).keys).not.toContain(
      "shape.only_in_a_test",
    );
    expect(keysOfSource({ property: "reasonKey", under: ["src"] }, at).problem).toMatch(
      /no `reasonKey: "…"` is written/,
    );
  });
});

describe("the committed list", () => {
  /** Every `new ValidationError({ field: "a.key" })` in the core, read without the scan. */
  const thrownOnAField = (): Map<string, string> => {
    const root = join(import.meta.dirname, "../..");
    const found = new Map<string, string>();
    for (const name of readdirSync(join(root, "src"), { recursive: true, encoding: "utf8" })) {
      if (!name.endsWith(".ts") || name.endsWith(".test.ts") || name.startsWith("projects/")) {
        continue;
      }
      const source = readFileSync(join(root, "src", name), "utf8");
      for (const [, key] of source.matchAll(
        /new ValidationError\(\s*\{\s*(?:\w+|"[^"]+"|\[[^\]]+\]):\s*"([a-z_]+(?:\.[a-z0-9_]+)+)"/g,
      )) {
        found.set(key!, `src/${name}`);
      }
    }
    return found;
  };

  it("🔴 holds every key thrown on a field in the source (#349)", () => {
    const { keys } = JSON.parse(
      readFileSync(join(import.meta.dirname, "../../docs/endpoints/error-keys.json"), "utf8"),
    ) as { keys: { key: string; in?: string[] }[] };
    const onAField = new Set(keys.filter((row) => row.in?.includes("field")).map((row) => row.key));
    const thrown = thrownOnAField();
    // The reader reads: the refusals of an IP block are among what it finds.
    expect(thrown.size).toBeGreaterThan(150);
    expect([...thrown.keys()]).toContain("ip_block.target_exactly_one");
    expect([...thrown].filter(([key]) => !onAField.has(key))).toEqual([]);
  });
});

describe("a module outside the core has a list of its own (#1381)", () => {
  const FOLDER = "outside/lookups";
  let wide: ScanResult;
  beforeAll(() => {
    wide = scanErrorKeys(repo, [FOLDER]);
  }, 60_000);

  const defaults = { NOT_FOUND: "error.not_found", CONFLICT: "error.conflict" };
  /** The core's list, as `buildErrorKeys` would hand it over: one key the module also throws. */
  const core = [
    { key: "error.not_found", unit: "kernel", statuses: [404], codes: ["NOT_FOUND"] },
    { key: "shape.literal", unit: "kernel", statuses: [404], codes: ["NOT_FOUND"] },
  ];
  const build = (messages: string[]) =>
    buildModuleErrorKeys({
      repo,
      folder: FOLDER,
      unit: "lookups",
      messages: new Set(messages),
      scan: wide,
      core,
      coreRegistered: new Set(["shape.literal", "shape.not_the_cores"]),
      coreOwners: new Map([["shape", "kernel"]]),
      defaults,
      defaultNamespace: "error",
    });

  it("finds a module by its module.ts, and takes the folder whole", () => {
    // `nested/` is inside a module's folder and `plain/` holds no module.ts.
    expect(moduleFolders(repo, ["outside", "src/projects"])).toEqual([FOLDER]);
  });

  it("the scan reads a folder outside src only when it is named, and the core's sites either way", () => {
    const inFolder = (result: ScanResult) =>
      result.sites.filter((site) => site.file.startsWith(`${FOLDER}/`));
    expect(inFolder(scan)).toEqual([]);
    expect(inFolder(wide)).toHaveLength(6);
    expect(wide.sites.filter((site) => site.file.startsWith("src/"))).toEqual(scan.sites);
    expect(wide.sites.flatMap((site) => site.keys ?? [])).not.toContain("lookups.only_in_a_test");
  });

  it("lists what the module throws and the core's list does not have", () => {
    const { rows } = build(["lookups.provider_failed", "lookups.no_message"]);
    // `shape.literal` and the default key of the unkeyed 404 are the core's,
    // published already; the module's list is the rest.
    expect(rows).toEqual([
      { key: "lookups.no_message", unit: "lookups", statuses: [409], codes: ["CONFLICT"] },
      { key: "lookups.provider_failed", unit: "lookups", statuses: [409], codes: ["CONFLICT"] },
    ]);
  });

  it("🔴 refuses a key with no message, another unit's unlisted key, and a site it cannot read", () => {
    const { rows, problems } = build(["lookups.provider_failed"]);
    expect(rows.map((row) => row.key)).toEqual(["lookups.provider_failed"]);
    expect(problems).toHaveLength(3);
    expect(problems.find((problem) => problem.includes('"lookups.no_message"'))).toMatch(
      /has no message/,
    );
    expect(problems.find((problem) => problem.includes('"shape.not_the_cores"'))).toMatch(
      /in a namespace of "kernel", and the core's list does not have it/,
    );
    const unread = problems.find((problem) => problem.includes("`data.why`"))!;
    expect(unread).toContain("a module outside the core has no list of declared sites");
    expect(unread).not.toContain("declared.ts");
  });

  describe("a key the module hands the core as data, declared by seam (#1419)", () => {
    const seams = new Map([["commerce.cartLine.validate", [{ status: 422, code: "INVALID" }]]]);
    const declare = (messages: string[], declared: Record<string, string[]>) =>
      buildModuleErrorKeys({
        repo,
        folder: FOLDER,
        unit: "lookups",
        messages: new Set(messages),
        scan: wide,
        core,
        coreRegistered: new Set(["shape.literal", "shape.not_the_cores"]),
        coreOwners: new Map([["shape", "kernel"]]),
        defaults,
        defaultNamespace: "error",
        declared,
        seams,
      });
    const own = ["lookups.provider_failed", "lookups.no_message"];

    it("lists it with the status and code the core's site throws it with", () => {
      const { rows } = declare([...own, "lookups.one_per_cart"], {
        "commerce.cartLine.validate": ["lookups.one_per_cart"],
      });
      expect(rows).toContainEqual({
        key: "lookups.one_per_cart",
        unit: "lookups",
        statuses: [422],
        codes: ["INVALID"],
      });
    });

    it("🔴 refuses one with no message in the module's catalogues, and names it", () => {
      const { rows, problems } = declare(own, {
        "commerce.cartLine.validate": ["lookups.one_per_cart"],
      });
      expect(rows.map((row) => row.key)).not.toContain("lookups.one_per_cart");
      expect(problems.find((problem) => problem.includes('"lookups.one_per_cart"'))).toMatch(
        /^outside\/lookups\/error-keys\.declared\.ts:1: .* has no message/,
      );
    });

    it("🔴 refuses another unit's key, and a seam the core does not have", () => {
      const { problems } = declare(own, {
        "commerce.cartLine.validate": ["shape.not_the_cores"],
        "commerce.nowhere": ["lookups.provider_failed"],
      });
      expect(problems.find((problem) => problem.includes('"shape.not_the_cores"'))).toMatch(
        /in a namespace of "kernel"/,
      );
      expect(problems.find((problem) => problem.includes('"commerce.nowhere"'))).toMatch(
        /is not a seam the core throws a module's key at\. The seams: commerce\.cartLine\.validate\./,
      );
    });
  });

  it("a seam takes its status and code from the declared sites that name it, and every seam has one", () => {
    // `data.why` in `src/shapes.ts` is the only site the scan cannot read.
    const site = scan.sites.find((at) => at.expression === "data.why")!;
    const declared = [
      {
        file: site.file,
        expression: "data.why",
        from: [{ keys: [] }],
        seam: "tooManyRequests" as const,
        why: "a fixture",
      },
    ];
    const { seams, problems } = seamThrows(declared, scan);
    expect(seams.get("tooManyRequests")).toEqual([{ status: 409, code: "CONFLICT" }]);
    // The other seams are named by nothing in this tree, and each is refused by name.
    expect(problems).toHaveLength(ERROR_KEY_SEAMS.length - 1);
    expect(problems.join("\n")).toContain('names the seam "commerce.cartLine.validate"');
  });

  it("reads nothing of another folder: a module's list is its own folder's", () => {
    const elsewhere = buildModuleErrorKeys({
      repo,
      folder: "outside/plain",
      unit: "plain",
      messages: new Set(),
      scan: wide,
      core,
      coreRegistered: new Set(),
      coreOwners: new Map(),
      defaults,
      defaultNamespace: "error",
    });
    expect(elsewhere).toEqual({ rows: [], problems: [] });
  });
});

describe("the core's list leaves a project's calls out (#1453)", () => {
  // A core helper that throws the key it is handed, and a project that hands
  // it one: what `tooManyRequests` and a fork's module are. Read with the
  // project, the helper's site answers the project's key, as if the core threw
  // it; read without, it is a site the core cannot read, which `declared.ts`
  // speaks for.
  let fork: string;
  beforeAll(() => {
    fork = mkdtempSync(join(tmpdir(), "error-keys-fork-"));
    const files: Record<string, string> = {
      "tsconfig.json": FILES["tsconfig.json"]!,
      "src/utils/app-error.ts": FILES["src/utils/app-error.ts"]!,
      "src/limits.ts": `
        import { ConflictError } from "./utils/app-error.js";
        export function tooMany(messageKey: string): ConflictError {
          return new ConflictError({ messageKey });
        }
      `,
      "src/projects/acme/lookups/service.ts": `
        import { tooMany } from "../../../limits.js";
        export function start(): never { throw tooMany("acme.too_many"); }
      `,
    };
    for (const [path, source] of Object.entries(files)) {
      mkdirSync(dirname(join(fork, path)), { recursive: true });
      writeFileSync(join(fork, path), source);
    }
  });
  afterAll(() => rmSync(fork, { recursive: true, force: true }));

  const helperSite = (result: ScanResult) => result.sites.find((s) => s.file === "src/limits.ts");

  it("🔴 reads the project's literal into the core's site when the project is in the program", () => {
    expect(helperSite(scanErrorKeys(fork))?.keys).toEqual(["acme.too_many"]);
  });

  it("does not, when src/projects is left out: the site is unread, and no project file is read", () => {
    const core = scanErrorKeys(fork, [], ["src/projects"]);
    expect(helperSite(core)?.keys).toBeNull();
    expect(core.sites.some((site) => site.file.startsWith("src/projects/"))).toBe(false);
  });
}, 60_000);
