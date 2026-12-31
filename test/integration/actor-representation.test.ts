import { beforeEach, describe, expect, it, vi } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";

/**
 * The shared actor representation (#545).
 *
 * Two of these matter more than the rest. AC2 asserts the COST — resolving a
 * page of actors is one query, not one per row — by counting queries rather
 * than by timing, because a timing assertion passes on a fast machine with an
 * N+1 in it. AC3 asserts the erasure seam directly: GDPR erasure scrubs the
 * user row in place and leaves most actor ids pointing at it, so this is the
 * path a deleted name could come back through.
 */
const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { aPictureIn } = await import("../helpers/assets.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
const { INSTANCE_READER, resolveAdminActors, resolvePublicActors, staffOf, unknownActor } =
  await import("../../src/services/actor/actor.js");
const { softDeleteUserIfAllowed } = await import("../../src/repositories/user/user.repository.js");

// The data registries read the known units' models (M76 D76.4): this file reads them with no app.
await composeFirstParty();

const uid = () => Math.random().toString(36).slice(2, 10);

/**
 * Count the reads a block issues, so an N+1 is a failing NUMBER rather than a
 * slow test. Spying on the delegate is deliberate: a timing assertion passes on
 * a fast machine with an N+1 still in it, and `$on("query")` needs the client
 * built with query logging, which the app's is not.
 */
async function countQueries<T>(run: () => Promise<T>): Promise<{ result: T; queries: number }> {
  const spy = vi.spyOn(prisma.user, "findMany");
  try {
    const result = await run();
    return { result, queries: spy.mock.calls.length };
  } finally {
    spy.mockRestore();
  }
}

beforeEach(async () => {
  await resetDatabase();
});

async function makeUser(over: Record<string, unknown> = {}) {
  return prisma.user.create({
    data: { email: `u-${uid()}@example.com`, firstName: "Ada", lastName: "Lovelace", ...over },
  });
}

describe("the admin actor is derived from the account (AC1)", () => {
  it("uses the account's name", async () => {
    const user = await makeUser();
    const actors = await resolveAdminActors([user.id]);
    expect(actors.get(user.id)).toEqual({
      id: user.id,
      displayName: "Ada Lovelace",
      avatarUrl: null,
      deleted: false,
    });
  });

  it("falls back to the email LOCAL PART when the account has no name", async () => {
    const user = await makeUser({ firstName: null, lastName: null, email: "solo@example.com" });
    // The local part, not the address: a list of authors is not a reason to
    // publish everyone's email domain.
    const named = await resolveAdminActors([user.id], INSTANCE_READER);
    expect(actors(named, user.id).displayName).toBe("solo");
  });

  it("never returns an empty display name", async () => {
    const user = await makeUser({ firstName: "  ", lastName: null });
    expect(actors(await resolveAdminActors([user.id]), user.id).displayName.trim()).not.toBe("");
  });

  it("answers for an id that resolves to nothing, rather than omitting it", async () => {
    // A dangling reference must render as a tombstone; a missing map entry
    // would make the row look like it had no author at all.
    const actors = await resolveAdminActors(["does-not-exist"]);
    expect(actors.get("does-not-exist")).toEqual(unknownActor("does-not-exist"));
  });

  it("ignores nulls and duplicates without querying for them", async () => {
    const user = await makeUser();
    const resolved = await resolveAdminActors([user.id, null, undefined, user.id, ""]);
    expect([...resolved.keys()]).toEqual([user.id]);
  });
});

/** Small helper so the assertions above read as one line. */
function actors(map: Map<string, { displayName: string }>, id: string) {
  const found = map.get(id);
  if (!found) throw new Error(`no actor resolved for ${id}`);
  return found;
}

describe("🔴 an account without a name, to whoever may not see its address (#222)", () => {
  const nameless = (email: string) => makeUser({ firstName: null, lastName: null, email });
  const nameFor = async (id: string, ...reader: [] | [ReturnType<typeof staffOf>]) =>
    actors(await resolveAdminActors([id], ...reader), id).displayName;

  it("is a reference to an operator of one organisation, and to a reader nobody names", async () => {
    const shop = await prisma.organization.create({ data: { key: `o-${uid()}`, name: "O" } });
    const one = await nameless("one.person@example.com");
    const two = await nameless("two.person@example.com");

    const first = await nameFor(one.id, staffOf(shop.id));
    expect(first).toMatch(/^Unnamed account [2-9A-Z]{5}$/);
    // Two on a page are told apart, and each stays who it was.
    expect(await nameFor(two.id, staffOf(shop.id))).not.toBe(first);
    expect(await nameFor(one.id, staffOf(shop.id))).toBe(first);
    // Another organisation cannot compare its list with this one.
    expect(await nameFor(one.id, staffOf("another"))).not.toBe(first);
    expect(await nameFor(one.id, staffOf(shop.id, "fa"))).toMatch(/^حساب بی‌نام /);
    // Outside a request, with no reader named: the narrower view.
    expect(await nameFor(one.id)).toMatch(/^Unnamed account [2-9A-Z]{5}$/);
  });

  it("calls an organisation's own staff as before, and nobody else's", async () => {
    const shop = await prisma.organization.create({ data: { key: `o-${uid()}`, name: "O" } });
    const role = await prisma.role.create({ data: { key: `r-${uid()}`, name: "R" } });
    const colleague = await nameless("colleague@example.com");
    const customer = await nameless("member.only@example.com");
    const instances = await nameless("instance.operator@example.com");
    await prisma.membership.createMany({
      data: [
        { userId: colleague.id, organizationId: shop.id, roleId: role.id },
        { userId: customer.id, organizationId: shop.id },
      ],
    });
    expect(await nameFor(colleague.id, staffOf(shop.id))).toBe("colleague");
    expect(await nameFor(customer.id, staffOf(shop.id))).toMatch(/^Unnamed account/);
    expect(await nameFor(instances.id, staffOf(shop.id))).toMatch(/^Unnamed account/);
  });
});

describe("resolving a page of actors costs ONE query (AC2)", () => {
  it("does not scale with the number of rows", async () => {
    const users: { id: string }[] = [];
    for (let i = 0; i < 12; i += 1) users.push(await makeUser());
    // The same twelve ids repeated, as a page of forty rows would give.
    const ids = [...users, ...users, ...users].map((u) => u.id);

    const { result, queries } = await countQueries(() => resolveAdminActors(ids));
    expect(result.size).toBe(12);
    expect(queries, "one SELECT for the whole page, never one per row").toBe(1);
  });

  it("the public resolver is one query too, profile join included", async () => {
    const users: { id: string }[] = [];
    for (let i = 0; i < 8; i += 1) users.push(await makeUser());
    const { queries } = await countQueries(() => resolvePublicActors(users.map((u) => u.id)));
    expect(queries).toBe(1);
  });
});

describe("an erased account never resurfaces (AC3)", () => {
  it("shows the tombstone, not the scrubbed row", async () => {
    const user = await makeUser({ firstName: "Grace", lastName: "Hopper" });
    expect(await softDeleteUserIfAllowed(user.id)).toBe("ok");

    const actor = actors(await resolveAdminActors([user.id]), user.id);
    // The name is gone from the row, but the row is still there and still
    // referenced — this is the seam.
    expect(actor.displayName).not.toContain("Grace");
    expect(actor.displayName).not.toContain("Hopper");
    expect(actor).toMatchObject({ id: user.id, avatarUrl: null, deleted: true });
  });

  it("never hands back the tombstone EMAIL as a display name", async () => {
    // Erasure rewrites the address to `deleted+<id>@deleted.invalid`. The name
    // fallback reads the email's local part, so without the deleted check the
    // actor would be called "deleted+<id>" — an id, dressed as a person.
    const user = await makeUser({ firstName: null, lastName: null });
    await softDeleteUserIfAllowed(user.id);
    const actor = actors(await resolveAdminActors([user.id]), user.id);
    expect(actor.displayName).not.toContain("deleted+");
    expect(actor.displayName).not.toContain(user.id);
  });

  it("applies on the public surface as well", async () => {
    const user = await makeUser();
    await prisma.publicProfile.create({
      data: {
        userId: user.id,
        handle: `h-${uid()}`,
        displayName: "Public Grace",
        isPublic: true,
        profileStatus: "APPROVED",
      },
    });
    await softDeleteUserIfAllowed(user.id);
    const actor = actors(await resolvePublicActors([user.id]), user.id);
    expect(actor.displayName).not.toContain("Public Grace");
    expect(actor).toMatchObject({ deleted: true, avatarUrl: null });
  });
});

describe("the public actor uses a profile only when it is public AND approved", () => {
  async function profileFor(userId: string, over: Record<string, unknown>) {
    return prisma.publicProfile.create({
      data: { userId, handle: `h-${uid()}`, displayName: "Chosen Name", ...over },
    });
  }

  it("uses an approved, public profile", async () => {
    const user = await makeUser();
    await profileFor(user.id, { isPublic: true, profileStatus: "APPROVED" });
    expect(actors(await resolvePublicActors([user.id]), user.id).displayName).toBe("Chosen Name");
  });

  it("🔒 an avatar is its card size: never the original a phone wrote a place into, nor the file's name", async () => {
    const user = await makeUser();
    const shown = await aPictureIn(ROOT_ORGANIZATION_ID);
    const { originalName } = await prisma.asset.findUniqueOrThrow({ where: { id: shown } });
    const over = { isPublic: true, profileStatus: "APPROVED" };
    const profile = await profileFor(user.id, { ...over, avatarAssetId: shown });
    const avatar = async () => actors(await resolvePublicActors([user.id]), user.id).avatarUrl;
    expect(await avatar()).toMatch(new RegExp(`^/media/${shown}/card/[0-9a-f]{16}\\.webp$`));
    expect(await avatar()).not.toContain(originalName.split(".")[0]);

    // A private one has no address, where it had one that was refused.
    const hidden = await aPictureIn(ROOT_ORGANIZATION_ID, true);
    await prisma.publicProfile.update({
      where: { userId: profile.userId },
      data: { avatarAssetId: hidden },
    });
    expect(await avatar()).toBeNull();
  });

  it("ignores a PENDING profile — an unvetted name never reaches a reader", async () => {
    const user = await makeUser();
    await profileFor(user.id, { isPublic: true, profileStatus: "PENDING" });
    expect(actors(await resolvePublicActors([user.id]), user.id).displayName).toBe("Member");
  });

  it("ignores a REJECTED profile", async () => {
    const user = await makeUser();
    await profileFor(user.id, { isPublic: true, profileStatus: "REJECTED" });
    expect(actors(await resolvePublicActors([user.id]), user.id).displayName).toBe("Member");
  });

  it("honours the user's own visibility switch", async () => {
    // `isPublic: false` is the user's answer to being named. Approval by a
    // moderator does not override it.
    const user = await makeUser();
    await profileFor(user.id, { isPublic: false, profileStatus: "APPROVED" });
    expect(actors(await resolvePublicActors([user.id]), user.id).displayName).toBe("Member");
  });

  it("NEVER publishes any part of an email on a public surface", async () => {
    // The bug this test exists for, found by re-reading the fallback: the
    // public resolver used the account name, which falls back to the email's
    // LOCAL PART. So a storefront would have shown "jsmith" out of
    // jsmith@gmail.com for somebody whose isPublic is false — a fallback
    // overriding the switch it was falling back from.
    const user = await makeUser({
      firstName: null,
      lastName: null,
      email: "jsmith@gmail.com",
    });
    for (const over of [
      { isPublic: false, profileStatus: "APPROVED" as const },
      { isPublic: true, profileStatus: "PENDING" as const },
      {},
    ]) {
      await prisma.publicProfile.deleteMany({ where: { userId: user.id } });
      if (Object.keys(over).length > 0) await profileFor(user.id, over);
      const actor = actors(await resolvePublicActors([user.id]), user.id);
      expect(actor.displayName).not.toContain("jsmith");
      expect(actor.displayName).not.toContain("@");
    }
  });

  it("the ADMIN surface still uses the account name — the reader is staff", async () => {
    // The two surfaces differ on purpose. An operator reading an audit trail
    // needs the administrative fact; a visitor does not.
    const user = await makeUser({ firstName: null, lastName: null, email: "jsmith@gmail.com" });
    const named = await resolveAdminActors([user.id], INSTANCE_READER);
    expect(actors(named, user.id).displayName).toBe("jsmith");
  });

  it("never exposes an avatar from a profile that is not both", async () => {
    const user = await makeUser();
    const asset = await prisma.asset.create({
      data: {
        organizationId: "org_root",
        storageKey: `k-${uid()}`,
        originalName: "a.png",
        mimeType: "image/png",
        sizeBytes: 1,
        checksum: uid(),
        kind: "IMAGE",
      },
    });
    await profileFor(user.id, {
      isPublic: true,
      profileStatus: "PENDING",
      avatarAssetId: asset.id,
    });
    expect(actors(await resolvePublicActors([user.id]), user.id)).toEqual(
      expect.objectContaining({ avatarUrl: null }),
    );
  });

  it("the ADMIN resolver never uses the profile at all", async () => {
    // The audit trail reads an account, not a name its subject chose.
    const user = await makeUser();
    await profileFor(user.id, { isPublic: true, profileStatus: "APPROVED" });
    expect(actors(await resolveAdminActors([user.id]), user.id).displayName).toBe("Ada Lovelace");
  });
});
