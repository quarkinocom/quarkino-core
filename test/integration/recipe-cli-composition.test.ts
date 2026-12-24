import { beforeAll, describe, expect, it, vi } from "vitest";
import { bootstrapInstance } from "../../src/data/bootstrap/bootstrap.js";
import { currentComposition } from "../../src/modules/composed.js";
import { cli } from "../helpers/cli.js";
import { inFirstParty } from "../helpers/composition.js";
import { prisma, resetDatabase } from "../helpers/db.js";
import { useLocalMedia } from "../helpers/local-media.js";

vi.mock("../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

/**
 * `quarkino recipe` runs in what the instance runs (M76 D76.4). This file
 * composes nothing, as the command's own process does not: a recipe's steps
 * call services that read the modules' features, events and messages, and
 * find them because the command composes them, as `install` and `upgrade` do.
 */

// The recipe names placeholder images, and stores them (#192).
useLocalMedia();

beforeAll(async () => {
  await resetDatabase();
  // Installed in a composition, as `quarkino install` installs an instance;
  // the process stays uncomposed for the command under test.
  const installed = await inFirstParty(() =>
    bootstrapInstance(
      prisma,
      { owner: { email: "owner@install.example.test" } },
      { modules: "all" },
    ),
  );
  if (installed.alreadyBootstrapped) throw new Error("expected a fresh instance");
}, 120_000);

describe("quarkino recipe, with nothing composed around it", () => {
  it("applies a recipe whose steps read the modules' features, and installs nothing behind it", async () => {
    expect(currentComposition()).toBeUndefined();
    const run = await cli(["recipe", "apply", "corporate-site", "--json"], { env: {} });
    expect(run.code, run.stderr.join("\n")).toBe(0);
    // The header is a content entry: creating it asks whether content's features are on.
    expect(await prisma.entry.count({ where: { contentType: { key: "header" } } })).toBe(1);
    // It composed for itself, and left the process as it found it.
    expect(currentComposition()).toBeUndefined();
  }, 60_000);
});
