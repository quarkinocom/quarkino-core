import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdminWithCapability, asUser } = await import("../../helpers/actors.js");
const { expectError, expectValidationError } = await import("../../helpers/contract.js");
const { ROOT_ORGANIZATION_ID } = await import("../../../src/services/organization/constants.js");

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
});

/**
 * Scheduled report delivery over HTTP (M43 T43.3c, QA T30.125).
 *
 * The semantics live in `test/integration/report-schedules.test.ts` — 705 lines
 * over every acceptance criterion: the column-level absence of a stored grant,
 * the disable on a creator's demotion, the recipient refused when their own
 * access narrows, the sweep's insert-claim under concurrency, the export link
 * bound to its recipient, and the reporting-timezone arithmetic. None of it is
 * repeated here.
 *
 * What this file owns is the surface: seven routes, the three different ways
 * they refuse the SAME lack of authority, the strict bodies, the page
 * envelopes, and the round trips.
 *
 * 🔴 The three answers are the thing to keep straight. An operator who may run
 * no reports gets 200 with an empty list, 403 from the write, and 404 from the
 * item read — and all three are correct: a list hides, a write says no, and an
 * item read refuses to confirm that a schedule exists for a report whose name
 * the catalogue withheld.
 *
 * 🔴 And the 404s must be told apart. Another organisation's schedule and a
 * report the caller may not run both answer 404, so a single test proves
 * whichever branch it happened to reach. The neighbouring export-schedule
 * bundle (T30.157) found exactly that: a case commented as the
 * cross-organisation check whose fixture exercised the permission branch. Every
 * 404 pair below is asserted separately.
 */

const URL = "/admin/report-schedules/";
const REPORT = "commerce.best_sellers"; // orders.report
const OTHER_REPORT = "people.cohort_retention"; // users.report
const item = (id: string) => `${URL}${id}`;

/**
 * A body property's published description, from the generated document.
 *
 * Read here rather than imported from the schema module: the document is what a
 * client is generated from, and #999 is about what that document promises.
 */
function publishedDescription(property: string): string {
  const spec = app.swagger() as unknown as {
    paths: Record<
      string,
      {
        post?: {
          requestBody?: {
            content: Record<
              string,
              { schema: { properties?: Record<string, { description?: string }> } }
            >;
          };
        };
      }
    >;
  };
  const schema = spec.paths[URL]?.post?.requestBody?.content["application/json"]?.schema;
  const description = schema?.properties?.[property]?.description;
  expect(description, `no description published for ${property}`).toBeTruthy();
  return description!;
}

/** An operator holding exactly one coarse capability, so the report gate is real. */
const ordersOperator = () => asAdminWithCapability(app, ["orders:manage"]);
const usersOperator = () => asAdminWithCapability(app, ["users:manage"]);

interface Body {
  [key: string]: unknown;
}

function scheduleBody(recipientIds: string[], over: Body = {}): Body {
  return {
    name: "Best sellers, daily",
    reportKey: REPORT,
    cadence: "DAILY",
    sendAtMinute: 420,
    recipientIds,
    ...over,
  };
}

async function send(
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  url: string,
  cookie: string | undefined,
  payload?: Body,
): Promise<LightMyRequestResponse> {
  return await app.inject({
    method,
    url,
    ...(cookie ? { headers: { cookie } } : {}),
    ...(payload ? { payload } : {}),
  });
}

/** Create through the endpoint and hand back the id. */
async function makeSchedule(cookie: string, body: Body): Promise<string> {
  const res = await send("POST", URL, cookie, body);
  expect(res.statusCode, `fixture create failed: ${res.body.slice(0, 300)}`).toBe(201);
  return (res.json() as { schedule: { id: string } }).schedule.id;
}

/**
 * A schedule row written directly.
 *
 * For the two cases the endpoint cannot produce: one in another organisation,
 * and one whose report has left the registry (#737).
 */
async function rawSchedule(input: {
  organizationId?: string;
  reportKey?: string;
  createdById: string;
  recipientId: string;
  signature?: string;
}): Promise<string> {
  const row = await prisma.reportSchedule.create({
    data: {
      organizationId: input.organizationId ?? ROOT_ORGANIZATION_ID,
      name: "Elsewhere",
      reportKey: input.reportKey ?? REPORT,
      cadence: "DAILY",
      sendAtMinute: 420,
      signature: input.signature ?? `sig-${Math.random().toString(36).slice(2)}`,
      nextRunAt: new Date(Date.now() + 3_600_000),
      createdById: input.createdById,
      recipients: { create: [{ userId: input.recipientId }] },
    },
  });
  return row.id;
}

describe("POST /admin/report-schedules/ — binding a report to a cadence and an audience", () => {
  it("creates a schedule and names its recipients by account and address", async () => {
    const operator = await ordersOperator();
    const recipient = await ordersOperator();

    const res = await send(
      "POST",
      URL,
      operator.cookie,
      scheduleBody([recipient.id], {
        filters: { measure: "units", limit: 10 },
        granularity: "day",
      }),
    );

    expect(res.statusCode).toBe(201);
    const schedule = res.json().schedule;
    expect(schedule).toMatchObject({
      name: "Best sellers, daily",
      reportKey: REPORT,
      cadence: "DAILY",
      sendAtMinute: 420,
      isEnabled: true,
      disabledAt: null,
      disabledReason: null,
      createdById: operator.id,
      filters: { measure: "units", limit: 10 },
      granularity: "day",
      recipients: [{ userId: recipient.id, email: recipient.email }],
    });
    expect(typeof schedule.nextRunAt).toBe("string");
  });

  it("creates a MONTHLY schedule in XLSX on the 28th", async () => {
    const operator = await ordersOperator();

    const res = await send(
      "POST",
      URL,
      operator.cookie,
      scheduleBody([operator.id], { cadence: "MONTHLY", dayOfMonth: 28, format: "XLSX" }),
    );

    expect(res.statusCode).toBe(201);
    expect(res.json().schedule).toMatchObject({
      cadence: "MONTHLY",
      dayOfMonth: 28,
      dayOfWeek: null,
      format: "XLSX",
    });
  });

  it("stores nothing about what its creator was allowed to do", async () => {
    const operator = await ordersOperator();
    const id = await makeSchedule(operator.cookie, scheduleBody([operator.id]));

    const row = await prisma.reportSchedule.findUniqueOrThrow({ where: { id } });

    // The control this whole surface exists for: a snapshotted grant would look
    // like a harmless denormalisation and would let a schedule outlive the
    // access that justified it. Asserted over the COLUMNS, because that is
    // where the defect would appear.
    const columns = Object.keys(row).join(" ").toLowerCase();
    for (const forbidden of ["grant", "permission", "capabilit", "scope", "role"]) {
      expect(columns, `report_schedules must carry no ${forbidden} column`).not.toContain(
        forbidden,
      );
    }
    const body = await send("GET", item(id), operator.cookie);
    expect(body.body).not.toContain("permission");
    expect(body.body).not.toContain("grants");
  });

  it("defaults the cadence's day and nulls the other, exactly as the document says (#999)", async () => {
    const operator = await ordersOperator();

    // 🔴 The document used to say "Required for WEEKLY and refused otherwise"
    // for both fields, and neither half was true. This scenario asserts the
    // behaviour AND the sentence, in one place, because #999 is not a bug in
    // either one — it is the two disagreeing, and a test that pinned only the
    // behaviour is what let them disagree for a release.

    const weekly = await send(
      "POST",
      URL,
      operator.cookie,
      scheduleBody([operator.id], { cadence: "WEEKLY" }),
    );
    expect(weekly.statusCode).toBe(201);
    expect(weekly.json().schedule.dayOfWeek).toBe(1);

    const monthly = await send(
      "POST",
      URL,
      operator.cookie,
      scheduleBody([operator.id], { cadence: "MONTHLY", name: "Monthly" }),
    );
    expect(monthly.statusCode).toBe(201);
    expect(monthly.json().schedule).toMatchObject({ dayOfMonth: 1, dayOfWeek: null });

    // A body carrying both: the cadence's day is kept, the other is nulled and
    // the response SAYS it was — which is the half `inputFrom` argues for, and
    // the reason this is not repaired into a refusal.
    const mixed = await send(
      "POST",
      URL,
      operator.cookie,
      scheduleBody([operator.id], {
        cadence: "WEEKLY",
        dayOfWeek: 3,
        dayOfMonth: 15,
        name: "Mixed",
      }),
    );
    expect(mixed.statusCode).toBe(201);
    expect(mixed.json().schedule).toMatchObject({ dayOfWeek: 3, dayOfMonth: null });

    // The sentence, from the document a client is generated from. Asserted
    // against what the three requests above just proved: no claim of a
    // requirement, no claim of a refusal, and the default named.
    const dayOfWeek = publishedDescription("dayOfWeek");
    const dayOfMonth = publishedDescription("dayOfMonth");
    for (const sentence of [dayOfWeek, dayOfMonth]) {
      expect(sentence).not.toMatch(/required/i);
      expect(sentence).not.toMatch(/refused/i);
      expect(sentence).toMatch(/omitting it selects 1/);
      expect(sentence).toMatch(/stored as null/);
    }
    expect(dayOfWeek).toContain("WEEKLY");
    expect(dayOfMonth).toContain("MONTHLY");
  });

  it("refuses an operator who may not run the report, writing nothing", async () => {
    const operator = await usersOperator();
    const recipient = await ordersOperator();

    const res = await send("POST", URL, operator.cookie, scheduleBody([recipient.id]));

    // 404 since #998 — see the scenario below for why the code changed.
    expectError(res, 404);
    await expect(prisma.reportSchedule.count()).resolves.toBe(0);
  });

  it("answers a withheld report key exactly as it answers an invented one (#998)", async () => {
    const operator = await usersOperator();

    const unknown = await send(
      "POST",
      URL,
      operator.cookie,
      scheduleBody([operator.id], { reportKey: "commerce.no_such_report" }),
    );
    const withheld = await send(
      "POST",
      URL,
      operator.cookie,
      scheduleBody([operator.id], { reportKey: REPORT }),
    );

    // INVERTED. It was 404 for the invented key and 403 for the real one this
    // caller may not use, so the pair recovered the keys the catalogue
    // withholds. Every READ on this surface already hid them — `requireOwnSchedule`
    // answers 404 because "its existence is not theirs to learn" — and this
    // write was the one route that disagreed.
    expect(unknown.statusCode).toBe(404);
    expect(withheld.statusCode).toBe(404);
    // And the two bodies differ only where the key itself appears, so the
    // refusal is hidden in its TEXT as well as in its status.
    expect(unknown.json().error.message.replace("commerce.no_such_report", "X")).toBe(
      withheld.json().error.message.replace(REPORT, "X"),
    );
  });

  it("refuses a recipient who may not run the report themselves, naming them", async () => {
    const operator = await ordersOperator();
    const [sam, kim] = [await usersOperator(), await usersOperator()];
    await prisma.user.update({
      where: { id: sam.id },
      data: { firstName: "Sam", lastName: "Reed" },
    });
    await prisma.user.update({ where: { id: kim.id }, data: { firstName: "Kim", lastName: null } });

    const res = await send(
      "POST",
      URL,
      operator.cookie,
      scheduleBody([sam.id, operator.id, kim.id]),
    );

    // A schedule may not become the route by which somebody receives an
    // aggregate they could not have asked for.
    expect(res.statusCode).toBe(400);
    // Both at once, by name; their ids are for the form.
    const { key, message, details } = res.json().error;
    expect(key).toBe("report_schedule.recipient_not_permitted");
    expect(details.recipients).toEqual([
      { userId: sam.id, name: "Sam Reed" },
      { userId: kim.id, name: "Kim" },
    ]);
    expect(message).toContain("Sam Reed and Kim");
    expect(message).not.toContain(sam.id);
    await expect(prisma.reportSchedule.count()).resolves.toBe(0);
  });

  it("has no address field at all, and refuses the empty audience", async () => {
    const operator = await ordersOperator();

    // AC 4's structural half: a schedule that accepted an address would be a
    // standing pipe out of the building that no permission check covers.
    expectValidationError(
      await send("POST", URL, operator.cookie, {
        ...scheduleBody([operator.id]),
        recipientEmails: ["someone@example.test"],
      }),
    );
    expectValidationError(
      await send("POST", URL, operator.cookie, scheduleBody([], {})),
      "recipientIds",
    );
    expectValidationError(
      await send("POST", URL, operator.cookie, { reportKey: REPORT, cadence: "DAILY" }),
    );
  });

  it("refuses a filter the report does not declare, naming the report and the filter", async () => {
    const operator = await ordersOperator();

    const res = await send(
      "POST",
      URL,
      operator.cookie,
      scheduleBody([operator.id], { filters: { measure: "units", nope: 1 } }),
    );

    expect(res.statusCode).toBe(400);
    const { message, details } = res.json().error;
    expect(message).toContain("nope");
    // The report by its name (#20), and by its key where a screen reads it.
    expect(message).toContain("Best sellers");
    expect(details).toEqual({ report: REPORT, filter: "nope" });
  });

  it("refuses a granularity the report does not offer", async () => {
    const operator = await usersOperator();

    const res = await send(
      "POST",
      URL,
      operator.cookie,
      scheduleBody([operator.id], { reportKey: OTHER_REPORT, granularity: "day" }),
    );

    // Retention by day is deliberately not offered, and a schedule asking for
    // it must fail at write time rather than at every firing.
    expect(res.statusCode).toBe(400);
    expect(res.json().error.message.toLowerCase()).toContain("day");
  });

  it("refuses a duplicate audience in any order, naming the schedule it duplicates", async () => {
    const operator = await ordersOperator();
    const a = await ordersOperator();
    const b = await ordersOperator();
    const first = await makeSchedule(operator.cookie, scheduleBody([a.id, b.id]));

    const res = await send(
      "POST",
      URL,
      operator.cookie,
      // The same audience, listed the other way round, under a different name.
      scheduleBody([b.id, a.id], { name: "A different name entirely" }),
    );

    expect(res.statusCode).toBe(409);
    // By its name, and by its id where a client links to it, not in the sentence (#358).
    const { name } = await prisma.reportSchedule.findUniqueOrThrow({ where: { id: first } });
    expect(res.json().error.message).toContain(`"${name}"`);
    expect(res.json().error.message).not.toContain(first);
    expect(res.json().error.details).toEqual({ schedule: { id: first, name } });
    await expect(prisma.reportSchedule.count()).resolves.toBe(1);
  });

  it("answers a guest, a garbage token and a signed-in customer each on its own terms", async () => {
    const guest = await send("POST", URL, undefined, scheduleBody(["x"]));
    expect(guest.statusCode).toBe(401);
    expect(guest.json().error.details?.fields).toBeUndefined();

    expect(
      (await send("POST", URL, "access_token=not-a-token", scheduleBody(["x"]))).statusCode,
    ).toBe(401);

    const customer = await asUser(app);
    expect((await send("POST", URL, customer.cookie, scheduleBody(["x"]))).statusCode).toBe(403);
  });
});

describe("GET /admin/report-schedules/ — the schedules this operator may see", () => {
  it("lists the organisation's schedules with the page envelope and the creator", async () => {
    const operator = await ordersOperator();
    await makeSchedule(operator.cookie, scheduleBody([operator.id]));
    await makeSchedule(
      operator.cookie,
      scheduleBody([operator.id], { name: "Second", sendAtMinute: 480 }),
    );

    const res = await send("GET", URL, operator.cookie);

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ total: 2, page: 1, pageSize: 20 });
    expect(res.json().schedules).toHaveLength(2);
    expect(res.json().schedules[0].createdBy).toMatchObject({ id: operator.id });
  });

  it("pages with an envelope that counts every schedule this caller may see", async () => {
    const operator = await ordersOperator();
    await makeSchedule(operator.cookie, scheduleBody([operator.id]));
    await makeSchedule(
      operator.cookie,
      scheduleBody([operator.id], { name: "Second", sendAtMinute: 480 }),
    );

    const res = await send("GET", `${URL}?page=2&pageSize=1`, operator.cookie);

    expect(res.statusCode).toBe(200);
    expect(res.json().schedules).toHaveLength(1);
    expect(res.json()).toMatchObject({ total: 2, page: 2, pageSize: 1 });
  });

  it("drops a schedule whose report the caller may not run, from the list AND the total", async () => {
    const orders = await ordersOperator();
    const users = await usersOperator();
    await makeSchedule(orders.cookie, scheduleBody([orders.id]));
    await makeSchedule(
      users.cookie,
      scheduleBody([users.id], { reportKey: OTHER_REPORT, name: "Retention" }),
    );

    const asOrders = await send("GET", URL, orders.cookie);

    // Filtered BEFORE the paging, so the total is what this caller may see. A
    // total counting the rest would leak how many standing disclosures exist.
    expect(asOrders.json()).toMatchObject({ total: 1 });
    expect(asOrders.json().schedules[0].reportKey).toBe(REPORT);
  });

  it("answers an operator who may run no reports with an empty list, not a 403", async () => {
    const operator = await ordersOperator();
    await makeSchedule(operator.cookie, scheduleBody([operator.id]));
    const powerless = await asAdminWithCapability(app, ["media:manage"]);

    const res = await send("GET", URL, powerless.cookie);

    // A list refuses by showing nothing; the write says no and the item read
    // 404s. All three are correct, and this is the one a tidy-up would break.
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ schedules: [], total: 0 });
  });

  it("answers an empty organisation with the documented defaults", async () => {
    const operator = await ordersOperator();
    const res = await send("GET", URL, operator.cookie);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ schedules: [], total: 0, page: 1, pageSize: 20 });
  });

  it("refuses an oversized page and an unknown key, and accepts the injected locale", async () => {
    const operator = await ordersOperator();
    expectValidationError(await send("GET", `${URL}?pageSize=101`, operator.cookie));
    expectValidationError(await send("GET", `${URL}?page=0`, operator.cookie));
    expectValidationError(await send("GET", `${URL}?sort=name`, operator.cookie));
    expect((await send("GET", `${URL}?locale=fa`, operator.cookie)).statusCode).toBe(200);
  });

  it("shows a dangling schedule to its creator and to nobody else (#737)", async () => {
    const creator = await ordersOperator();
    const colleague = await asAdminWithCapability(app, ["orders:manage", "users:manage"]);
    await rawSchedule({
      createdById: creator.id,
      recipientId: creator.id,
      reportKey: "retired.report",
    });

    const mine = await send("GET", URL, creator.cookie);
    const theirs = await send("GET", URL, colleague.cookie);

    // A report leaves the registry for ordinary reasons and its schedules
    // outlive it; the panel is where somebody would go to switch one off, so
    // the creator must be able to see it — and only the creator, because no
    // permission can be evaluated for a report that is not there.
    expect(mine.json()).toMatchObject({ total: 1 });
    expect(theirs.json()).toMatchObject({ total: 0 });
  });

  it("answers a guest, a garbage token and a signed-in customer each on its own terms", async () => {
    expect((await send("GET", URL, undefined)).statusCode).toBe(401);
    expect((await send("GET", URL, "access_token=not-a-token")).statusCode).toBe(401);
    const customer = await asUser(app);
    expect((await send("GET", URL, customer.cookie)).statusCode).toBe(403);
  });
});

describe("GET /admin/report-schedules/{id} — one standing disclosure", () => {
  it("reads the whole row, whoever in the organisation created it", async () => {
    const creator = await ordersOperator();
    const colleague = await ordersOperator();
    const id = await makeSchedule(creator.cookie, scheduleBody([creator.id]));

    const own = await send("GET", item(id), creator.cookie);
    const theirs = await send("GET", item(id), colleague.cookie);

    expect(own.statusCode).toBe(200);
    expect(own.json().schedule).toMatchObject({ id, reportKey: REPORT, isEnabled: true });
    // The gate is the REPORT, not the authorship.
    expect(theirs.statusCode).toBe(200);
  });

  it("answers 404 — not 403 — for a report the caller may not run", async () => {
    const orders = await ordersOperator();
    const users = await usersOperator();
    const id = await makeSchedule(orders.cookie, scheduleBody([orders.id]));

    const res = await send("GET", item(id), users.cookie);

    // Same organisation, missing grant: its filters and its audience describe
    // an aggregate this caller has no access to, so its existence is not theirs
    // to learn.
    expect(res.statusCode).toBe(404);
  });

  it("answers 404 for another organisation's schedule, asserted apart from the permission branch", async () => {
    const orders = await ordersOperator();
    const other = await prisma.organization.create({ data: { key: "acme-rs", name: "Acme" } });
    const foreign = await rawSchedule({
      organizationId: other.id,
      createdById: orders.id,
      recipientId: orders.id,
    });

    const res = await send("GET", item(foreign), orders.cookie);

    // This caller HOLDS the report's grant, so a 404 here can only come from the
    // organisation branch — the two cannot pass for each other.
    expect(res.statusCode).toBe(404);
  });

  it("🔴 opens what the list shows of another organisation, by that report's own reach, and changes none of it (#356)", async () => {
    // Reads the orders' reports everywhere, and the people's in this organisation alone.
    const wide = await asAdminWithCapability(app, ["orders:manage@all_orgs", "users:manage"]);
    const other = await prisma.organization.create({ data: { key: "acme-rs4", name: "Acme" } });
    const foreign = { organizationId: other.id, createdById: wide.id, recipientId: wide.id };
    const theirs = await rawSchedule(foreign);
    const withheld = await rawSchedule({ ...foreign, reportKey: OTHER_REPORT });

    const listed = (await send("GET", URL, wide.cookie)).json() as { schedules: { id: string }[] };
    expect(listed.schedules.map((row) => row.id)).toEqual([theirs]);
    const opened = await send("GET", item(theirs), wide.cookie);
    expect(opened.statusCode).toBe(200);
    // Whose it is, on both reads, so the panel can say so before a button is pressed.
    const whose = { id: other.id, name: "Acme" };
    expect(opened.json().schedule.organization).toEqual(whose);
    expect(listed.schedules[0]).toMatchObject({ organization: whose });
    expect((await send("GET", `${item(theirs)}/runs`, wide.cookie)).statusCode).toBe(200);
    expect((await send("GET", item(withheld), wide.cookie)).statusCode).toBe(404);

    const off = await send("PATCH", `${item(theirs)}/enabled`, wide.cookie, { enabled: false });
    const refused = (res: LightMyRequestResponse) => [res.statusCode, res.json().error.key];
    const elsewhere = [403, "report_schedule.of_another_organization"];
    expect(refused(off)).toEqual(elsewhere);
    expect(refused(await send("DELETE", item(theirs), wide.cookie))).toEqual(elsewhere);
    expect(refused(await send("PUT", item(theirs), wide.cookie, scheduleBody([wide.id])))).toEqual(
      elsewhere,
    );
    // One they may not read either is still not there.
    expect((await send("DELETE", item(withheld), wide.cookie)).statusCode).toBe(404);
    expect(await prisma.reportSchedule.count({ where: { id: theirs, isEnabled: true } })).toBe(1);
  });

  it("answers a made-up id and a malformed one with the same envelope", async () => {
    const orders = await ordersOperator();
    const users = await usersOperator();
    const withheld = await makeSchedule(orders.cookie, scheduleBody([orders.id]));

    const madeUp = await send("GET", item("cmnope0000000000000000000"), users.cookie);
    const malformed = await send("GET", item("not-an-id"), users.cookie);
    const hidden = await send("GET", item(withheld), users.cookie);

    // AC 10: byte-identical, so the surface does not confirm what the catalogue
    // withheld.
    expect([madeUp.statusCode, malformed.statusCode, hidden.statusCode]).toEqual([404, 404, 404]);
    expect(hidden.json().error.code).toBe(madeUp.json().error.code);
    expect(hidden.json().error.message).toBe(madeUp.json().error.message);
  });

  it("stays readable by its creator when the report has left the registry (#737)", async () => {
    const creator = await ordersOperator();
    const colleague = await asAdminWithCapability(app, ["orders:manage", "users:manage"]);
    const id = await rawSchedule({
      createdById: creator.id,
      recipientId: creator.id,
      reportKey: "retired.report",
    });

    expect((await send("GET", item(id), creator.cookie)).statusCode).toBe(200);
    // The fallback is the creator, not the organisation: nobody else may read a
    // row whose name, cadence and audience they have no claim to.
    expect((await send("GET", item(id), colleague.cookie)).statusCode).toBe(404);
  });

  it("answers a guest, a garbage token and a signed-in customer each on its own terms", async () => {
    const orders = await ordersOperator();
    const id = await makeSchedule(orders.cookie, scheduleBody([orders.id]));

    expect((await send("GET", item(id), undefined)).statusCode).toBe(401);
    expect((await send("GET", item(id), "access_token=not-a-token")).statusCode).toBe(401);
    const customer = await asUser(app);
    expect((await send("GET", item(id), customer.cookie)).statusCode).toBe(403);
  });
});

describe("PUT /admin/report-schedules/{id} — a rewrite, not a patch", () => {
  it("replaces the name, the cadence and the whole audience, and re-arms the firing", async () => {
    const operator = await ordersOperator();
    const first = await ordersOperator();
    const second = await ordersOperator();
    const id = await makeSchedule(operator.cookie, scheduleBody([first.id]));
    const before = (await send("GET", item(id), operator.cookie)).json().schedule.nextRunAt;

    const res = await send(
      "PUT",
      item(id),
      operator.cookie,
      scheduleBody([second.id], {
        name: "Weekly instead",
        cadence: "WEEKLY",
        dayOfWeek: 4,
        sendAtMinute: 900,
      }),
    );

    expect(res.statusCode).toBe(200);
    expect(res.json().schedule).toMatchObject({
      name: "Weekly instead",
      cadence: "WEEKLY",
      dayOfWeek: 4,
      sendAtMinute: 900,
    });
    // The audience is replaced wholesale, not merged.
    expect(res.json().schedule.recipients).toEqual([{ userId: second.id, email: second.email }]);
    // Re-armed from now: a stale nextRunAt would deliver once more at the old
    // time first, which is noticed as "it sent twice" a day later.
    expect(res.json().schedule.nextRunAt).not.toBe(before);
  });

  it("refuses a partial body — this is a rewrite", async () => {
    const operator = await ordersOperator();
    const id = await makeSchedule(operator.cookie, scheduleBody([operator.id]));

    const res = await send("PUT", item(id), operator.cookie, { name: "Only the name" });

    // An edit that inherited the report key while changing the audience — or
    // the reverse — is the shape in which a gate gets skipped.
    expectValidationError(res);
  });

  it("runs the creation gates again on the new body", async () => {
    const operator = await ordersOperator();
    const outsider = await usersOperator();
    const id = await makeSchedule(operator.cookie, scheduleBody([operator.id]));

    const wrongReport = await send(
      "PUT",
      item(id),
      operator.cookie,
      scheduleBody([operator.id], { reportKey: OTHER_REPORT }),
    );
    const wrongRecipient = await send(
      "PUT",
      item(id),
      operator.cookie,
      scheduleBody([outsider.id]),
    );

    // 404 for the report the operator may not run (#998 — the same answer an
    // invented key gets), 400 for the recipient, who is NAMED because a
    // recipient is somebody the operator chose rather than a key they guessed.
    expect(wrongReport.statusCode).toBe(404);
    expect(wrongRecipient.statusCode).toBe(400);
    // Neither attempt changed the stored row.
    const row = await prisma.reportSchedule.findUniqueOrThrow({
      where: { id },
      include: { recipients: true },
    });
    expect(row.reportKey).toBe(REPORT);
    expect(row.recipients.map((r) => r.userId)).toEqual([operator.id]);
  });

  it("refuses a rewrite that reproduces another schedule, and allows re-saving itself", async () => {
    const operator = await ordersOperator();
    const a = await ordersOperator();
    const b = await ordersOperator();
    const other = await makeSchedule(operator.cookie, scheduleBody([a.id], { name: "Theirs" }));
    const mine = await makeSchedule(
      operator.cookie,
      scheduleBody([b.id], { name: "Mine", sendAtMinute: 480 }),
    );

    const collide = await send(
      "PUT",
      item(mine),
      operator.cookie,
      scheduleBody([a.id], { name: "Mine" }),
    );
    expect(collide.statusCode).toBe(409);
    expect(collide.json().error.details.schedule.id).toBe(other);

    // Re-saving a schedule unchanged is not a conflict with itself.
    const unchanged = await send(
      "PUT",
      item(mine),
      operator.cookie,
      scheduleBody([b.id], { name: "Mine", sendAtMinute: 480 }),
    );
    expect(unchanged.statusCode).toBe(200);
  });

  it("answers 404 for another organisation's schedule and for a made-up id", async () => {
    const operator = await ordersOperator();
    const other = await prisma.organization.create({ data: { key: "acme-rs2", name: "Acme" } });
    const foreign = await rawSchedule({
      organizationId: other.id,
      createdById: operator.id,
      recipientId: operator.id,
    });

    const body = scheduleBody([operator.id]);
    expect((await send("PUT", item(foreign), operator.cookie, body)).statusCode).toBe(404);
    expect(
      (await send("PUT", item("cmnope0000000000000000000"), operator.cookie, body)).statusCode,
    ).toBe(404);
  });

  it("refuses an edit of a dangling schedule even for its creator (#737)", async () => {
    const creator = await ordersOperator();
    const id = await rawSchedule({
      createdById: creator.id,
      recipientId: creator.id,
      reportKey: "retired.report",
    });

    const res = await send("PUT", item(id), creator.cookie, scheduleBody([creator.id]));

    // An edit needs the report it no longer has: reading, switching off and
    // deleting are the row-only operations, and this is not one of them.
    expect(res.statusCode).toBe(404);
  });

  it("answers a guest, a garbage token and a signed-in customer each on its own terms", async () => {
    const operator = await ordersOperator();
    const id = await makeSchedule(operator.cookie, scheduleBody([operator.id]));
    const body = scheduleBody([operator.id], { name: "Renamed" });

    expect((await send("PUT", item(id), undefined, body)).statusCode).toBe(401);
    expect((await send("PUT", item(id), "access_token=not-a-token", body)).statusCode).toBe(401);
    const customer = await asUser(app);
    expect((await send("PUT", item(id), customer.cookie, body)).statusCode).toBe(403);
  });
});

describe("PATCH /admin/report-schedules/{id}/enabled — off records itself, on re-arms", () => {
  const enabledUrl = (id: string) => `${URL}${id}/enabled`;

  it("switches off with a reason and a timestamp, keeping the row and its runs", async () => {
    const operator = await ordersOperator();
    const id = await makeSchedule(operator.cookie, scheduleBody([operator.id]));
    await prisma.reportScheduleRun.create({
      data: { scheduleId: id, dueAt: new Date(), status: "SENT", delivered: 1 },
    });

    const res = await send("PATCH", enabledUrl(id), operator.cookie, { enabled: false });

    expect(res.statusCode).toBe(200);
    expect(res.json().schedule).toMatchObject({ isEnabled: false });
    expect(res.json().schedule).toMatchObject({
      disabledReason: "An operator switched it off.",
      disabledReasonKey: "transfer.schedule.reason.switched_off",
      disabledReasonParams: {},
    });
    expect(typeof res.json().schedule.disabledAt).toBe("string");
    // Off keeps everything: a schedule that simply went quiet is the absence
    // nobody notices, and the history is what answers "what was going out".
    await expect(prisma.reportScheduleRun.count({ where: { scheduleId: id } })).resolves.toBe(1);
  });

  it("switches back on, clearing the reason and re-arming the firing", async () => {
    const operator = await ordersOperator();
    const id = await makeSchedule(operator.cookie, scheduleBody([operator.id]));
    await send("PATCH", enabledUrl(id), operator.cookie, { enabled: false });

    const res = await send("PATCH", enabledUrl(id), operator.cookie, { enabled: true });

    expect(res.statusCode).toBe(200);
    expect(res.json().schedule).toMatchObject({
      isEnabled: true,
      disabledAt: null,
      disabledReason: null,
    });
    expect(new Date(res.json().schedule.nextRunAt).getTime()).toBeGreaterThan(Date.now());
  });

  it("is idempotent switching off twice", async () => {
    const operator = await ordersOperator();
    const id = await makeSchedule(operator.cookie, scheduleBody([operator.id]));

    const first = await send("PATCH", enabledUrl(id), operator.cookie, { enabled: false });
    const second = await send("PATCH", enabledUrl(id), operator.cookie, { enabled: false });

    expect([first.statusCode, second.statusCode]).toEqual([200, 200]);
    expect(second.json().schedule.disabledReason).toBe(first.json().schedule.disabledReason);
  });

  it("takes exactly one boolean", async () => {
    const operator = await ordersOperator();
    const id = await makeSchedule(operator.cookie, scheduleBody([operator.id]));

    expectValidationError(await send("PATCH", enabledUrl(id), operator.cookie, {}), "enabled");
    expectValidationError(
      await send("PATCH", enabledUrl(id), operator.cookie, { enabled: "yes" }),
      "enabled",
    );
    expectValidationError(
      await send("PATCH", enabledUrl(id), operator.cookie, { enabled: false, why: "x" }),
    );
  });

  it("🔴 lets a creator switch a dangling schedule OFF but never back ON (#737)", async () => {
    const creator = await ordersOperator();
    const id = await rawSchedule({
      createdById: creator.id,
      recipientId: creator.id,
      reportKey: "retired.report",
    });

    const off = await send("PATCH", enabledUrl(id), creator.cookie, { enabled: false });
    const on = await send("PATCH", enabledUrl(id), creator.cookie, { enabled: true });

    // The asymmetry is the point: off is a row-only operation, and arming a
    // schedule for a report that does not exist would queue a firing that
    // cannot run — which looks live and is worse than a dangling row.
    expect(off.statusCode).toBe(200);
    expect(on.statusCode).toBe(404);
  });

  it("answers 404 for a withheld report and for another organisation, separately", async () => {
    const orders = await ordersOperator();
    const users = await usersOperator();
    const mine = await makeSchedule(orders.cookie, scheduleBody([orders.id]));
    const other = await prisma.organization.create({ data: { key: "acme-rs3", name: "Acme" } });
    const foreign = await rawSchedule({
      organizationId: other.id,
      createdById: orders.id,
      recipientId: orders.id,
    });

    expect(
      (await send("PATCH", enabledUrl(mine), users.cookie, { enabled: false })).statusCode,
    ).toBe(404);
    expect(
      (await send("PATCH", enabledUrl(foreign), orders.cookie, { enabled: false })).statusCode,
    ).toBe(404);
  });

  it("answers a guest, a garbage token and a signed-in customer each on its own terms", async () => {
    const operator = await ordersOperator();
    const id = await makeSchedule(operator.cookie, scheduleBody([operator.id]));

    expect((await send("PATCH", enabledUrl(id), undefined, { enabled: false })).statusCode).toBe(
      401,
    );
    expect(
      (await send("PATCH", enabledUrl(id), "access_token=not-a-token", { enabled: false }))
        .statusCode,
    ).toBe(401);
    const customer = await asUser(app);
    expect(
      (await send("PATCH", enabledUrl(id), customer.cookie, { enabled: false })).statusCode,
    ).toBe(403);
  });
});

describe("DELETE /admin/report-schedules/{id} — the history goes with it", () => {
  it("removes the schedule and its firing history", async () => {
    const operator = await ordersOperator();
    const id = await makeSchedule(operator.cookie, scheduleBody([operator.id]));
    for (const minutes of [10, 20]) {
      await prisma.reportScheduleRun.create({
        data: { scheduleId: id, dueAt: new Date(Date.now() - minutes * 60_000), status: "SENT" },
      });
    }

    const res = await send("DELETE", item(id), operator.cookie);

    expect(res.statusCode).toBe(204);
    expect(res.body).toBe("");
    await expect(prisma.reportSchedule.count({ where: { id } })).resolves.toBe(0);
    // The runs go too, which is the argument for switching a schedule off
    // instead — and a delete that left orphans would be a slower version of the
    // same mistake.
    await expect(prisma.reportScheduleRun.count({ where: { scheduleId: id } })).resolves.toBe(0);
  });

  it("reports the second delete as a 404", async () => {
    const operator = await ordersOperator();
    const id = await makeSchedule(operator.cookie, scheduleBody([operator.id]));

    expect((await send("DELETE", item(id), operator.cookie)).statusCode).toBe(204);
    expect((await send("DELETE", item(id), operator.cookie)).statusCode).toBe(404);
  });

  it("answers 404 for a withheld report and for another organisation, separately, leaving both rows", async () => {
    const orders = await ordersOperator();
    const users = await usersOperator();
    const mine = await makeSchedule(orders.cookie, scheduleBody([orders.id]));
    const other = await prisma.organization.create({ data: { key: "acme-rs4", name: "Acme" } });
    const foreign = await rawSchedule({
      organizationId: other.id,
      createdById: orders.id,
      recipientId: orders.id,
    });

    expect((await send("DELETE", item(mine), users.cookie)).statusCode).toBe(404);
    expect((await send("DELETE", item(foreign), orders.cookie)).statusCode).toBe(404);
    expect((await send("DELETE", item("not-an-id"), orders.cookie)).statusCode).toBe(404);
    await expect(prisma.reportSchedule.count()).resolves.toBe(2);
  });

  it("lets a creator delete a dangling schedule, and nobody else (#737)", async () => {
    const creator = await ordersOperator();
    const colleague = await asAdminWithCapability(app, ["orders:manage", "users:manage"]);
    const id = await rawSchedule({
      createdById: creator.id,
      recipientId: creator.id,
      reportKey: "retired.report",
    });

    expect((await send("DELETE", item(id), colleague.cookie)).statusCode).toBe(404);
    await expect(prisma.reportSchedule.count({ where: { id } })).resolves.toBe(1);
    expect((await send("DELETE", item(id), creator.cookie)).statusCode).toBe(204);
  });

  it("answers a guest, a garbage token and a signed-in customer each on its own terms", async () => {
    const operator = await ordersOperator();
    const id = await makeSchedule(operator.cookie, scheduleBody([operator.id]));

    expect((await send("DELETE", item(id), undefined)).statusCode).toBe(401);
    expect((await send("DELETE", item(id), "access_token=not-a-token")).statusCode).toBe(401);
    const customer = await asUser(app);
    expect((await send("DELETE", item(id), customer.cookie)).statusCode).toBe(403);
    await expect(prisma.reportSchedule.count({ where: { id } })).resolves.toBe(1);
  });
});

describe("GET /admin/report-schedules/{id}/runs — what this schedule has actually done", () => {
  const runsUrl = (id: string) => `${URL}${id}/runs`;

  /** Firings, oldest first in the argument, each its own minute. */
  async function seedRuns(
    scheduleId: string,
    runs: { status: string; reason?: string; delivered?: number; refused?: number }[],
  ): Promise<void> {
    for (const [index, run] of runs.entries()) {
      await prisma.reportScheduleRun.create({
        data: {
          scheduleId,
          dueAt: new Date(Date.now() - (runs.length - index) * 60_000),
          status: run.status,
          reason: run.reason ?? null,
          delivered: run.delivered ?? 0,
          refused: run.refused ?? 0,
        },
      });
    }
  }

  it("lists a delivered, a refused and a failed firing, newest first, each with its reason", async () => {
    const operator = await ordersOperator();
    const id = await makeSchedule(operator.cookie, scheduleBody([operator.id]));
    await seedRuns(id, [
      { status: "SENT", delivered: 2 },
      { status: "REFUSED", reason: "every recipient lost the report's permission", refused: 2 },
      { status: "FAILED", reason: "the export could not be built" },
    ]);

    const res = await send("GET", runsUrl(id), operator.cookie);

    expect(res.statusCode).toBe(200);
    // A firing that went nowhere is a ROW with its reason, not a gap in a
    // sequence — which is what makes "why did nobody get the Monday report"
    // answerable on Thursday.
    expect(res.json().runs.map((r: { status: string }) => r.status)).toEqual([
      "FAILED",
      "REFUSED",
      "SENT",
    ]);
    expect(res.json().runs[1]).toMatchObject({ refused: 2 });
    expect(res.json().runs[1].reason).toContain("permission");
    expect(res.json()).toMatchObject({ total: 3, page: 1, pageSize: 20 });
  });

  it("pages within the history", async () => {
    const operator = await ordersOperator();
    const id = await makeSchedule(operator.cookie, scheduleBody([operator.id]));
    await seedRuns(id, [{ status: "SENT" }, { status: "FAILED" }, { status: "SENT" }]);

    const res = await send("GET", `${runsUrl(id)}?page=2&pageSize=1`, operator.cookie);

    expect(res.statusCode).toBe(200);
    expect(res.json().runs).toHaveLength(1);
    expect(res.json()).toMatchObject({ total: 3, page: 2, pageSize: 1 });
  });

  it("answers a schedule that has never fired with an empty history", async () => {
    const operator = await ordersOperator();
    const id = await makeSchedule(operator.cookie, scheduleBody([operator.id]));

    const res = await send("GET", runsUrl(id), operator.cookie);

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ runs: [], total: 0 });
  });

  it("caps the history at fifty firings, and says fifty", async () => {
    const operator = await ordersOperator();
    const id = await makeSchedule(operator.cookie, scheduleBody([operator.id]));
    await seedRuns(
      id,
      Array.from({ length: 60 }, () => ({ status: "SENT" })),
    );

    const res = await send("GET", `${runsUrl(id)}?pageSize=100`, operator.cookie);

    expect(res.statusCode).toBe(200);
    // `total` is the size of the capped FETCH, not the number of runs that
    // exist — narrower than it means in every other paginated list, and
    // deliberate: the cap is declared in `_meta/list-filter-contract.test.ts`.
    // With DAILY the finest cadence, fifty firings is at least fifty days.
    expect(res.json().runs).toHaveLength(50);
    expect(res.json().total).toBe(50);
    await expect(prisma.reportScheduleRun.count({ where: { scheduleId: id } })).resolves.toBe(60);
  });

  it("takes paging only", async () => {
    const operator = await ordersOperator();
    const id = await makeSchedule(operator.cookie, scheduleBody([operator.id]));

    expectValidationError(await send("GET", `${runsUrl(id)}?pageSize=101`, operator.cookie));
    expectValidationError(await send("GET", `${runsUrl(id)}?page=0`, operator.cookie));
    expectValidationError(await send("GET", `${runsUrl(id)}?status=FAILED`, operator.cookie));
  });

  it("answers 404 for a withheld report and for another organisation, separately", async () => {
    const orders = await ordersOperator();
    const users = await usersOperator();
    const mine = await makeSchedule(orders.cookie, scheduleBody([orders.id]));
    const other = await prisma.organization.create({ data: { key: "acme-rs5", name: "Acme" } });
    const foreign = await rawSchedule({
      organizationId: other.id,
      createdById: orders.id,
      recipientId: orders.id,
    });

    expect((await send("GET", runsUrl(mine), users.cookie)).statusCode).toBe(404);
    expect((await send("GET", runsUrl(foreign), orders.cookie)).statusCode).toBe(404);
  });

  it("refuses a dangling schedule's runs even to its creator (#737)", async () => {
    const creator = await ordersOperator();
    const id = await rawSchedule({
      createdById: creator.id,
      recipientId: creator.id,
      reportKey: "retired.report",
    });

    // Reading the RUNS is not one of the three row-only operations: it needs
    // the report's permission, which cannot be evaluated without the report.
    expect((await send("GET", runsUrl(id), creator.cookie)).statusCode).toBe(404);
  });

  it("answers a guest, a garbage token and a signed-in customer each on its own terms", async () => {
    const operator = await ordersOperator();
    const id = await makeSchedule(operator.cookie, scheduleBody([operator.id]));

    expect((await send("GET", runsUrl(id), undefined)).statusCode).toBe(401);
    expect((await send("GET", runsUrl(id), "access_token=not-a-token")).statusCode).toBe(401);
    const customer = await asUser(app);
    expect((await send("GET", runsUrl(id), customer.cookie)).statusCode).toBe(403);
  });
});
