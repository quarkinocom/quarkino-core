import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * 🔒 The renderer performs no writes — structurally (T62.5 AC 2, #316).
 *
 * The whole justification for a separate renderer is that a rendering change
 * can never alter a stored document. The database already refuses at its own
 * layer (`legal_documents_no_update` / `_no_delete` triggers, M40); this test
 * removes the possibility one layer earlier: nothing in this directory can
 * IMPORT a database client, a repository, or anything that could reach one.
 * The renderer takes values and returns bytes, and that is enforced as a
 * property of the module graph rather than remembered as a convention.
 *
 * The guard's own reach (lane contract §4i): a positive control proves the
 * predicate still matches what it forbids, and the corpus is asserted by
 * name and floor so a moved directory fails loudly instead of scanning air.
 */

const RENDER_DIR = join(process.cwd(), "src", "services", "invoice", "render");

const FORBIDDEN = [
  /from\s+["'][^"']*generated\/prisma/u,
  // The path the services actually import the client from — found missing by
  // sabotage: an injected `database/prisma.js` import passed this scan and
  // was caught only by the import allowlist below. Two layers, deliberately.
  /from\s+["'][^"']*database\/prisma/u,
  /from\s+["'][^"']*repositories\//u,
  /from\s+["']@prisma\//u,
  /\bPrismaClient\b/u,
];

const files = readdirSync(RENDER_DIR)
  .filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"))
  .map((name) => ({ name, text: readFileSync(join(RENDER_DIR, name), "utf8") }));

describe("the renderer cannot write (AC 2, structural)", () => {
  it("the predicates still match what they forbid — positive control", () => {
    const offender = 'import { prisma } from "../../../lib/generated/prisma/client.js";';
    expect(FORBIDDEN.some((re) => re.test(offender))).toBe(true);
    const repo = 'import { save } from "../../repositories/invoice/legal.repository.js";';
    expect(FORBIDDEN.some((re) => re.test(repo))).toBe(true);
    const client = 'import { prisma } from "../../../database/prisma.js";';
    expect(FORBIDDEN.some((re) => re.test(client))).toBe(true);
  });

  it("scans the modules it claims to — the corpus, by name and by floor", () => {
    const names = new Set(files.map((f) => f.name));
    for (const must of [
      "index.ts",
      "render-model.ts",
      "typst.ts",
      "typst-template.ts",
      "font-coverage.ts",
    ]) {
      expect(names, `corpus lost ${must}`).toContain(must);
    }
    expect(files.length).toBeGreaterThanOrEqual(5);
  });

  it("no module in the render directory can reach a database", () => {
    const offenders = files.flatMap((f) =>
      FORBIDDEN.filter((re) => re.test(f.text)).map((re) => `${f.name}: ${String(re)}`),
    );
    expect(offenders).toEqual([]);
  });

  it("the directory's only service import is the message catalog — values in, bytes out", () => {
    // Localisation is a pure lookup; anything else from services/ or lib/
    // could carry a client. New imports must argue their way past this list.
    const allowed = new Set(["../../../i18n/message-catalog.js"]);
    const imports = files.flatMap((f) =>
      [...f.text.matchAll(/from\s+["']([^"']+)["']/gu)]
        .map((m) => m[1]!)
        .filter((path) => !path.startsWith("./") && !path.startsWith("node:")),
    );
    const unexpected = imports.filter((path) => !allowed.has(path));
    expect(unexpected).toEqual([]);
  });
});
