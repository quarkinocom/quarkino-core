import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * The organisation settings overlay (#153, M34).
 *
 * Three claims, and they are different enough to be tested separately:
 *
 * 1. **An overlay narrows.** An organisation that has said nothing sees the
 *    instance's answer — so the failure mode of the whole feature is "the
 *    instance's value", never "no value".
 * 2. **The registry belongs to the instance.** A tenant may answer a key; they
 *    may not decide what keys exist, what type one is, or whether it is public.
 * 3. **The classification is enforced on the way OUT as well as in.** A key
 *    moved back to instance-only leaves its already-written overrides in the
 *    table, and they must stop being served.
 */
const queues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
}));
vi.mock("../../../src/lib/queue/queues.js", () => queues);
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asBareAdmin } = await import("../../helpers/actors.js");
const { invalidateUser } = await import("../../../src/services/authz/capability-resolver.js");
const { resolveSettingValue, organizationById } =
  await import("../../../src/services/settings/setting-resolution.js");
const { ROOT_ORGANIZATION_ID } = await import("../../../src/services/organization/constants.js");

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

const unique = () => Math.random().toString(36).slice(2, 10);

interface SettingBody {
  setting: {
    key: string;
    value: unknown;
    overridable: boolean;
    overridden: boolean;
    instanceValue: unknown;
  };
}

/** An admin who may administer settings both at the instance and inside `acme`. */
async function operatorIn(organizationKey: string) {
  const actor = await asBareAdmin(app);
  const role = await prisma.role.create({
    data: {
      key: `r_${unique()}`,
      name: "Ops",
      level: 60,
      capabilities: { create: [{ capability: "settings:manage" }] },
    },
  });
  await prisma.roleAssignment.create({ data: { userId: actor.id, roleId: role.id } });
  const organization = await prisma.organization.create({
    data: { key: organizationKey, name: organizationKey },
  });
  await prisma.membership.create({
    data: { userId: actor.id, organizationId: organization.id, roleId: role.id },
  });
  await invalidateUser(actor.id);
  return { actor, organization };
}

async function seedSetting(key: string, group: string, value: unknown) {
  return prisma.setting.create({
    data: { key, group, label: key, type: "TEXT", value: value as never },
  });
}

const request = (
  method: "GET" | "PATCH" | "DELETE" | "POST",
  url: string,
  cookie: string,
  opts: { organizationKey?: string; payload?: unknown } = {},
) =>
  app.inject({
    method,
    url,
    headers: {
      cookie,
      ...(opts.organizationKey ? { "x-organization": opts.organizationKey } : {}),
    },
    ...(opts.payload !== undefined ? { payload: opts.payload as object } : {}),
  });

describe("GET /admin/settings/{key} — an organisation answers a setting differently (#153)", () => {
  it("falls back to the instance until it says otherwise, then narrows", async () => {
    const key = `site_title`;
    await seedSetting(key, "general", "Instance Ltd");
    const { actor, organization } = await operatorIn(`acme-${unique()}`);

    const before = await request("GET", `/admin/settings/${key}`, actor.cookie, {
      organizationKey: organization.key,
    });
    expect((before.json() as SettingBody).setting.value).toBe("Instance Ltd");
    expect((before.json() as SettingBody).setting.overridden).toBe(false);

    const write = await request("PATCH", `/admin/settings/${key}`, actor.cookie, {
      organizationKey: organization.key,
      payload: { value: "Acme Ltd" },
    });
    expect(write.statusCode).toBe(200);

    const after = (
      await request("GET", `/admin/settings/${key}`, actor.cookie, {
        organizationKey: organization.key,
      })
    ).json() as SettingBody;
    expect(after.setting.value).toBe("Acme Ltd");
    expect(after.setting.overridden).toBe(true);
    // The instance's own answer is reported beside it, so a panel can offer
    // "clear this" without a second request.
    expect(after.setting.instanceValue).toBe("Instance Ltd");

    // And the INSTANCE is untouched — the overlay never writes through.
    const atRoot = (
      await request("GET", `/admin/settings/${key}`, actor.cookie)
    ).json() as SettingBody;
    expect(atRoot.setting.value).toBe("Instance Ltd");
    expect(atRoot.setting.overridden).toBe(false);
    expect((await prisma.setting.findUniqueOrThrow({ where: { key } })).value).toBe("Instance Ltd");
  });

  it("🔴 the page of a payment link is checked on both, and is each shop's own (#348)", async () => {
    const key = "payment_link_path";
    await seedSetting(key, "seo", "");
    await seedSetting("storefront_url", "seo", "https://shop.example");
    const { actor, organization } = await operatorIn(`acme-${unique()}`);
    const write = (value: string, organizationKey?: string) =>
      request("PATCH", `/admin/settings/${key}`, actor.cookie, {
        payload: { value },
        ...(organizationKey ? { organizationKey } : {}),
      });
    for (const at of [undefined, organization.key]) {
      for (const bad of ["pay/{token}", "/pay", "//evil.example/{token}", "/{token}/{order}"]) {
        const res = await write(bad, at);
        expect(res.statusCode, `${bad} at ${at ?? "the instance"}: ${res.body}`).toBe(422);
        expect(res.json().error.key).toBe("settings.payment_link_path_invalid");
      }
    }
    expect((await write("/pay/{token}")).statusCode).toBe(200);
    expect((await write("/checkout?link={token}", organization.key)).statusCode).toBe(200);

    const { paymentLinkUrl } = await import("../../../src/services/settings/payment-link-path.js");
    const { organizationById } =
      await import("../../../src/services/settings/setting-resolution.js");
    expect(await paymentLinkUrl("T0k-en_", null)).toBe("https://shop.example/pay/T0k-en_");
    expect(await paymentLinkUrl("T0k-en_", organizationById(organization.id))).toBe(
      "https://shop.example/checkout?link=T0k-en_",
    );
  });

  it("clears an override so the key follows the instance again", async () => {
    const key = "tagline";
    await seedSetting(key, "general", "First");
    const { actor, organization } = await operatorIn(`acme-${unique()}`);
    await request("PATCH", `/admin/settings/${key}`, actor.cookie, {
      organizationKey: organization.key,
      payload: { value: "Theirs" },
    });

    const cleared = await request("DELETE", `/admin/settings/${key}/override`, actor.cookie, {
      organizationKey: organization.key,
    });
    expect(cleared.statusCode).toBe(200);

    // Clearing is not "write the instance's current value back": the key now
    // FOLLOWS the instance, so a later instance change reaches this tenant.
    await prisma.setting.update({ where: { key }, data: { value: "Second" } });
    const after = (
      await request("GET", `/admin/settings/${key}`, actor.cookie, {
        organizationKey: organization.key,
      })
    ).json() as SettingBody;
    expect(after.setting.value).toBe("Second");
    expect(after.setting.overridden).toBe(false);
  });

  it("refuses a key the instance keeps", async () => {
    const key = "shipping_vat_inclusive";
    await seedSetting(key, "commerce", "true");
    const { actor, organization } = await operatorIn(`acme-${unique()}`);

    const res = await request("PATCH", `/admin/settings/${key}`, actor.cookie, {
      organizationKey: organization.key,
      payload: { value: "false" },
    });
    expect(res.statusCode).toBe(403);
    expect(await prisma.organizationSetting.count()).toBe(0);
  });

  it("stops serving an override for a key that has been re-classified", async () => {
    // Written while the key was overridable, then the classification changed.
    // Simulated by writing the row directly, which is exactly the state a
    // re-classification leaves behind.
    const key = "reserve_enabled"; // group `commerce` — instance-only
    await seedSetting(key, "commerce", "instance");
    const { organization } = await operatorIn(`acme-${unique()}`);
    await prisma.organizationSetting.create({
      data: { organizationId: organization.id, key, value: "stale" as never },
    });

    const resolved = await resolveSettingValue(key, {
      id: organization.id,
      isRoot: false,
    });
    // The write path would refuse it today; the READ path must refuse it too,
    // or re-classifying becomes a data migration.
    expect(resolved).toBe("instance");
  });
});

describe("the registry belongs to the instance (#153)", () => {
  it("refuses to redefine what a setting IS from inside an organisation", async () => {
    const key = "site_title";
    await seedSetting(key, "general", "Instance Ltd");
    const { actor, organization } = await operatorIn(`acme-${unique()}`);

    for (const body of [
      { label: "Renamed" },
      { isPublic: false },
      { group: "branding" },
      { value: "Fine", sortOrder: 9 },
    ]) {
      const res = await request("PATCH", `/admin/settings/${key}`, actor.cookie, {
        organizationKey: organization.key,
        payload: body,
      });
      expect(res.statusCode, JSON.stringify(body)).toBe(403);
    }
    // Nothing was written by any of them, including the one that also had a value.
    expect(await prisma.organizationSetting.count()).toBe(0);
  });

  it("refuses to create or delete a setting from inside an organisation", async () => {
    const key = "tagline";
    await seedSetting(key, "general", "x");
    const { actor, organization } = await operatorIn(`acme-${unique()}`);

    const created = await request("POST", "/admin/settings", actor.cookie, {
      organizationKey: organization.key,
      payload: { key: `new_${unique()}`, group: "general", label: "New", type: "TEXT" },
    });
    expect(created.statusCode).toBe(403);

    const deleted = await request("DELETE", `/admin/settings/${key}`, actor.cookie, {
      organizationKey: organization.key,
    });
    expect(deleted.statusCode).toBe(403);
    expect(await prisma.setting.count({ where: { key } })).toBe(1);
  });

  it("still lets the instance do all of it", async () => {
    const key = "tagline";
    await seedSetting(key, "general", "x");
    const admin = await asAdmin(app, ["settings:manage"]);

    const patched = await request("PATCH", `/admin/settings/${key}`, admin.cookie, {
      payload: { label: "Renamed", value: "y" },
    });
    expect(patched.statusCode).toBe(200);
    expect((await prisma.setting.findUniqueOrThrow({ where: { key } })).label).toBe("Renamed");

    // And clearing an override is meaningless at the instance.
    const cleared = await request("DELETE", `/admin/settings/${key}/override`, admin.cookie);
    expect(cleared.statusCode).toBe(403);
  });
});

describe("resolution (#153)", () => {
  it("treats root as the instance, with no override lookup at all", async () => {
    const key = "site_title";
    await seedSetting(key, "general", "Instance Ltd");
    // A row that must never exist, to prove root does not consult the table.
    await prisma.organizationSetting.create({
      data: { organizationId: ROOT_ORGANIZATION_ID, key, value: "never" as never },
    });

    expect(await resolveSettingValue(key, organizationById(ROOT_ORGANIZATION_ID))).toBe(
      "Instance Ltd",
    );
    expect(await resolveSettingValue(key, null)).toBe("Instance Ltd");
  });

  it("tells 'no such setting' from 'set to null'", async () => {
    await prisma.setting.create({
      data: {
        key: "explicitly_null",
        group: "general",
        label: "n",
        type: "TEXT",
        value: undefined,
      },
    });
    expect(await resolveSettingValue("explicitly_null", null)).toBeNull();
    expect(await resolveSettingValue("no_such_key_at_all", null)).toBeUndefined();
  });
});

describe("a company's notices reach a company's people (#153)", () => {
  it("resolves the ops inbox through the organisation, falling back to the instance", async () => {
    const { getOpsRecipients } =
      await import("../../../src/services/settings/notification-settings.js");
    await seedSetting("ops_notification_emails", "notifications", "instance@example.com");
    const { organization } = await operatorIn(`acme-${unique()}`);
    const context = { id: organization.id, isRoot: false };

    // Nothing said yet: the instance's inbox, which is what keeps T33.5c's
    // reasoning true for every instance that never uses this feature.
    expect(await getOpsRecipients(context)).toEqual(["instance@example.com"]);

    await prisma.organizationSetting.create({
      data: {
        organizationId: organization.id,
        key: "ops_notification_emails",
        value: "ops@acme.test" as never,
      },
    });
    expect(await getOpsRecipients(context)).toEqual(["ops@acme.test"]);
    // The instance's own inbox is untouched.
    expect(await getOpsRecipients(null)).toEqual(["instance@example.com"]);
  });
});
