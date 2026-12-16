import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * The reuse window, when the history's timestamps TIE (#697).
 *
 * ## Why this file exists beside `password-policy.test.ts`
 *
 * That file proves the window works. It writes its history through
 * `acceptPassword`, which hashes with argon2 between rows, so every row lands
 * on its own millisecond and the order is total by accident. The rows this file
 * writes SHARE ONE `createdAt` by construction, which is what a real history
 * looks like whenever two changes land in the same instant — and what the
 * prune's own row looks like beside the row the same call just wrote.
 *
 * ## The two halves fail differently, and that is the point
 *
 * `acceptPassword` prunes: an arbitrary tiebreak drops a row it meant to keep,
 * and afterwards you can count the rows and see a history one short.
 *
 * `assertPasswordAcceptable` decides: it writes nothing and deletes nothing, so
 * an arbitrary tiebreak lets a password back in that policy says is still in the
 * window — and there is NO artefact afterwards. Nothing in the database differs
 * between "the check ran and answered correctly" and "the check ran and was
 * wrong". That is why the case below goes through the HTTP change path: the
 * refusal is the only observable this defect has.
 *
 * ## What these cannot do, and what covers it
 *
 * A tie leaves Postgres FREE to return either order; it does not compel it to
 * return the wrong one. So these cases are evidence, not proof — they fail on
 * the broken code in this suite's environment, and `survivor-sort-totality.test.ts`
 * is the rule that holds when a plan changes and they stop failing.
 */
const queues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => queues);
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asUser } = await import("../../helpers/actors.js");
const { hashPassword } = await import("../../../src/utils/password.js");
const { acceptPassword } = await import("../../../src/services/auth/password-policy.js");
const { AUTH_SETTINGS_GROUP } = await import("../../../src/services/settings/auth-settings.js");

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

async function setReuseWindow(value: number) {
  await prisma.setting.upsert({
    where: { key: "auth_password_reuse_window" },
    update: { value: value as never },
    create: {
      key: "auth_password_reuse_window",
      group: AUTH_SETTINGS_GROUP,
      label: "auth_password_reuse_window",
      type: "NUMBER",
      value: value as never,
    },
  });
}

/**
 * Password history rows that all carry ONE `createdAt`.
 *
 * Each entry may name its own id, and the cases below use that to make **id
 * order differ from insert order**. That is not a contrivance: an id is
 * generated in the process and the insert order is decided by the database, so
 * two writers racing produce exactly this — and it is the only arrangement in
 * which the two sorts actually disagree. With ids ascending in insert order the
 * broken query and the correct one return the same rows, and a test built that
 * way passes on both, which is the trap #696's note describes.
 */
async function tiedHistory(
  userId: string,
  rows: { id?: string; password: string }[],
  at = new Date("2026-06-01T09:00:00Z"),
) {
  const ids: string[] = [];
  for (const row of rows) {
    const created = await prisma.passwordHistory.create({
      data: { ...(row.id ? { id: row.id } : {}), userId, hash: await hashPassword(row.password) },
    });
    ids.push(created.id);
  }
  await prisma.passwordHistory.updateMany({ where: { id: { in: ids } }, data: { createdAt: at } });
  return ids;
}

describe("the prune keeps the window it meant to keep (AC1, #697)", () => {
  it("evicts by the total order, never a row newer than one it kept", async () => {
    await setReuseWindow(3);
    const user = await asUser(app);

    // Five rows on one instant. Which three survive is decided ENTIRELY by the
    // tiebreak: without it the database is free to return any three.
    // The ids ascend against the insert order on purpose: `echo` is written
    // FIRST and ranks LAST, so a query that falls back on physical order keeps
    // a different three from the one the policy names.
    const tied = await tiedHistory(user.id, [
      { id: "ph-tie-1", password: "echo-passphrase-five" },
      { id: "ph-tie-2", password: "delta-passphrase-four" },
      { id: "ph-tie-7", password: "charlie-passphrase-three" },
      { id: "ph-tie-8", password: "bravo-passphrase-two" },
      { id: "ph-tie-9", password: "alpha-passphrase-one" },
    ]);

    await acceptPassword("foxtrot-passphrase-six", user.id);

    const survivors = await prisma.passwordHistory.findMany({
      where: { userId: user.id },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    });
    expect(survivors).toHaveLength(3);

    // The row this very call wrote is the newest thing in the table and cannot
    // be a candidate for eviction under any correct order.
    const newest = survivors[0]!;
    expect(newest.createdAt.getTime()).toBeGreaterThan(new Date("2026-06-01T09:00:00Z").getTime());

    // And of the five tied rows, the two that survived are the two the total
    // order ranks highest — `ph-tie-9` and `ph-tie-8`, which were written LAST
    // and rank FIRST. Physical order would have kept `ph-tie-1` and `ph-tie-2`.
    const keptTied = survivors.slice(1).map((row) => row.id);
    expect(keptTied).toEqual([tied[4], tied[3]]);
    expect(keptTied).toEqual(["ph-tie-9", "ph-tie-8"]);
  });

  it("🔒 keeps exactly the window even when every row ties, including its own", async () => {
    // The degenerate case the prune actually meets in production: the row
    // `acceptPassword` just wrote shares an instant with the newest history row,
    // because both happened inside one request.
    await setReuseWindow(2);
    const user = await asUser(app);
    await tiedHistory(
      user.id,
      [{ password: "golf-passphrase-one" }, { password: "hotel-passphrase-two" }],
      new Date(),
    );

    await acceptPassword("india-passphrase-three", user.id);

    expect(await prisma.passwordHistory.count({ where: { userId: user.id } })).toBe(2);
  });
});

describe("PATCH /admin/auth/me — the reuse CHECK answers correctly when the history ties (AC2, #697)", () => {
  it("refuses a password inside the window, through the change endpoint", async () => {
    await setReuseWindow(2);
    const admin = await asAdmin(app, []);
    const current = "the-admins-current-passphrase";
    const before = await prisma.user.update({
      where: { id: admin.id },
      data: { passwordHash: await hashPassword(current) },
    });

    // Three tied rows, a window of two, and `lima` holds the HIGHEST id while
    // being written FIRST. Under the total order the window is {lima, kilo} and
    // `lima` is refused; under `createdAt` alone the database is free to answer
    // {juliet, kilo} — which is what it does here — and let `lima` straight
    // back in with no artefact left behind either way.
    await tiedHistory(admin.id, [
      { id: "ph-win-9", password: "lima-passphrase-three" },
      { id: "ph-win-2", password: "kilo-passphrase-two" },
      { id: "ph-win-1", password: "juliet-passphrase-one" },
    ]);

    const res = await app.inject({
      method: "PATCH",
      url: "/admin/auth/me",
      headers: { cookie: admin.cookie },
      payload: { currentPassword: current, newPassword: "lima-passphrase-three" },
    });

    // Asserted on the REFUSAL, not on a row count, because the check leaves no
    // row behind either way. This response is the only place the decision
    // exists.
    expect([400, 422]).toContain(res.statusCode);
    expect(res.body).toContain("recently");

    // And the account still has the password it had — a 4xx that changed it
    // anyway would satisfy the status assertion above, and so would one that
    // recorded a fourth history row on the way out.
    const after = await prisma.user.findUniqueOrThrow({ where: { id: admin.id } });
    expect(after.passwordHash).toBe(before.passwordHash);
    expect(await prisma.passwordHistory.count({ where: { userId: admin.id } })).toBe(3);
  });

  it("🔒 accepts a password that has aged OUT of the window (AC3)", async () => {
    // Without this half, every assertion in this file is a refusal — and an
    // endpoint that refused every change, or a check that treated the whole
    // history as the window, would pass all of them. This is the case that
    // says the window has an edge and the code found it.
    await setReuseWindow(2);
    const admin = await asAdmin(app, []);
    const current = "the-admins-current-passphrase";
    await prisma.user.update({
      where: { id: admin.id },
      data: { passwordHash: await hashPassword(current) },
    });

    // `mike` is genuinely older than the two tied rows, so it is outside a
    // window of two under ANY order — which is what makes it the control.
    await tiedHistory(
      admin.id,
      [{ id: "ph-old-9", password: "mike-passphrase-old" }],
      new Date("2026-01-01T09:00:00Z"),
    );
    await tiedHistory(admin.id, [
      { id: "ph-new-1", password: "november-passphrase-two" },
      { id: "ph-new-2", password: "oscar-passphrase-three" },
    ]);

    const res = await app.inject({
      method: "PATCH",
      url: "/admin/auth/me",
      headers: { cookie: admin.cookie },
      payload: { currentPassword: current, newPassword: "mike-passphrase-old" },
    });

    expect(res.statusCode).toBe(200);
    const after = await prisma.user.findUniqueOrThrow({ where: { id: admin.id } });
    expect(after.passwordChangedAt).not.toBeNull();
  });
});
