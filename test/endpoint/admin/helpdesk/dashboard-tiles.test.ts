import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../../src/app.js");
const { prisma, resetDatabase } = await import("../../../helpers/db.js");
const { DESK, DESK_MODULES, conversation, operator, organization, rootOperator, team } =
  await import("../../../helpers/helpdesk-desk.js");

/**
 * The helpdesk's dashboard tiles (#182 C13): `helpdesk.open`, `helpdesk.unassigned`
 * and `helpdesk.mine`, read through `GET /admin/dashboard/widgets/{key}`.
 *
 * Each is the desk's own badge for the operator reading it, so each is
 * cross-checked against `GET /admin/helpdesk/conversations/counts` for the same
 * operator. What an operator sees in the helpdesk is theirs (their teams,
 * their grants), so the claim with teeth is two operators of ONE organisation,
 * read back to back on a hot widget cache: an organisation-keyed cache would
 * serve the first one's figure to the second.
 */

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp({ modules: [...DESK_MODULES] });
  await app.ready();
});
afterAll(async () => {
  await app?.close();
});
beforeEach(async () => {
  await resetDatabase();
});

const TILES = { open: "helpdesk.open", unassigned: "helpdesk.unassigned", mine: "helpdesk.mine" };

async function tile(headers: Record<string, string>, key: string, locale = "en") {
  const res = await app.inject({
    method: "GET",
    url: `/admin/dashboard/widgets/${key}`,
    headers: { ...headers, "accept-language": locale },
  });
  expect(res.statusCode, `${key}: ${res.body}`).toBe(200);
  return res.json();
}

async function figures(headers: Record<string, string>) {
  return {
    open: (await tile(headers, TILES.open)).data.value,
    unassigned: (await tile(headers, TILES.unassigned)).data.value,
    mine: (await tile(headers, TILES.mine)).data.value,
  };
}

async function badges(headers: Record<string, string>) {
  const res = await app.inject({ method: "GET", url: `${DESK}/counts`, headers });
  expect(res.statusCode).toBe(200);
  const c = res.json();
  return { open: c.all, unassigned: c.unassigned, mine: c.mine };
}

describe("GET /admin/dashboard/widgets/{key} — the helpdesk's dashboard tiles", () => {
  it("🔴 T1 · two operators of one organisation, back to back, each read their own figures, equal to their own badges", async () => {
    const [a, b] = [await organization(), await organization()];
    const [t1, t2] = [await team(a.id), await team(a.id)];
    const one = await operator(app, a, ["helpdesk:work"], [t1]);
    const two = await operator(app, a, ["helpdesk:work"], [t2]);
    await conversation(a.id, { departmentId: t1.id, assigneeId: one.id });
    await conversation(a.id, { departmentId: t1.id });
    await conversation(a.id, { departmentId: t1.id, isOpen: false });
    await conversation(a.id, { departmentId: t2.id });
    await conversation(a.id); // unrouted: both see it
    for (let i = 0; i < 4; i += 1) await conversation(b.id);

    // The first read fills the cache; the second operator reads it hot.
    const first = await figures(one.headers);
    const second = await figures(two.headers);
    expect(first).toEqual({ open: 3, unassigned: 2, mine: 1 });
    expect(
      second,
      "the second operator read the first one's figures: the tile is cached per organisation, not per operator",
    ).toEqual({ open: 2, unassigned: 2, mine: 0 });
    expect(first).toEqual(await badges(one.headers));
    expect(second).toEqual(await badges(two.headers));
  });

  it("T2 · an overseer counts the organisation, and another organisation's never", async () => {
    const [a, b] = [await organization(), await organization()];
    const lead = await operator(app, a, ["helpdesk:work", "helpdesk:oversee"]);
    const t = await team(a.id);
    await conversation(a.id, { departmentId: t.id, assigneeId: lead.id });
    await conversation(a.id, { departmentId: t.id });
    for (let i = 0; i < 3; i += 1) await conversation(b.id);
    const leadB = await operator(app, b, ["helpdesk:work", "helpdesk:oversee"]);
    expect(await figures(lead.headers)).toEqual({ open: 2, unassigned: 1, mine: 1 });
    expect(await figures(leadB.headers)).toEqual({ open: 3, unassigned: 3, mine: 0 });
  });

  it("T4 · a tile read over every organisation is audited as the counts are: one entry per read", async () => {
    const [a, b] = [await organization(), await organization()];
    await conversation(a.id);
    await conversation(b.id);
    const root = await rootOperator(app, ["helpdesk:work", "helpdesk:oversee@all_orgs"]);
    expect((await tile(root.headers, TILES.open)).data.value).toBe(2);
    const rows = await prisma.auditLog.findMany({
      where: { action: "authz.cross_organization_read" },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actorId: root.id, metadata: { read: "counts" } });
  });

  it("T3 · the tiles are offered to a helpdesk operator, titled in the reader's language, and to nobody else", async () => {
    const org = await organization();
    const agent = await operator(app, org, ["helpdesk:work"]);
    const other = await operator(app, org, ["orders:manage"]);

    const catalogue = await app.inject({
      method: "GET",
      url: "/admin/dashboard/widgets",
      headers: { ...agent.headers, "accept-language": "fa" },
    });
    const offered = (catalogue.json().widgets as { key: string; title: string }[]).filter((w) =>
      w.key.startsWith("helpdesk."),
    );
    expect(offered.map((w) => w.key).sort()).toEqual(Object.values(TILES).sort());
    expect(offered.find((w) => w.key === TILES.mine)?.title).toBe("واگذارشده به من");
    const headings = catalogue.json().categories as { key: string; label: string }[];
    expect(headings.find((c) => c.key === "helpdesk.desk")?.label).toBe("پشتیبانی");

    const theirs = await app.inject({
      method: "GET",
      url: "/admin/dashboard/widgets",
      headers: other.headers,
    });
    expect(
      (theirs.json().widgets as { key: string }[]).filter((w) => w.key.startsWith("helpdesk.")),
    ).toEqual([]);
    const direct = await app.inject({
      method: "GET",
      url: `/admin/dashboard/widgets/${TILES.open}`,
      headers: other.headers,
    });
    expect(direct.statusCode).toBe(403);
  });
});
