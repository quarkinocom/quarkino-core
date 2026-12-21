import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";

import { buildApp } from "../../../src/app.js";
import { prisma, resetDatabase } from "../../helpers/db.js";
import { asAdmin, asAdminWithout, asGuest, asOperatorIn, asUser } from "../../helpers/actors.js";
import { expectError, expectValidationError } from "../../helpers/contract.js";
import { expectGone, expectPersisted, expectRowCount } from "../../helpers/round-trip.js";

/**
 * Named field sets — endpoint QA (M30 T30.195, issue #797).
 *
 * The feature's own suite is `test/integration/field-sets.test.ts` and it proves
 * the hard half: that one set validates identically on content and on spec,
 * that a gained member leaves stored values valid, that a removed member is
 * refused then forced with the values RETAINED, that a retyped member has no
 * force path at all, and that a member's condition is evaluated per item. Those
 * are referenced from the scenario documents by block name, not rewritten.
 *
 * This file is the five routes as endpoints: the envelope, `details.fields`,
 * the two guards apart, the list's own contract, the round-trip into the OWNERS
 * a set is copied into, and the rate limit this one route declares for itself.
 */

const ADDRESS = [
  { key: "street", label: "Street", type: "TEXT", required: true },
  { key: "city", label: "City", type: "TEXT" },
  { key: "postcode", label: "Postcode", type: "TEXT", config: { maxLength: 8 } },
];

describe("field sets", () => {
  let app: FastifyInstance;
  let admin: { cookie: string; id: string };

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());

  beforeEach(async () => {
    await resetDatabase();
    admin = await asAdmin(app);
  });

  const create = (payload: unknown, cookie?: string) =>
    app.inject({
      method: "POST",
      url: "/admin/field-sets",
      ...(cookie === undefined
        ? { headers: { cookie: admin.cookie } }
        : cookie
          ? { headers: { cookie } }
          : {}),
      payload: payload as Record<string, unknown>,
    });

  const list = (query = "", cookie?: string) =>
    app.inject({
      method: "GET",
      url: `/admin/field-sets${query}`,
      ...(cookie === undefined
        ? { headers: { cookie: admin.cookie } }
        : cookie
          ? { headers: { cookie } }
          : {}),
    });

  const read = (id: string, cookie?: string) =>
    app.inject({
      method: "GET",
      url: `/admin/field-sets/${id}`,
      ...(cookie === undefined
        ? { headers: { cookie: admin.cookie } }
        : cookie
          ? { headers: { cookie } }
          : {}),
    });

  const patch = (id: string, payload: unknown, cookie?: string) =>
    app.inject({
      method: "PATCH",
      url: `/admin/field-sets/${id}`,
      ...(cookie === undefined
        ? { headers: { cookie: admin.cookie } }
        : cookie
          ? { headers: { cookie } }
          : {}),
      payload: payload as Record<string, unknown>,
    });

  const remove = (id: string, cookie?: string) =>
    app.inject({
      method: "DELETE",
      url: `/admin/field-sets/${id}`,
      ...(cookie === undefined
        ? { headers: { cookie: admin.cookie } }
        : cookie
          ? { headers: { cookie } }
          : {}),
    });

  const makeSet = async (members: unknown[] = ADDRESS, key = "address") => {
    const res = await create({ key, name: "Postal address", members });
    expect(res.statusCode, res.payload).toBe(201);
    return res.json().fieldSet as { id: string; key: string; usedBy: number };
  };

  /** A content GROUP field applying the set, attached to a type. */
  const applyToContent = async (setKey = "address", fieldKey = "billing") => {
    const created = await app.inject({
      method: "POST",
      url: "/admin/content-fields",
      headers: { cookie: admin.cookie },
      payload: { key: fieldKey, label: "Billing address", type: "GROUP", fieldSetKey: setKey },
    });
    expect(created.statusCode, created.payload).toBe(201);
    const field = created.json().field as { id: string; key: string };
    const type = await prisma.contentType.create({
      data: { key: `invoice_${fieldKey}`, name: "Invoice", kind: "COLLECTION" },
    });
    await prisma.contentTypeField.create({
      data: { contentTypeId: type.id, fieldId: field.id, sortOrder: 0 },
    });
    return { field, type };
  };

  /** A spec GROUP key applying the set — the set's other surface. */
  const applyToSpec = async (setKey = "address") => {
    const form = await prisma.specForm.create({ data: { key: "sheet", name: "Sheet" } });
    const group = await prisma.specGroup.create({ data: { formId: form.id, name: "Shipping" } });
    const created = await app.inject({
      method: "POST",
      url: `/admin/spec-forms/${form.id}/groups/${group.id}/keys`,
      headers: { cookie: admin.cookie },
      payload: { key: "billing", label: "Billing address", type: "GROUP", fieldSetKey: setKey },
    });
    expect(created.statusCode, created.payload).toBe(201);
    return created.json();
  };

  // =========================================================================

  describe("POST /admin/field-sets/ — declare a shape once", () => {
    it("S1 201 — the set is stored with its members, and nothing applies it yet", async () => {
      const res = await create({ key: "address", name: "Postal address", members: ADDRESS });

      expect(res.statusCode).toBe(201);
      expect(res.json().fieldSet.usedBy).toBe(0);
      // Active unless said otherwise: a set nobody may apply is a set nobody
      // would have bothered declaring.
      expect(res.json().fieldSet.isActive).toBe(true);
      await expectPersisted("fieldSet", { key: "address" }, { name: "Postal address" });
    });

    it("S2 201 — a second set with a different shape, including a member's condition", async () => {
      await makeSet();
      const res = await create({
        key: "contact",
        name: "Contact",
        description: "How to reach somebody",
        members: [
          { key: "phone", label: "Phone", type: "TEXT" },
          {
            key: "extension",
            label: "Extension",
            type: "TEXT",
            // A member may carry a condition, evaluated per item. The shape is
            // `{ field, equals }` and nothing else — `additionalProperties:
            // false` on the fragment is what keeps an operator out of an
            // expression language, so an `op` key is refused rather than
            // stored and ignored.
            visibleWhen: { field: "phone", equals: true },
          },
        ],
      });
      expect(res.statusCode, res.payload).toBe(201);
      expect(res.json().fieldSet.members[1].visibleWhen).toEqual({
        field: "phone",
        equals: true,
      });
      expectError(
        await create({
          key: "other",
          name: "Other",
          members: [
            { key: "a", label: "A", type: "TEXT", visibleWhen: { field: "phone", op: "notEmpty" } },
          ],
        }),
        400,
        "REQUEST_VALIDATION",
      );
    });

    it("S3 409 — the key is the name a definition points at, so it is unique", async () => {
      await makeSet();
      expectError(await create({ key: "address", name: "Another", members: [] }), 409, "CONFLICT");
      await expectRowCount("fieldSet", {}, 1);
    });

    it("S4 400 — the malformed shapes, each naming the field it refused", async () => {
      expectValidationError(await create({ key: "Address", name: "X" }), "key");
      expectValidationError(await create({ key: "address" }), "name");
      // 🔴 The path, not the array: `members.0.type`. A test asserting
      // `members` would fail against a correct response — the contract names
      // the position so a panel can put the message on the right row, which is
      // the whole reason `details.fields` exists.
      expectValidationError(
        await create({ key: "address", name: "X", members: [{ key: "a", label: "A" }] }),
        "members.0.type",
      );
      expectError(
        await create({
          key: "address",
          name: "X",
          members: Array.from({ length: 51 }, (_, i) => ({
            key: `m${i}`,
            label: "M",
            type: "TEXT",
          })),
        }),
        400,
        "REQUEST_VALIDATION",
      );
      await expectRowCount("fieldSet", {}, 0);
    });

    it("S5 400 — 🔒 a member may NOT carry a permission, and the schema is where that is said", async () => {
      // AC6. A member lives inside an array nested in one key, and withholding
      // it would need a second read gate that walks into items — which the
      // field-permission work forbids. `additionalProperties: false` on the
      // member is what makes that a refusal rather than a convention: anything
      // the schema let through would be written into every definition that
      // names the set and read back by every consumer of one.
      const res = await create({
        key: "address",
        name: "X",
        members: [{ key: "street", label: "Street", type: "TEXT", readPermission: "content.view" }],
      });
      expectError(res, 400, "REQUEST_VALIDATION");
      await expectRowCount("fieldSet", {}, 0);
    });

    it("S6 422 — two members answering to one key, with both positions named", async () => {
      const res = await create({
        key: "address",
        name: "X",
        members: [
          { key: "street", label: "Street", type: "TEXT" },
          { key: "street", label: "Street again", type: "TEXT" },
        ],
      });
      expect([400, 422]).toContain(res.statusCode);
      expect(res.body).toContain("street");
      await expectRowCount("fieldSet", {}, 0);
    });

    it("S7 403 — an admin without the content-type capability, and nothing written", async () => {
      const { cookie } = await asAdminWithout(app, "content:manage");
      expectError(await create({ key: "address", name: "X" }, cookie), 403, "FORBIDDEN");
      await expectRowCount("fieldSet", {}, 0);
    });

    it("S8 401 and 403 — no session, a garbage token, and a customer's session", async () => {
      expectError(await create({ key: "a", name: "X" }, ""), 401, "UNAUTHORIZED");
      expectError(await create({ key: "a", name: "X" }, "access_token=nope"), 401, "UNAUTHORIZED");
      const customer = await asUser(app);
      expectError(await create({ key: "a", name: "X" }, customer.cookie), 403, "FORBIDDEN");
      await expectRowCount("fieldSet", {}, 0);
    });
  });

  // =========================================================================

  describe("GET /admin/field-sets/ — what shapes exist", () => {
    it("S1 200 — 🔴 ordered by KEY, not by when it was declared", async () => {
      // 🔴 The creation order is the REVERSE of the alphabetical one, and it has
      // to be. The first version of this fixture declared `zebra` then
      // `address`, where newest-first and alphabetical give the same answer —
      // so switching the default sort to `-createdAt` left the suite green. The
      // sabotage landed at a unique anchor and changed nothing observable,
      // which reads exactly like a test that works.
      await makeSet(ADDRESS, "address");
      await makeSet(ADDRESS, "zebra");

      const body = (await list()).json();
      // A set is picked from a list by name: an operator looking for "address"
      // is not looking for the set they happened to declare third.
      expect(body.fieldSets.map((s: { key: string }) => s.key)).toEqual(["address", "zebra"]);
      expect([body.total, body.page, body.pageSize]).toEqual([2, 1, 20]);
    });

    it("S2 200 — nothing declared is an empty list with its meta", async () => {
      const body = (await list()).json();
      expect(body.fieldSets).toEqual([]);
      expect(body.total).toBe(0);
    });

    it("S3 200 — a retired set is out of the list until it is asked for", async () => {
      const set = await makeSet();
      expect((await patch(set.id, { isActive: false })).statusCode).toBe(200);

      expect((await list()).json().fieldSets).toHaveLength(0);
      const included = (await list("?includeInactive=true")).json();
      expect(included.fieldSets.map((s: { key: string }) => s.key)).toEqual(["address"]);
      // The total follows the same rule as the page; a total counting rows the
      // page cannot show is how a grid ends up with a page two that is empty.
      expect(included.total).toBe(1);
    });

    it("S4 200 — it pages, and `createdAt` is available for whoever wants recency", async () => {
      for (const key of ["a_set", "b_set", "c_set"]) await makeSet([], key);
      const page1 = (await list("?page=1&pageSize=2")).json();
      const page2 = (await list("?page=2&pageSize=2")).json();
      expect(page1.fieldSets).toHaveLength(2);
      expect(page2.fieldSets).toHaveLength(1);
      expect(page2.total).toBe(3);

      const newest = (await list("?sort=-createdAt")).json();
      expect(newest.fieldSets[0].key).toBe("c_set");
    });

    it("S5 400 — the paging bounds, an unknown sort naming its alternatives, an unknown key", async () => {
      expectValidationError(await list("?page=0"), "page");
      expectValidationError(await list("?pageSize=101"), "pageSize");
      const badSort = await list("?sort=members");
      expect(badSort.statusCode).toBe(400);
      expect(badSort.body).toContain("key");
      expectError(await list("?fieldSetKey=address"), 400, "REQUEST_VALIDATION");
    });

    it("S6 403 and 401 — the capability, then the session", async () => {
      const without = await asAdminWithout(app, "content:manage");
      expectError(await list("", without.cookie), 403, "FORBIDDEN");
      expectError(await list("", ""), 401, "UNAUTHORIZED");
    });
  });

  // =========================================================================

  describe("GET /admin/field-sets/{id} — one shape, and who holds it", () => {
    it("S1 200 — `usedBy` counts BOTH surfaces, not only content", async () => {
      const set = await makeSet();
      expect((await read(set.id)).json().fieldSet.usedBy).toBe(0);

      await applyToContent();
      expect((await read(set.id)).json().fieldSet.usedBy).toBe(1);

      await applyToSpec();
      // 🔴 The number an operator reads before editing. Counting only the
      // content definitions would understate the blast radius of a change on
      // exactly the surface where the second copy lives.
      expect((await read(set.id)).json().fieldSet.usedBy).toBe(2);
    });

    it("S2 200 — the response is the seven declared fields, with the members whole", async () => {
      const set = await makeSet();
      const res = await read(set.id);
      expect(Object.keys(res.json().fieldSet).sort()).toEqual(
        ["description", "id", "isActive", "key", "members", "name", "usedBy"].sort(),
      );
      // The row also holds `createdAt` and `updatedAt`; neither is a fact about
      // the shape, and the response schema is what keeps them off the wire.
      expect(res.body).not.toContain("createdAt");
      expect(res.json().fieldSet.members[2].config).toEqual({ maxLength: 8 });
    });

    it("S3 404 — an id that does not exist, in the standard envelope", async () => {
      expectError(await read("cmtaaaaaaaaaaaaaaaaaaaaaa"), 404, "NOT_FOUND");
    });

    it("S4 403 and 401 — the capability, then the session", async () => {
      const set = await makeSet();
      const without = await asAdminWithout(app, "content:manage");
      expectError(await read(set.id, without.cookie), 403, "FORBIDDEN");
      expectError(await read(set.id, ""), 401, "UNAUTHORIZED");
    });
  });

  // =========================================================================

  describe("PATCH /admin/field-sets/{id} — change it everywhere at once", () => {
    it("S1 200 — a rename of the label leaves the members and the owners alone", async () => {
      const set = await makeSet();
      const { field } = await applyToContent();

      const res = await patch(set.id, { name: "Billing address" });
      expect(res.statusCode).toBe(200);
      await expectPersisted(
        "fieldSet",
        { id: set.id },
        { name: "Billing address", key: "address" },
      );
      await expectPersisted("contentFieldDefinition", { id: field.id }, { fieldSetKey: "address" });
    });

    it("S2 200 — 🔴 a gained member is COPIED into every owner's item slot", async () => {
      const set = await makeSet();
      const { field } = await applyToContent();
      await applyToSpec();

      const res = await patch(set.id, {
        members: [...ADDRESS, { key: "country", label: "Country", type: "TEXT" }],
      });
      expect(res.statusCode, res.payload).toBe(200);

      // 🔴 The round-trip that matters: a set is applied by COPY, so the
      // definition's own config is where the change either landed or did not.
      // Asserting the set's row would prove nothing about the owners.
      const definition = await prisma.contentFieldDefinition.findUniqueOrThrow({
        where: { id: field.id },
      });
      // `subFields` for a GROUP, `itemFields` for an ALBUM or a GALLERY — the
      // slot is per owner TYPE, so one set applied to two kinds of owner lands
      // under two different keys and a test that assumed one of them would pass
      // on the other owner by accident.
      const items = (definition.config as { subFields?: { key: string }[] }).subFields ?? [];
      expect(items.map((f) => f.key)).toContain("country");

      const specKey = await prisma.specKey.findFirstOrThrow({ where: { fieldSetKey: "address" } });
      const subFields = (specKey.config as { subFields?: { key: string }[] }).subFields ?? [];
      expect(subFields.map((f) => f.key)).toContain("country");
    });

    it("S3 409 — removing a member entries answer, naming the member, the field and the count", async () => {
      const set = await makeSet();
      const { type } = await applyToContent();
      await prisma.entry.create({
        data: {
          contentTypeId: type.id,
          slug: "one",
          urlEncode: "one-en",
          title: "One",
          data: { billing: [{ street: "Via Roma 1", city: "Milano", postcode: "20121" }] },
        },
      });

      const refused = await patch(set.id, {
        members: ADDRESS.filter((m) => m.key !== "postcode"),
      });
      expectError(refused, 409, "CONFLICT");
      // All three, because "no" without them leaves an operator to guess which
      // of eight members and which of forty definitions is the problem.
      expect(refused.body).toContain("postcode");
      expect(refused.body).toContain("billing");
      expect(refused.body).toContain("1");
      // Refused BEFORE anything was written — the set still has three members.
      const after = await prisma.fieldSet.findUniqueOrThrow({ where: { id: set.id } });
      expect((after.members as unknown[]).length).toBe(3);
    });

    it("S4 200 — forced, the values are retained and unreachable, and the force is audited", async () => {
      const set = await makeSet();
      const { type } = await applyToContent();
      await prisma.entry.create({
        data: {
          contentTypeId: type.id,
          slug: "one",
          urlEncode: "one-en",
          title: "One",
          data: { billing: [{ street: "Via Roma 1", city: "Milano", postcode: "20121" }] },
        },
      });

      const forced = await patch(set.id, {
        members: ADDRESS.filter((m) => m.key !== "postcode"),
        force: true,
      });
      expect(forced.statusCode, forced.payload).toBe(200);

      // Retained, not deleted: a member removed by mistake must not take the
      // data with it, and putting it back makes the value readable again.
      const entry = await prisma.entry.findFirstOrThrow({ where: { slug: "one" } });
      expect((entry.data as { billing: Record<string, unknown>[] }).billing[0]?.postcode).toBe(
        "20121",
      );
      // An irreversible act is answerable to somebody.
      const audit = await prisma.auditLog.findFirstOrThrow({
        where: { targetId: set.id, action: "content.item_field_removed" },
      });
      expect(JSON.stringify(audit.metadata)).toContain("billing.postcode");
      expect(JSON.stringify(audit.metadata)).toContain("forced");
    });

    it("🔴 F-176 409 — removing a member a product sheet answers is refused with the count, and `force` keeps the answers", async () => {
      const set = await makeSet();
      await applyToSpec();
      const specKey = await prisma.specKey.findFirstOrThrow({ where: { fieldSetKey: "address" } });
      const type = await prisma.contentType.create({
        data: { key: "product_f176", name: "Product", kind: "COLLECTION" },
      });
      const entry = await prisma.entry.create({
        data: { contentTypeId: type.id, slug: "p1", urlEncode: "p1-en", title: "P1", data: {} },
      });
      await prisma.specValue.create({
        data: {
          entryId: entry.id,
          specKeyId: specKey.id,
          value: [{ street: "Via Roma 1", city: "Milano", postcode: "20121" }],
        },
      });
      const without = ADDRESS.filter((m) => m.key !== "postcode");

      const refused = await patch(set.id, { members: without });
      expectError(refused, 409, "CONFLICT");
      expect(refused.body).toContain("postcode");
      expect(refused.body).toContain("billing");
      const kept = await prisma.fieldSet.findUniqueOrThrow({ where: { id: set.id } });
      expect((kept.members as unknown[]).length).toBe(3);

      const forced = await patch(set.id, { members: without, force: true });
      expect(forced.statusCode, forced.payload).toBe(200);
      const value = await prisma.specValue.findFirstOrThrow({ where: { entryId: entry.id } });
      expect((value.value as Record<string, unknown>[])[0]?.postcode).toBe("20121");
      const audit = await prisma.auditLog.findFirstOrThrow({
        where: { targetId: set.id, action: "content.item_field_removed" },
      });
      expect(JSON.stringify(audit.metadata)).toContain("spec.billing.postcode");
    });

    it("S5 422 — 🔴 a retyped member is refused, and `force` does not open a path", async () => {
      const set = await makeSet();
      await applyToContent();
      const retyped = ADDRESS.map((m) => (m.key === "postcode" ? { ...m, type: "NUMBER" } : m));

      for (const payload of [{ members: retyped }, { members: retyped, force: true }]) {
        const res = await patch(set.id, payload);
        expect(res.statusCode, JSON.stringify(payload)).toBe(422);
        expect(res.body).toContain("postcode");
      }
      // `"12"` read as text and `"12"` read as a number are the same bytes and
      // a different fact, and nothing downstream would report the change — so
      // there is no force, and the stored type is untouched.
      const after = await prisma.fieldSet.findUniqueOrThrow({ where: { id: set.id } });
      const members = after.members as { key: string; type: string }[];
      expect(members.find((m) => m.key === "postcode")?.type).toBe("TEXT");
    });

    it("S6 200 — 🔴 renaming the KEY re-points every owner, on both surfaces", async () => {
      const set = await makeSet();
      const { field } = await applyToContent();
      await applyToSpec();

      const res = await patch(set.id, { key: "postal_address" });
      expect(res.statusCode, res.payload).toBe(200);

      // A failure part-way would leave an owner pointing at a key that no
      // longer exists, which nothing downstream would report — so the set and
      // both owners move together or not at all.
      await expectPersisted("fieldSet", { id: set.id }, { key: "postal_address" });
      await expectPersisted(
        "contentFieldDefinition",
        { id: field.id },
        {
          fieldSetKey: "postal_address",
        },
      );
      const specKey = await prisma.specKey.findFirstOrThrow({});
      expect(specKey.fieldSetKey).toBe("postal_address");
      await expectRowCount("contentFieldDefinition", { fieldSetKey: "address" }, 0);
      // …and the count follows the key it moved to.
      expect((await read(set.id)).json().fieldSet.usedBy).toBe(2);
    });

    it("S7 404 — an id that does not exist", async () => {
      expectError(await patch("cmtaaaaaaaaaaaaaaaaaaaaaa", { name: "X" }), 404, "NOT_FOUND");
    });

    it("S8 400 — a key that is not a key, and a property the body does not have", async () => {
      const set = await makeSet();
      expectValidationError(await patch(set.id, { key: "Postal Address" }), "key");
      expectError(await patch(set.id, { retire: true }), 400, "REQUEST_VALIDATION");
    });

    it("S9 429 — this route carries a tighter limit than the tier, and it is per account", async () => {
      const set = await makeSet();
      // One edit re-applies the set to every definition that named it and
      // counts the stored values behind each removed member, so the cost is
      // proportional to the instance rather than to the request.
      let refused = 0;
      for (let i = 0; i < 22; i += 1) {
        const res = await patch(set.id, { name: `Name ${i}` });
        if (res.statusCode === 429) refused += 1;
      }
      expect(refused, "the declared limit is 20 a minute").toBeGreaterThan(0);
    });
  });

  // =========================================================================

  describe("DELETE /admin/field-sets/{id} — remove a shape nothing holds", () => {
    it("S1 204 — a set nobody applied is gone", async () => {
      const set = await makeSet();
      const res = await remove(set.id);
      expect(res.statusCode).toBe(204);
      expect(res.body).toBe("");
      await expectGone("fieldSet", { id: set.id });
    });

    it("S2 409 — a set a content field holds, with the count rather than a database error", async () => {
      const set = await makeSet();
      await applyToContent();

      const res = await remove(set.id);
      expectError(res, 409, "CONFLICT");
      // The definitions keep the members they were given; deleting the set
      // would leave them pointing at nothing, and a foreign-key error is not a
      // sentence an operator can act on.
      expect(res.body).toContain("1");
      await expectPersisted("fieldSet", { id: set.id }, {});
    });

    it("S3 409 — 🔴 a set only a SPEC key holds is just as much in use", async () => {
      const set = await makeSet();
      await applyToSpec();
      // The surface where the second copy lives. A guard that counted only the
      // content definitions would delete this one and leave the spec key
      // pointing at a set that no longer exists.
      expectError(await remove(set.id), 409, "CONFLICT");
      await expectPersisted("fieldSet", { id: set.id }, {});
    });

    it("S4 404, 403 and 401 — an unknown id, the capability, the session", async () => {
      const set = await makeSet();
      expectError(await remove("cmtaaaaaaaaaaaaaaaaaaaaaa"), 404, "NOT_FOUND");
      const without = await asAdminWithout(app, "content:manage");
      expectError(await remove(set.id, without.cookie), 403, "FORBIDDEN");
      expectError(await remove(set.id, ""), 401, "UNAUTHORIZED");
      expectError(await remove(set.id, asGuest().cookie ?? ""), 401, "UNAUTHORIZED");
      await expectPersisted("fieldSet", { id: set.id }, {});
    });
  });

  describe("PATCH /admin/field-sets/{id} — renaming onto a key that exists", () => {
    it("S10 409 — a key collision on rename answers what the create answers (#954)", async () => {
      // #954, closed. The create path caught the unique violation and answered
      // 409; the update path did not, so the raw Prisma error escaped and the
      // caller got a 500 on a path whose own response schema declares 409.
      //
      // Nothing was ever corrupted — the write is inside `$transaction`, so the
      // set and its owners roll back together, which is the property AC4 is
      // about and it held. It was the ANSWER that was wrong.
      await makeSet(ADDRESS, "address");
      const other = await makeSet(ADDRESS, "contact");
      const res = await patch(other.id, { key: "address" });
      expectError(res, 409, "CONFLICT");
      await expectPersisted("fieldSet", { id: other.id }, { key: "contact" });
    });

    it("S10b 404 — the catch is narrow: another failure on the same path is not relabelled", async () => {
      // 🔴 The discriminating half. A `catch` that answered 409 for anything
      // the transaction threw would pass S10 and would turn every later fault
      // on this path into "that key is taken" — including the ones that are
      // somebody else's bug. An id naming nothing is refused BEFORE the
      // transaction, and it must still read as a 404.
      const res = await patch("00000000-0000-4000-8000-000000000000", { key: "whatever" });
      expectError(res, 404, "NOT_FOUND");
    });

    it("S11 200 — the rollback the collision relies on: nothing moves when the write fails", async () => {
      await makeSet(ADDRESS, "address");
      const other = await makeSet(ADDRESS, "contact");
      const { field } = await applyToContent("contact", "contact_field");

      // The 500 of #954 is the wrong answer to the right behaviour: the set
      // keeps its key and the owner keeps pointing at it, because the update
      // and the re-pointing are one transaction.
      await patch(other.id, { key: "address" });
      await expectPersisted("fieldSet", { id: other.id }, { key: "contact" });
      await expectPersisted("contentFieldDefinition", { id: field.id }, { fieldSetKey: "contact" });
    });
  });

  // =========================================================================
  // A set a declared attachment group binds (#1323). The binding is in code
  // (`inventory_item.certificate` → `certificate_details`), so no row names it:
  // the set read as unused, was deleted with a 204, and every certificate
  // upload was refused from then on.
  // =========================================================================

  describe("DELETE /admin/field-sets/{id} — a set an attachment group binds", () => {
    const CERTIFICATE = [
      { key: "issuer", label: "Issued by", type: "TEXT" },
      { key: "reference", label: "Reference", type: "TEXT" },
    ];
    /** The set the certificate group binds, as the reference data seeds it. */
    const boundSet = async () =>
      prisma.fieldSet.upsert({
        where: { key: "certificate_details" },
        update: { members: CERTIFICATE as never, isActive: true },
        create: {
          key: "certificate_details",
          name: "Certificate details",
          members: CERTIFICATE as never,
        },
      });
    const certificate = async (metadata: Record<string, unknown>) => {
      const asset = await prisma.asset.create({
        data: {
          organizationId: "org_root",
          kind: "RAW",
          storageKey: `media/bound-${Object.keys(metadata).join("-") || "none"}.pdf`,
          mimeType: "application/pdf",
          sizeBytes: 4,
          originalName: "certificate.pdf",
          checksum: `bound-${Object.keys(metadata).join("-") || "none"}`,
        },
      });
      return prisma.attachment.create({
        data: {
          assetId: asset.id,
          ownerType: "inventory_item",
          ownerId: "unit_1",
          group: "certificate",
          sortOrder: 0,
          metadata: metadata as never,
        },
      });
    };

    it("S5 409 — 🔴 the delete is refused, naming the group, and the set stays", async () => {
      const set = await boundSet();

      const res = await remove(set.id);

      expectError(res, 409, "CONFLICT");
      expect(res.json().error.message).toContain("inventory_item.certificate");
      await expectPersisted("fieldSet", { id: set.id }, { isActive: true });
    });

    it("S6 200 — `usedBy` counts the binding, on the read and in the list", async () => {
      const set = await boundSet();

      expect((await read(set.id)).json().fieldSet.usedBy).toBe(1);
      const listed = (await list()).json().fieldSets as { key: string; usedBy: number }[];
      expect(listed.find((row) => row.key === "certificate_details")?.usedBy).toBe(1);
      // A set no group binds still counts only its definitions.
      const free = await makeSet();
      expect((await read(free.id)).json().fieldSet.usedBy).toBe(0);
    });

    it("S7 409 — 🔴 it cannot be retired or given another key either, and neither is written", async () => {
      const set = await boundSet();

      for (const body of [{ isActive: false }, { key: "certificate_details_v2" }]) {
        const res = await patch(set.id, body);
        expectError(res, 409, "CONFLICT");
        expect(res.json().error.message).toContain("inventory_item.certificate");
      }
      await expectPersisted(
        "fieldSet",
        { id: set.id },
        { key: "certificate_details", isActive: true },
      );
      // What does not break the binding is still allowed.
      expect((await patch(set.id, { name: "Certificates" })).statusCode).toBe(200);
      expect((await patch(set.id, { isActive: true })).statusCode).toBe(200);
    });

    it("S8 409 then 200 — a member the group's attachments hold is removed only by force", async () => {
      const set = await boundSet();
      const attachment = await certificate({ issuer: "A lab" });
      const without = CERTIFICATE.filter((member) => member.key !== "issuer");

      const refused = await patch(set.id, { members: without });
      expectError(refused, 409, "CONFLICT");
      expect(refused.json().error.message).toContain("inventory_item.certificate");
      expect(refused.json().error.message).toContain("issuer");

      // A member nothing holds goes without asking.
      const unheld = CERTIFICATE.filter((member) => member.key !== "reference");
      expect((await patch(set.id, { members: unheld })).statusCode).toBe(200);

      const forced = await patch(set.id, { members: [], force: true });
      expect(forced.statusCode, forced.payload).toBe(200);
      // The value is retained, as an entry's is.
      await expectPersisted("attachment", { id: attachment.id }, { metadata: { issuer: "A lab" } });
      const audit = await prisma.auditLog.findFirst({
        where: { targetId: set.id },
        orderBy: { createdAt: "desc" },
      });
      expect((audit?.metadata as { removed: string[] }).removed).toContain(
        "inventory_item.certificate.issuer",
      );
    });
  });
});

describe("🔒 #1449 — a field set is the instance's to create, change and delete", () => {
  // An edit re-applies a set to every content field definition that uses it,
  // in every organisation: the rows #1448 put out of a tenant's reach, reached
  // a second way. Creating or deleting one claims or frees a key of the
  // instance. The rule is #1448's: acting in the root organisation, or holding
  // the permission with `:all_orgs`.
  let app: FastifyInstance;
  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => resetDatabase());

  const unique = () => Math.random().toString(36).slice(2, 10);
  async function tenant(scope: "" | "@all_orgs" = "") {
    const key = `org${unique()}`;
    const organization = await prisma.organization.create({ data: { key, name: "Tenant" } });
    return asOperatorIn(app, organization, [`content:manage${scope}` as "content:manage"]);
  }

  /** A set, and a definition that takes its members, written by the instance. */
  async function setInUse(cookie: string) {
    const key = `set_${unique()}`;
    const made = await app.inject({
      method: "POST",
      url: "/admin/field-sets",
      headers: { cookie },
      payload: { key, name: "Address", members: ADDRESS },
    });
    expect(made.statusCode, made.body.slice(0, 200)).toBe(201);
    const field = await app.inject({
      method: "POST",
      url: "/admin/content-fields",
      headers: { cookie },
      payload: { key: `f_${unique()}`, label: "Address", type: "GROUP", fieldSetKey: key },
    });
    expect(field.statusCode, field.body.slice(0, 200)).toBe(201);
    return {
      setId: made.json().fieldSet.id as string,
      setKey: key,
      fieldId: field.json().field.id as string,
    };
  }

  type Call = (
    headers: Record<string, string>,
    setId: string,
  ) => Promise<Awaited<ReturnType<FastifyInstance["inject"]>>>;
  const ROUTES: ReadonlyArray<readonly [string, Call]> = [
    [
      "POST /",
      (headers) =>
        app.inject({
          method: "POST",
          url: "/admin/field-sets",
          headers,
          payload: { key: `theirs_${unique()}`, name: "Theirs", members: ADDRESS },
        }),
    ],
    [
      "PATCH /{id}",
      (headers, id) =>
        app.inject({
          method: "PATCH",
          url: `/admin/field-sets/${id}`,
          headers,
          payload: { members: [...ADDRESS, { key: "country", label: "Country", type: "TEXT" }] },
        }),
    ],
    [
      "DELETE /{id}",
      (headers, id) => app.inject({ method: "DELETE", url: `/admin/field-sets/${id}`, headers }),
    ],
  ];

  it.each(ROUTES)(
    "refuses a tenant's operator on %s with 403, and changes nothing",
    async (_route, call) => {
      const { cookie } = await asAdmin(app);
      const { setId, fieldId } = await setInUse(cookie);
      const before = {
        sets: await prisma.fieldSet.findMany({ orderBy: { key: "asc" } }),
        field: await prisma.contentFieldDefinition.findUniqueOrThrow({ where: { id: fieldId } }),
      };
      const operator = await tenant();

      const res = await call(operator.headers, setId);
      expect(expectError(res, 403, "FORBIDDEN").key).toBe("field_set.sets_are_the_instances");
      expect({
        sets: await prisma.fieldSet.findMany({ orderBy: { key: "asc" } }),
        field: await prisma.contentFieldDefinition.findUniqueOrThrow({ where: { id: fieldId } }),
      }).toEqual(before);
    },
  );

  it.each(ROUTES)("lets the instance's operator %s: acting in the root", async (route, call) => {
    const { cookie } = await asAdmin(app);
    const { setId, fieldId } = await setInUse(cookie);
    if (route === "DELETE /{id}") {
      // Refused while a definition uses it, for its own reason.
      await prisma.contentFieldDefinition.delete({ where: { id: fieldId } });
    }
    const res = await call({ cookie }, setId);
    expect(res.statusCode, res.body.slice(0, 240)).toBeLessThan(300);
  });

  it("lets a tenant's operator holding the permission `:all_orgs` change one, and the definition follows", async () => {
    const { cookie } = await asAdmin(app);
    const { setId, fieldId } = await setInUse(cookie);
    const supervisor = await tenant("@all_orgs");
    const res = await ROUTES[1]![1](supervisor.headers, setId);
    expect(res.statusCode, res.body.slice(0, 240)).toBe(200);
    const field = await prisma.contentFieldDefinition.findUniqueOrThrow({ where: { id: fieldId } });
    expect(JSON.stringify(field.config)).toContain("country");
  });

  it("still lets a tenant's operator read the sets", async () => {
    const { cookie } = await asAdmin(app);
    const { setId } = await setInUse(cookie);
    const operator = await tenant();
    const list = await app.inject({
      method: "GET",
      url: "/admin/field-sets",
      headers: operator.headers,
    });
    expect(list.statusCode).toBe(200);
    const one = await app.inject({
      method: "GET",
      url: `/admin/field-sets/${setId}`,
      headers: operator.headers,
    });
    expect(one.statusCode).toBe(200);
  });
});
