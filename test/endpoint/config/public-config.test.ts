import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * Endpoint QA — GET /config/ and GET /settings/ (M30 T30.8, AC 3 and AC 4).
 * Scenarios: docs/endpoints/scenarios/config/GET_config.md · settings/GET_settings.md
 *
 * Both are tier 1 public reads with no parameters, so most of the scenario
 * contract's classes do not apply: no body to validate, no id to 404, no owner
 * to confuse, nothing to write and therefore nothing to round-trip. What they
 * DO have is the one property that matters for a boot call read by every
 * anonymous visitor — **what is in it** — and that is what the ACs are about.
 *
 * 🔴 The response schema of `GET /config/` is
 * `{ type: "object", additionalProperties: true }`, so Fastify strips NOTHING.
 * Whatever the service composes reaches the public. There is no serialisation
 * net under this endpoint, which is precisely why the leak assertions below are
 * written against a real payload rather than against the schema.
 */
const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin } = await import("../../helpers/actors.js");
const { setFeature } = await import("../../helpers/features.js");
const { bustClientVersions } = await import("../../../src/services/clients/client-versions.js");

/**
 * Values planted in NON-public settings, one per shape a real instance holds.
 *
 * Each is a distinctive string, because the assertion is over the SERIALISED
 * body: a secret that reached the client nested three levels down inside a
 * structure nobody predicted is still a leak, and a key-by-key check would miss
 * exactly that case.
 */
const SECRETS = {
  google_client_secret: "SENTINEL-google-oauth-client-secret",
  captcha_secret: "SENTINEL-captcha-server-secret",
  smtp_password: "SENTINEL-smtp-password",
} as const;

describe("GET /config/ — the storefront's boot call (T30.8 AC 3)", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    bustClientVersions();
  });

  async function plantSecrets() {
    for (const [key, value] of Object.entries(SECRETS)) {
      await prisma.setting.create({
        data: { key, label: key, group: "integrations", type: "TEXT", value, isPublic: false },
      });
    }
  }

  it("S1 200 — serves the boot payload to a guest, with no credentials at all", async () => {
    const res = await app.inject({ method: "GET", url: "/config/" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    // The four parts a storefront boots from. Named rather than snapshotted: a
    // snapshot of a public contract fails on every unrelated setting change and
    // gets regenerated without being read.
    expect(body).toHaveProperty("features");
    expect(body).toHaveProperty("branding");
    expect(body).toHaveProperty("commerce");
    expect(body).toHaveProperty("settings");
  });

  it("S2 200 — a second shape: an instance with settings behaves the same", async () => {
    // `happy` requires two different inputs, not one golden case.
    await prisma.setting.create({
      data: {
        key: "site_title",
        label: "site_title",
        group: "general",
        type: "TEXT",
        value: "A Different Shop",
        isPublic: true,
      },
    });
    const res = await app.inject({ method: "GET", url: "/config/" });
    expect(res.statusCode).toBe(200);
    expect(res.json().branding.siteTitle).toBe("A Different Shop");
  });

  it("🔒 S3 — carries no non-public setting, checked over the whole serialised body", async () => {
    await plantSecrets();
    const res = await app.inject({ method: "GET", url: "/config/" });
    expect(res.statusCode).toBe(200);
    for (const [key, value] of Object.entries(SECRETS)) {
      expect(res.body, `${key} reached the public config`).not.toContain(value);
      expect(res.body, `the KEY ${key} reached the public config`).not.toContain(key);
    }
  });

  it("S4 — reflects a feature flag flipped through /admin/features/", async () => {
    const before = (await app.inject({ method: "GET", url: "/config/" })).json()
      .features as string[];
    const enabledKeys = new Set(before);
    expect(
      before.length,
      "no public feature is enabled — this test would be vacuous",
    ).toBeGreaterThan(0);

    const admin = await asAdmin(app);

    // 🔴 The target is CHOSEN from the catalogue, not taken as `before[0]`.
    // Features are config-guarded: a core one cannot be disabled at all, and one
    // with an enabled dependent is refused with 409 naming the dependent. The
    // first draft flipped whatever came first and got a legitimate 409 — the
    // endpoint was right and the test was wrong. Picking a public, enabled,
    // non-core feature that nothing enabled depends on keeps this a test of
    // "does /config/ follow the flag" rather than of the guard beside it.
    const catalogue = (
      await app.inject({
        method: "GET",
        url: "/admin/features/",
        headers: { cookie: admin.cookie },
      })
    ).json() as {
      features: {
        key: string;
        core: boolean;
        enabled: boolean;
        public: boolean;
        dependents: string[];
      }[];
    };

    const disableable = catalogue.features.filter(
      (f) => f.public && f.enabled && !f.core && f.dependents.every((d) => !enabledKeys.has(d)),
    );
    expect(
      disableable.length,
      "no public feature can be disabled — this scenario would assert nothing",
    ).toBeGreaterThan(0);
    // `disableable[0]!` rather than a non-null assertion at the call site: the
    // length check above is what makes it safe, and `tsconfig.test.json` is
    // strict about index access — it does not read the expectation two lines up.
    const target = disableable[0]!.key;

    const flip = await app.inject({
      method: "PATCH",
      url: `/admin/features/${target}`,
      headers: { cookie: admin.cookie },
      payload: { enabled: false },
    });
    expect(flip.statusCode).toBe(200);

    const after = (await app.inject({ method: "GET", url: "/config/" })).json()
      .features as string[];
    expect(after).not.toContain(target);
    // And the rest survived — a config that emptied itself would also pass the
    // line above.
    expect(after.length).toBe(before.length - 1);
  });

  it("S5 — the ETag changes when the payload does, and 304s when it has not", async () => {
    const first = await app.inject({ method: "GET", url: "/config/" });
    const etag = first.headers.etag as string;
    expect(etag).toBeTruthy();

    const revalidated = await app.inject({
      method: "GET",
      url: "/config/",
      headers: { "if-none-match": etag },
    });
    expect(revalidated.statusCode).toBe(304);

    await prisma.setting.create({
      data: {
        key: "tagline",
        label: "tagline",
        group: "general",
        type: "TEXT",
        value: "new",
        isPublic: true,
      },
    });
    const changed = await app.inject({
      method: "GET",
      url: "/config/",
      headers: { "if-none-match": etag },
    });
    // A boot call cached behind a stale ETag is a storefront that never sees the
    // operator's change — the ETag is a hash of the body precisely so it cannot.
    expect(changed.statusCode).toBe(200);
    expect(changed.headers.etag).not.toBe(etag);
  });
  /* ── M80 T80.12: what it says to the client that asked ─────────────────── */

  const ANDROID = "android 1.4.0 1.6.0 https://example.test/app";

  /** The two `clients` settings, written as an operator leaves them. */
  async function setClients(versions: string, maintenance = "") {
    for (const [key, type, value] of [
      ["client_versions", "TEXTAREA", versions],
      ["maintenance_message", "TEXT", maintenance],
    ] as const) {
      await prisma.setting.upsert({
        where: { key },
        update: { value },
        create: { key, label: key, group: "clients", type, value, isPublic: false },
      });
    }
    // Written behind the service's back, so the process is told to read again.
    bustClientVersions();
  }
  const asClient = (id: string, version = "1.0.0") => ({
    "x-client-id": id,
    "x-client-version": version,
  });

  it("S6 — reports the versions and the store URL for the caller's id, old as it may be (T80.12 AC6)", async () => {
    await setClients(ANDROID);
    // 1.0.0 is below the minimum: every other route answers 426, and this one
    // is how the client learns which version to reach.
    const res = await app.inject({ method: "GET", url: "/config/", headers: asClient("android") });
    expect(res.statusCode).toBe(200);
    expect(res.json().client).toEqual({
      id: "android",
      minimumVersion: "1.4.0",
      recommendedVersion: "1.6.0",
      storeUrl: "https://example.test/app",
    });
    expect(String(res.headers.vary)).toMatch(/X-Client-Id/i);
  });

  it("S7 — says nothing about a client that did not name itself, or that the instance does not name", async () => {
    await setClients(ANDROID);
    expect((await app.inject({ method: "GET", url: "/config/" })).json().client).toBeNull();
    const unknown = await app.inject({ method: "GET", url: "/config/", headers: asClient("ios") });
    expect(unknown.json().client).toBeNull();
    // And the lines themselves are nobody's to read: not in `settings`, not anywhere.
    expect(unknown.body).not.toContain("https://example.test/app");
    expect(unknown.body).not.toContain("client_versions");
  });

  it("🔒 S8 — two clients get two answers and two validators, so a cache cannot cross them", async () => {
    await setClients(`${ANDROID}\nios 3.0.0 3.1.0 https://example.test/ios`);
    const android = await app.inject({
      method: "GET",
      url: "/config/",
      headers: asClient("android"),
    });
    const ios = await app.inject({ method: "GET", url: "/config/", headers: asClient("ios") });
    expect(android.json().client.id).toBe("android");
    expect(ios.json().client.id).toBe("ios");
    expect(android.headers.etag).not.toBe(ios.headers.etag);
    // One client's validator is not a hit for the other.
    const crossed = await app.inject({
      method: "GET",
      url: "/config/",
      headers: { ...asClient("ios"), "if-none-match": String(android.headers.etag) },
    });
    expect(crossed.statusCode).toBe(200);
    expect(crossed.json().client.id).toBe("ios");
  });

  it("S9 — carries the operator's notice when there is one, and null when there is none", async () => {
    await setClients(ANDROID);
    expect((await app.inject({ method: "GET", url: "/config/" })).json().maintenance).toBeNull();
    await setClients(ANDROID, "Back at 14:00.");
    expect((await app.inject({ method: "GET", url: "/config/" })).json().maintenance).toEqual({
      message: "Back at 14:00.",
    });
    await setClients(ANDROID, "   ");
    expect((await app.inject({ method: "GET", url: "/config/" })).json().maintenance).toBeNull();
  });
});

describe("GET /settings/ — the curated public subset (T30.8 AC 4)", () => {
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

  it("S1 200 — groups the public settings, and a non-public key is ABSENT, not null", async () => {
    await prisma.setting.create({
      data: {
        key: "tagline",
        label: "shown",
        group: "general",
        type: "TEXT",
        value: "yes",
        isPublic: true,
      },
    });
    await prisma.setting.create({
      data: {
        key: "site_title",
        label: "hidden",
        group: "general",
        type: "TEXT",
        value: "no",
        isPublic: false,
      },
    });

    const res = await app.inject({ method: "GET", url: "/settings/" });
    expect(res.statusCode).toBe(200);
    const general = res.json().settings.general as Record<string, unknown>;
    expect(general.tagline).toBe("yes");
    // ABSENT, not null. `null` says "this key exists and is unset", which tells
    // a reader the key exists at all — the distinction AC 4 asks for.
    //
    // Both keys are real ones (#810): the public read serves only what
    // `PUBLIC_SETTING_KEYS` names, so a made-up key would be absent because the
    // allowlist rejected it rather than because `isPublic` was false, and this
    // assertion would hold for a reason it is not about.
    expect(Object.keys(general)).not.toContain("site_title");
  });

  it("S2 200 — an IMAGE setting comes back as a /media URL, never the asset id", async () => {
    const asset = await prisma.asset.create({
      data: {
        kind: "IMAGE",
        storageKey: "media/t308-logo.png",
        mimeType: "image/png",
        sizeBytes: 128,
        checksum: "t308-logo",
        originalName: "logo.png",
      },
    });
    await prisma.setting.create({
      data: {
        key: "logo",
        label: "logo",
        group: "branding",
        type: "IMAGE",
        value: asset.id,
        isPublic: true,
      },
    });

    const res = await app.inject({ method: "GET", url: "/settings/" });
    const logo = res.json().settings.branding.logo as string;
    // The value is a fetchable URL, not the bare id a client would have to know
    // how to turn into one. The id appears INSIDE it — `/media/<id>/<variant>`
    // is the addressing scheme, and an earlier version of this test asserted the
    // id must not appear at all, which would have been asserting the URL scheme
    // is broken.
    expect(logo).toBe(`${app.config.PUBLIC_APP_URL}/media/${asset.id}/webp`);
    expect(logo).not.toBe(asset.id);
  });

  it("S3 200 — an IMAGE pointing at a deleted asset is null, not a broken URL", async () => {
    await prisma.setting.create({
      data: {
        key: "favicon",
        label: "favicon",
        group: "branding",
        type: "IMAGE",
        value: "ast_deleted_nothing_here",
        isPublic: true,
      },
    });
    const res = await app.inject({ method: "GET", url: "/settings/" });
    // Deliberately null rather than a URL that 404s: the client can hide the
    // element, which it cannot do with a broken image.
    expect(res.json().settings.branding.favicon).toBeNull();
  });

  it("S4 200 — empty instance returns an empty object, not an error", async () => {
    const res = await app.inject({ method: "GET", url: "/settings/" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toHaveProperty("settings");
  });

  it("S5 — tokenless, and cacheable", async () => {
    const res = await app.inject({ method: "GET", url: "/settings/" });
    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).toContain("public");
  });
});

describe("GET /config/ — the key a browser subscribes to push with (F-241)", () => {
  let app: FastifyInstance;
  const PRIVATE = "SENTINEL-vapid-private-key";

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    bustClientVersions();
  });

  const webPush = async (over: Record<string, unknown> = {}) => {
    const { encryptSecret } = await import("../../../src/lib/crypto/secret-box.js");
    return prisma.notificationChannel.create({
      data: {
        name: `Web push ${Math.random()}`,
        type: "WEB_PUSH",
        isActive: true,
        isDefault: true,
        config: {
          subject: "mailto:ops@example.test",
          publicKey: "BJ-public-key-of-the-active-channel",
          privateKey: encryptSecret(PRIVATE),
        },
        ...over,
      },
    });
  };
  const config = async () => (await app.inject({ method: "GET", url: "/config/" })).json();

  it("🔴 F-241: carries the VAPID public key of the active push channel, and never the private one", async () => {
    await setFeature("web_push_notifications", true);
    await webPush();
    const res = await app.inject({ method: "GET", url: "/config/" });
    expect(res.statusCode).toBe(200);
    expect(res.json().push).toEqual({ vapidPublicKey: "BJ-public-key-of-the-active-channel" });
    expect(res.body).not.toContain(PRIVATE);
    expect(res.body).not.toContain("privateKey");
    expect(res.body).not.toContain("mailto:ops@example.test");
  });

  it("is null with no active push channel, with the feature off, and for a channel switched off", async () => {
    expect((await config()).push).toEqual({ vapidPublicKey: null });
    await setFeature("web_push_notifications", true);
    const channel = await webPush();
    await prisma.notificationChannel.update({
      where: { id: channel.id },
      data: { isActive: false },
    });
    expect((await config()).push).toEqual({ vapidPublicKey: null });
    await prisma.notificationChannel.update({
      where: { id: channel.id },
      data: { isActive: true },
    });
    await setFeature("web_push_notifications", false);
    expect((await config()).push).toEqual({ vapidPublicKey: null });
  });
});
