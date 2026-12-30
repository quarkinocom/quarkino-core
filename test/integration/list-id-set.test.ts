import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * The id-set filter, end to end and through BOTH read paths (#558).
 *
 * The unit tests prove the contract resolves `ids`/`notIds` into one `where`.
 * What they cannot prove is that the `where` survives the journey — and on the
 * entry list it very nearly did not.
 *
 * `listEntries` has two branches. The Prisma one spreads the contract's `where`
 * and gets id sets for free. The FTS branch (`?q=`) builds a DIFFERENT query in
 * raw SQL, and it used to translate the contract's predicate with a ternary
 * that assumed every key was a date range:
 *
 *     Prisma.raw(`"${column === "publishedAt" ? "published_at" : "created_at"}"`)
 *
 * So an id set would have been dropped in silence — the exact failure the
 * contract exists to prevent, advertising a filter the runtime ignores. The
 * same line also mistranslated `updatedAt` into `created_at`, which is a
 * pre-existing defect rather than one this milestone introduced: a search
 * bounded by update time answered on creation time and looked plausible doing
 * it. Both are covered here, because a regression in that function reaches both.
 */
const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
vi.mock("../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { asAdmin, asAdminWithCapability } = await import("../helpers/actors.js");
const { ID_SET_MAX } = await import("../../src/utils/list-query.js");
const { entryListContract } = await import("../../src/models/content/content-entry.schemas.js");

let app: FastifyInstance;
let typeId: string;
let cookie: string;
/** An author to attribute entries to, so `?createdBy=` has something to select. */
let authorId: string;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  const type = await prisma.contentType.create({
    data: { key: "note", name: "Note", kind: "COLLECTION" },
  });
  typeId = type.id;
  // Holds the supervisory capability as well, because the parity sweep below
  // exercises `?createdBy=` — which is gated on naming somebody other than
  // yourself (#560).
  const actor = await asAdminWithCapability(app, ["content:manage", "supervision:read"]);
  cookie = actor.cookie;
  authorId = (await asAdmin(app, ["content:manage"])).id;
});

/** An entry whose title carries the search term, so both branches can find it. */
async function entry(title: string, extra: Record<string, unknown> = {}) {
  return prisma.entry.create({
    data: {
      contentTypeId: typeId,
      title,
      slug: title.toLowerCase().replace(/\s+/g, "-"),
      urlEncode: title.toLowerCase().replace(/\s+/g, "-"),
      data: {},
      ...extra,
    },
  });
}

async function list(query: string) {
  const res = await app.inject({
    method: "GET",
    url: `/admin/entries?pageSize=50&${query}`,
    headers: { cookie },
  });
  return {
    status: res.statusCode,
    body: res.json() as { entries?: { id: string }[]; total?: number; error?: { code: string } },
  };
}

describe("the id set reaches the query (#558)", () => {
  it("narrows the plain list to exactly the named rows, total included", async () => {
    const a = await entry("Zephyr one");
    const b = await entry("Zephyr two");
    await entry("Zephyr three");

    const res = await list(`ids=${a.id},${b.id}`);
    expect(res.status).toBe(200);
    expect(res.body.entries?.map((e) => e.id).sort()).toEqual([a.id, b.id].sort());
    // The total is the assertion that matters: a list filtered AFTER fetching
    // passes on its rows and leaks through its count.
    expect(res.body.total).toBe(2);
  });

  it("subtracts with notIds, and subtracts from ids when both are given", async () => {
    const a = await entry("Alpha");
    const b = await entry("Beta");
    const c = await entry("Gamma");

    expect((await list(`notIds=${a.id}`)).body.entries?.map((e) => e.id).sort()).toEqual(
      [b.id, c.id].sort(),
    );
    const both = await list(`ids=${a.id},${b.id}&notIds=${b.id}`);
    expect(both.body.entries?.map((e) => e.id)).toEqual([a.id]);
    expect(both.body.total).toBe(1);
  });

  it("survives the FTS branch, which builds a different query entirely", async () => {
    const a = await entry("Zephyr one");
    const b = await entry("Zephyr two");
    await entry("Zephyr three");

    // Without the id set, the search finds all three.
    const wide = await list("q=zephyr");
    expect(wide.body.total).toBe(3);

    const narrow = await list(`q=zephyr&ids=${a.id},${b.id}`);
    expect(narrow.status).toBe(200);
    expect(narrow.body.entries?.map((e) => e.id).sort()).toEqual([a.id, b.id].sort());
    expect(narrow.body.total).toBe(2);

    const excluded = await list(`q=zephyr&notIds=${a.id}`);
    expect(excluded.body.entries?.map((e) => e.id)).not.toContain(a.id);
    expect(excluded.body.total).toBe(2);
  });

  it("bounds the search branch by updatedAt, not by createdAt wearing its name", async () => {
    // The pre-existing defect: every column that was not `publishedAt` was
    // translated to `created_at`. Both rows are created now, so a bound on
    // `updatedAt` that silently reads `created_at` would return BOTH — and a
    // reader would have no way to tell.
    const old = await entry("Zephyr old");
    await prisma.$executeRaw`UPDATE entries SET updated_at = '2020-01-01' WHERE id = ${old.id}`;
    const fresh = await entry("Zephyr fresh");

    const res = await list("q=zephyr&updatedFrom=2026-01-01");
    expect(res.body.entries?.map((e) => e.id)).toEqual([fresh.id]);
    expect(res.body.total).toBe(1);
  });

  it("refuses an over-cap set with a 400 rather than truncating it", async () => {
    await entry("Zephyr one");
    const over = Array.from({ length: ID_SET_MAX + 1 }, (_, i) => `id${i}`).join(",");
    const res = await list(`ids=${over}`);
    expect(res.status).toBe(400);
    expect(res.body.entries).toBeUndefined();
  });

  it("refuses an empty set rather than answering `no rows`", async () => {
    await entry("Zephyr one");
    expect((await list("ids=")).status).toBe(400);
  });

  it("🔒 answers an unknown id with an empty page, never an error", async () => {
    // Half of the oracle property, and the half this suite can prove: naming a
    // row that does not exist is a 200 with nothing in it, shaped exactly like
    // any other empty page. The other half — naming a row that exists but is
    // out of the caller's scope — needs a genuinely `:own` caller and is proved
    // in the ownership suite, where one exists.
    const real = await entry("Zephyr real");

    const found = await list(`ids=${real.id}`);
    const imaginary = await list("ids=entry_that_does_not_exist");
    expect(found.body.total).toBe(1);
    expect(imaginary.status).toBe(200);
    expect(imaginary.body.total).toBe(0);
    expect(imaginary.body.entries).toEqual([]);
  });
});

/**
 * The two branches answer the same question (#675).
 *
 * The underlying disease behind #675 is not the column that was mistranslated —
 * it is that `listEntries` has TWO implementations of the same predicate, one
 * in Prisma and one in raw SQL, and only one of them was maintained. A defect
 * of that shape does not stay fixed by fixing the instance: the next dimension
 * the contract grows is dropped or mistranslated in the branch nobody thought
 * about, silently, in whichever milestone adds it. `ids`/`notIds` was going to
 * be the next victim, in this milestone.
 *
 * So the property is asserted for EVERY dimension the contract declares, and
 * the dimension list is read from the contract rather than written out here. A
 * hand-written list would need somebody to remember to extend it, which is the
 * habit that produced the defect.
 */
describe("the FTS branch and the plain branch agree, dimension by dimension (#675)", () => {
  /** Every filtering parameter the entry contract advertises, from the contract. */
  function declaredDimensions(): string[] {
    return Object.keys(entryListContract.queryProperties).filter((key) => key !== "sort");
  }

  it("declares dimensions at all — the derivation must not rot", () => {
    // If this ever reads empty the loop below passes vacuously, which is the
    // failure mode a derived corpus has instead of a hand-written one.
    const dimensions = declaredDimensions();
    expect(dimensions.length).toBeGreaterThan(4);
    expect(dimensions).toEqual(
      expect.arrayContaining(["ids", "notIds", "createdFrom", "updatedFrom", "publishedFrom"]),
    );
  });

  it("returns the same rows and the same total, with and without ?q", async () => {
    // Three rows the search term matches, so `?q` narrows nothing on its own
    // and any difference between the branches is the DIMENSION being applied
    // differently — which is the only thing under test here.
    const a = await entry("Zephyr alpha");
    const b = await entry("Zephyr beta");
    const c = await entry("Zephyr gamma");
    await prisma.$executeRaw`UPDATE entries SET updated_at = '2020-01-01', published_at = '2020-01-01' WHERE id = ${a.id}`;
    await prisma.$executeRaw`UPDATE entries SET published_at = now() WHERE id IN (${b.id}, ${c.id})`;

    // One representative value per declared dimension. A dimension with no
    // value here fails the assertion below rather than being skipped, so a new
    // one cannot slip through un-exercised.
    await prisma.entry.updateMany({ where: { id: { in: [b.id, c.id] } }, data: { authorId } });
    const soon = new Date(Date.now() + 86_400_000);
    await prisma.entry.update({
      where: { id: b.id },
      data: { scheduledPublishAt: soon, scheduledUnpublishAt: soon },
    });

    const values: Record<string, string> = {
      createdBy: authorId,
      ids: `${b.id},${c.id}`,
      notIds: a.id,
      createdFrom: "2020-01-01",
      createdTo: "2099-01-01",
      updatedFrom: "2026-01-01",
      updatedTo: "2099-01-01",
      publishedFrom: "2026-01-01",
      publishedTo: "2099-01-01",
      // #222: a date still to come, which `b` alone has.
      schedule: "publish",
      // Not a filter on its own: it changes how the bounds beside it are read
      // (#708). So its value carries one — a Persian day that `a`, published in
      // 2020, falls before and `b` and `c`, published today, fall after. Both
      // branches parse it through the same contract, and both must agree.
      dateCalendar: "persian&publishedFrom=1405-01-01",
    };
    const missing = declaredDimensions().filter((d) => !(d in values));
    expect(
      missing,
      `the contract declares ${missing.join(", ")}, and this test has no value for it — add one ` +
        `rather than letting a dimension go un-exercised across the two branches`,
    ).toEqual([]);

    for (const [dimension, value] of Object.entries(values)) {
      const plain = await list(`${dimension}=${value}`);
      const searched = await list(`q=zephyr&${dimension}=${value}`);
      expect(plain.status, dimension).toBe(200);
      expect(searched.status, dimension).toBe(200);
      expect(
        searched.body.entries?.map((e) => e.id).sort(),
        `${dimension}: the search branch answered a different set from the plain branch`,
      ).toEqual(plain.body.entries?.map((e) => e.id).sort());
      expect(searched.body.total, `${dimension}: totals disagree`).toBe(plain.body.total);
    }
    for (const schedule of ["publish", "unpublish"]) {
      const { body } = await list(`q=zephyr&schedule=${schedule}`);
      expect(body.entries?.map((e) => e.id)).toEqual([b.id]);
    }
  });

  it("throws on a dimension it cannot serve rather than widening the answer", async () => {
    // The fix's deliberate posture, asserted so nobody softens it later. A
    // predicate the raw branch cannot translate is an ERROR, not a warning and
    // not a silent omission: an operator who sees a failure investigates, and
    // an operator who receives extra rows does not.
    const { listEntries } = await import("../../src/repositories/content/entry.repository.js");
    await entry("Zephyr one");
    await expect(
      listEntries({
        q: "zephyr",
        searchLocales: ["en"],
        filter: { title: { in: ["Zephyr one"] } },
      }),
    ).rejects.toThrow(/cannot apply a filter on "title"/);
  });
});
