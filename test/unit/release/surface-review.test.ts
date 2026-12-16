import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { API_CONTRACT_VERSION } from "../../../src/plugins/swagger.plugin.js";
import { CLI, ENV, EXPERIMENTAL_ENDPOINTS } from "../../../scripts/release/surface/marks.js";
import {
  BEGIN,
  END,
  inventoryAreas,
  operationsOf,
  problems,
  readSurface,
  REPO,
  REVIEW,
  rewritten,
  type Surface,
} from "../../../scripts/release/surface/review.js";

/**
 * The 1.0 surface review (M75 T75.1 AC1, AC2): every operation, env variable
 * and command has a stability mark, the counts agree with `INVENTORY.md` and
 * `env.schema.ts`, an experimental operation carries `x-stability` in the
 * OpenAPI document, and the page's tables are what `npm run gen:surface` writes.
 */

let surface: Surface;
beforeAll(() => {
  surface = readSurface();
});

describe("the surface and its marks agree (AC1)", () => {
  it("reads a surface of the size the product has, before any verdict", () => {
    // A reader that matched nothing would make every comparison below pass.
    expect(surface.operations.length).toBeGreaterThan(700);
    expect([...surface.inventory.values()].reduce((a, b) => a + b, 0)).toBe(
      surface.operations.length,
    );
    expect(surface.env).toContain("DATABASE_URL");
    expect(surface.cli).toContain("upgrade");
    expect(surface.features.length).toBeGreaterThan(20);
    expect(surface.settings.length).toBeGreaterThan(50);
    expect(surface.recipe.kinds).toContain("entry");
  });

  it("finds nothing unmarked, nothing marked that does not exist, and the inventory's counts", () => {
    expect(problems(surface)).toEqual([]);
    expect(Object.keys(ENV).sort()).toEqual([...surface.env].sort());
    expect(Object.keys(CLI).sort()).toEqual([...surface.cli].sort());
  });

  it("names each kind of disagreement", () => {
    const [first, ...rest] = surface.operations;
    const broken: Surface = {
      ...surface,
      operations: [
        { ...first!, experimental: true },
        ...rest.filter((op) => op.id !== "GET /admin/assist/actions"),
      ],
      env: [...surface.env.filter((name) => name !== "PORT"), "BRAND_NEW"],
      cli: [...surface.cli, "explode"],
      features: surface.features.filter((feature) => feature.key !== "image_description"),
    };
    const found = problems(broken);
    expect(found).toEqual(
      expect.arrayContaining([
        `${first!.id} carries x-stability in the spec and the review gives no reason`,
        "GET /admin/assist/actions is experimental in the review and carries no x-stability in the spec",
        "area admin-assist: the spec has 3 operation(s) and INVENTORY.md 4",
        "env variable BRAND_NEW has no mark",
        "env variable PORT is marked and does not exist",
        "CLI command explode has no mark",
        "feature image_description is marked experimental and does not exist",
      ]),
    );
    expect(found).toHaveLength(7);
  });
});

describe("an experimental operation carries the mark in the document (AC2)", () => {
  it("x-stability sits on exactly the operations the review names, set by their routes", () => {
    const spec = JSON.parse(readFileSync(join(REPO, "docs/endpoints/openapi.json"), "utf8"));
    const carrying = operationsOf(spec)
      .filter((op) => op.experimental)
      .map((op) => op.id);
    expect(carrying.sort()).toEqual(Object.keys(EXPERIMENTAL_ENDPOINTS).sort());
    expect(carrying.length).toBeGreaterThan(0);
  });

  it("reads the mark and the area off a document, and the inventory's rows by area", () => {
    expect(
      operationsOf({
        paths: {
          "/a": {
            get: { tags: ["one"], "x-stability": "experimental" },
            post: { tags: ["one"] },
            parameters: [],
          },
        },
      }),
    ).toEqual([
      { id: "GET /a", area: "one", experimental: true },
      { id: "POST /a", area: "one", experimental: false },
    ]);
    expect(
      inventoryAreas(
        "| ID | Method | Path | Area |\n| --- | --- | --- | --- |\n" +
          "| GET /a | GET | /a | one | public |\n| POST /a | POST | /a | one | public |\n| GET /b | GET | /b | two | public |\n",
      ),
    ).toEqual(
      new Map([
        ["one", 2],
        ["two", 1],
      ]),
    );
  });
});

describe("the document's own version (#1353)", () => {
  it("is the contract's major line, not a build number", () => {
    const spec = JSON.parse(readFileSync(join(REPO, "docs/endpoints/openapi.json"), "utf8")) as {
      info: { version: string };
    };
    expect(spec.info.version).toBe(API_CONTRACT_VERSION);
    expect(API_CONTRACT_VERSION).toMatch(/^[1-9]\d*\.0\.0$/);
  });
});

describe("docs/releases/1.0-surface-review.md", () => {
  it("carries the tables `npm run gen:surface` writes", async () => {
    const page = readFileSync(REVIEW, "utf8");
    expect(page).toContain(BEGIN);
    expect(page).toContain(END);
    expect(
      (await rewritten(page, surface)) === page,
      "the review's tables are stale: run `npm run gen:surface`",
    ).toBe(true);
  });
});
