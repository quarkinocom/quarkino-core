import { beforeEach, describe, expect, it } from "vitest";
import { prisma, resetDatabase } from "../helpers/db.js";
import { publiclyReadableKeys } from "../../src/services/settings/public-settings.js";
import {
  createSetting,
  deleteSetting,
  findSetting,
  listPublicSettings,
  listSettingsPage,
  updateSetting,
  upsertSetting,
} from "../../src/repositories/settings/setting.repository.js";
import { composeFirstParty } from "../helpers/composition.js";

// The data registries read the known units' models (M76 D76.4): this file reads them with no app.
await composeFirstParty();

// T4.7 — settings repository against real Postgres.

describe("setting repository (T4.7)", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it("creates, finds, and updates a typed setting", async () => {
    const created = await createSetting("site_title", {
      group: "general",
      label: "Site title",
      type: "TEXT",
      value: "Demo Site",
      isPublic: true,
    });
    expect(created.value).toBe("Demo Site");

    expect((await findSetting("site_title"))?.label).toBe("Site title");

    const updated = await updateSetting("site_title", { value: "Quarkino Demo" });
    expect(updated.value).toBe("Quarkino Demo");
    expect(updated.label).toBe("Site title"); // untouched
  });

  it("lists ordered by group+sortOrder and filters by group / public", async () => {
    await createSetting("contact_phone", {
      group: "contact",
      label: "Phone",
      type: "PHONE",
      sortOrder: 1,
    });
    await createSetting("contact_email", {
      group: "contact",
      label: "Email",
      type: "EMAIL",
      sortOrder: 0,
      isPublic: true,
    });
    await createSetting("secret", { group: "internal", label: "Secret", type: "TEXT" });

    const page = { skip: 0, take: 20 };
    const contact = await listSettingsPage({ group: "contact", excludeGroups: [] }, page);
    expect(contact.rows.map((s) => s.key)).toEqual(["contact_email", "contact_phone"]); // sortOrder
    expect(contact.total).toBe(2);

    expect((await listSettingsPage({ excludeGroups: [] }, page)).total).toBe(3);

    // A gated group is excluded in the QUERY, so `total` never counts a row the
    // caller may not see (#531) — and naming that group returns nothing rather
    // than every other group.
    const hidden = await listSettingsPage({ excludeGroups: ["internal"] }, page);
    expect(hidden.rows.map((s) => s.key)).toEqual(["contact_email", "contact_phone"]);
    expect(hidden.total).toBe(2);

    const denied = await listSettingsPage({ group: "internal", excludeGroups: ["internal"] }, page);
    expect(denied.rows).toEqual([]);
    expect(denied.total).toBe(0);
    // 🔴 The fixture keys are the REGISTRY's now (#810). `listPublicSettings`
    // no longer answers "which rows have the column set" — it answers "which
    // rows the instance publishes AND the code permits" — so a made-up key is
    // invisible to it, and a test using one would assert an empty list and pass.
    const publicOnly = await listPublicSettings(publiclyReadableKeys());
    expect(publicOnly.map((s) => s.key)).toEqual(["contact_email"]);

    // The other half of the conjunction: a row the instance publishes that the
    // allowlist does not name stays out. This is the #810 defect in its
    // smallest form — the column said yes and that used to be the whole answer.
    await createSetting("smtp_password", {
      group: "internal",
      label: "SMTP",
      type: "TEXT",
      value: "hunter2",
      isPublic: true,
    });
    expect((await listPublicSettings(publiclyReadableKeys())).map((s) => s.key)).toEqual([
      "contact_email",
    ]);
  });

  it("upsert is idempotent — never clobbers an admin edit", async () => {
    await upsertSetting("site_title", {
      group: "general",
      label: "Site title",
      type: "TEXT",
      value: "Default",
    });
    await updateSetting("site_title", { value: "Admin edit" });
    // re-seeding leaves the admin's value intact
    await upsertSetting("site_title", {
      group: "general",
      label: "Site title",
      type: "TEXT",
      value: "Default",
    });
    expect((await findSetting("site_title"))?.value).toBe("Admin edit");
    expect(await prisma.setting.count()).toBe(1);
  });

  it("deletes a setting", async () => {
    await createSetting("temp", { group: "general", label: "Temp", type: "TEXT" });
    await deleteSetting("temp");
    expect(await findSetting("temp")).toBeNull();
  });
});
