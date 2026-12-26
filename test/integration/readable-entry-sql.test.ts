import { beforeEach, describe, expect, it } from "vitest";
import { Prisma } from "../../src/generated/prisma/client.js";
import type { ResolvedEntitlements } from "../../src/services/membership/entitlement.service.js";
import {
  entitlementFingerprint,
  isVisible,
  readableEntrySql,
} from "../../src/services/membership/content-gate.js";
import { ROOT_ORGANIZATION_ID } from "../../src/services/organization/constants.js";
import { prisma, resetDatabase } from "../helpers/db.js";

/**
 * The gate as a query and the gate on a row give one answer (#336, #265).
 *
 * A list that counts asks {@link readableEntrySql}; the entry's own page asks
 * {@link isVisible}. Where they differ, a list names what the page refuses, or
 * hides what it opens. So every reader is asked about every row, both ways.
 */

const AT = new Date("2027-06-15T12:00:00.000Z");
const BETA = "org_beta_sql";

const NOTHING: ResolvedEntitlements = { keys: new Set(), graceBoundary: null, inGrace: false };
const holds = (keys: string[], graceBoundary: Date | null = null): ResolvedEntitlements => ({
  keys: new Set(keys),
  graceBoundary,
  inGrace: graceBoundary !== null,
});

const READERS: Record<string, ReadonlyMap<string, ResolvedEntitlements>> = {
  guest: new Map(),
  member: new Map([[ROOT_ORGANIZATION_ID, holds(["content.read"])]]),
  early: new Map([[ROOT_ORGANIZATION_ID, holds(["content.early_access"])]]),
  both: new Map([[ROOT_ORGANIZATION_ID, holds(["content.read", "content.early_access"])]]),
  grace: new Map([
    [ROOT_ORGANIZATION_ID, holds(["content.read"], new Date("2027-06-01T00:00:00.000Z"))],
  ]),
  "another shop's member": new Map([[BETA, holds(["content.read", "content.early_access"])]]),
  "a member of both": new Map([
    [ROOT_ORGANIZATION_ID, holds(["content.read"], new Date("2027-06-01T00:00:00.000Z"))],
    [BETA, holds(["content.read"])],
  ]),
};

/** Every form an opening date is written in, and what is no date at all. */
const WINDOWS: unknown[] = [
  undefined,
  null,
  "",
  "   ",
  "2027-06-15T11:59:59.000Z",
  "2027-06-15T12:00:00.000Z",
  "2027-06-15T12:00:01.000Z",
  " 2027-06-15T12:00:01.000Z ",
  "2027-06-15T15:29:00+03:30",
  "2027-06-15T15:31:00+03:30",
  "2027-06-15T07:59:00-0400",
  "2027-06-15T08:01:00-0400",
  "2027-06-15",
  "2027-06-16",
  "2027-06",
  "2027-07",
  "2027",
  "2028",
  "soon",
  "2027-13-45",
  "'; DROP TABLE entries; --",
  20_990_101,
  true,
  { at: "2099-01-01" },
];

describe("readableEntrySql answers as isVisible does", () => {
  beforeEach(async () => {
    await resetDatabase();
    await prisma.organization.create({ data: { id: BETA, key: "beta-sql", name: "Beta" } });
    const type = await prisma.contentType.create({
      data: { key: "post", name: "Post", kind: "COLLECTION" },
    });
    const rows: Prisma.EntryCreateManyInput[] = [];
    const add = (data: Record<string, unknown>, over: Partial<Prisma.EntryCreateManyInput> = {}) =>
      rows.push({
        contentTypeId: type.id,
        title: `Row ${rows.length}`,
        slug: `row-${rows.length}`,
        urlEncode: `row-${rows.length}`,
        status: "PUBLISHED",
        publishedAt: new Date("2027-01-01T00:00:00.000Z"),
        data: data as Prisma.InputJsonObject,
        ...over,
      });
    for (const organizationId of [ROOT_ORGANIZATION_ID, BETA]) {
      for (const window of WINDOWS) {
        const early = window === undefined ? {} : { early_access_until: window };
        add(early, { organizationId });
        add({ ...early, requires_entitlement: "content.read" }, { organizationId });
      }
      // Around the grace boundary, to the millisecond.
      for (const at of [
        "2027-05-31T23:59:59.999Z",
        "2027-06-01T00:00:00Z",
        "2027-06-01T00:00:00.001Z",
      ]) {
        add(
          { requires_entitlement: "content.read" },
          { organizationId, publishedAt: new Date(at) },
        );
        add({}, { organizationId, publishedAt: new Date(at) });
      }
      add({ requires_entitlement: "content.read" }, { organizationId, publishedAt: null });
      add({ requires_entitlement: null }, { organizationId });
    }
    await prisma.entry.createMany({ data: rows });
  });

  it.each(Object.keys(READERS))("for %s", async (name) => {
    const held = READERS[name]!;
    const listed = await prisma.$queryRaw<{ slug: string }[]>(
      Prisma.sql`SELECT e.slug FROM entries e WHERE ${readableEntrySql(held, "e", AT)}`,
    );
    const inList = new Set(listed.map((row) => row.slug));
    const all = await prisma.entry.findMany();
    const differ = all
      .filter(
        (row) =>
          inList.has(row.slug) !== isVisible(row, held.get(row.organizationId) ?? NOTHING, AT),
      )
      .map((row) => [row.organizationId, row.data, row.publishedAt]);
    expect(differ).toEqual([]);
    // Neither everything nor nothing, or the agreement would say little.
    expect(inList.size).toBeGreaterThan(0);
    expect(inList.size).toBeLessThan(all.length);
  });

  it("does not list what requires a key the registry does not know, as no public list does", async () => {
    const type = await prisma.contentType.findFirstOrThrow();
    const typo = await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: "Typo",
        slug: "typo",
        urlEncode: "typo",
        status: "PUBLISHED",
        publishedAt: AT,
        data: { requires_entitlement: "content.raed" },
      },
    });
    expect(isVisible(typo, NOTHING, AT)).toBe(true);
    const listed = await prisma.$queryRaw<unknown[]>(
      Prisma.sql`SELECT 1 FROM entries e WHERE e.id = ${typo.id} AND ${readableEntrySql(new Map(), "e", AT)}`,
    );
    expect(listed).toEqual([]);
  });

  it("gives every reader the gate tells apart a fingerprint of their own", () => {
    const prints = Object.values(READERS).map((held) =>
      entitlementFingerprint(held).sort().join("|"),
    );
    expect(new Set(prints).size).toBe(prints.length);
    expect(entitlementFingerprint(new Map())).toEqual([]);
  });
});
