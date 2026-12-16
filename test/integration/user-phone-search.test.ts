import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../../src/app.js";
import {
  PHONE_SEARCH_MIN_DIGITS,
  phoneSuffixMatches,
} from "../../src/repositories/user/user.repository.js";
import { asAdmin, asOperatorIn } from "../helpers/actors.js";
import { prisma, resetDatabase } from "../helpers/db.js";

/**
 * An operator finds a person by the end of their phone number (M81 T81.19).
 *
 * The user list and the back office's search matched `q` against the email
 * and the names, so on an instance where people sign in by phone an operator
 * who was read a number could not find its account. Both now match the stored
 * number by its last digits, four at least, through one predicate.
 */

describe("which queries are a phone number, and what they match", () => {
  const suffixes = (q: string) =>
    phoneSuffixMatches(q).map((where) => (where.phone as { endsWith: string }).endsWith);

  it("four digits or more match the end of the stored number; fewer match nothing", () => {
    expect(PHONE_SEARCH_MIN_DIGITS).toBe(4);
    expect(suffixes("4567")).toEqual(["4567"]);
    expect(suffixes("9121234567")).toEqual(["9121234567"]);
    expect(suffixes("567")).toEqual([]);
    expect(suffixes("")).toEqual([]);
  });

  it("reads a number as somebody writes one: spaces, dashes, brackets, a leading plus", () => {
    expect(suffixes(" +98 (912) 123-4567 ")).toEqual(["989121234567"]);
    expect(suffixes("12 34")).toEqual(["1234"]);
    expect(suffixes("1-2-3")).toEqual([]);
  });

  it("tries a national trunk zero without itself, where four digits are still left", () => {
    expect(suffixes("0912 123 4567")).toEqual(["09121234567", "9121234567"]);
    expect(suffixes("00989121234567")).toEqual(["00989121234567", "989121234567"]);
    expect(suffixes("0456")).toEqual(["0456"]);
  });

  it("asks nothing of the phone for a query that is not only a number", () => {
    for (const q of ["sofia4567", "4567@example.com", "45.67.89.10x", "four567", "+"]) {
      expect(suffixes(q), q).toEqual([]);
    }
  });
});

describe("the two user searches", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
    await resetDatabase();
  });

  let sofia: { id: string };
  let marco: { id: string };
  beforeEach(async () => {
    await resetDatabase();
    // No digit in an email or a name, so a digit query can only match a phone.
    sofia = await prisma.user.create({
      data: {
        email: "sofia.rossi@example.test",
        firstName: "Sofia",
        lastName: "Rossi",
        phone: "+989121234567",
      },
    });
    marco = await prisma.user.create({
      data: { email: "marco.bianchi@example.test", firstName: "Marco", phone: "+989127654321" },
    });
    // An account with no phone at all, and one that was erased.
    await prisma.user.create({ data: { email: "nophone@example.test" } });
    await prisma.user.create({
      data: { email: "gone@example.test", phone: "+989120004567", deletedAt: new Date() },
    });
  });

  const listed = async (headers: Record<string, string>, q: string) => {
    const res = await app.inject({
      method: "GET",
      url: `/admin/users?q=${encodeURIComponent(q)}`,
      headers,
    });
    return {
      status: res.statusCode,
      ids: res.statusCode === 200 ? (res.json().users as { id: string }[]).map((u) => u.id) : [],
      total: res.statusCode === 200 ? (res.json().total as number) : 0,
    };
  };
  const searched = async (headers: Record<string, string>, q: string) => {
    const res = await app.inject({
      method: "GET",
      url: `/admin/search?q=${encodeURIComponent(q)}`,
      headers,
    });
    expect(res.statusCode).toBe(200);
    const groups = res.json().groups as { provider: string; hits: { id: string }[] }[];
    return (groups.find((group) => group.provider === "users")?.hits ?? []).map((hit) => hit.id);
  };

  it("AC5: `q=4567` answers the user whose phone ends in 4567, and nobody else", async () => {
    const admin = await asAdmin(app);
    const found = await listed({ cookie: admin.cookie }, "4567");
    expect(found).toEqual({ status: 200, ids: [sofia.id], total: 1 });
    expect((await listed({ cookie: admin.cookie }, "4321")).ids).toEqual([marco.id]);
    // The erased account ends in 4567 too, and stays out of the grid.
    expect(await prisma.user.count({ where: { phone: { endsWith: "4567" } } })).toBe(2);
  });

  it("AC5: given three digits, the phone is not matched", async () => {
    const admin = await asAdmin(app);
    expect(await listed({ cookie: admin.cookie }, "567")).toEqual({
      status: 200,
      ids: [],
      total: 0,
    });
    // Both numbers contain 912; a fragment from the middle is not a suffix.
    expect((await listed({ cookie: admin.cookie }, "9121")).ids).toEqual([]);
  });

  it("AC5: a number as an operator is given it finds the international one that is stored", async () => {
    const admin = await asAdmin(app);
    for (const q of ["0912 123 4567", "+98 912 123 4567", "(912) 123-4567"]) {
      expect((await listed({ cookie: admin.cookie }, q)).ids, q).toEqual([sofia.id]);
    }
  });

  it("the email and the names are matched as they were, beside the phone", async () => {
    const admin = await asAdmin(app);
    expect((await listed({ cookie: admin.cookie }, "rossi")).ids).toEqual([sofia.id]);
    expect((await listed({ cookie: admin.cookie }, "marco.b")).ids).toEqual([marco.id]);
  });

  it("AC5: the admin search provider for users does the same", async () => {
    const admin = await asAdmin(app);
    expect(await searched({ cookie: admin.cookie }, "4567")).toEqual([sofia.id]);
    expect(await searched({ cookie: admin.cookie }, "0912 123 4567")).toEqual([sofia.id]);
    expect(await searched({ cookie: admin.cookie }, "567")).toEqual([]);
  });

  it("AC7: the phone search reaches nobody the operator's own list does not reach", async () => {
    // A person is the instance's and not an organisation's (`User` is declared
    // global), so there is no "another organisation's users" for the list to
    // narrow to. What the phone predicate must not do is WIDEN: it is one arm
    // of the same OR, under the same guards and the same narrowing as the
    // names, so whoever the operator cannot list, a number does not find.
    const organisation = await prisma.organization.create({
      data: { key: `o-${Math.random().toString(36).slice(2, 10)}`, name: "Tenant" },
    });
    const operator = await asOperatorIn(app, organisation, ["users:manage"]);
    const all = await listed(operator.headers, "");
    const byName = await listed(operator.headers, "rossi");
    const byPhone = await listed(operator.headers, "4567");
    expect(byPhone.status).toBe(all.status);
    expect(byPhone).toEqual(byName);
    for (const id of byPhone.ids) expect(all.ids).toContain(id);

    // An operator who may not list users is refused whatever they search for,
    // and the search box runs no user provider for them.
    const editor = await asOperatorIn(app, organisation, ["content:manage"]);
    expect((await listed(editor.headers, "4567")).status).toBe(403);
    expect(await searched(editor.headers, "4567")).toEqual([]);
    expect(await searched(operator.headers, "4567")).toEqual(
      await searched(operator.headers, "rossi"),
    );
  });
});
