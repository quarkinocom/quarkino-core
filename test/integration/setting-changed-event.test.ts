import { beforeEach, describe, expect, it, vi } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";

vi.mock("../../src/services/notifications/notify.js", () => ({
  notify: vi.fn().mockResolvedValue(undefined),
}));

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { createSetting, updateSetting, writeSettingValues, deleteSetting } =
  await import("../../src/repositories/settings/setting.repository.js");
const { upsertOverride, deleteOverride } =
  await import("../../src/repositories/settings/organization-setting.repository.js");

await composeFirstParty();

/**
 * `kernel.setting.changed`: stated for a publicly readable setting and for an
 * organisation's override of one, with the key and never the value; a private
 * or secret setting changes without a word.
 */

const stated = () =>
  prisma.domainEventOutbox
    .findMany({ where: { eventKey: "kernel.setting.changed" }, orderBy: { occurredAt: "asc" } })
    .then((rows) => rows.map((row) => row.payload));

const TEXT = { group: "general", label: "A setting", type: "TEXT" as const };

beforeEach(async () => {
  await resetDatabase();
  await prisma.setting.deleteMany({
    where: { key: { in: ["site_title", "internal_note", "security_captcha_secret"] } },
  });
  await prisma.domainEventOutbox.deleteMany();
});

describe("kernel.setting.changed", () => {
  it("is stated for each write of a public key, the instance's and an organisation's", async () => {
    await createSetting("site_title", { ...TEXT, value: "Shop" });
    await updateSetting("site_title", { value: "The shop" });
    await writeSettingValues([{ key: "site_title", value: "The shop", create: TEXT }]);
    await writeSettingValues([{ key: "site_title", value: "A shop", create: TEXT }]);
    const org = await prisma.organization.create({ data: { key: "second", name: "Second" } });
    await upsertOverride(org.id, "site_title", "Theirs");
    await deleteOverride(org.id, "site_title");
    await deleteOverride(org.id, "site_title");
    await deleteSetting("site_title");

    const instance = { key: "site_title", group: "general" };
    expect(await stated()).toEqual([
      instance,
      instance,
      // The unchanged value wrote nothing and states nothing.
      instance,
      { ...instance, organizationId: org.id },
      // The second removal found no override: nothing changed.
      { ...instance, organizationId: org.id },
      instance,
    ]);
    expect(JSON.stringify(await stated())).not.toMatch(/shop|Theirs/i);
  });

  it("🔒 is not stated for a key the storefront cannot read, nor for a secret", async () => {
    await createSetting("internal_note", { ...TEXT, value: "private" });
    await updateSetting("internal_note", { value: "still private" });
    await createSetting("security_captcha_secret", { ...TEXT, value: "s3cret" });
    const org = await prisma.organization.create({ data: { key: "second", name: "Second" } });
    await upsertOverride(org.id, "internal_note", "theirs");
    expect(await stated()).toEqual([]);
  });
});
