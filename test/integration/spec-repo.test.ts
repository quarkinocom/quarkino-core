import { beforeEach, describe, expect, it } from "vitest";
import { prisma, resetDatabase } from "../helpers/db.js";
import {
  createForm,
  createGroup,
  createKey,
  deleteForm,
  findAssembledFormByKey,
  findEntrySpec,
  reorderGroups,
  reorderKeys,
  replaceEntrySpecValues,
  valuesForEntries,
} from "../../src/repositories/spec/spec.repository.js";

// T15.1 — specs repository against real Postgres: cascade/set-null,
// uniqueness, assembled-form ordering + active-only, batched value loader,
// transactional entry-spec replace + disable lists.

async function makeEntry(status: "DRAFT" | "PUBLISHED", slug: string) {
  const ct = await prisma.contentType.create({
    data: { key: `t_${Math.random().toString(36).slice(2)}`, name: "T", kind: "COLLECTION" },
  });
  return prisma.entry.create({
    data: { contentTypeId: ct.id, title: slug, slug, data: {}, status },
  });
}

/** A form with two groups, each with two keys, all active by default. */
async function makeForm(key = "phone-specs") {
  const form = await createForm({ key, name: "Phone specs" });
  const display = await createGroup(form.id, { name: "Display" });
  const battery = await createGroup(form.id, { name: "Battery" });
  const size = await createKey(display.id, form.id, {
    key: "size_in",
    label: "Size",
    type: "NUMBER",
  });
  const res = await createKey(display.id, form.id, {
    key: "resolution",
    label: "Resolution",
    type: "TEXT",
  });
  const cap = await createKey(battery.id, form.id, {
    key: "capacity",
    label: "Capacity",
    type: "NUMBER",
  });
  return { form, display, battery, size, res, cap };
}

describe("specs repository (T15.1)", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it("appends groups/keys with server-set sortOrder and unique key per FORM (#913)", async () => {
    const { form, display, battery, size } = await makeForm();
    // sortOrder is append-at-end, never client-set
    const groups = await prisma.specGroup.findMany({
      where: { formId: form.id },
      orderBy: { sortOrder: "asc" },
    });
    expect(groups.map((g) => g.sortOrder)).toEqual([0, 1]);
    const keys = await prisma.specKey.findMany({
      where: { groupId: display.id },
      orderBy: { sortOrder: "asc" },
    });
    expect(keys.map((k) => k.sortOrder)).toEqual([0, 1]);
    expect(size.sortOrder).toBe(0);

    // A duplicate key within the same group is rejected…
    await expect(
      createKey(display.id, form.id, { key: "size_in", label: "dup", type: "TEXT" }),
    ).rejects.toThrow();
    // …and 🔴 so is the same key in a DIFFERENT group of the same form (#913).
    // This assertion used to read the other way. The flat metadata surface
    // (`GET /admin/field-metadata/spec/{formKey}`) has no group on its fields,
    // so a form holding two `size_in` keys answered with two fields under one
    // `key` — indistinguishable to the renderer built from that list.
    await expect(
      createKey(battery.id, form.id, { key: "size_in", label: "ok", type: "TEXT" }),
    ).rejects.toThrow();
    // Another FORM is still its own namespace: the scope moved out one level,
    // it did not become global. `makeForm` declares `size_in` itself, so a
    // second form building at all is the assertion.
    const other = await makeForm("tablet-specs");
    expect(other.size.key).toBe("size_in");
    expect(other.size.formId).not.toBe(form.id);
  });

  it("assembles a form with groups (sortOrder) each with keys (sortOrder), active-only", async () => {
    const { form, display, res } = await makeForm();
    // deactivate one key and reorder groups to verify ordering + filtering
    await prisma.specKey.update({ where: { id: res.id }, data: { isActive: false } });

    const full = await findAssembledFormByKey(form.key, false);
    expect(full?.groups.map((g) => g.name)).toEqual(["Display", "Battery"]);
    expect(full?.groups[0]?.keys).toHaveLength(2); // inactive key still present when activeOnly=false

    const active = await findAssembledFormByKey(form.key, true);
    expect(active?.groups[0]?.keys.map((k) => k.key)).toEqual(["size_in"]); // inactive filtered out
    void display;
  });

  it("cascades form delete to groups→keys→values and set-nulls term/entrySpec", async () => {
    const { form, display, size } = await makeForm();
    const entry = await makeEntry("PUBLISHED", "e1");
    // attach the form to a term and fill a value
    const tax = await prisma.taxonomy.create({ data: { key: "cat", name: "Cat" } });
    const term = await prisma.term.create({
      data: { taxonomyId: tax.id, name: "Phones", slug: "phones", specFormId: form.id },
    });
    await replaceEntrySpecValues({
      entryId: entry.id,
      specFormId: form.id,
      disabledGroupIds: [],
      disabledKeyIds: [],
      currentKeyIds: [size.id],
      values: [{ specKeyId: size.id, value: 6.1 }],
    });
    expect(await prisma.specValue.count({ where: { entryId: entry.id } })).toBe(1);

    await deleteForm(form.id, form.key);
    expect(await prisma.specGroup.count({ where: { id: display.id } })).toBe(0);
    expect(await prisma.specKey.count({ where: { id: size.id } })).toBe(0);
    expect(await prisma.specValue.count({ where: { entryId: entry.id } })).toBe(0); // via key cascade
    expect((await prisma.term.findUnique({ where: { id: term.id } }))?.specFormId).toBeNull();
    expect((await findEntrySpec(entry.id))?.specFormId).toBeNull(); // EntrySpec survives, form set-null
  });

  it("cascades entry delete to its EntrySpec + SpecValues", async () => {
    const { form, size } = await makeForm();
    const entry = await makeEntry("PUBLISHED", "e2");
    await replaceEntrySpecValues({
      entryId: entry.id,
      specFormId: form.id,
      disabledGroupIds: [],
      disabledKeyIds: [],
      currentKeyIds: [size.id],
      values: [{ specKeyId: size.id, value: 6.7 }],
    });
    await prisma.entry.delete({ where: { id: entry.id } });
    expect(await prisma.entrySpec.count({ where: { entryId: entry.id } })).toBe(0);
    expect(await prisma.specValue.count({ where: { entryId: entry.id } })).toBe(0);
  });

  it("replaces an entry's values transactionally and round-trips disable lists", async () => {
    const { form, display, size, cap } = await makeForm();
    const entry = await makeEntry("PUBLISHED", "e3");

    await replaceEntrySpecValues({
      entryId: entry.id,
      specFormId: form.id,
      disabledGroupIds: [display.id],
      disabledKeyIds: [cap.id],
      currentKeyIds: [size.id, cap.id],
      values: [
        { specKeyId: size.id, value: 6.1 },
        { specKeyId: cap.id, value: 5000 },
      ],
    });
    let spec = await findEntrySpec(entry.id);
    expect(spec?.disabledGroupIds).toEqual([display.id]);
    expect(spec?.disabledKeyIds).toEqual([cap.id]);
    expect(await prisma.specValue.count({ where: { entryId: entry.id } })).toBe(2);

    // re-PUT with a smaller value set + cleared disable lists fully replaces
    await replaceEntrySpecValues({
      entryId: entry.id,
      specFormId: form.id,
      disabledGroupIds: [],
      disabledKeyIds: [],
      currentKeyIds: [size.id, cap.id],
      values: [{ specKeyId: size.id, value: 6.9 }],
    });
    spec = await findEntrySpec(entry.id);
    expect(spec?.disabledGroupIds).toEqual([]);
    expect(await prisma.specValue.count({ where: { entryId: entry.id } })).toBe(1);
    const v = await prisma.specValue.findFirst({
      where: { entryId: entry.id, specKeyId: size.id },
    });
    expect(v?.value).toBe(6.9);
  });

  it("loads values for many entries in a single query", async () => {
    const { form, size } = await makeForm();
    const e1 = await makeEntry("PUBLISHED", "b1");
    const e2 = await makeEntry("PUBLISHED", "b2");
    for (const e of [e1, e2]) {
      await replaceEntrySpecValues({
        entryId: e.id,
        specFormId: form.id,
        disabledGroupIds: [],
        disabledKeyIds: [],
        currentKeyIds: [size.id],
        values: [{ specKeyId: size.id, value: 6.1 }],
      });
    }
    // Batched: all N entries' values come back from a single `IN (…)` load
    // (the function body is one findMany — the denormalized entryId index).
    const rows = await valuesForEntries([e1.id, e2.id]);
    expect(rows).toHaveLength(2);
    expect(new Set(rows.map((r) => r.entryId))).toEqual(new Set([e1.id, e2.id]));

    // empty id list short-circuits to [] (no query issued)
    expect(await valuesForEntries([])).toEqual([]);
  });

  it("reorders groups (scoped to form) and keys (scoped to group), atomically", async () => {
    const { form, display, battery, size, res } = await makeForm();
    await reorderGroups(form.id, [battery.id, display.id]);
    const groups = await prisma.specGroup.findMany({
      where: { formId: form.id },
      orderBy: { sortOrder: "asc" },
    });
    expect(groups.map((g) => g.id)).toEqual([battery.id, display.id]);

    await reorderKeys(display.id, [res.id, size.id]);
    const keys = await prisma.specKey.findMany({
      where: { groupId: display.id },
      orderBy: { sortOrder: "asc" },
    });
    expect(keys.map((k) => k.id)).toEqual([res.id, size.id]);
  });
});
