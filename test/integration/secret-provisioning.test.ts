import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
const mockNotify = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", () => mockNotify);

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { ensureDbSecret, provisionInstanceSecrets } =
  await import("../../src/services/settings/ensure-secret.js");

// The data registries read the known units' models (M76 D76.4): this file reads them with no app.
await composeFirstParty();

describe("DB secret provisioning (M23 T23.6)", () => {
  afterAll(async () => resetDatabase());
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
  });

  it("generates a secret when absent, encrypts it at rest, and is idempotent", async () => {
    // The key is a REGISTERED one (#811). It used to be `demo_secret`, which
    // exists nowhere: a secret that only the test knows about is a secret the
    // public read, the settings form and the audit log cannot recognise, and
    // that is precisely the state #810 and #811 were both sightings of. The
    // parameter is typed to the registry now, so this fixture could not be
    // written any other way.
    const first = await ensureDbSecret("content_preview_secret", { label: "Demo" });
    expect(first.generated).toBe(true);
    expect(first.value.length).toBeGreaterThan(0);

    // stored value is encrypted (not the plaintext)
    const row = await prisma.setting.findUnique({ where: { key: "content_preview_secret" } });
    expect(row?.value).not.toBe(first.value);
    expect(row?.isPublic).toBe(false);

    // second call returns the SAME plaintext and never regenerates
    const second = await ensureDbSecret("content_preview_secret", { label: "Demo" });
    expect(second.generated).toBe(false);
    expect(second.value).toBe(first.value);
  });

  it("adopts a plaintext somebody left in the column, and encrypts it in place", async () => {
    // 🔴 The path back for an instance already wedged by #811. The column held
    // a bare string, `decryptSecret` threw "Malformed or unsupported encrypted
    // secret" on every call, and the generate-if-absent branch could not help
    // because it is guarded on EMPTY — the value was not empty, it was wrong.
    //
    // Adopting rather than regenerating is the deliberate half: the operator
    // typed that string into a field meant for this secret, and very possibly
    // pasted it into the storefront's environment in the same ten minutes.
    // Rotating it here would "fix" the row and break the thing it is for.
    await prisma.setting.create({
      data: {
        key: "content_preview_secret",
        group: "frontend",
        label: "Preview",
        type: "TEXT",
        value: "hunter2",
        isPublic: false,
      },
    });

    const adopted = await ensureDbSecret("content_preview_secret", { label: "Preview" });

    expect(adopted.value).toBe("hunter2");
    expect(adopted.generated).toBe(false); // adopted is not minted
    const row = await prisma.setting.findUnique({ where: { key: "content_preview_secret" } });
    expect(row?.value).not.toBe("hunter2");
    expect(row?.value).toMatch(/^v1:/);

    // and it is stable: the next call takes the envelope branch and agrees.
    expect((await ensureDbSecret("content_preview_secret", { label: "Preview" })).value).toBe(
      "hunter2",
    );
  });

  it("still throws on a WELL-FORMED envelope it cannot open", async () => {
    // The state that must stay loud. A `v1:` blob that fails the auth check
    // means the ENCRYPTION_KEY is wrong, and an instance that healed quietly
    // through that would rotate every secret it has while reporting success —
    // the recovery above would become the largest silent outage in the system.
    await prisma.setting.create({
      data: {
        key: "content_preview_secret",
        group: "frontend",
        label: "Preview",
        type: "TEXT",
        // Shaped like ours, opens for nobody.
        value: "v1:AAAAAAAAAAAAAAAA:BBBBBBBBBBBBBBBBBBBBBB:CCCC",
        isPublic: false,
      },
    });

    await expect(ensureDbSecret("content_preview_secret", { label: "Preview" })).rejects.toThrow();
    // …and it did NOT overwrite the row on the way out.
    const row = await prisma.setting.findUnique({ where: { key: "content_preview_secret" } });
    expect(row?.value).toBe("v1:AAAAAAAAAAAAAAAA:BBBBBBBBBBBBBBBBBBBBBB:CCCC");
  });

  it("provisions the workflow secrets once and fires a single ops signal", async () => {
    const first = await provisionInstanceSecrets();
    expect(first.generated.sort()).toEqual([
      "address_hash_key",
      "content_preview_secret",
      "media_link_key",
      "revalidate_webhook_secret",
    ]);
    expect(mockNotify.notify).toHaveBeenCalledWith(
      "admin.secrets_provisioned",
      expect.objectContaining({ count: "4" }),
      expect.anything(),
    );

    // a second run is a no-op: nothing generated, no ops signal
    vi.clearAllMocks();
    const second = await provisionInstanceSecrets();
    expect(second.generated).toEqual([]);
    expect(mockNotify.notify).not.toHaveBeenCalled();
  });
});
