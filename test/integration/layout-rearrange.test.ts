import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
const { createContentType, attachField, updateContentType } =
  await import("../../src/repositories/content/content-type.repository.js");
const { createContentField } =
  await import("../../src/repositories/content/content-field.repository.js");
const { createEntry } = await import("../../src/repositories/content/entry.repository.js");

/**
 * Atomic reorder and move (M46 T46.1d).
 *
 * Editors rearrange constantly, and the obvious implementation — a request per
 * block — produces exactly the half-applied page these tests forbid. So the
 * assertions are about what happens when it goes WRONG: a transaction that dies
 * partway, and two editors dragging at the same time.
 */
describe("rearranging a composition", () => {
  let app: FastifyInstance;
  let adminCookie: string;
  let entryId: string;
  let heroTypeId: string;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    const admin = await prisma.user.create({ data: { email: "admin@example.com", role: "ADMIN" } });
    await giveSystemRole(admin.id, "super_admin");
    adminCookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;

    const landing = await createContentType({
      key: "landing",
      name: "Landing",
      kind: "COLLECTION",
    });
    await updateContentType(landing.id, { config: { layout: { enabled: true } } });
    entryId = (
      await createEntry({
        organizationId: ROOT_ORGANIZATION_ID,
        contentTypeId: landing.id,
        title: "Home",
        slug: "home",
        urlEncode: "home",
        data: {},
      })
    ).id;

    const hero = await createContentType({ key: "hero", name: "Hero", kind: "BLOCK" });
    heroTypeId = hero.id;
    const headline = await createContentField({ key: "headline", label: "Headline", type: "TEXT" });
    await attachField(hero.id, {
      fieldId: headline.id,
      sortOrder: 0,
      required: false,
      labelOverride: null,
      group: null,
    });
  });

  const H = () => ({ cookie: adminCookie });
  const layout = async () =>
    (
      await app.inject({ method: "GET", url: `/admin/entries/${entryId}/rows`, headers: H() })
    ).json();
  const addRow = (shape: string) =>
    app.inject({
      method: "POST",
      url: `/admin/entries/${entryId}/rows`,
      headers: H(),
      payload: { shape },
    });
  const addBlock = (columnId: string, headline: string) =>
    app.inject({
      method: "POST",
      url: `/admin/entries/${entryId}/blocks`,
      headers: H(),
      payload: { blockTypeId: heroTypeId, data: { headline }, columnId },
    });
  const arrange = (columns: unknown, expectedVersion: string) =>
    app.inject({
      method: "PATCH",
      url: `/admin/entries/${entryId}/layout/arrange`,
      headers: H(),
      payload: { columns, expectedVersion },
    });
  const reorder = (rowIds: string[], expectedVersion: string) =>
    app.inject({
      method: "PATCH",
      url: `/admin/entries/${entryId}/rows/reorder`,
      headers: H(),
      payload: { rowIds, expectedVersion },
    });

  /** A `6-6` row whose first column holds `count` blocks, newest last. */
  async function rowWithBlocks(count: number): Promise<{ rowId: string; columns: string[] }> {
    const row = (await addRow("6-6")).json().row;
    for (let i = 0; i < count; i += 1) await addBlock(row.columns[0].id, `b${i}`);
    return { rowId: row.id, columns: row.columns.map((c: { id: string }) => c.id) };
  }

  const headlines = (rows: { columns: { id: string; blockIds: string[] }[] }[], columnId: string) =>
    rows.flatMap((r) => r.columns).find((c) => c.id === columnId)!.blockIds;

  it("AC1: reorders eight blocks in one request and one transaction", async () => {
    const { columns } = await rowWithBlocks(8);
    const before = await layout();
    const ids = headlines(before.rows, columns[0]!);
    expect(ids).toHaveLength(8);

    const reversed = [...ids].reverse();
    const spy = vi.spyOn(prisma, "$transaction");
    let res;
    let transactions: number;
    try {
      res = await arrange([{ columnId: columns[0], blockIds: reversed }], before.version);
      // Read BEFORE restoring — `mockRestore` clears the recorded calls.
      transactions = spy.mock.calls.length;
    } finally {
      spy.mockRestore();
    }
    expect(res.statusCode).toBe(200);
    // ONE transaction for eight blocks, not eight.
    expect(transactions!).toBe(1);
    expect(headlines(res.json().rows, columns[0]!)).toEqual(reversed);
    // 9.5 s of the 15 s default on the runner (pipeline 8101): it gets 60 s.
  }, 60_000);

  it("AC1: an eight-block reorder never writes a history batch per block", async () => {
    const { columns } = await rowWithBlocks(8);
    const before = await layout();
    const batchesBefore = await prisma.changeRecord.count();

    await arrange(
      [{ columnId: columns[0], blockIds: [...headlines(before.rows, columns[0]!)].reverse() }],
      before.version,
    );

    // The structural property AC1 protects: rearranging is ONE event, so the
    // history cannot acquire eight rows for one drag. It records no field diff
    // because layout structure is not a tracked field on `Entry` — that is
    // IDEA-46.9's job, deliberately out of this milestone.
    const batchesAfter = await prisma.changeRecord.count();
    expect(batchesAfter - batchesBefore).toBeLessThanOrEqual(1);
  });

  it("moves a block between columns of the same row, atomically", async () => {
    const { columns } = await rowWithBlocks(3);
    const before = await layout();
    const [first, ...rest] = headlines(before.rows, columns[0]!);

    const res = await arrange(
      [
        { columnId: columns[0], blockIds: rest },
        { columnId: columns[1], blockIds: [first] },
      ],
      before.version,
    );
    expect(res.statusCode).toBe(200);
    expect(headlines(res.json().rows, columns[0]!)).toEqual(rest);
    expect(headlines(res.json().rows, columns[1]!)).toEqual([first]);
  });

  it("AC2: refuses a move onto a row that does not resolve on the grid, and nothing moves", async () => {
    const { rowId, columns } = await rowWithBlocks(2);
    const before = await layout();
    const ids = headlines(before.rows, columns[0]!);

    // Corrupt the target row behind the service's back — a `6-6` with a third
    // column. Nothing in the API can produce this; the point is that a move
    // onto it is refused rather than rendered.
    await prisma.entryColumn.create({ data: { rowId, width: 4, sortOrder: 2 } });

    const res = await arrange([{ columnId: columns[1], blockIds: [] }], before.version);
    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toMatch(/6-6/);
    // Nothing moved.
    expect(headlines((await layout()).rows, columns[0]!)).toEqual(ids);
  });

  it("AC3: a rearrangement that fails partway leaves the page exactly as it was", async () => {
    const { columns } = await rowWithBlocks(4);
    const before = await layout();
    const ids = headlines(before.rows, columns[0]!);

    // Inject a failure after two block writes have already been issued INSIDE
    // the transaction. The interception has to happen on the transaction's own
    // client — the repository writes through `tx`, not through the outer one,
    // so spying on `prisma.entryBlock` would intercept nothing and this test
    // would pass while proving nothing. Without a rollback, what is left is the
    // half-applied page.
    let writes = 0;
    const realTransaction = prisma.$transaction.bind(prisma) as (fn: unknown) => Promise<unknown>;
    const spy = vi.spyOn(prisma, "$transaction").mockImplementation(((run: never) => {
      const body = run as unknown as (tx: Record<string, never>) => Promise<unknown>;
      return realTransaction((tx: Record<string, never>) =>
        body(
          new Proxy(tx, {
            get(target, key) {
              if (key !== "entryBlock") return Reflect.get(target, key);
              const delegate = Reflect.get(target, key) as { update: (a: never) => Promise<never> };
              return {
                ...delegate,
                update: (args: never) => {
                  writes += 1;
                  if (writes === 3) {
                    return Promise.reject(new Error("injected mid-transaction failure"));
                  }
                  return delegate.update(args);
                },
              };
            },
          }) as Record<string, never>,
        ),
      );
    }) as never);

    let res;
    try {
      res = await arrange([{ columnId: columns[0], blockIds: [...ids].reverse() }], before.version);
    } finally {
      spy.mockRestore();
    }
    expect(writes, "the injected failure must actually have fired").toBeGreaterThanOrEqual(3);
    // 🔴 `>= 400` until #968, and the looseness was hiding the defect: the
    // rearrangement wrapper converted every non-conflict throw into a 400, so a
    // dropped connection or a constraint violation reached the editor as their
    // own mistake and never appeared in any 5xx rate. A server fault is a
    // server fault.
    expect(res.statusCode).toBe(500);
    expect(res.json().error.code).toBe("INTERNAL_SERVER_ERROR");
    expect(headlines((await layout()).rows, columns[0]!)).toEqual(ids);
  });

  it("AC4: the second of two concurrent editors is refused with a conflict, not interleaved", async () => {
    const { columns } = await rowWithBlocks(4);
    const before = await layout();
    const ids = headlines(before.rows, columns[0]!);

    // Both read the SAME version, which is exactly what two editors with the
    // page open have.
    const [a, b] = await Promise.all([
      arrange([{ columnId: columns[0], blockIds: [...ids].reverse() }], before.version),
      arrange(
        [{ columnId: columns[0], blockIds: [ids[1]!, ids[0]!, ids[2]!, ids[3]!] }],
        before.version,
      ),
    ]);

    const codes = [a.statusCode, b.statusCode].sort();
    expect(codes).toEqual([200, 409]);
    // The winner's arrangement stands whole — not a blend of the two.
    const winner = a.statusCode === 200 ? a : b;
    expect(headlines((await layout()).rows, columns[0]!)).toEqual(
      headlines(winner.json().rows, columns[0]!),
    );
  });

  it("AC4: a stale version is refused even with no concurrent writer", async () => {
    const { columns } = await rowWithBlocks(2);
    const stale = (await layout()).version;
    const fresh = await arrange(
      [{ columnId: columns[0], blockIds: [...headlines((await layout()).rows, columns[0]!)] }],
      stale,
    );
    expect(fresh.statusCode).toBe(200);

    const again = await arrange([{ columnId: columns[0], blockIds: [] }], stale);
    expect(again.statusCode).toBe(409);
  });

  it("AC5: the order after a rearrangement is deterministic on read", async () => {
    const { columns } = await rowWithBlocks(5);
    const before = await layout();
    const shuffled = [...headlines(before.rows, columns[0]!)].reverse();
    await arrange([{ columnId: columns[0], blockIds: shuffled }], before.version);

    const first = await layout();
    const second = await layout();
    expect(headlines(first.rows, columns[0]!)).toEqual(shuffled);
    expect(second.rows).toEqual(first.rows);
  });

  it("reorders rows atomically, refusing an id set that does not match the level", async () => {
    await addRow("12");
    await addRow("6-6");
    await addRow("4-4-4");
    const before = await layout();
    const ids = before.rows.map((r: { id: string }) => r.id);

    const res = await reorder([ids[2], ids[0], ids[1]], before.version);
    expect(res.statusCode).toBe(200);
    expect(res.json().rows.map((r: { shape: string }) => r.shape)).toEqual(["4-4-4", "12", "6-6"]);

    const bad = await reorder([ids[0], ids[1]], (await layout()).version);
    expect(bad.statusCode).toBe(400);
    // A partial id set renumbers nothing.
    expect((await layout()).rows.map((r: { shape: string }) => r.shape)).toEqual([
      "4-4-4",
      "12",
      "6-6",
    ]);
  });
});
