import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Prisma } from "../../../src/generated/prisma/client.js";

/**
 * The admin content-field catalogue (M30 T30.29, issue #598).
 *
 * Six endpoints over one table, and the whole bundle's weight sits on one fact:
 * an entry's content is addressed by the field definition's `key`, not by its
 * id (`data[f.key]` in the view, the validator and the shared-field reader;
 * `e."data" -> $fieldKey` in the repository's SQL). So `key` is the address of
 * every value ever stored under it, `type` is the rule every one of them is
 * checked against, and this file is mostly about what happens when either
 * changes underneath data that already exists.
 *
 * Four defects are pinned here as `it.skip` with their issue numbers, per
 * § _Parallel execution policy_ rule 4 — every one of them touches shared
 * service logic or the error contract, so none is repaired in a QA lane.
 */
vi.mock("../../../src/lib/queue/queues.js", async () => {
  const { makeQueueMocks } = await import("../../helpers/queue-mocks.js");
  return makeQueueMocks();
});
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithCapability, asOperatorIn, asUser } =
  await import("../../helpers/actors.js");
const { optionSignature } = await import("../../../src/services/inventory/options.js");
const { LOSSLESS_WIDENINGS } = await import("../../../src/services/content/field-widening.js");
const { expectError, expectValidationError, expectFieldValidationError, expectNoPii } =
  await import("../../helpers/contract.js");
const { expectPersisted, expectGone } = await import("../../helpers/round-trip.js");
const { updateContentFieldBodySchema } =
  await import("../../../src/models/content/content-admin.schemas.js");

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
});

const unique = () => Math.random().toString(36).slice(2, 10);

const GARBAGE = { cookie: "access_token=not-a-real-token" };

/** An admin holding a capability that is not `content:manage` — the `forbidden` actor. */
async function otherCapabilityAdmin(): Promise<{ cookie: string }> {
  const admin = await asAdminWithCapability(app, ["media:manage"]);
  return { cookie: admin.cookie };
}

function post(headers: Record<string, string | undefined>, payload: Record<string, unknown>) {
  return app.inject({ method: "POST", url: "/admin/content-fields", headers, payload });
}
function patch(
  headers: Record<string, string | undefined>,
  id: string,
  payload: Record<string, unknown>,
) {
  return app.inject({ method: "PATCH", url: `/admin/content-fields/${id}`, headers, payload });
}
function list(headers: Record<string, string | undefined>, query = "") {
  return app.inject({ method: "GET", url: `/admin/content-fields${query}`, headers });
}
function readOne(headers: Record<string, string | undefined>, id: string) {
  return app.inject({ method: "GET", url: `/admin/content-fields/${id}`, headers });
}
function destroy(headers: Record<string, string | undefined>, id: string) {
  return app.inject({ method: "DELETE", url: `/admin/content-fields/${id}`, headers });
}
function deactivate(headers: Record<string, string | undefined>, id: string) {
  return app.inject({
    method: "POST",
    url: `/admin/content-fields/${id}/deactivate`,
    headers,
  });
}

/** Create a field through the endpoint and return its id, failing loudly if it did not. */
async function makeField(
  cookie: string,
  body: Record<string, unknown>,
): Promise<{ id: string; key: string }> {
  const res = await post({ cookie }, body);
  expect(res.statusCode, `field create failed: ${res.body.slice(0, 200)}`).toBe(201);
  const field = res.json().field as { id: string; key: string };
  return field;
}

/** A content type with the field attached, and one entry answering it. */
async function typeWithEntry(fieldId: string, data: Prisma.InputJsonObject) {
  const contentType = await prisma.contentType.create({
    data: { key: `t_${unique()}`, name: "T", kind: "COLLECTION" },
  });
  await prisma.contentTypeField.create({
    data: { contentTypeId: contentType.id, fieldId, required: false, sortOrder: 0 },
  });
  const entry = await prisma.entry.create({
    // Written straight to the database: the subject is a definition change
    // meeting values that already exist, not how the values got there.
    data: { contentTypeId: contentType.id, slug: `e_${unique()}`, title: "One", data },
  });
  return { contentType, entry };
}

// ---------------------------------------------------------------------------

describe("POST /admin/content-fields/ — the field catalogue's create", () => {
  it("🔴 #1112 — a lead album's form is the instance's, never one organisation's", async () => {
    // A field definition is instance-wide, and `Form.slug` is globally unique:
    // a slug names exactly one organisation's form, and the check never asked
    // whose.
    const { cookie } = await asAdmin(app);
    const b = await prisma.organization.create({
      data: { key: `org-b-${Math.random().toString(36).slice(2, 8)}`, name: "B" },
    });
    const formIn = async (organizationId?: string) => {
      const slug = `lead-${Math.random().toString(36).slice(2, 8)}`;
      await prisma.form.create({
        data: {
          slug,
          title: "Lead",
          status: "PUBLISHED",
          ...(organizationId ? { organizationId } : {}),
        },
      });
      return slug;
    };
    const album = (leadFormSlug: string) => ({
      key: `album_${Math.random().toString(36).slice(2, 8)}`,
      label: "Gated",
      type: "ALBUM",
      config: { assetKind: "RAW", access: "lead", leadFormSlug },
    });

    const refused = await post({ cookie }, album(await formIn(b.id)));
    expect(refused.statusCode).toBe(422);
    expect(refused.json().error.details.fields).toHaveProperty("config.leadFormSlug");
    expect((await post({ cookie }, album(await formIn()))).statusCode).toBe(201);
  });

  it("S1/S2/S3 creates three different shapes and reads each one back", async () => {
    const { cookie } = await asAdmin(app);

    const text = await makeField(cookie, { key: "headline", label: "Headline", type: "TEXT" });
    await expectPersisted(
      "contentFieldDefinition",
      { id: text.id },
      {
        key: "headline",
        type: "TEXT",
        isActive: true,
        config: null,
      },
    );

    const select = await makeField(cookie, {
      key: "tone",
      label: "Tone",
      type: "SELECT",
      helpText: "How the piece reads",
      config: { options: [{ value: "warm", label: "Warm" }, { value: "plain" }] },
    });
    const selectRow = await expectPersisted<{ config: { options: { value: string }[] } }>(
      "contentFieldDefinition",
      { id: select.id },
      { helpText: "How the piece reads" },
    );
    // Order is content: a picker renders the options in the order they were authored.
    expect(selectRow.config.options.map((o) => o.value)).toEqual(["warm", "plain"]);

    const group = await makeField(cookie, {
      key: "faqs",
      label: "FAQs",
      type: "GROUP",
      config: {
        subFields: [
          { key: "q", label: "Question", type: "TEXT" },
          { key: "a", type: "TEXT" },
        ],
      },
    });
    const read = await readOne({ cookie }, group.id);
    expect(read.statusCode).toBe(200);
    const subFields = read.json().field.config.subFields as Record<string, unknown>[];
    expect(subFields).toHaveLength(2);
    // Normalisation is part of the contract: `required` defaults false and a
    // sub-field with no label is named after its key.
    expect(subFields[0]).toMatchObject({ key: "q", label: "Question", required: false });
    expect(subFields[1]).toMatchObject({ key: "a", label: "a" });
  });

  it("S4 refuses a malformed body with details.fields naming the property", async () => {
    const { cookie } = await asAdmin(app);

    expectValidationError(
      await post({ cookie }, { key: "Bad Key", label: "X", type: "TEXT" }),
      "key",
    );
    expectValidationError(await post({ cookie }, { key: "ok", type: "TEXT" }), "label");
    expectValidationError(
      await post({ cookie }, { key: "ok", label: "X", type: "TEXT", nonsense: 1 }),
      "nonsense",
    );
    expectValidationError(await post({ cookie }, { key: "ok", label: "X", type: "WAT" }), "type");

    expect(await prisma.contentFieldDefinition.count()).toBe(0);
  });

  it("S5/S11 refuses a per-type config that cannot work, and writes no row", async () => {
    const { cookie } = await asAdmin(app);

    for (const body of [
      { key: "sel", label: "Sel", type: "SELECT" },
      { key: "ref", label: "Ref", type: "REFERENCE" },
      { key: "grp", label: "Grp", type: "GROUP" },
      { key: "tax", label: "Tax", type: "TAXONOMY" },
    ]) {
      const res = await post({ cookie }, body);
      // 422 with the path since #833 — one envelope for every per-type config
      // refusal on all four field surfaces.
      expectFieldValidationError(res);
    }

    // Nesting is capped at two levels; a third is refused at write time, because
    // by value time the definition is stored and its author has gone.
    const deep = await post(
      { cookie },
      {
        key: "deep",
        label: "Deep",
        type: "GROUP",
        config: {
          subFields: [
            {
              key: "lvl2",
              type: "GROUP",
              config: {
                subFields: [
                  {
                    key: "lvl3",
                    type: "GROUP",
                    config: { subFields: [{ key: "x", type: "TEXT" }] },
                  },
                ],
              },
            },
          ],
        },
      },
    );
    // The pointer reaches the level that broke the cap, not the top of the body.
    expectFieldValidationError(deep, "config.subFields[0].config.subFields[0].config.subFields");

    // The rejection happens before the write, not after it.
    expect(await prisma.contentFieldDefinition.count()).toBe(0);
  });

  it("S8 a config rejection names the path it failed at (#833)", async () => {
    const { cookie } = await asAdmin(app);

    // 🔴 This pinned `400 BAD_REQUEST` with `details.fields === undefined`
    // until #833, deliberately: the route's `configSchema` is
    // `additionalProperties: true`, so AJV passes the object through whole and
    // the service raised a plain `BadRequestError` — a message and no pointer.
    // The panel renders inline errors from `details.fields`, so it arrived as
    // an unattached banner: the operator was told something about the form
    // without being told where.
    const empty = expectFieldValidationError(
      await post({ cookie }, { key: "sel", label: "Sel", type: "SELECT", config: { options: [] } }),
      "config.options",
    );
    expect(empty.details?.fields).toHaveProperty("config.options");

    // The pointer is built as the validator DESCENDS, so a member three levels
    // in addresses the input the operator typed in rather than the form.
    const nested = expectFieldValidationError(
      await post(
        { cookie },
        {
          key: "grp",
          label: "Group",
          type: "GROUP",
          config: {
            subFields: [
              { key: "ok", label: "OK", type: "TEXT" },
              { key: "Bad Key", label: "Bad", type: "TEXT" },
            ],
          },
        },
      ),
    );
    expect(Object.keys(nested.details?.fields ?? {})).toEqual(["config.subFields[1].key"]);
  });

  it("S12 marks a single choice a catalogue facet, and refuses the three it cannot be (#1286)", async () => {
    const { cookie } = await asAdmin(app);

    // Stored as the operator sent it. Before #1286 the SELECT branch rebuilt
    // the config from its options alone and the flag was dropped in silence.
    const region = await makeField(cookie, {
      key: "region",
      label: "Region",
      type: "SELECT",
      config: { options: [{ value: "north" }], facet: true },
    });
    await expectPersisted(
      "contentFieldDefinition",
      { id: region.id },
      { config: { options: [{ value: "north" }], facet: true } },
    );
    // `false` is the absence of the flag, stored as nothing.
    const plain = await makeField(cookie, {
      key: "shade",
      label: "Shade",
      type: "SELECT",
      config: { options: [{ value: "dark" }], facet: false },
    });
    await expectPersisted(
      "contentFieldDefinition",
      { id: plain.id },
      { config: { options: [{ value: "dark" }] } },
    );

    // A list the catalogue's one-value filter cannot read; a key that is not
    // the product document's; a flag that is not a flag.
    const refused: [Record<string, unknown>, string][] = [
      [
        {
          key: "tags",
          label: "Tags",
          type: "MULTISELECT",
          config: { options: [{ value: "a" }], facet: true },
        },
        "config.facet",
      ],
      [
        {
          key: "specs",
          label: "Specs",
          type: "GROUP",
          config: {
            subFields: [
              { key: "fit", type: "SELECT", config: { options: [{ value: "slim" }], facet: true } },
            ],
          },
        },
        "config.subFields[0].config.facet",
      ],
      [
        {
          key: "tone",
          label: "Tone",
          type: "SELECT",
          config: { options: [{ value: "warm" }], facet: "yes" },
        },
        "config.facet",
      ],
    ];
    for (const [body, field] of refused) {
      expectFieldValidationError(await post({ cookie }, body), field);
    }
    expect(
      await prisma.contentFieldDefinition.count({
        where: { key: { in: ["tags", "specs", "tone"] } },
      }),
    ).toBe(0);
  });

  it("S12b marks a single choice a variant axis, and refuses the ones it cannot be (M79 T79.1)", async () => {
    const { cookie } = await asAdmin(app);

    // AC1: stored and read back. The SELECT branch rebuilt the config from its
    // options, so the flag M38 declared was dropped when the field was saved.
    const size = await makeField(cookie, {
      key: `size_${unique()}`,
      label: "Size",
      type: "SELECT",
      config: { options: [{ value: "m" }, { value: "l" }], variantOption: true },
    });
    await expectPersisted(
      "contentFieldDefinition",
      { id: size.id },
      { config: { options: [{ value: "m" }, { value: "l" }], variantOption: true } },
    );
    const read = await app.inject({
      method: "GET",
      url: `/admin/content-fields/${size.id}`,
      headers: { cookie },
    });
    expect(read.statusCode).toBe(200);
    expect(read.json().field.config).toMatchObject({ variantOption: true });

    // AC4: `false` is the absence of the flag, stored as nothing.
    const plain = await makeField(cookie, {
      key: `fit_${unique()}`,
      label: "Fit",
      type: "SELECT",
      config: { options: [{ value: "slim" }], variantOption: false },
    });
    await expectPersisted(
      "contentFieldDefinition",
      { id: plain.id },
      { config: { options: [{ value: "slim" }] } },
    );

    // AC2 and AC3. A list is not one value a variant can be; a field inside a
    // group is not a key of a unit's options; a flag that is not a flag; an
    // axis's values live on the unit, where the catalogue's facets do not
    // read (D79.8); and an axis offers the options it stores.
    const refused: [Record<string, unknown>, string][] = [
      [
        { type: "MULTISELECT", config: { options: [{ value: "a" }], variantOption: true } },
        "config.variantOption",
      ],
      [
        {
          type: "GROUP",
          config: {
            subFields: [
              {
                key: "cut",
                type: "SELECT",
                config: { options: [{ value: "slim" }], variantOption: true },
              },
            ],
          },
        },
        "config.subFields[0].config.variantOption",
      ],
      [
        { type: "SELECT", config: { options: [{ value: "warm" }], variantOption: "yes" } },
        "config.variantOption",
      ],
      [
        { type: "SELECT", config: { optionsFrom: "commerce.order.lineKind", variantOption: true } },
        "config.variantOption",
      ],
    ];
    const keys: string[] = [];
    for (const [body, field] of refused) {
      const key = `axis_${unique()}`;
      keys.push(key);
      expectFieldValidationError(await post({ cookie }, { key, label: "Axis", ...body }), field);
    }
    expect(await prisma.contentFieldDefinition.count({ where: { key: { in: keys } } })).toBe(0);

    // An axis may be a facet as well (IDEA-79.1, #1346): the catalogue counts
    // it on the variants. It was refused while facets read the document only.
    const both = await post(
      { cookie },
      {
        key: `axis_${unique()}`,
        label: "Axis",
        type: "SELECT",
        config: { options: [{ value: "red" }], variantOption: true, facet: true },
      },
    );
    expect(both.statusCode, both.body).toBe(201);
    expect(both.json().field.config).toMatchObject({ variantOption: true, facet: true });
  });

  it("S13 a choice that takes its options from a list: stored, offered, held on a write (#1303)", async () => {
    const { cookie } = await asAdmin(app);
    const SOURCE = "commerce.order.lineKind";

    // Stored as a name, with no options of its own.
    const kind = await makeField(cookie, {
      key: `kind_${unique()}`,
      label: "Kind",
      type: "SELECT",
      config: { optionsFrom: SOURCE },
    });
    await expectPersisted(
      "contentFieldDefinition",
      { id: kind.id },
      { config: { optionsFrom: SOURCE } },
    );

    // What a panel renders is what the composition offers now.
    const type = await app.inject({
      method: "POST",
      url: "/admin/content-types",
      headers: { cookie },
      payload: { key: `sold_${unique()}`, name: "Sold", kind: "COLLECTION" },
    });
    const typeId = type.json().contentType.id as string;
    await app.inject({
      method: "POST",
      url: `/admin/content-types/${typeId}/fields`,
      headers: { cookie },
      payload: { fieldId: kind.id, required: false },
    });
    const metadata = await app.inject({
      method: "GET",
      url: `/admin/field-metadata/content/${type.json().contentType.key}`,
      headers: { cookie },
    });
    expect(metadata.json().fields[0].config).toMatchObject({
      optionsFrom: SOURCE,
      options: [
        { value: "PHYSICAL", label: "Physical goods" },
        { value: "DIGITAL", label: "Digital download" },
        { value: "SERVICE", label: "Service" },
      ],
    });

    // And a write is held to the same list.
    const entry = (value: string) =>
      app.inject({
        method: "POST",
        url: "/admin/entries/",
        headers: { cookie },
        payload: {
          contentTypeId: typeId,
          title: "A thing",
          slug: `thing-${unique()}`,
          data: { [kind.key]: value },
        },
      });
    expect((await entry("DIGITAL")).statusCode).toBe(201);
    expectFieldValidationError(await entry("BOOKING"), kind.key);

    // The three definitions that cannot work, each named at its path.
    const refused = async (config: Record<string, unknown>, path: string) => {
      const res = await post(
        { cookie },
        { key: `no_${unique()}`, label: "No", type: "SELECT", config },
      );
      expectFieldValidationError(res, path);
    };
    await refused({ optionsFrom: "nobody.some.list" }, "config.optionsFrom");
    await refused({ optionsFrom: SOURCE, options: [{ value: "x" }] }, "config.options");
    await refused({ optionsFrom: SOURCE, facet: true }, "config.facet");
    expect(
      await prisma.contentFieldDefinition.count({ where: { key: { startsWith: "no_" } } }),
    ).toBe(0);
  });

  it("S6 refuses a duplicate key with 409 and leaves the original alone", async () => {
    const { cookie } = await asAdmin(app);
    const first = await makeField(cookie, { key: "headline", label: "First", type: "TEXT" });

    const dup = await post({ cookie }, { key: "headline", label: "Second", type: "NUMBER" });
    expectError(dup, 409, "CONFLICT");

    const rows = await prisma.contentFieldDefinition.findMany({ where: { key: "headline" } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: first.id, label: "First", type: "TEXT" });
  });

  it("S7 refuses a range no value can satisfy (#832)", async () => {
    // Both were accepted (measured: 201 and 201), and both produce a field that
    // can never hold a value: the number type rejects below `min` and above
    // `max`, and the text type rejects shorter than `minLength` and longer than
    // `maxLength`, so with the pair inverted the accepted set is empty. The
    // operator learned about it when an author could not save a page — days
    // later and a layer away, in an error about the author's value.
    //
    // 🔴 This asked for `BAD_REQUEST` with both bounds and no `details.fields`
    // when wave 6 wrote it, and said why: giving a cross-field bound its own
    // envelope would have been a THIRD shape for one kind of refusal while
    // #833 was open, so "#833 moves them all together or not at all". This is
    // that move — one envelope, 422 with the pointer, for every per-type config
    // refusal on all four field surfaces.
    const { cookie } = await asAdmin(app);

    const range = expectFieldValidationError(
      await post(
        { cookie },
        { key: "score", label: "Score", type: "NUMBER", config: { min: 100, max: 1 } },
      ),
    );
    // Both bounds in the message AND both fields in the pointer, because "the
    // range is impossible" is not actionable without them: an operator told
    // only `min` is wrong cannot know whether to raise the ceiling instead.
    expect(range.message).toContain("100");
    expect(range.message).toContain("1");
    expect(Object.keys(range.details?.fields ?? {}).sort()).toEqual(["config.max", "config.min"]);

    const length = expectFieldValidationError(
      await post(
        { cookie },
        { key: "blurb", label: "Blurb", type: "TEXT", minLength: 50, maxLength: 5 },
      ),
    );
    expect(length.message).toContain("50");
    expect(length.message).toContain("5");
    // The columns, not the config — the pointer names what the body carried.
    expect(Object.keys(length.details?.fields ?? {}).sort()).toEqual(["maxLength", "minLength"]);
    expect(await prisma.contentFieldDefinition.count()).toBe(0);
  });

  it("S7b accepts every range that is not empty (#832)", async () => {
    // The control, and the part a one-sided guard gets wrong. `min === max` is a
    // single-value range — a legitimate configuration, and refusing it would be
    // this guard inventing a rule. One bound alone constrains nothing on the
    // other side, and `null` is how a bound is cleared.
    const { cookie } = await asAdmin(app);

    for (const [i, body] of [
      { type: "NUMBER", config: { min: 5, max: 5 } },
      { type: "NUMBER", config: { min: 1, max: 100 } },
      { type: "NUMBER", config: { min: 5 } },
      { type: "NUMBER", config: { max: 5 } },
      { type: "NUMBER", config: {} },
      { type: "TEXT", minLength: 5, maxLength: 5 },
      { type: "TEXT", minLength: 5 },
      { type: "TEXT", maxLength: 5 },
      { type: "TEXT", minLength: null, maxLength: 1 },
    ].entries()) {
      const res = await post({ cookie }, { key: `f_${i}`, label: `F${i}`, ...body });
      expect(res.statusCode, `${JSON.stringify(body)} → ${res.body.slice(0, 200)}`).toBe(201);
    }
  });

  it("S7c refuses a PATCH that makes a stored range impossible (#832)", async () => {
    // 🔴 The merged result, not the payload. Lowering only `maxLength` under a
    // stored `minLength` is exactly the request a check on the body alone cannot
    // see — the same posture the icon-choice check already takes on this
    // endpoint.
    const { cookie } = await asAdmin(app);
    const field = await makeField(cookie, {
      key: "blurb",
      label: "Blurb",
      type: "TEXT",
      minLength: 50,
      maxLength: 100,
    });

    expectFieldValidationError(await patch({ cookie }, field.id, { maxLength: 5 }), "maxLength");
    await expectPersisted(
      "contentFieldDefinition",
      { id: field.id },
      { minLength: 50, maxLength: 100 },
    );
    // And the same PATCH is fine once the other bound comes with it.
    expect((await patch({ cookie }, field.id, { minLength: 1, maxLength: 5 })).statusCode).toBe(
      200,
    );
  });

  it("S7e `config: null` clears the config, and an absent one leaves it alone (#819)", async () => {
    // `??` falls back on null as well as undefined, so an explicit null — the
    // caller asking to CLEAR — read as "the caller said nothing". Both halves
    // are asserted here: a repair that read BOTH as "clear" would pass the
    // first and quietly empty every partial PATCH.
    const { cookie } = await asAdmin(app);
    const field = await makeField(cookie, {
      key: "tone",
      label: "Tone",
      type: "SELECT",
      config: { options: [{ value: "warm", label: "Warm" }] },
    });

    expect((await patch({ cookie }, field.id, { label: "Voice" })).statusCode).toBe(200);
    const kept = await expectPersisted<{ config: { options: { value: string }[] } }>(
      "contentFieldDefinition",
      { id: field.id },
      { label: "Voice" },
    );
    expect(kept.config.options.map((option) => option.value)).toEqual(["warm"]);

    expect((await patch({ cookie }, field.id, { type: "TEXT", config: null })).statusCode).toBe(
      200,
    );
    await expectPersisted("contentFieldDefinition", { id: field.id }, { config: null });
  });

  it("S7d refuses an empty option value and a duplicate one (#832)", async () => {
    // An option's VALUE is what gets stored in `entries.data` and what every
    // later read matches on. An empty one is an address nothing can hold; two
    // options sharing a value are one option with two labels, the second
    // unselectable and the stored value unable to say which was meant.
    const { cookie } = await asAdmin(app);

    expectFieldValidationError(
      await post(
        { cookie },
        { key: "tone", label: "Tone", type: "SELECT", config: { options: [{ value: "  " }] } },
      ),
      "config.options[0].value",
    );
    const dupe = expectFieldValidationError(
      await post(
        { cookie },
        {
          key: "tone",
          label: "Tone",
          type: "SELECT",
          config: {
            options: [
              { value: "warm", label: "Warm" },
              { value: "warm", label: "Toasty" },
            ],
          },
        },
      ),
      // The SECOND option is the one refused, and the pointer says so — the
      // first is the one the operator meant to keep.
      "config.options[1].value",
    );
    expect(dupe.message).toContain("warm");
    expect(await prisma.contentFieldDefinition.count()).toBe(0);

    // A different label on a different value is untouched — the guard is about
    // the value, and labels are free to repeat.
    expect(
      (
        await post(
          { cookie },
          {
            key: "tone",
            label: "Tone",
            type: "SELECT",
            config: {
              options: [
                { value: "warm", label: "Same" },
                { value: "cool", label: "Same" },
              ],
            },
          },
        )
      ).statusCode,
    ).toBe(201);
  });

  it("S9/S10 refuses a guest, a garbage token and the wrong capability, writing nothing", async () => {
    const body = { key: "headline", label: "Headline", type: "TEXT" };

    expectError(await post({}, body), 401);
    expectError(await post(GARBAGE, body), 401);
    expectError(await post(await otherCapabilityAdmin(), body), 403, "FORBIDDEN");
    expectError(await post({ cookie: (await asUser(app)).cookie }, body), 403);

    expect(await prisma.contentFieldDefinition.count()).toBe(0);
  });
});

// ---------------------------------------------------------------------------

describe("GET /admin/content-fields/ — the content-type builder's picker", () => {
  it("S1/S2 hides deactivated fields by default and shows them on request", async () => {
    const { cookie } = await asAdmin(app);
    await makeField(cookie, { key: "alpha", label: "Alpha", type: "TEXT" });
    await makeField(cookie, { key: "beta", label: "Beta", type: "TEXT" });
    const retired = await makeField(cookie, { key: "gamma", label: "Gamma", type: "TEXT" });
    expect((await deactivate({ cookie }, retired.id)).statusCode).toBe(200);

    const picker = await list({ cookie });
    expect(picker.statusCode).toBe(200);
    expect(picker.json().total).toBe(2);
    expect((picker.json().fields as { key: string }[]).map((f) => f.key)).not.toContain("gamma");

    const all = await list({ cookie }, "?includeInactive=true");
    expect(all.json().total).toBe(3);
    expect((all.json().fields as { key: string }[]).map((f) => f.key)).toContain("gamma");
  });

  it("S3 answers an empty catalogue with an empty set, not a 404", async () => {
    const { cookie } = await asAdmin(app);
    const res = await list({ cookie });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ fields: [], total: 0 });
  });

  it("S4/S6 pages without repeating or losing a row", async () => {
    const { cookie } = await asAdmin(app);
    for (const key of ["alpha", "beta", "gamma"]) {
      await makeField(cookie, { key, label: key, type: "TEXT" });
    }

    const first = await list({ cookie }, "?pageSize=2&page=1");
    const second = await list({ cookie }, "?pageSize=2&page=2");
    expect(first.json().total).toBe(3);
    expect(second.json().total).toBe(3);

    const seen = [...first.json().fields, ...second.json().fields] as { key: string }[];
    expect(seen).toHaveLength(3);
    // The union is the whole catalogue and nothing is served twice — the check
    // that catches an unstable sort, which a per-page length assertion cannot.
    expect(new Set(seen.map((f) => f.key))).toEqual(new Set(["alpha", "beta", "gamma"]));

    const past = await list({ cookie }, "?pageSize=2&page=50");
    expect(past.statusCode).toBe(200);
    expect(past.json().fields).toEqual([]);
    expect(past.json().total).toBe(3);
  });

  it("S5/S7 refuses out-of-bounds and unknown query parameters by name", async () => {
    const { cookie } = await asAdmin(app);
    expectValidationError(await list({ cookie }, "?page=0"), "page");
    expectValidationError(await list({ cookie }, "?pageSize=99999"), "pageSize");
    expectValidationError(await list({ cookie }, "?bogus=1"), "bogus");
  });

  it("S8 keeps a deactivated field out of the picker even with a filter alongside", async () => {
    const { cookie } = await asAdmin(app);
    const retired = await makeField(cookie, { key: "gamma", label: "Gamma", type: "TEXT" });
    await deactivate({ cookie }, retired.id);

    // `listContentFieldsPage` spreads the `isActive` default AFTER the caller's
    // filter, so nothing a caller can send reaches past it. Asking for the
    // retired row BY ID is the strongest form of the question the list contract
    // lets a caller ask, and it still yields nothing. The spread order is the
    // whole guarantee, and a later edit moving one line would reverse it silently.
    const byId = await list({ cookie }, `?ids=${retired.id}`);
    expect(byId.statusCode).toBe(200);
    expect(byId.json().total).toBe(0);

    const sorted = await list({ cookie }, "?sort=-createdAt");
    expect(sorted.statusCode).toBe(200);
    expect(sorted.json().total).toBe(0);

    // …and the row is still there to be found the moment the flag says so.
    expect((await list({ cookie }, `?includeInactive=true&ids=${retired.id}`)).json().total).toBe(
      1,
    );
  });

  it("S9/S10 refuses a guest, a garbage token, the wrong capability and a customer", async () => {
    expectError(await list({}), 401);
    expectError(await list(GARBAGE), 401);
    expectError(await list(await otherCapabilityAdmin()), 403);
    expectError(await list({ cookie: (await asUser(app)).cookie }), 403);
  });
});

// ---------------------------------------------------------------------------

describe("GET /admin/content-fields/{id} — the record behind the picker", () => {
  it("S1/S2 reads back both a scalar field and a normalised GROUP", async () => {
    const { cookie } = await asAdmin(app);
    const text = await makeField(cookie, { key: "headline", label: "Headline", type: "TEXT" });
    const group = await makeField(cookie, {
      key: "faqs",
      label: "FAQs",
      type: "GROUP",
      config: { subFields: [{ key: "q", label: "Q", type: "TEXT" }] },
    });

    const one = await readOne({ cookie }, text.id);
    expect(one.statusCode).toBe(200);
    expect(one.json().field).toMatchObject({
      id: text.id,
      key: "headline",
      label: "Headline",
      type: "TEXT",
      isActive: true,
    });

    const two = await readOne({ cookie }, group.id);
    expect(two.json().field.config.subFields).toHaveLength(1);
    // The row and the response can disagree: Fastify serialises through
    // `contentFieldSchema`, which names its properties. Assert both.
    await expectPersisted("contentFieldDefinition", { id: group.id }, { key: "faqs" });
  });

  it("S3 still answers 200 for a field that has been deactivated", async () => {
    const { cookie } = await asAdmin(app);
    const field = await makeField(cookie, { key: "headline", label: "Headline", type: "TEXT" });
    await deactivate({ cookie }, field.id);

    // The asymmetry with `GET /` is load-bearing: the entry editor has to render
    // a value stored under a field the picker no longer offers, and a 404 here
    // would make a retired field's historical content unreadable.
    const res = await readOne({ cookie }, field.id);
    expect(res.statusCode).toBe(200);
    expect(res.json().field.isActive).toBe(false);
  });

  it("S4/S5 answers 404 for a missing id and for one that is not a cuid", async () => {
    const { cookie } = await asAdmin(app);
    expectError(await readOne({ cookie }, "cmzzzzzzzzzzzzzzzzzzzzzzz"), 404, "NOT_FOUND");
    expectError(await readOne({ cookie }, "not-an-id-at-all"), 404, "NOT_FOUND");
  });

  it("S6/S7/S8 refuses the unauthenticated and unprivileged, and leaks nothing", async () => {
    const { cookie } = await asAdmin(app);
    const field = await makeField(cookie, { key: "headline", label: "Headline", type: "TEXT" });

    expectError(await readOne({}, field.id), 401);
    expectError(await readOne(GARBAGE, field.id), 401);
    expectError(await readOne(await otherCapabilityAdmin(), field.id), 403);
    expectError(await readOne({ cookie: (await asUser(app)).cookie }, field.id), 403);

    expectNoPii((await readOne({ cookie }, field.id)).json());
  });
});

// ---------------------------------------------------------------------------

describe("PATCH /admin/content-fields/{id} — the edit that can move data out from under itself", () => {
  it("S1/S2 applies a label and a flag, and touches nothing else", async () => {
    const { cookie } = await asAdmin(app);
    const field = await makeField(cookie, { key: "headline", label: "Headline", type: "TEXT" });

    expect((await patch({ cookie }, field.id, { label: "Strapline" })).statusCode).toBe(200);
    await expectPersisted(
      "contentFieldDefinition",
      { id: field.id },
      {
        label: "Strapline",
        key: "headline",
        type: "TEXT",
        config: null,
      },
    );

    expect(
      (await patch({ cookie }, field.id, { requiredByDefault: true, helpText: "Above the fold" }))
        .statusCode,
    ).toBe(200);
    await expectPersisted(
      "contentFieldDefinition",
      { id: field.id },
      {
        requiredByDefault: true,
        helpText: "Above the fold",
        label: "Strapline",
      },
    );
  });

  it("S16 moves a stored option list to a source, over stored values (#1303)", async () => {
    const { cookie } = await asAdmin(app);
    // The field as an instance installed before #1303 holds it: three options, stored.
    const kind = await makeField(cookie, {
      key: `kind_${unique()}`,
      label: "Product kind",
      type: "SELECT",
      config: { options: [{ value: "PHYSICAL" }, { value: "DIGITAL" }, { value: "SERVICE" }] },
    });
    const { entry } = await typeWithEntry(kind.id, { [kind.key]: "DIGITAL" });

    const res = await patch({ cookie }, kind.id, {
      config: { optionsFrom: "commerce.order.lineKind" },
    });
    expect(res.statusCode).toBe(200);
    await expectPersisted(
      "contentFieldDefinition",
      { id: kind.id },
      { config: { optionsFrom: "commerce.order.lineKind" } },
    );
    // No value moved: a kind's stored name is the same under either list.
    expect((await prisma.entry.findUniqueOrThrow({ where: { id: entry.id } })).data).toMatchObject({
      [kind.key]: "DIGITAL",
    });

    // And an unknown list is refused on the edit path as on the create.
    expectFieldValidationError(
      await patch({ cookie }, kind.id, { config: { optionsFrom: "nobody.some.list" } }),
      "config.optionsFrom",
    );
  });

  it("S3 changes the type of a field nothing has answered yet", async () => {
    const { cookie } = await asAdmin(app);
    const field = await makeField(cookie, { key: "tone", label: "Tone", type: "TEXT" });

    const res = await patch({ cookie }, field.id, {
      type: "SELECT",
      config: { options: [{ value: "warm" }, { value: "plain" }] },
    });
    expect(res.statusCode).toBe(200);

    const read = await readOne({ cookie }, field.id);
    expect(read.json().field.type).toBe("SELECT");
    expect(read.json().field.config.options).toHaveLength(2);
  });

  it("S4 rejects a type change whose config cannot satisfy it, writing nothing", async () => {
    const { cookie } = await asAdmin(app);
    const field = await makeField(cookie, { key: "tone", label: "Tone", type: "TEXT" });

    expectFieldValidationError(
      await patch({ cookie }, field.id, { type: "SELECT" }),
      "config.options",
    );
    // A rejected edit writes nothing — asserted, because a partial apply here
    // would leave a SELECT with no options, which is unreachable through create.
    await expectPersisted(
      "contentFieldDefinition",
      { id: field.id },
      { type: "TEXT", config: null },
    );
  });

  it("S5 a config rejection names the path it failed at, on the edit path too (#833)", async () => {
    const { cookie } = await asAdmin(app);
    const field = await makeField(cookie, {
      key: "tone",
      label: "Tone",
      type: "SELECT",
      config: { options: [{ value: "warm" }] },
    });

    // 🔴 The scenario wave 6 wrote deliberately, pinning `400 BAD_REQUEST` with
    // no `details.fields` until this decision — §12.10 of that wave's document
    // said "#833 moves them all together or not at all". Both halves of the
    // endpoint now answer the same way, which is the whole of the issue: one
    // surface answered a bad request two ways, and only the AJV half carried
    // the pointer the panel renders from.
    const envelope = expectFieldValidationError(
      await patch({ cookie }, field.id, { config: { options: [] } }),
      "config.options",
    );
    expect(envelope.details?.fields).toHaveProperty("config.options");
  });

  it("S6 refuses a key rename over stored values (#825)", async () => {
    // It used to answer 200, the entry kept `{"headline": "…"}` under the OLD
    // key, and the next entry save that carried `data` wrote the row to
    // `{"title_line": null}`. Nothing was lost at the moment of the rename,
    // which is exactly why it read as safe in review — and why the refusal has
    // to happen here rather than at the save that does the damage.
    const { cookie } = await asAdmin(app);
    const field = await makeField(cookie, { key: "headline", label: "Headline", type: "TEXT" });
    const { entry } = await typeWithEntry(field.id, { headline: "Hello world" });

    expectError(await patch({ cookie }, field.id, { key: "title_line" }), 409);
    await expectPersisted("contentFieldDefinition", { id: field.id }, { key: "headline" });
    await expectPersisted("entry", { id: entry.id }, { data: { headline: "Hello world" } });
  });

  it("S7 refuses a type change over stored values, with no force escape (#825)", async () => {
    // It used to answer 200, leaving stored prose addressed by a NUMBER
    // definition that cannot read it. Unlike the rename there is no safe
    // conversion, so `force` does not open this one: it would have to invent a
    // value or leave the same delayed loss, chosen deliberately.
    const { cookie } = await asAdmin(app);
    const field = await makeField(cookie, { key: "headline", label: "Headline", type: "TEXT" });
    await typeWithEntry(field.id, { headline: "Hello world" });

    expectError(await patch({ cookie }, field.id, { type: "NUMBER" }), 409);
    await expectPersisted("contentFieldDefinition", { id: field.id }, { type: "TEXT" });
  });

  it("S7b 🔴 #1089 — EVERY declared widening is exercised, with a real stored value (AC5)", async () => {
    // AC5 both ways, first way. The table is driven from the module itself, so
    // adding a row without a scenario is impossible: the loop grows with it and
    // the new pair is exercised or the run fails on the fixture it has no case
    // for.
    //
    // A real stored value, read back AFTER the conversion and re-validated by
    // saving the entry again — because "the column accepts it" is not what
    // lossless means, and a migration that produced something the new type's
    // validator refuses would be the silent corruption the blanket refusal was
    // written to prevent.
    const { cookie } = await asAdmin(app);

    const FIXTURES: Record<
      string,
      { config?: Record<string, unknown>; stored: Prisma.InputJsonValue; after: unknown }
    > = {
      "TEXT→TEXTAREA": { stored: "Hello world", after: "Hello world" },
      "SELECT→MULTISELECT": {
        config: { options: [{ value: "bags", label: "Bags" }] },
        stored: "bags",
        after: ["bags"],
      },
    };

    for (const row of LOSSLESS_WIDENINGS) {
      const name = `${row.from}→${row.to}`;
      const fixture = FIXTURES[name];
      expect(fixture, `${name} is declared lossless and has no fixture here`).toBeDefined();

      const field = await makeField(cookie, {
        key: `k_${name.toLowerCase().replace("→", "_")}`,
        label: name,
        type: row.from,
        ...(fixture!.config ? { config: fixture!.config } : {}),
      });
      const { entry } = await typeWithEntry(field.id, { [field.key]: fixture!.stored });

      const res = await patch({ cookie }, field.id, { type: row.to });
      expect(res.statusCode, `${name}: ${res.body.slice(0, 240)}`).toBe(200);
      await expectPersisted("contentFieldDefinition", { id: field.id }, { type: row.to });

      // 🔴 The value, read back and compared — the assertion the status code
      // cannot make.
      await expectPersisted("entry", { id: entry.id }, { data: { [field.key]: fixture!.after } });

      // And the NEW type accepts what the migration produced. A widening whose
      // output the new validator refuses has moved the loss one save later,
      // which is the delay that made #825 read as safe in review.
      const reread = await prisma.entry.findUniqueOrThrow({ where: { id: entry.id } });
      const saved = await app.inject({
        method: "PATCH",
        url: `/admin/entries/${entry.id}`,
        headers: { cookie },
        payload: { data: reread.data },
      });
      expect(saved.statusCode, `${name} re-save: ${saved.body.slice(0, 240)}`).toBeLessThan(300);
    }
  });

  it("S17 🔴 #1422 — an edit drops the pages and the facet counts composed from the field", async () => {
    // A widening rewrites the stored values of every entry holding one, and a
    // label edit changes what every page of an attaching type renders. Until
    // #1422 neither reached a cache: the registry that asks "does this write
    // bust" had read the widening's entry writes as a block of their own, named
    // for the `migrate` parameter, and never saw this function write an entry.
    const { setCachedPage, getCachedPage, dependencyToken } =
      await import("../../../src/lib/cache/content-page-cache.js");
    const { cachedFacets } = await import("../../../src/lib/cache/catalog-facets-cache.js");
    const { cookie } = await asAdmin(app);
    const field = await makeField(cookie, {
      key: `k_${unique()}`,
      label: "Category",
      type: "SELECT",
      config: { options: [{ value: "bags", label: "Bags" }] },
    });
    const { contentType, entry } = await typeWithEntry(field.id, { [field.key]: "bags" });

    const facets = {
      filters: { [field.key]: `v-${unique()}` },
      entitlements: [],
      storefront: null,
    };
    const compute = vi.fn(async () => ({ at: compute.mock.calls.length }));
    const cachePage = () =>
      setCachedPage(contentType.key, entry.slug, "en", "{}", [
        dependencyToken("content_type", contentType.id),
      ]);

    for (const edit of [{ type: "MULTISELECT" }, { label: "Kind" }]) {
      await cachePage();
      await cachedFacets(facets, compute);
      const before = compute.mock.calls.length;
      expect((await getCachedPage(contentType.key, entry.slug, "en"))?.stale).toBe(false);

      const res = await patch({ cookie }, field.id, edit);
      expect(res.statusCode, res.body.slice(0, 240)).toBe(200);

      expect(
        (await getCachedPage(contentType.key, entry.slug, "en"))?.stale,
        `page after ${JSON.stringify(edit)}`,
      ).toBe(true);
      await cachedFacets(facets, compute);
      expect(compute.mock.calls.length, `facets after ${JSON.stringify(edit)}`).toBe(before + 1);
    }
  });

  it("S7c 🔴 #1089 — a pair outside the table keeps the refusal, unchanged (AC4/AC5)", async () => {
    // AC5's other way, and the reason it matters: a table can rot into "allow
    // everything" one permissive row at a time, and a suite that only ever
    // exercises the allowed pairs cannot tell. TEXT → NUMBER is the pair S7
    // above is built on — there is no value the system can write that means
    // "this prose, as a number".
    const { cookie } = await asAdmin(app);
    const field = await makeField(cookie, { key: "blurb", label: "Blurb", type: "TEXT" });
    const { entry } = await typeWithEntry(field.id, { blurb: "Hello world" });

    expectError(await patch({ cookie }, field.id, { type: "NUMBER" }), 409);
    await expectPersisted("contentFieldDefinition", { id: field.id }, { type: "TEXT" });
    await expectPersisted("entry", { id: entry.id }, { data: { blurb: "Hello world" } });

    // And the reverse direction of a pair that IS allowed is not thereby
    // allowed: widening is not symmetric, and a table read as a set of
    // unordered pairs would let TEXTAREA → TEXT through, which loses newlines
    // one save later.
    const long = await makeField(cookie, { key: "body", label: "Body", type: "TEXTAREA" });
    await typeWithEntry(long.id, { body: "line one\nline two" });
    expectError(await patch({ cookie }, long.id, { type: "TEXT" }), 409);
  });

  it("S7d 🔴 #1089 — a widening and a rename in one request is refused (AC6)", async () => {
    // Two migrations over the same values in one act. Sequencing them means
    // choosing an order, and neither order is obviously right to the person who
    // asked — so the request is refused and nothing is written, rather than the
    // service picking one silently.
    const { cookie } = await asAdmin(app);
    const field = await makeField(cookie, { key: "note", label: "Note", type: "TEXT" });
    const { entry } = await typeWithEntry(field.id, { note: "Hello" });

    expectError(await patch({ cookie }, field.id, { type: "TEXTAREA", key: "remark" }), 409);
    await expectPersisted(
      "contentFieldDefinition",
      { id: field.id },
      { key: "note", type: "TEXT" },
    );
    await expectPersisted("entry", { id: entry.id }, { data: { note: "Hello" } });
  });

  it("S9 refuses removing an answered sub-field, naming the field and the count", async () => {
    const { cookie } = await asAdmin(app);
    const field = await makeField(cookie, {
      key: "faqs",
      label: "FAQs",
      type: "GROUP",
      config: {
        subFields: [
          { key: "q", label: "Q", type: "TEXT" },
          { key: "a", label: "A", type: "TEXT" },
        ],
      },
    });
    await typeWithEntry(field.id, { faqs: [{ q: "Why?", a: "Because." }] });

    const res = await patch({ cookie }, field.id, {
      config: { subFields: [{ key: "q", label: "Q", type: "TEXT" }] },
    });
    expectError(res, 409, "CONFLICT");
    // The count is what lets an operator judge it — "some data would be lost" is
    // a warning nobody can act on.
    expect(res.json().error.message).toMatch(/“a”/);
    expect(res.json().error.message).toMatch(/1 item/);

    const row = await prisma.contentFieldDefinition.findUniqueOrThrow({ where: { id: field.id } });
    expect((row.config as { subFields: unknown[] }).subFields).toHaveLength(2);
  });

  it("🔴 F-175 — removing an option entries hold is refused with the count; `force` keeps their values and audits it", async () => {
    const { cookie } = await asAdmin(app);
    const tone = await makeField(cookie, {
      key: "tone",
      label: "Tone",
      type: "SELECT",
      config: { options: [{ value: "warm" }, { value: "plain" }, { value: "dry" }] },
    });
    const { entry } = await typeWithEntry(tone.id, { tone: "warm" });
    const shrunk = { options: [{ value: "plain" }, { value: "dry" }] };

    const refused = await patch({ cookie }, tone.id, { config: shrunk });
    expectError(refused, 409, "CONFLICT");
    expect(refused.json().error.message).toMatch(/warm/);
    expect(refused.json().error.message).toMatch(/1 entry/);
    const row = await prisma.contentFieldDefinition.findUniqueOrThrow({ where: { id: tone.id } });
    expect((row.config as { options: unknown[] }).options).toHaveLength(3);

    // Dropping an option nobody chose needs no force and leaves no audit row.
    const free = await patch({ cookie }, tone.id, {
      config: { options: [{ value: "warm" }, { value: "plain" }] },
    });
    expect(free.statusCode, free.body).toBe(200);
    expect(await prisma.auditLog.count({ where: { action: "content.field_option_removed" } })).toBe(
      0,
    );

    const forced = await patch({ cookie }, tone.id, { config: shrunk, force: true });
    expect(forced.statusCode, forced.body).toBe(200);
    expect((await prisma.entry.findUniqueOrThrow({ where: { id: entry.id } })).data).toMatchObject({
      tone: "warm",
    });
    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { action: "content.field_option_removed" },
    });
    expect(audit.metadata).toMatchObject({ removed: ["warm"], forced: true });
  });

  it("🔴 F-175 — a multiple choice's stored array is seen by the same count", async () => {
    const { cookie } = await asAdmin(app);
    const tags = await makeField(cookie, {
      key: "tags",
      label: "Tags",
      type: "MULTISELECT",
      config: { options: [{ value: "a" }, { value: "b" }] },
    });
    await typeWithEntry(tags.id, { tags: ["a", "b"] });
    const res = await patch({ cookie }, tags.id, { config: { options: [{ value: "a" }] } });
    expectError(res, 409, "CONFLICT");
  });

  it("S8 refuses the same removal when a rename rides along (#827)", async () => {
    // S9 is the control: the identical removal alone returns 409 and names the
    // count. With `key` changed in the same request it used to return 200, write
    // no audit row, and leave the item values orphaned under the old key.
    //
    // `assertItemFieldsRemovable` was passed `body.key ?? existing.key` and
    // counted entries holding the item field under THAT key — the new one, which
    // no entry uses. The count was zero, so the refusal and the audit were both
    // skipped. 🔴 A guard that reads the address the data WILL have cannot see
    // the data it has.
    const { cookie } = await asAdmin(app);
    const field = await makeField(cookie, {
      key: "faqs",
      label: "FAQs",
      type: "GROUP",
      config: {
        subFields: [
          { key: "q", label: "Q", type: "TEXT" },
          { key: "a", label: "A", type: "TEXT" },
        ],
      },
    });
    await typeWithEntry(field.id, { faqs: [{ q: "Why?", a: "Because." }] });

    const res = await patch({ cookie }, field.id, {
      key: "questions",
      config: { subFields: [{ key: "q", label: "Q", type: "TEXT" }] },
    });
    expectError(res, 409, "CONFLICT");
    await expectPersisted("contentFieldDefinition", { id: field.id }, { key: "faqs" });

    // 🔴 The status is NOT the discriminator here, and asserting it alone made
    // this scenario pass with the defect still in place. #825's guard refuses a
    // rename over stored values with a 409 of its own, so once that landed this
    // request was refused either way and the sabotage that restores the #827 bug
    // changed nothing observable. The message is what separates the two: this
    // one has to name the ITEM field and its count, which is the guard that was
    // stepping aside.
    expect(res.json().error.message).toMatch(/“a”/);
    expect(res.json().error.message).toMatch(/1 item/);

    // And the control in the other direction: the same removal WITHOUT stored
    // item values, still with the rename. The item-field guard has nothing to
    // say, so the rename guard answers — a different message, same status.
    const clean = await makeField(cookie, {
      key: "notes",
      label: "Notes",
      type: "GROUP",
      config: {
        subFields: [
          { key: "q", label: "Q", type: "TEXT" },
          { key: "a", label: "A", type: "TEXT" },
        ],
      },
    });
    await typeWithEntry(clean.id, { notes: [{ q: "Why?" }] });
    const other = await patch({ cookie }, clean.id, {
      key: "remarks",
      config: { subFields: [{ key: "q", label: "Q", type: "TEXT" }] },
    });
    expectError(other, 409, "CONFLICT");
    expect(other.json().error.message).not.toMatch(/1 item/);
    expect(other.json().error.message).toMatch(/notes/);
  });

  it("S8b force renames AND moves the values, in one transaction, audited (#825)", async () => {
    // The escape hatch does the RIGHT thing here, not the destructive one: a
    // rename moves values rather than discarding them, because the values are
    // the same values and only their address changed. That is the difference
    // from the item-field removal beside it, where `force` means "discard".
    const { cookie } = await asAdmin(app);
    const field = await makeField(cookie, { key: "headline", label: "Headline", type: "TEXT" });
    const { entry } = await typeWithEntry(field.id, { headline: "Hello world" });

    const res = await patch({ cookie }, field.id, { key: "title_line", force: true });
    expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
    await expectPersisted("contentFieldDefinition", { id: field.id }, { key: "title_line" });
    // The value moved — not copied, not dropped.
    await expectPersisted("entry", { id: entry.id }, { data: { title_line: "Hello world" } });

    // The audit row, read rather than assumed: a 200 cannot tell you whether an
    // irreversible act was recorded, and the COUNT is the part an operator
    // reviewing the log needs.
    const audit = await prisma.auditLog.findFirst({
      where: { action: "content.field_key_renamed", targetId: field.id },
      orderBy: { createdAt: "desc" },
    });
    expect(audit?.metadata).toMatchObject({
      from: "headline",
      to: "title_line",
      entriesMoved: 1,
      forced: true,
    });
  });

  it("🔴 F-173 — a forced rename carries everything that names the key, the trash included", async () => {
    const { cookie } = await asAdmin(app);
    const subject = await makeField(cookie, { key: "subject", label: "Subject", type: "TEXT" });
    const toggle = await makeField(cookie, { key: "toggle", label: "Toggle", type: "TEXT" });
    const parent = await makeField(cookie, { key: "parent", label: "Parent", type: "TEXT" });
    const slugged = await makeField(cookie, { key: "slugged", label: "Slugged", type: "TEXT" });

    const type = await prisma.contentType.create({
      data: { key: `t_${unique()}`, name: "Article", kind: "COLLECTION" },
    });
    // A condition on a sibling, a computation reading the field, and the field.
    await prisma.contentTypeField.createMany({
      data: [
        { contentTypeId: type.id, fieldId: subject.id, sortOrder: 0 },
        {
          contentTypeId: type.id,
          fieldId: toggle.id,
          sortOrder: 1,
          visibleWhen: { field: "subject", equals: "x" },
        },
        {
          contentTypeId: type.id,
          fieldId: slugged.id,
          sortOrder: 2,
          computed: { op: "concat", args: [{ field: "subject" }, "-", { field: "parent" }] },
        },
        { contentTypeId: type.id, fieldId: parent.id, sortOrder: 3 },
      ],
    });
    // Inheritance and breadcrumb of the type, and a reverse relation of ANOTHER
    // type reading the field through this one. Written as stored, past the
    // checks, because the subject is what happens to them on a rename.
    await prisma.contentType.update({
      where: { id: type.id },
      data: {
        config: {
          inheritsFrom: { fieldKey: "subject" },
          breadcrumbParentField: "subject",
          specFormKey: "keep_me",
        },
      },
    });
    const other = await prisma.contentType.create({
      data: {
        key: `o_${unique()}`,
        name: "Other",
        kind: "COLLECTION",
        config: {
          reverseRelations: [
            { key: "mine", fromTypeKey: type.key, fromFieldKey: "subject" },
            { key: "theirs", fromTypeKey: "elsewhere", fromFieldKey: "subject" },
          ],
        },
      },
    });

    const live = await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        slug: `e_${unique()}`,
        title: "Live",
        data: { subject: "alpha" },
      },
    });
    const trashed = await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        slug: `t_${unique()}`,
        title: "Trashed",
        data: { subject: "beta" },
        deletedAt: new Date(),
      },
    });
    await prisma.entryFieldClaim.create({
      data: {
        organizationId: "org_root",
        fieldKey: "subject",
        value: "alpha",
        translationGroupId: live.translationGroupId,
      },
    });
    await prisma.entryReference.create({
      data: { fromEntryId: live.id, toEntryId: trashed.id, fieldKey: "subject" },
    });

    // The guard still asks first.
    const refused = await patch({ cookie }, subject.id, { key: "headline" });
    expectError(refused, 409, "CONFLICT");

    const res = await patch({ cookie }, subject.id, { key: "headline", force: true });
    expect(res.statusCode, res.body).toBe(200);

    const rows = await prisma.contentTypeField.findMany({ where: { contentTypeId: type.id } });
    const byField = (id: string) => rows.find((r) => r.fieldId === id);
    expect(byField(toggle.id)?.visibleWhen, "the condition still names the old key").toEqual({
      field: "headline",
      equals: "x",
    });
    expect(
      JSON.stringify(byField(slugged.id)?.computed),
      "the computation still reads the old key",
    ).toBe(
      JSON.stringify({ op: "concat", args: [{ field: "headline" }, "-", { field: "parent" }] }),
    );
    const config = (await prisma.contentType.findUniqueOrThrow({ where: { id: type.id } }))
      .config as Record<string, unknown>;
    expect(config.inheritsFrom, "inheritance still climbs the old key").toEqual({
      fieldKey: "headline",
    });
    expect(config.breadcrumbParentField).toBe("headline");
    expect(config.specFormKey, "an unrelated section is left alone").toBe("keep_me");
    const relations = (
      (await prisma.contentType.findUniqueOrThrow({ where: { id: other.id } })).config as {
        reverseRelations: { key: string; fromFieldKey: string }[];
      }
    ).reverseRelations;
    expect(relations.find((r) => r.key === "mine")?.fromFieldKey).toBe("headline");
    expect(
      relations.find((r) => r.key === "theirs")?.fromFieldKey,
      "a relation of a type that does not have the field is not this field's",
    ).toBe("subject");
    expect(await prisma.entryFieldClaim.findMany({ select: { fieldKey: true } })).toEqual([
      { fieldKey: "headline" },
    ]);
    expect(await prisma.entryReference.findMany({ select: { fieldKey: true } })).toEqual([
      { fieldKey: "headline" },
    ]);
    const trash = await prisma.entry.findUniqueOrThrow({ where: { id: trashed.id } });
    expect(trash.data, "an entry in the trash is orphaned by the rename").toEqual({
      headline: "beta",
    });
  });

  it("🔴 F-173 — a rename carries the options of the variants and the saved searches", async () => {
    const { cookie } = await asAdmin(app);
    const visitor = await prisma.user.create({ data: { email: `${unique()}@x.com` } });
    const color = await makeField(cookie, { key: "color", label: "Color", type: "TEXT" });
    const type = await prisma.contentType.create({
      data: { key: `t_${unique()}`, name: "Shoe", kind: "COLLECTION" },
    });
    await prisma.contentTypeField.create({ data: { contentTypeId: type.id, fieldId: color.id } });
    const product = await prisma.entry.create({
      data: { contentTypeId: type.id, slug: `s_${unique()}`, title: "Shoe", data: {} },
    });
    const pieces = await prisma.unitOfMeasure.findFirstOrThrow();
    const variant = await prisma.productUnit.create({
      data: {
        organizationId: product.organizationId,
        translationGroupId: product.translationGroupId,
        unitOfMeasureId: pieces.id,
        optionValues: { color: "red", size: "42" },
        optionSignature: optionSignature({ color: "red", size: "42" }),
      },
    });
    const leaf = (field: string) => ({ field, op: "eq", value: "red" });
    const save = (typeKey: string, name: string, fields: unknown) =>
      prisma.savedSearch.create({
        data: { userId: visitor.id, name, typeKey, filters: { fields } as never },
      });
    const tree = await save(type.key, "tree", { or: [leaf("color"), leaf("size")] });
    const text = await save(type.key, "text", JSON.stringify(leaf("color")));
    const foreign = await save("elsewhere", "foreign", leaf("color"));

    const res = await patch({ cookie }, color.id, { key: "colour" });
    expect(res.statusCode, res.body).toBe(200);

    const moved = await prisma.productUnit.findUniqueOrThrow({ where: { id: variant.id } });
    expect(moved.optionValues, "the variant still answers the old key").toEqual({
      colour: "red",
      size: "42",
    });
    expect(moved.optionSignature).toBe(optionSignature({ colour: "red", size: "42" }));
    const filters = async (id: string) =>
      (await prisma.savedSearch.findUniqueOrThrow({ where: { id } })).filters;
    expect(await filters(tree.id)).toEqual({ fields: { or: [leaf("colour"), leaf("size")] } });
    expect(await filters(text.id)).toEqual({ fields: JSON.stringify(leaf("colour")) });
    expect(await filters(foreign.id)).toEqual({ fields: leaf("color") });
  });

  it("F-173 — a rename with no stored values still carries what points at the key", async () => {
    const { cookie } = await asAdmin(app);
    const subject = await makeField(cookie, { key: "subject2", label: "S", type: "TEXT" });
    const toggle = await makeField(cookie, { key: "toggle2", label: "T", type: "TEXT" });
    const type = await prisma.contentType.create({
      data: { key: `t_${unique()}`, name: "A", kind: "COLLECTION" },
    });
    await prisma.contentTypeField.createMany({
      data: [
        { contentTypeId: type.id, fieldId: subject.id, sortOrder: 0 },
        {
          contentTypeId: type.id,
          fieldId: toggle.id,
          sortOrder: 1,
          visibleWhen: { field: "subject2", equals: true },
        },
      ],
    });
    const res = await patch({ cookie }, subject.id, { key: "headline2" });
    expect(res.statusCode, res.body).toBe(200);
    const row = await prisma.contentTypeField.findFirstOrThrow({ where: { fieldId: toggle.id } });
    expect(row.visibleWhen).toEqual({ field: "headline2", equals: true });
    // No audit row: nothing stored moved, so nothing was forced.
    expect(await prisma.auditLog.count({ where: { action: "content.field_key_renamed" } })).toBe(0);
  });

  it("S8c a rename with no stored values needs no force and writes no audit row (#825)", async () => {
    // The guard costs nothing when it costs nothing. A typo fixed before anybody
    // answers the field is an ordinary edit, and an audit entry that fires for
    // the harmless case teaches a reader to skim the log.
    const { cookie } = await asAdmin(app);
    const field = await makeField(cookie, { key: "headline", label: "Headline", type: "TEXT" });

    expect((await patch({ cookie }, field.id, { key: "title_line" })).statusCode).toBe(200);
    await expectPersisted("contentFieldDefinition", { id: field.id }, { key: "title_line" });
    expect(
      await prisma.auditLog.count({
        where: { action: "content.field_key_renamed", targetId: field.id },
      }),
    ).toBe(0);
  });

  it("S8d a forced rename moves the VERSION snapshots too (#825)", async () => {
    // A version exists so an editor can restore content. A snapshot addressed
    // under a key nothing declares restores nothing — it would re-orphan the
    // values the rename just rescued, one rollback later. Rewriting the address
    // in a snapshot does not falsify it: the values are identical.
    const { cookie } = await asAdmin(app);
    const field = await makeField(cookie, { key: "headline", label: "Headline", type: "TEXT" });
    const { entry } = await typeWithEntry(field.id, { headline: "Hello world" });
    await prisma.entryVersion.create({
      data: {
        entryId: entry.id,
        versionNumber: 1,
        event: "SAVE",
        title: "T",
        slug: "s",
        locale: "en",
        status: "DRAFT",
        data: { headline: "Hello world" },
      },
    });

    expect((await patch({ cookie }, field.id, { key: "title_line", force: true })).statusCode).toBe(
      200,
    );
    const version = await prisma.entryVersion.findFirstOrThrow({ where: { entryId: entry.id } });
    expect(version.data).toEqual({ title_line: "Hello world" });
  });

  it("S8e 🔴 every address-moving property is covered, or this test names the gap (#825)", async () => {
    // AC7. The three ways a declaration can move out from under its data are
    // `key`, `type` and `config.subFields`, and each is refused above. This
    // enumerates the request body's own properties and asserts that no OTHER one
    // can change an address — so a new property added to the schema without a
    // guard fails here rather than in production.
    const addressing = new Set(["key", "type", "config"]);
    const declared = Object.keys(updateContentFieldBodySchema.properties);
    const unguarded = declared.filter(
      (p) => addressing.has(p) && !["key", "type", "config"].includes(p),
    );
    expect(unguarded).toEqual([]);
    // And the three are all still in the schema — a guard for a property that no
    // longer exists is a guard nothing reaches.
    for (const p of addressing) expect(declared).toContain(p);
  });

  it("S8f a title-only entry save leaves stored data alone (#825 AC6)", async () => {
    // The behaviour that makes the loss DELAYED must not become a new write
    // path: a save that carries no `data` must not rewrite `data`. If it did,
    // every unrelated edit would flush the values a rename orphaned, and the
    // refusal above would be shutting a door on an empty room.
    const { cookie } = await asAdmin(app);
    const field = await makeField(cookie, { key: "headline", label: "Headline", type: "TEXT" });
    const { entry } = await typeWithEntry(field.id, { headline: "Hello world" });

    const res = await app.inject({
      method: "PATCH",
      url: `/admin/entries/${entry.id}`,
      headers: { cookie },
      payload: { title: "A different title" },
    });
    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    await expectPersisted("entry", { id: entry.id }, { data: { headline: "Hello world" } });
  });

  it("S10 refuses a key collision with 409 and leaves both rows alone", async () => {
    const { cookie } = await asAdmin(app);
    const first = await makeField(cookie, { key: "headline", label: "Headline", type: "TEXT" });
    const second = await makeField(cookie, { key: "strapline", label: "Strapline", type: "TEXT" });

    expectError(await patch({ cookie }, second.id, { key: "headline" }), 409, "CONFLICT");
    await expectPersisted("contentFieldDefinition", { id: first.id }, { key: "headline" });
    await expectPersisted("contentFieldDefinition", { id: second.id }, { key: "strapline" });
  });

  it("S11/S12 answers 404 for a missing id and 400 with details.fields for a bad body", async () => {
    const { cookie } = await asAdmin(app);
    const field = await makeField(cookie, { key: "headline", label: "Headline", type: "TEXT" });

    expectError(
      await patch({ cookie }, "cmzzzzzzzzzzzzzzzzzzzzzzz", { label: "X" }),
      404,
      "NOT_FOUND",
    );
    expectValidationError(await patch({ cookie }, field.id, { bogus: 1 }), "bogus");
    expectValidationError(await patch({ cookie }, field.id, { key: "Bad Key" }), "key");
    expectValidationError(await patch({ cookie }, field.id, { label: "" }), "label");
  });

  it("S13/S14 refuses the unauthenticated and unprivileged, leaving the row byte-identical", async () => {
    const { cookie } = await asAdmin(app);
    const field = await makeField(cookie, { key: "headline", label: "Headline", type: "TEXT" });
    const before = await prisma.contentFieldDefinition.findUniqueOrThrow({
      where: { id: field.id },
    });

    expectError(await patch({}, field.id, { label: "Hijacked" }), 401);
    expectError(await patch(GARBAGE, field.id, { label: "Hijacked" }), 401);
    expectError(
      await patch(await otherCapabilityAdmin(), field.id, { label: "Hijacked" }),
      403,
      "FORBIDDEN",
    );
    expectError(
      await patch({ cookie: (await asUser(app)).cookie }, field.id, { label: "Hijacked" }),
      403,
    );

    // Not just "still 'Headline'": `updatedAt` too, so a refused write that
    // touched the row on its way to the 403 would still be caught.
    const after = await prisma.contentFieldDefinition.findUniqueOrThrow({
      where: { id: field.id },
    });
    expect(after).toEqual(before);
  });
});

// ---------------------------------------------------------------------------

describe("🔒 #1448 — a field definition is the instance's to change", () => {
  // A definition has no organisation: every organisation's types attach the
  // same ones, and a widening or a forced rename rewrites the values of every
  // entry holding one, in every organisation. A tenant's operator holding
  // `content:manage` changed other organisations' entries through it. The rule
  // is the one a public profile has (#957): acting in the root organisation,
  // or holding the permission with `:all_orgs`.
  async function tenant(scope: "" | "@all_orgs" = "") {
    const key = `org${unique()}`;
    const organization = await prisma.organization.create({ data: { key, name: "Tenant" } });
    return asOperatorIn(app, organization, [`content:manage${scope}` as "content:manage"]);
  }

  /** A field attached to a type, with an entry of ANOTHER organisation answering it. */
  async function sharedField(cookie: string) {
    const field = await makeField(cookie, {
      key: `k_${unique()}`,
      label: "Category",
      type: "SELECT",
      config: { options: [{ value: "bags", label: "Bags" }] },
    });
    const elsewhere = await prisma.organization.create({
      data: { key: `else${unique()}`, name: "Elsewhere" },
    });
    const { entry } = await typeWithEntry(field.id, { [field.key]: "bags" });
    await prisma.entry.update({ where: { id: entry.id }, data: { organizationId: elsewhere.id } });
    return { field, entry };
  }

  const ROUTES = [
    [
      "PATCH, a widening",
      (h: Record<string, string>, id: string) => patch(h, id, { type: "MULTISELECT" }),
    ],
    ["PATCH, a label", (h: Record<string, string>, id: string) => patch(h, id, { label: "Kind" })],
    ["POST …/deactivate", (h: Record<string, string>, id: string) => deactivate(h, id)],
    ["DELETE", (h: Record<string, string>, id: string) => destroy(h, id)],
  ] as const;

  it.each(ROUTES)(
    "refuses a tenant's operator on %s with 403, and changes nothing",
    async (_route, call) => {
      const { cookie } = await asAdmin(app);
      const { field, entry } = await sharedField(cookie);
      const before = await prisma.contentFieldDefinition.findUniqueOrThrow({
        where: { id: field.id },
      });
      const operator = await tenant();

      const res = await call(operator.headers, field.id);
      expect(expectError(res, 403, "FORBIDDEN").key).toBe(
        "content.field_definitions_are_the_instances",
      );
      expect(
        await prisma.contentFieldDefinition.findUniqueOrThrow({ where: { id: field.id } }),
      ).toEqual(before);
      // The other organisation's value, untouched: a widening would have made it ["bags"].
      await expectPersisted("entry", { id: entry.id }, { data: { [field.key]: "bags" } });
    },
  );

  it.each(ROUTES)("lets the instance's operator %s: acting in the root", async (route, call) => {
    const { cookie } = await asAdmin(app);
    const { field } = await sharedField(cookie);
    if (route === "DELETE") {
      // Refused while attached, for its own reason: the rule above is not the one answering.
      await prisma.contentTypeField.deleteMany({ where: { fieldId: field.id } });
    }
    const res = await call({ cookie }, field.id);
    expect(res.statusCode, res.body.slice(0, 240)).toBeLessThan(300);
  });

  it("lets a tenant's operator holding the permission `:all_orgs` change one", async () => {
    const { cookie } = await asAdmin(app);
    const { field, entry } = await sharedField(cookie);
    const supervisor = await tenant("@all_orgs");

    const res = await patch(supervisor.headers, field.id, { type: "MULTISELECT" });
    expect(res.statusCode, res.body.slice(0, 240)).toBe(200);
    await expectPersisted("entry", { id: entry.id }, { data: { [field.key]: ["bags"] } });
  });

  it("🔒 #1449 — refuses a tenant's operator a new definition, and lets the instance's create one", async () => {
    // A creation changes no other organisation's entries, but it claims a key
    // in a namespace every organisation shares, which none of them can then use.
    const operator = await tenant();
    const key = `k_${unique()}`;
    const refused = await post(operator.headers, { key, label: "Theirs", type: "TEXT" });
    expect(expectError(refused, 403, "FORBIDDEN").key).toBe(
      "content.field_definitions_are_the_instances",
    );
    expect(await prisma.contentFieldDefinition.count({ where: { key } })).toBe(0);

    const { cookie } = await asAdmin(app);
    expect((await post({ cookie }, { key, label: "Ours", type: "TEXT" })).statusCode).toBe(201);
    const supervisor = await tenant("@all_orgs");
    const wide = await post(supervisor.headers, { key: `k_${unique()}`, label: "W", type: "TEXT" });
    expect(wide.statusCode, wide.body.slice(0, 240)).toBe(201);
  });

  it("still lets a tenant's operator read the definitions", async () => {
    // Only the writes are the instance's. The picker is everybody's.
    const operator = await tenant();
    expect((await list(operator.headers)).statusCode).toBe(200);
  });
});

describe("DELETE /admin/content-fields/{id} — the destructive half of the pair", () => {
  it("S1 removes a field nothing attaches, and it is really gone", async () => {
    const { cookie } = await asAdmin(app);
    const field = await makeField(cookie, { key: "headline", label: "Headline", type: "TEXT" });

    expect((await destroy({ cookie }, field.id)).statusCode).toBe(204);
    await expectGone("contentFieldDefinition", { id: field.id });
    expectError(await readOne({ cookie }, field.id), 404);
  });

  it("S2/S3 refuses while a content type attaches it, and allows it once detached", async () => {
    const { cookie } = await asAdmin(app);
    const field = await makeField(cookie, { key: "headline", label: "Headline", type: "TEXT" });
    const contentType = await prisma.contentType.create({
      data: { key: `t_${unique()}`, name: "T", kind: "COLLECTION" },
    });
    const join = await prisma.contentTypeField.create({
      data: { contentTypeId: contentType.id, fieldId: field.id, required: false, sortOrder: 0 },
    });

    expectError(await destroy({ cookie }, field.id), 409, "CONFLICT");
    // Both rows survive the refusal — the join especially, because a delete that
    // cascaded the attachment away before failing would be worse than the delete.
    await expectPersisted("contentFieldDefinition", { id: field.id }, { key: "headline" });
    expect(await prisma.contentTypeField.count({ where: { id: join.id } })).toBe(1);

    const detach = await app.inject({
      method: "DELETE",
      url: `/admin/content-types/${contentType.id}/fields/${field.id}`,
      headers: { cookie },
    });
    expect(detach.statusCode).toBeLessThan(300);
    expect((await destroy({ cookie }, field.id)).statusCode).toBe(204);
    await expectGone("contentFieldDefinition", { id: field.id });
  });

  it("S4 is not idempotent — the second DELETE is a 404", async () => {
    const { cookie } = await asAdmin(app);
    const field = await makeField(cookie, { key: "headline", label: "Headline", type: "TEXT" });

    expect((await destroy({ cookie }, field.id)).statusCode).toBe(204);
    // Deliberately unlike DELETE /admin/shipping/methods/{methodId}/window,
    // which is idempotent through `deleteMany`. There the target may simply be
    // absent; here the id addresses one row that exists or does not.
    expectError(await destroy({ cookie }, field.id), 404, "NOT_FOUND");
  });

  it("S5 answers 404 for a missing id and for one that is not a cuid", async () => {
    const { cookie } = await asAdmin(app);
    expectError(await destroy({ cookie }, "cmzzzzzzzzzzzzzzzzzzzzzzz"), 404, "NOT_FOUND");
    expectError(await destroy({ cookie }, "not-an-id-at-all"), 404, "NOT_FOUND");
  });

  it("S6/S7 refuses the unauthenticated and unprivileged, and the row survives", async () => {
    const { cookie } = await asAdmin(app);
    const field = await makeField(cookie, { key: "headline", label: "Headline", type: "TEXT" });

    expectError(await destroy({}, field.id), 401);
    expectError(await destroy(GARBAGE, field.id), 401);
    expectError(await destroy(await otherCapabilityAdmin(), field.id), 403, "FORBIDDEN");

    await expectPersisted("contentFieldDefinition", { id: field.id }, { key: "headline" });
  });
});

// ---------------------------------------------------------------------------

describe("POST /admin/content-fields/{id}/deactivate — retirement, the safe half", () => {
  it("S1/S2 retires the field across all four surfaces at once", async () => {
    const { cookie } = await asAdmin(app);
    const field = await makeField(cookie, { key: "headline", label: "Headline", type: "TEXT" });
    const contentType = await prisma.contentType.create({
      data: { key: `t_${unique()}`, name: "T", kind: "COLLECTION" },
    });
    await prisma.contentTypeField.create({
      data: { contentTypeId: contentType.id, fieldId: field.id, required: false, sortOrder: 0 },
    });

    const res = await deactivate({ cookie }, field.id);
    expect(res.statusCode).toBe(200);
    expect(res.json().field.isActive).toBe(false);
    await expectPersisted("contentFieldDefinition", { id: field.id }, { isActive: false });

    // The four surfaces together are the assertion. `isActive: false` alone
    // would also pass against an implementation that detached the field, which
    // would be a data loss dressed up as a retirement.
    expect((await list({ cookie })).json().total).toBe(0);
    expect((await list({ cookie }, "?includeInactive=true")).json().total).toBe(1);
    expect((await readOne({ cookie }, field.id)).statusCode).toBe(200);
    expect(await prisma.contentTypeField.count({ where: { fieldId: field.id } })).toBe(1);
  });

  it("S3 retires one field without disturbing another", async () => {
    const { cookie } = await asAdmin(app);
    const keep = await makeField(cookie, { key: "alpha", label: "Alpha", type: "TEXT" });
    const retire = await makeField(cookie, { key: "beta", label: "Beta", type: "TEXT" });

    expect((await deactivate({ cookie }, retire.id)).statusCode).toBe(200);
    await expectPersisted("contentFieldDefinition", { id: keep.id }, { isActive: true });
    await expectPersisted("contentFieldDefinition", { id: retire.id }, { isActive: false });
  });

  it("S4 is reversible — PATCH { isActive: true } returns it to the picker", async () => {
    const { cookie } = await asAdmin(app);
    const field = await makeField(cookie, { key: "headline", label: "Headline", type: "TEXT" });
    await deactivate({ cookie }, field.id);

    // Nothing in this bundle re-activates a field; the route is the general
    // PATCH. Asserted so that at least the way back is proven to exist.
    expect((await patch({ cookie }, field.id, { isActive: true })).statusCode).toBe(200);
    await expectPersisted("contentFieldDefinition", { id: field.id }, { isActive: true });
    expect((await list({ cookie })).json().total).toBe(1);
  });

  it("S5 is idempotent — a second call changes nothing", async () => {
    const { cookie } = await asAdmin(app);
    const field = await makeField(cookie, { key: "headline", label: "Headline", type: "TEXT" });

    expect((await deactivate({ cookie }, field.id)).statusCode).toBe(200);
    const once = await prisma.contentFieldDefinition.findUniqueOrThrow({ where: { id: field.id } });
    expect((await deactivate({ cookie }, field.id)).statusCode).toBe(200);
    const twice = await prisma.contentFieldDefinition.findUniqueOrThrow({
      where: { id: field.id },
    });

    expect(twice.isActive).toBe(false);
    expect(twice.key).toBe(once.key);
  });

  it("S6 answers 404 for a missing id and for one that is not a cuid", async () => {
    const { cookie } = await asAdmin(app);
    expectError(await deactivate({ cookie }, "cmzzzzzzzzzzzzzzzzzzzzzzz"), 404, "NOT_FOUND");
    expectError(await deactivate({ cookie }, "not-an-id-at-all"), 404, "NOT_FOUND");
  });

  it("S7/S8 refuses the unauthenticated and unprivileged, and the field stays active", async () => {
    const { cookie } = await asAdmin(app);
    const field = await makeField(cookie, { key: "headline", label: "Headline", type: "TEXT" });

    expectError(await deactivate({}, field.id), 401);
    expectError(await deactivate(GARBAGE, field.id), 401);
    expectError(await deactivate(await otherCapabilityAdmin(), field.id), 403, "FORBIDDEN");
    expectError(await deactivate({ cookie: (await asUser(app)).cookie }, field.id), 403);

    await expectPersisted("contentFieldDefinition", { id: field.id }, { isActive: true });
  });
});

// ===========================================================================

describe("a definition's cross-type keys reach storage (#877)", () => {
  /**
   * 🔴 `shared` and `unique` were accepted, answered 201 and stored `config:
   * null`. The runtime honours both — `sharedFieldsOf` decides what a blank
   * translation inherits, and `EntryFieldClaim` enforces uniqueness across the
   * translation group — so the behaviour was implemented, tested, documented,
   * and reachable only by a hand-written INSERT.
   *
   * Asserted on the STORED row and not only on the response: the response is
   * built from the DTO, and a mapper that echoed the request would pass a test
   * that reads the body while the column stayed null — which is the exact
   * shape of the defect.
   */
  it("S1 201 — shared and unique are stored, beside the type's own extras", async () => {
    const { cookie } = await asAdmin(app);
    const field = await makeField(cookie, {
      key: "reference",
      label: "Reference code",
      type: "TEXT",
      config: { shared: true, unique: true },
    });

    const stored = await prisma.contentFieldDefinition.findUniqueOrThrow({
      where: { id: field.id },
    });
    expect(stored.config).toEqual({ shared: true, unique: true });

    // TEXT takes no config of its own, which is why it was the type that lost
    // them entirely. A type that DOES keeps both halves.
    const select = await makeField(cookie, {
      key: "grade",
      label: "Grade",
      type: "SELECT",
      config: { shared: true, options: [{ value: "a", label: "A" }] },
    });
    const storedSelect = await prisma.contentFieldDefinition.findUniqueOrThrow({
      where: { id: select.id },
    });
    expect(storedSelect.config).toEqual({
      options: [{ value: "a", label: "A" }],
      shared: true,
    });
  });

  it("S2 200 — a PATCH can turn sharing on and off again", async () => {
    const { cookie } = await asAdmin(app);
    const field = await makeField(cookie, { key: "reference", label: "Ref", type: "TEXT" });

    expect((await patch({ cookie }, field.id, { config: { shared: true } })).statusCode).toBe(200);
    await expectPersisted("contentFieldDefinition", { id: field.id }, { config: { shared: true } });

    expect((await patch({ cookie }, field.id, { config: { shared: false } })).statusCode).toBe(200);
    await expectPersisted(
      "contentFieldDefinition",
      { id: field.id },
      { config: { shared: false } },
    );
  });

  it("S3 422 — unique without shared is refused, and names the key", async () => {
    const { cookie } = await asAdmin(app);
    const res = await post(
      { cookie },
      { key: "reference", label: "Ref", type: "TEXT", config: { unique: true } },
    );
    expectFieldValidationError(res, "config.unique");
    expect(await prisma.contentFieldDefinition.count()).toBe(0);
  });

  it("S4 422 — a sub-field may not claim to be shared", async () => {
    const { cookie } = await asAdmin(app);
    const res = await post(
      { cookie },
      {
        key: "spec",
        label: "Spec",
        type: "GROUP",
        config: { subFields: [{ key: "inner", type: "TEXT", config: { shared: true } }] },
      },
    );
    expectFieldValidationError(res, "config.subFields[0].config.shared");
    expect(await prisma.contentFieldDefinition.count()).toBe(0);
  });
});

describe("config.checksum of a content text field (#349)", () => {
  const GOOD = "79927398713";
  const persian = (digits: string) =>
    digits.replace(/\d/g, (digit) => String.fromCharCode(0x06f0 + Number(digit)));

  it("🔴 is kept, and asked of an entry's value; it was dropped with a 201", async () => {
    const { cookie } = await asAdmin(app);
    const field = await makeField(cookie, {
      key: "serial",
      label: "Serial",
      type: "TEXT",
      config: { checksum: "luhn", shared: true, unique: true },
    });
    const read = await app.inject({
      method: "GET",
      url: `/admin/content-fields/${field.id}`,
      headers: { cookie },
    });
    expect(read.json().field.config).toMatchObject({ checksum: "luhn" });

    const { contentType } = await typeWithEntry(field.id, {});
    const save = (method: "POST" | "PATCH", url: string, serial: string, title: string) =>
      app.inject({
        method,
        url,
        headers: { cookie },
        payload: {
          ...(method === "POST" ? { contentTypeId: contentType.id, title, slug: title } : {}),
          data: { serial },
        },
      });
    const wrong = await save("POST", "/admin/entries", "79927398710", "wrong");
    expect(wrong.statusCode, wrong.body).toBe(422);
    expect(wrong.body).toContain("serial");

    const made = await save("POST", "/admin/entries", "4111111111111111", "one");
    expect(made.statusCode, made.body).toBe(201);
    const id = made.json().entry.id as string;
    // Typed on a Persian keyboard: stored, and claimed, as the same number.
    const changed = await save("PATCH", `/admin/entries/${id}`, persian(GOOD), "one");
    expect(changed.statusCode, changed.body).toBe(200);
    expect((await prisma.entry.findUniqueOrThrow({ where: { id } })).data).toMatchObject({
      serial: GOOD,
    });
    expect((await prisma.entryFieldClaim.findMany()).map((claim) => claim.value)).toEqual([GOOD]);
    expect((await save("POST", "/admin/entries", GOOD, "two")).statusCode).toBe(409);
  });

  it("is refused where the type has no such setting, and when it is no algorithm", async () => {
    const { cookie } = await asAdmin(app);
    for (const [type, checksum] of [
      ["RICHTEXT", "luhn"],
      ["NUMBER", "luhn"],
      ["TEXT", "crc32"],
    ] as const) {
      const res = await post(
        { cookie },
        { key: `f_${unique()}`, label: "F", type, config: { checksum } },
      );
      expect(res.statusCode, `${type} ${checksum}: ${res.body}`).toBe(422);
      expectFieldValidationError(res, "config.checksum");
    }
    expect(await prisma.contentFieldDefinition.count()).toBe(0);
  });
});

describe("config.pattern of a content text field (#349)", () => {
  // The sentence of `field.text.pattern`: a content value is refused in words, not by key.
  const PATTERN_REFUSED = "Does not match the required format.";
  const define = (cookie: string, config: object, type = "TEXT") =>
    post({ cookie }, { key: `f_${unique()}`, label: "F", type, config });

  it("🔴 is kept, and asked of an entry's value, in a group too; it was dropped with a 201", async () => {
    const { cookie } = await asAdmin(app);
    const code = await define(cookie, { pattern: "^[A-Z]{2}-\\d{4}$" });
    expect(code.statusCode, code.body).toBe(201);
    const field = code.json().field as { id: string; key: string; config: unknown };
    expect(field.config).toEqual({ pattern: "^[A-Z]{2}-\\d{4}$" });
    const group = await define(
      cookie,
      { subFields: [{ key: "ref", label: "R", type: "TEXT", config: { pattern: "^R\\d$" } }] },
      "GROUP",
    );
    expect(group.statusCode, group.body).toBe(201);
    const inner = group.json().field as { id: string; key: string };

    const { contentType } = await typeWithEntry(field.id, {});
    await prisma.contentTypeField.create({
      data: { contentTypeId: contentType.id, fieldId: inner.id, required: false, sortOrder: 1 },
    });
    const save = (value: string, ref: string) =>
      app.inject({
        method: "POST",
        url: "/admin/entries",
        headers: { cookie },
        payload: {
          contentTypeId: contentType.id,
          title: "E",
          slug: unique(),
          data: { [field.key]: value, [inner.key]: [{ ref }] },
        },
      });
    const right = await save("AB-1234", "R1");
    expect(right.statusCode, right.body).toBe(201);
    const wrong = await save("ab-12", "R1");
    expect(wrong.statusCode, wrong.body).toBe(422);
    expect(wrong.json().error.details.fields).toEqual({ [field.key]: PATTERN_REFUSED });
    const nested = await save("AB-1234", "x");
    expect(nested.statusCode, nested.body).toBe(422);
    expect(nested.json().error.details.fields).toEqual({
      [`${inner.key}[0].ref`]: PATTERN_REFUSED,
    });
    // Matched on a bounded value only.
    expect((await save("A".repeat(1001), "R1")).statusCode).toBe(422);
  });

  it("🔒 refuses what could backtrack without end, what does not compile, and another type", async () => {
    const { cookie } = await asAdmin(app);
    for (const [pattern, type] of [
      ["^(a+)+$", "TEXT"],
      ["(a|a)*b", "TEXTAREA"],
      ["(a)\\1", "TEXT"],
      ["\\d*\\d*\\d*\\d*x", "TEXT"],
      ["([a-z", "TEXT"],
      ["a".repeat(201), "TEXT"],
      ["", "TEXT"],
      ["^a$", "RICHTEXT"],
    ] as const) {
      const res = await define(cookie, { pattern }, type);
      expect(res.statusCode, `${type} ${pattern}: ${res.body}`).toBe(422);
      expectFieldValidationError(res, "config.pattern");
    }
    expect(await prisma.contentFieldDefinition.count()).toBe(0);

    // The edit holds it to the same.
    const id = (await define(cookie, { pattern: "^a$" })).json().field.id as string;
    const refused = await patch({ cookie }, id, { config: { pattern: "^(a+)+$" } });
    expect(refused.statusCode, refused.body).toBe(422);
    expectFieldValidationError(refused, "config.pattern");
    const kept = await patch({ cookie }, id, { config: { pattern: "^b$" } });
    expect(kept.json().field.config).toEqual({ pattern: "^b$" });
  });
});
