import { describe, expect, it } from "vitest";
import {
  foldExistingWork,
  isRouteTest,
  reaches,
  SPEC_WALKER_FLOOR,
  urlLiteralsIn,
} from "../../scripts/endpoint-inventory/existing-work.js";

/**
 * What the suite already reaches (2026-09-09).
 *
 * Every bundle section used to assert that none of its endpoints had a test.
 * The sentence was true when the map was cut and printed unchanged for nine
 * milestones; T30.8 acted on it and nearly re-tested three endpoints that were
 * already covered. It is now measured, and this file pins the three rules that
 * stop the measurement from flattering itself — each of which was written after
 * a draft got it wrong, not in anticipation.
 */
describe("urlLiteralsIn — what a test file could be talking to", () => {
  it("finds a path passed to a helper, not only one written as `url:`", () => {
    // The first draft matched `url:` and `.inject(` only, and reported the
    // history endpoints as untouched while two files under test/endpoint/
    // tested them — through a `read(cookie, path)` helper.
    const source = `
      const res = await read(admin.cookie, "/admin/history/setting/probe");
      const other = await read(admin.cookie, \`/admin/history/user/\${subject.id}\`);
    `;
    expect(urlLiteralsIn(source)).toEqual([
      "/admin/history/setting/probe",
      "/admin/history/user/{}",
    ]);
  });

  it("strips comments first — a path in prose is not coverage", () => {
    const source = `
      /** Pairs with GET /admin/labels/{id} — see "/admin/labels/orphan". */
      // await read("/admin/labels/commented-out");
      const res = await read("/admin/labels/real");
    `;
    expect(urlLiteralsIn(source)).toEqual(["/admin/labels/real"]);
  });

  it("drops the query string and the trailing slash", () => {
    expect(urlLiteralsIn(`get("/admin/users?page=2&sort=name")`)).toEqual(["/admin/users"]);
    expect(urlLiteralsIn(`get("/config/")`)).toEqual(["/config"]);
    expect(urlLiteralsIn(`get("/")`)).toEqual(["/"]);
  });

  it("ignores strings that are not paths", () => {
    expect(urlLiteralsIn(`const code = "VALIDATION_FAILED"; const s = "admin/labels";`)).toEqual(
      [],
    );
  });
});

describe("reaches — the asymmetry that keeps it honest", () => {
  it("lets a template parameter stand for a concrete value", () => {
    expect(reaches("/admin/labels/{id}", "/admin/labels/lbl_1")).toBe(true);
    expect(reaches("/admin/labels/{id}", "/admin/labels/{}")).toBe(true);
  });

  it("🔴 does NOT let an interpolation stand for a static segment", () => {
    // A draft treated `{}` as a wildcard on both sides, so a divisions test
    // containing `/${a}/${b}` matched every two-segment endpoint in the system
    // — it reported `GET /me/inbox` as covered by an admin divisions test.
    expect(reaches("/me/inbox", "/{}/{}")).toBe(false);
    expect(reaches("/cart/lines/{productId}", "/{}/{}/{}")).toBe(false);
    expect(reaches("/admin/labels/{id}", "/admin/{}/{}")).toBe(false);
  });

  it("requires the same number of segments", () => {
    expect(reaches("/admin/labels", "/admin/labels/lbl_1")).toBe(false);
    expect(reaches("/admin/labels/{id}", "/admin/labels")).toBe(false);
  });

  it("matches a different endpoint's path not at all", () => {
    expect(reaches("/admin/labels/{id}", "/admin/remarks/rmk_1")).toBe(false);
  });
});

describe("isRouteTest — only a test that drives the app is evidence", () => {
  it("accepts the three directories that inject into a running app", () => {
    expect(isRouteTest("test/endpoint/admin/labels.test.ts")).toBe(true);
    expect(isRouteTest("test/integration/labels-e2e.test.ts")).toBe(true);
    expect(isRouteTest("test/contract/page-payload.contract.test.ts")).toBe(true);
  });

  it("🔴 refuses a unit test — including this file", () => {
    // Written after the gate caught it: the examples in THIS file put
    // `/me/inbox` and `/cart/lines/{productId}` into the coverage map, and two
    // bundle sections changed because the measurement had started counting its
    // own instrument. Dropping every non-route directory costs exactly those
    // two paths out of 570.
    expect(isRouteTest("test/unit/endpoint-existing-work.test.ts")).toBe(false);
    expect(isRouteTest("test/harness/mock-isolation.test.ts")).toBe(false);
    expect(isRouteTest("test/performance/report-query-budget.test.ts")).toBe(false);
  });
});

describe("foldExistingWork", () => {
  const paths = ["/admin/labels", "/admin/labels/{id}", "/me/inbox"];

  it("splits the M30 tree from the rest of the suite", () => {
    const { byPath } = foldExistingWork(paths, [
      { file: "test/endpoint/admin/labels.test.ts", source: `get("/admin/labels")` },
      { file: "test/integration/labels-e2e.test.ts", source: `get("/admin/labels/lbl_1")` },
    ]);
    expect(byPath.get("/admin/labels")).toEqual({
      endpointTests: ["test/endpoint/admin/labels.test.ts"],
      otherTests: [],
    });
    expect(byPath.get("/admin/labels/{id}")).toEqual({
      endpointTests: [],
      otherTests: ["test/integration/labels-e2e.test.ts"],
    });
  });

  it("🔴 ignores a path named by a test that does not drive the app", () => {
    const { byPath } = foldExistingWork(paths, [
      {
        file: "test/unit/endpoint-existing-work.test.ts",
        source: `reaches("/me/inbox", "/me/inbox")`,
      },
    ]);
    expect(byPath.size).toBe(0);
  });

  it("leaves an untouched path out of the map entirely", () => {
    const { byPath } = foldExistingWork(paths, [
      { file: "test/endpoint/admin/labels.test.ts", source: `get("/admin/labels")` },
    ]);
    expect(byPath.has("/me/inbox")).toBe(false);
  });

  it("🔴 discards a file that walks the OpenAPI document", () => {
    // `docs.test.ts` iterates every path in the spec, so its literals name all
    // 748 endpoints. Counted, it would report the whole surface as covered.
    const wide = Array.from({ length: SPEC_WALKER_FLOOR + 1 }, (_, i) => `get("/wide/${i}")`).join(
      "\n",
    );
    const widePaths = Array.from({ length: SPEC_WALKER_FLOOR + 1 }, (_, i) => `/wide/${i}`);
    const { byPath, specWalkers } = foldExistingWork(widePaths, [
      { file: "test/integration/docs.test.ts", source: wide },
    ]);
    expect(specWalkers).toEqual(["test/integration/docs.test.ts"]);
    expect(byPath.size).toBe(0);
  });

  it("keeps a broad but genuine end-to-end test", () => {
    const many = Array.from({ length: SPEC_WALKER_FLOOR - 1 }, (_, i) => `get("/wide/${i}")`).join(
      "\n",
    );
    const manyPaths = Array.from({ length: SPEC_WALKER_FLOOR - 1 }, (_, i) => `/wide/${i}`);
    const { byPath, specWalkers } = foldExistingWork(manyPaths, [
      { file: "test/integration/commerce-rules-e2e.test.ts", source: many },
    ]);
    expect(specWalkers).toEqual([]);
    expect(byPath.size).toBe(SPEC_WALKER_FLOOR - 1);
  });
});
