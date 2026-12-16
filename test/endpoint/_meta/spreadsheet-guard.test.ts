import { describe, expect, it } from "vitest";
import { REPO_ROOT, readSourceWithoutComments, sourceFiles } from "./org-scope-predicates.js";

/**
 * A file that leaves the building is written by a writer that guards (#955).
 *
 * 🔴 There were two CSV writers and only one of them neutralised formulas.
 * `src/lib/spreadsheet/formula-guard.ts` states the threat model — a spreadsheet
 * treats a cell beginning `=`, `+`, `-` or `@` as a formula, so a customer whose
 * name is `=cmd|'/c calc'!A0` attacks whoever opens the export, not the site —
 * and `src/utils/csv.ts` held a second, older builder that did RFC-4180 quoting
 * and nothing else. Both admin exports that predate M42 used the second one, and
 * one of them is `GET /admin/users/export`: every account in the instance, with
 * names the customers typed themselves.
 *
 * The fix was not to call the guard from the second builder. It was to leave
 * exactly one place that can produce a CSV document, so the mistake stops being
 * available: `lib/spreadsheet` owns both the streaming writer and the in-memory
 * one, and `utils/csv.ts` keeps only the cell-quoting rule they share.
 *
 * ## What this rule asserts, and what it deliberately does not
 *
 * It asserts the IMPORT, not the behaviour — a module outside `lib/spreadsheet`
 * that reaches for the raw quoting helper is building a document by hand, which
 * is the shape the defect had. The behaviour is asserted where it belongs, by
 * `lib/spreadsheet/writers.test.ts` under "formula injection is neutralised on
 * the way out".
 *
 * A test file may import it: reproducing the retired writer to compare against
 * is a legitimate thing for a test to do, and `report-export.test.ts` does
 * exactly that, with the reason written beside it.
 */
const OWNER = "src/lib/spreadsheet/";

describe("only the spreadsheet module builds a spreadsheet (#955)", () => {
  const offenders: { file: string; what: string }[] = [];
  let scanned = 0;

  for (const file of sourceFiles()) {
    const rel = file.startsWith(REPO_ROOT) ? file.slice(REPO_ROOT.length + 1) : file;
    if (rel.startsWith(OWNER) || rel.endsWith(".test.ts")) continue;
    scanned += 1;
    const source = readSourceWithoutComments(rel);
    if (/from\s+"[^"]*utils\/csv\.js"/.test(source)) {
      offenders.push({ file: rel, what: "imports utils/csv.js" });
    }
  }

  it("the scan reached the source tree", () => {
    expect(scanned, "no source files were scanned at all").toBeGreaterThan(500);
  });

  it("🔴 no module outside lib/spreadsheet builds a CSV of its own", () => {
    expect(
      offenders.map((o) => `${o.file} — ${o.what}`),
      "a module is assembling a CSV outside `lib/spreadsheet`, which is where the formula guard " +
        "lives. A cell beginning `=`, `+`, `-` or `@` is executed by the spreadsheet that opens " +
        "the file, so an export built by hand attacks the operator who downloads it (#955). Use " +
        "`toCsvDocument` for a string or `CsvWriter` for a stream.",
    ).toEqual([]);
  });

  it("the module it names still exists and still guards", () => {
    // The ratchet above passes trivially if the owner directory is renamed.
    const writer = readSourceWithoutComments("src/lib/spreadsheet/csv-writer.ts");
    expect(writer, "csv-writer.ts no longer renders cells through the guard").toContain(
      "neutralise(value)",
    );
    expect(writer, "the in-memory builder is gone; a caller will write their own again").toContain(
      "export function toCsvDocument(",
    );
  });
});
