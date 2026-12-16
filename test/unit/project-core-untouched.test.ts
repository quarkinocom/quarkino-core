import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { MODULE_IDS } from "../../scripts/deps/owners.js";
import { offence, offences, parseNameStatus } from "../../scripts/project/core-untouched.js";

/**
 * `npm run project:check` (D80.6): a project built as a fork adds files and
 * edits none of the core's. The rule is what makes taking a core release a
 * rebase with nothing to resolve, so it is held by a check and not by care.
 */
describe("project:check", () => {
  it("lets a project add, change and remove what is under its own folders", () => {
    for (const change of [
      { status: "A", path: "src/projects/acme/module.ts" },
      { status: "M", path: "src/projects/index.ts" },
      { status: "D", path: "src/projects/acme/old.ts" },
      { status: "A", path: "test/projects/acme/lookup.test.ts" },
      { status: "A", path: "docs/projects/acme/runbook.md" },
      { status: "A", path: "projects/acme/deploy/stack.yml" },
    ]) {
      expect(offence(change), change.path).toBeNull();
    }
  });

  it("lets a project keep its tables in a schema folder of its own, and add migrations", () => {
    expect(offence({ status: "A", path: "prisma/schema/acme/lookups.prisma" })).toBeNull();
    expect(offence({ status: "M", path: "prisma/schema/acme/lookups.prisma" })).toBeNull();
    expect(
      offence({
        status: "A",
        path: "prisma/migrations/20270101000000_acme__lookups/migration.sql",
      }),
    ).toBeNull();
    // Written by `db:lock` for every migration, the project's included.
    expect(offence({ status: "M", path: "prisma/migrations/RELEASED.lock" })).toBeNull();
  });

  it("🔴 refuses a change to a core file, and says where the change belongs", () => {
    expect(offence({ status: "M", path: "src/services/wallet/wallet.service.ts" })).toMatch(
      /a core file[\s\S]*src\/projects\//,
    );
    expect(offence({ status: "M", path: "package.json" })).toMatch(/a core file/);
    expect(offence({ status: "A", path: "src/services/acme/acme.service.ts" })).toMatch(
      /a core file/,
    );
    expect(offence({ status: "M", path: "prisma/schema/wallet/wallet.prisma" })).toMatch(
      /a core module's schema/,
    );
  });

  it("🔴 knows the schema folder of every first-party module as the core's (M81 T81.7)", () => {
    // A module that becomes its own gets a folder, and the list of the core's
    // is written by hand: one it does not know reads as a project's, free to
    // change. By module id and not by what is on disk, where a project has
    // folders of its own.
    const folders = ["kernel", ...MODULE_IDS].filter((id) => existsSync(`prisma/schema/${id}`));
    expect(folders).toEqual(["kernel", ...MODULE_IDS]);
    for (const folder of folders) {
      expect(
        offence({ status: "M", path: `prisma/schema/${folder}/anything.prisma` }),
        folder,
      ).toMatch(/a core module's schema/);
    }
  });

  it("🔴 refuses a released migration changed or removed", () => {
    for (const status of ["M", "D", "R"]) {
      expect(
        offence({
          status,
          path: "prisma/migrations/20261011104001_wallet__top_up_products/migration.sql",
        }),
      ).toMatch(/never changed/);
    }
  });

  it("reads git's name-status output, a rename as the path it became", () => {
    const changes = parseNameStatus(
      "A\tsrc/projects/acme/module.ts\nM\tREADME.md\nR087\tsrc/a.ts\tsrc/projects/acme/a.ts\n",
    );
    expect(changes).toEqual([
      { status: "A", path: "src/projects/acme/module.ts" },
      { status: "M", path: "README.md" },
      { status: "R", path: "src/projects/acme/a.ts" },
    ]);
    expect(offences(changes)).toHaveLength(1);
  });
});
