import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { REPO_ROOT, readSourceWithoutComments } from "./org-scope-predicates.js";
import { functionBlocks } from "./function-blocks.js";

/**
 * A file of records that leaves the building leaves a record behind (#814).
 *
 * 🔴 `GET /admin/users/export` returned every account's id, email, name, role,
 * status, address count and join date and wrote NOTHING to the audit log. The
 * asymmetry inside its own controller is what makes it a defect rather than a
 * gap: every write there records a row, and so does the read of somebody's live
 * sessions — "knowing where somebody is signed in should leave a trace" is the
 * neighbouring test's own sentence. Measured, not inferred: the audit table held
 * zero rows after a successful export.
 *
 * The rule generalises it, because doing one endpoint is how a principle becomes
 * a special case. Every route whose path ENDS in `/export` is a place a file
 * leaves, and each must be classified here with where its record is written.
 *
 * ## Why a pinned registry rather than a derivation
 *
 * A rule that followed the call graph from handler to service would agree with
 * whatever the code does — it would find the audit wherever it was, or fail to
 * follow a layer and report a false offender. Naming the function that records
 * makes a new export route fail as UNCLASSIFIED, which is the only failure mode
 * that reaches somebody adding one.
 */

/** Where each export-shaped route's record is written. */
const EXPORT_ROUTES: { route: string; auditedIn: string; fn: string }[] = [
  {
    // Fixed in #814. The controller records before it sends.
    route: "GET /admin/users/export",
    auditedIn: "src/controllers/user/admin-user.controller.ts",
    fn: "getUsersExport",
  },
  {
    // Fixed in #814, and it was the second one — the issue named only the
    // customers export, and the sweep the rule forced found this one too.
    route: "GET /admin/newsletter/subscribers/export",
    auditedIn: "src/modules/engagement/newsletter/controllers/admin-newsletter.controller.ts",
    fn: "getSubscribersExport",
  },
  {
    // Already audited, and NOT by its controller: it runs a real transfer job
    // inline, so the record is written where every other job's is. Listed with
    // the service named, because "the controller has no audit call" is true of
    // it and is not a finding.
    route: "GET /admin/forms/{id}/submissions/export",
    auditedIn: "src/services/export/export.service.ts",
    fn: "requestExport",
  },
  {
    route: "POST /admin/reports/{key}/export",
    auditedIn: "src/services/reports/report-export.service.ts",
    fn: "requestReportExport",
  },
];

/** Every `METHOD path` in the generated contract whose path ends in `/export`. */
function exportShapedRoutes(): string[] {
  const spec = JSON.parse(readFileSync(join(REPO_ROOT, "docs/endpoints/openapi.json"), "utf8")) as {
    paths: Record<string, Record<string, unknown>>;
  };
  const found: string[] = [];
  for (const [path, operations] of Object.entries(spec.paths)) {
    if (!path.endsWith("/export")) continue;
    for (const method of Object.keys(operations)) {
      if (["get", "post", "put", "patch", "delete"].includes(method)) {
        found.push(`${method.toUpperCase()} ${path}`);
      }
    }
  }
  return found.sort();
}

const AUDIT_CALL = /\brecordAudit\(|\brecordBulkExport\(|\bauditUser\(/;

describe("every export-shaped route is audited (#814)", () => {
  it("classifies every route whose path ends in /export", () => {
    // The generated contract is the population, not a grep over the route
    // files: a path is assembled from a prefix in a module manifest and a
    // suffix in the route module, so the only place the whole string exists is
    // the document the inventory already regenerates and checks.
    expect(exportShapedRoutes()).toEqual(EXPORT_ROUTES.map((r) => r.route).sort());
  });

  it("names a function that actually records", () => {
    const offenders: string[] = [];
    for (const { route, auditedIn, fn } of EXPORT_ROUTES) {
      const block = functionBlocks(readSourceWithoutComments(auditedIn)).find((b) => b.name === fn);
      if (!block) {
        offenders.push(`${route}: ${fn} not found in ${auditedIn}`);
        continue;
      }
      if (!AUDIT_CALL.test(block.source)) offenders.push(`${route}: ${fn} records nothing`);
    }
    expect(offenders).toEqual([]);
  });

  it("reads the source WITHOUT comments, so a mention is not a call", () => {
    // The registry above is satisfied by a regex over a function body, and this
    // file's own prose contains `recordAudit(` several times. A rule that
    // matched a comment would be green for every export anybody had ever
    // written a note about — which is the shape the lane contract keeps
    // recording. `readSourceWithoutComments` is what keeps it honest, and this
    // asserts the stripper is the one being used.
    const stripped = readSourceWithoutComments("src/services/audit/bulk-export-audit.ts");
    expect(stripped).toContain("recordAudit(");
    expect(stripped).not.toContain("transfer.personal_disclosure");
  });
});
