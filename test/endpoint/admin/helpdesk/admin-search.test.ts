import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../../src/app.js");
const { prisma, resetDatabase } = await import("../../../helpers/db.js");
const {
  DESK_MODULES,
  conversation,
  operator,
  organization,
  rootOperator,
  team,
  ticketOn,
  unroutedToLeads,
} = await import("../../../helpers/helpdesk-desk.js");
const { helpdeskSearchProvider } =
  await import("../../../../src/services/admin-search/helpdesk.search.js");

/**
 * `GET /admin/search` over the helpdesk (#182 C13): the `helpdesk_conversations`
 * group. It finds what the operator may open, by ticket number, subject, the
 * requester's name, and the email or phone the conversation holds; nothing
 * else.
 *
 * The marketplace rule (the maintainer's): an organisation's operators see
 * only that organisation's own customers. A search by address must never
 * confirm that an account exists when the organisation holds no conversation
 * with that person, so "an account exists elsewhere" answers byte for byte as
 * "nobody". Every empty answer below has a positive control beside it (the
 * holder finds the same address), because the kernel drops a provider that
 * throws, and two empty answers from a broken provider would prove nothing.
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

const GROUP = "helpdesk_conversations";

interface Hit {
  id: string;
  title: string;
  subtitle?: string;
  type: string;
  adminPath: string;
}

function search(headers: Record<string, string>, q: string, locale = "en") {
  return app.inject({
    method: "GET",
    url: `/admin/search?q=${encodeURIComponent(q)}&types=${GROUP}`,
    headers: { ...headers, "accept-language": locale },
  });
}

async function hits(headers: Record<string, string>, q: string): Promise<string[]> {
  const res = await search(headers, q);
  expect(res.statusCode, res.body).toBe(200);
  const group = (res.json().groups as { provider: string; hits: Hit[] }[]).find(
    (g) => g.provider === GROUP,
  );
  return (group?.hits ?? []).map((h) => h.id).sort();
}

/** The answer with the echoed query taken out: what is left must not depend on the address. */
function sameAnswer(
  a: { statusCode: number; headers: Record<string, unknown>; body: string },
  qa: string,
  b: { statusCode: number; headers: Record<string, unknown>; body: string },
  qb: string,
) {
  expect(qa.length, "the two addresses must be of one length, so the bodies are").toBe(qb.length);
  const leak =
    "an address this organisation does not hold answered differently from one nobody holds: " +
    "the search confirms the person exists elsewhere";
  expect(a.body.split(qa).join("<q>"), leak).toBe(b.body.split(qb).join("<q>"));
  expect(a.statusCode, leak).toBe(b.statusCode);
  expect(a.headers["content-length"], leak).toBe(b.headers["content-length"]);
  expect(a.headers["cache-control"], leak).toBe(b.headers["cache-control"]);
}

describe("GET /admin/search — helpdesk conversations", () => {
  it("S1 200 · happy — by number, subject, name, the conversation's email and phone, labelled in the reader's language", async () => {
    const org = await organization();
    const t = await team(org.id);
    const agent = await operator(app, org, ["helpdesk:work"], [t]);
    const c = await conversation(org.id, {
      departmentId: t.id,
      requesterName: "Sara Karimi",
      requesterEmail: "sara.k@shop.test",
    });
    await prisma.helpdeskConversation.update({
      where: { id: c.id },
      data: { requesterPhone: "+989121234567" },
    });
    await ticketOn(c, "PENDING", 37);
    await prisma.helpdeskTicket.update({
      where: { conversationId: c.id },
      data: { subject: "Parcel never arrived" },
    });

    for (const q of ["#37", "37", "parcel never", "karimi", "SARA.K@shop", "9121234567"]) {
      expect(await hits(agent.headers, q), q).toEqual([c.id]);
    }

    const en = (await search(agent.headers, "#37")).json();
    expect(en.total).toBe(1);
    expect(en.groups).toEqual([
      {
        provider: GROUP,
        label: "Helpdesk",
        hits: [
          {
            id: c.id,
            title: "Ticket #37: Parcel never arrived",
            subtitle: "Sara Karimi · Pending",
            type: "helpdesk_conversation",
            adminPath: `/engagement/helpdesk/${c.id}`,
          },
        ],
      },
    ]);

    const fa = (await search(agent.headers, "#37", "fa")).json();
    expect(fa.groups[0].label).toBe("پشتیبانی");
    expect(fa.groups[0].hits[0].title).toBe("تیکت #37: Parcel never arrived");
    expect(fa.groups[0].hits[0].subtitle).toBe("Sara Karimi · در انتظار پاسخ مشتری");
  });

  it("S2 200 · a conversation with no ticket is named by its requester, open or closed", async () => {
    const org = await organization();
    const lead = await operator(app, org, ["helpdesk:oversee"]);
    const open = await conversation(org.id, { requesterName: "Nima Zed" });
    const closed = await conversation(org.id, { requesterName: "Nima Zed", isOpen: false });
    const res = (await search(lead.headers, "nima zed")).json();
    const byId = new Map((res.groups[0].hits as Hit[]).map((h) => [h.id, h]));
    expect(byId.get(open.id)).toMatchObject({
      title: "Conversation with Nima Zed",
      subtitle: "Open",
    });
    expect(byId.get(closed.id)).toMatchObject({ subtitle: "Closed" });
  });

  it("S3 200 · scope — another team's, an unrouted one kept to leads, and another organisation's are never hits; an overseer's are the organisation's", async () => {
    const [a, b] = [await organization(), await organization()];
    const [mine, other] = [await team(a.id), await team(a.id)];
    await unroutedToLeads(a.id);
    const agent = await operator(app, a, ["helpdesk:work"], [mine]);
    const lead = await operator(app, a, ["helpdesk:oversee"]);
    const token = "Zebra-lamp";
    const inMine = await conversation(a.id, { departmentId: mine.id, requesterName: token });
    const inOther = await conversation(a.id, { departmentId: other.id, requesterName: token });
    const unrouted = await conversation(a.id, { requesterName: token });
    const assigned = await conversation(a.id, {
      departmentId: other.id,
      assigneeId: agent.id,
      requesterName: token,
    });
    await conversation(b.id, { requesterName: token });

    expect(await hits(agent.headers, token)).toEqual([inMine.id, assigned.id].sort());
    expect(await hits(lead.headers, token)).toEqual(
      [inMine.id, inOther.id, unrouted.id, assigned.id].sort(),
    );
    // The count IS the disclosure: it narrows with the hits.
    expect((await search(agent.headers, token)).json().total).toBe(2);
  });

  it("S4 200 · an operator of the instance, overseeing every organisation, finds them all and matches the requester's account", async () => {
    const [a, b] = [await organization(), await organization()];
    const account = await prisma.user.create({
      data: { email: "acct.only@buyer.test", phone: "+989350000001", firstName: "Leyla" },
    });
    const inA = await conversation(a.id, { requesterUserId: account.id, requesterEmail: null });
    const inB = await conversation(b.id, { requesterName: "acct.only" });
    const root = await rootOperator(app, ["helpdesk:work", "helpdesk:oversee@all_orgs"]);
    expect(await hits(root.headers, "acct.only@buyer.test")).toEqual([inA.id]);
    expect(await hits(root.headers, "9350000001")).toEqual([inA.id]);
    expect(await hits(root.headers, "acct.only")).toEqual([inA.id, inB.id].sort());
  });

  it("🔴 S6 200 · audit — a search over every organisation writes one cross-organisation entry; one in the acting organisation writes none", async () => {
    const [a, b] = [await organization(), await organization()];
    await conversation(a.id, { requesterName: "Audited-token" });
    await conversation(b.id, { requesterName: "Audited-token" });
    const entries = () =>
      prisma.auditLog.findMany({ where: { action: "authz.cross_organization_read" } });

    const lead = await operator(app, a, ["helpdesk:oversee"]);
    expect(await hits(lead.headers, "Audited-token")).toHaveLength(1);
    expect(
      await entries(),
      "a search in the acting organisation is no cross-organisation read",
    ).toEqual([]);

    const root = await rootOperator(app, ["helpdesk:work", "helpdesk:oversee@all_orgs"]);
    expect(await hits(root.headers, "Audited-token")).toHaveLength(2);
    const rows = await entries();
    expect(
      rows,
      "a search that read every organisation's conversations went unrecorded",
    ).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actorId: root.id,
      metadata: {
        permission: "helpdesk_conversations.list",
        scope: "all_orgs",
        model: "HelpdeskConversation",
        read: "search",
      },
    });
  });

  it("S5 200 · without a helpdesk grant there is no helpdesk group", async () => {
    const org = await organization();
    const other = await operator(app, org, ["orders:manage"]);
    await conversation(org.id, { requesterName: "Visible-nowhere" });
    const res = await search(other.headers, "Visible-nowhere");
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ query: "Visible-nowhere", total: 0, groups: [] });
  });
});

describe("🔴 the marketplace rule: a search by address confirms no account the organisation does not hold", () => {
  async function world() {
    const [a, b] = [await organization(), await organization()];
    const opA = await operator(app, a, ["helpdesk:oversee"]);
    const opB = await operator(app, b, ["helpdesk:oversee"]);
    return { a, b, opA, opB };
  }

  // One length each, so the two answers can be compared byte for byte.
  const HELD = "held-elsewhere@shop.test";
  const NOBODY = "nobody-holds-1@shop.test";
  const HELD_PHONE = "+989120000001";
  const NOBODY_PHONE = "+989129999999";

  it("M1 · an address held by another organisation's customer answers exactly as an address nobody holds", async () => {
    const { b, opA, opB } = await world();
    // B's customer: an account with the address and phone, who wrote to B
    // from it, and a guest conversation at B with the same address.
    const customer = await prisma.user.create({
      data: { email: HELD, phone: HELD_PHONE, firstName: "Held" },
    });
    const atB = await conversation(b.id, { requesterUserId: customer.id, requesterEmail: HELD });
    await prisma.helpdeskConversation.update({
      where: { id: atB.id },
      data: { requesterPhone: HELD_PHONE },
    });

    // Positive control: the organisation that holds the customer finds them,
    // by either, so the provider runs and matches these very values.
    expect(await hits(opB.headers, HELD)).toEqual([atB.id]);
    expect(await hits(opB.headers, HELD_PHONE)).toEqual([atB.id]);

    sameAnswer(await search(opA.headers, HELD), HELD, await search(opA.headers, NOBODY), NOBODY);
    sameAnswer(
      await search(opA.headers, HELD_PHONE),
      HELD_PHONE,
      await search(opA.headers, NOBODY_PHONE),
      NOBODY_PHONE,
    );
    expect((await search(opA.headers, HELD)).json()).toEqual({ query: HELD, total: 0, groups: [] });
  });

  it("M2 · a shared customer's ACCOUNT address finds nothing at an organisation whose conversation does not hold it", async () => {
    const { a, opA } = await world();
    // A holds a portal conversation with the account, under the name they
    // gave, and no address of its own: A has never been given the address.
    const customer = await prisma.user.create({
      data: { email: HELD, phone: HELD_PHONE, firstName: "Shared" },
    });
    const atA = await conversation(a.id, {
      requesterUserId: customer.id,
      requesterName: "Shared customer",
      requesterEmail: null,
    });

    // Positive control: A finds its conversation by what A holds.
    expect(await hits(opA.headers, "Shared customer")).toEqual([atA.id]);

    sameAnswer(await search(opA.headers, HELD), HELD, await search(opA.headers, NOBODY), NOBODY);
    sameAnswer(
      await search(opA.headers, HELD_PHONE),
      HELD_PHONE,
      await search(opA.headers, NOBODY_PHONE),
      NOBODY_PHONE,
    );
  });

  it("M3 · the provider itself answers an empty list, not an error the kernel would hide", async () => {
    const { b, a, opA } = await world();
    const customer = await prisma.user.create({ data: { email: HELD } });
    await conversation(b.id, { requesterUserId: customer.id, requesterEmail: HELD });
    await conversation(a.id, { requesterUserId: customer.id, requesterEmail: null });
    const ctx = {
      viewer: { kind: "public" } as const,
      organizationId: a.id,
      opensAccounts: false,
      capabilities: new Set<never>(),
      userId: opA.id,
      locale: "en",
    };
    await expect(helpdeskSearchProvider.run(HELD, 5, ctx)).resolves.toEqual([]);
    await expect(helpdeskSearchProvider.run(NOBODY, 5, ctx)).resolves.toEqual([]);
  });
});
