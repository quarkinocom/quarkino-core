import { beforeEach, expect, it, vi } from "vitest";
import { cli } from "../helpers/cli.js";

/**
 * `quarkino account reset-password` in a process where nothing is composed, as
 * the command's own is (#190). `cli-account.test.ts` builds the app, which
 * composes the modules for the whole process and would hide a command that did not.
 */
const told = vi.hoisted(() => [] as (string | undefined)[]);
vi.mock("../../src/services/notifications/notify.js", async () => {
  const { getEventDefinition } =
    await import("../../src/services/notifications/events/registry.js");
  return { notify: async (key: string) => void told.push(getEventDefinition(key)?.key) };
});

const { prisma, resetDatabase } = await import("../helpers/db.js");

beforeEach(async () => {
  await resetDatabase();
  told.length = 0;
});

it("🔴 the notice to the holder finds its event, with no app in the process", async () => {
  await prisma.user.create({ data: { email: "support@example.test", role: "ADMIN" } });
  const run = await cli(["account", "reset-password", "support@example.test"]);
  expect(run.code, run.stderr.join("\n")).toBe(0);
  expect(told).toEqual(["account.password_changed"]);
});
