import { Readable } from "node:stream";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../helpers/queue-mocks.js";
import type { MediaStorage } from "../../src/lib/storage/media-storage.js";

const mockQueues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
Object.assign(mockQueues, makeQueueMocks());
const notified = vi.hoisted(() => ({ calls: [] as unknown[][] }));
vi.mock("../../src/services/notifications/notify.js", () => ({
  notify: (...args: unknown[]) => {
    notified.calls.push(args);
    return Promise.resolve();
  },
}));

const scanner = vi.hoisted(() => ({
  verdict: { status: "CLEAN" } as Record<string, unknown>,
  scanned: 0,
}));
vi.mock("../../src/services/media/scan/scanner.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    // Only the clamd side is faked. `noopScanner` is the REAL one, because the
    // claim that a disabled instance records SKIPPED rather than CLEAN is a
    // claim about that object and a fake of it would prove nothing.
    clamdScanner: () => ({
      name: "clamd",
      scan: (body: Readable) => {
        scanner.scanned += 1;
        body.resume();
        return Promise.resolve(scanner.verdict);
      },
    }),
  };
});

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { scanAsset, isScanningEnabled, initialScanStatus } =
  await import("../../src/services/media/scan/scan.service.js");
const { isPubliclyServable, isServableToAuthorised } =
  await import("../../src/services/media/scan/resolution.js");
const { noopScanner } = await import("../../src/services/media/scan/scanner.js");

/**
 * The scan verdict, and what it gates (M60 T60.6, #208).
 *
 * Scenario-first:
 *   V1. 🔒 scanning OFF records `SKIPPED` — and never `CLEAN`. The distinction
 *       is the design: "nobody looked" and "a scanner said it was fine" must
 *       stay separable forever (AC 3).
 *   V2. a `SKIPPED` asset is immediately servable, so an instance that never
 *       enables scanning behaves exactly as it did before this milestone.
 *   V3. 🔒 scanning ON: an asset is not servable between confirm and a clean
 *       verdict, and the refusal is the one a private asset gets (AC 2).
 *   V4. 🔒 an infected asset is servable on NO path, its row survives with what
 *       was found, and the admin notification fires once (AC 1, AC 5).
 *   V5. 🔒 a scanner that cannot answer produces `FAILED`, never `CLEAN`, and
 *       `FAILED` is not servable — failing open would turn the control off
 *       exactly when it is malfunctioning (AC 4).
 *   V6. a sustained run of failures raises the ops alert; one does not.
 */

let seq = 0;

beforeEach(async () => {
  await resetDatabase();
  notified.calls = [];
  scanner.scanned = 0;
  scanner.verdict = { status: "CLEAN" };
  vi.clearAllMocks();
});

function storageWith(bytes = Buffer.from("some bytes")): MediaStorage {
  return {
    getObject: () =>
      Promise.resolve({ body: Readable.from([bytes]), contentType: "application/octet-stream" }),
  } as unknown as MediaStorage;
}

async function enableScanning(on: boolean) {
  await prisma.setting.upsert({
    where: { key: "media_scan_enabled" },
    update: { value: on },
    create: {
      key: "media_scan_enabled",
      group: "media",
      label: "Scan uploaded files for malware before serving them",
      type: "BOOLEAN",
      value: on,
      isPublic: false,
    },
  });
}

async function asset(overrides: Record<string, unknown> = {}) {
  seq += 1;
  return prisma.asset.create({
    data: {
      kind: "RAW",
      storageKey: `media/scan-${seq}-${Math.random()}.bin`,
      mimeType: "application/pdf",
      sizeBytes: 10,
      originalName: "report.pdf",
      checksum: `sum-${seq}-${Math.random()}`,
      ...overrides,
    },
  });
}

describe("V1/V2 — 🔒 scanning off, and the record that says so honestly", () => {
  it("V1 AC 3: with no scanner configured, the verdict is SKIPPED and never CLEAN", async () => {
    await enableScanning(false);
    expect(await isScanningEnabled()).toBe(false);
    expect(await initialScanStatus()).toBe("SKIPPED");

    const row = await asset({ scanStatus: "PENDING" });
    const verdict = await scanAsset(row.id, storageWith());

    // 🔴 The assertion the whole design rests on. `CLEAN` must mean a scanner
    // answered; if the disabled path can write it, an instance that turns
    // scanning on next year can never tell which of its assets were looked at.
    expect(verdict.status).toBe("SKIPPED");
    const after = await prisma.asset.findUniqueOrThrow({ where: { id: row.id } });
    expect(after.scanStatus).toBe("SKIPPED");
    expect(after.scanStatus).not.toBe("CLEAN");
    // And nothing was asked. A no-op that called out would be a scanner.
    expect(scanner.scanned).toBe(0);
  });

  it("V1: the no-op scanner itself answers SKIPPED — asserted on the real object", async () => {
    // Not through the service: this is a claim about `noopScanner`, and the
    // service could satisfy the case above by never calling it at all.
    expect((await noopScanner.scan(Readable.from([Buffer.from("x")]))).status).toBe("SKIPPED");
  });

  it("V2: a SKIPPED asset is servable on every path", async () => {
    const row = await asset({ scanStatus: "SKIPPED" });
    expect(isPubliclyServable(row)).toBe(true);
    expect(isServableToAuthorised(row)).toBe(true);
  });
});

describe("V3/V4/V5 — 🔒 scanning on", () => {
  beforeEach(async () => {
    await enableScanning(true);
  });

  it("V3 AC 2: an asset awaiting its verdict is servable on no path", async () => {
    expect(await initialScanStatus()).toBe("PENDING");
    const row = await asset({ scanStatus: "PENDING" });

    // The same refusal a private asset gets — the caller cannot tell a file
    // that is being checked from one that does not exist, which is deliberate:
    // "this is still being scanned" tells them it is here.
    expect(isPubliclyServable(row)).toBe(false);
    expect(isServableToAuthorised(row)).toBe(false);
    expect(isPubliclyServable({ isPrivate: true, scanStatus: "CLEAN" })).toBe(false);
  });

  it("V3: a clean verdict makes it servable, and records when", async () => {
    const row = await asset({ scanStatus: "PENDING" });
    const verdict = await scanAsset(row.id, storageWith());

    expect(verdict.status).toBe("CLEAN");
    const after = await prisma.asset.findUniqueOrThrow({ where: { id: row.id } });
    expect(after.scanStatus).toBe("CLEAN");
    expect(after.scannedAt).not.toBeNull();
    expect(isPubliclyServable(after)).toBe(true);
    expect(scanner.scanned).toBe(1);
  });

  it("V4 🔒 AC 1/AC 5: an infected asset is served nowhere, its row survives, and ops is told once", async () => {
    scanner.verdict = { status: "INFECTED", detail: "Eicar-Test-Signature" };
    const row = await asset({ scanStatus: "PENDING" });

    await scanAsset(row.id, storageWith());

    // 🔴 The ROW survives — evidence, not a gap. An upload that simply
    // disappeared is not something an operator can investigate.
    const after = await prisma.asset.findUniqueOrThrow({ where: { id: row.id } });
    expect(after.scanStatus).toBe("INFECTED");
    expect(after.scanDetail).toBe("Eicar-Test-Signature");
    expect(after.scannedAt).not.toBeNull();

    // Servable on NO path — including the one that has already authorised the
    // reader. An infected file is not made safe by its audience being allowed.
    expect(isPubliclyServable(after)).toBe(false);
    expect(isServableToAuthorised(after)).toBe(false);

    const infected = notified.calls.filter(([key]) => key === "media.scan.infected");
    expect(infected).toHaveLength(1);
    const [, variables] = infected[0] as [string, Record<string, string>];
    expect(variables.detail).toBe("Eicar-Test-Signature");
    // 🔒 The message says which asset, never the file's name (#331): a private file's
    // name would outlive its erasure in an inbox. Nor a way to fetch it.
    expect(variables.assetId).toBe(after.id);
    expect(JSON.stringify(variables)).not.toContain(after.originalName);
    expect(JSON.stringify(variables)).not.toContain(after.storageKey);
  });

  it("V5 🔒 AC 4: a scanner that cannot answer produces FAILED, and FAILED is not servable", async () => {
    scanner.verdict = { status: "FAILED", detail: "the scanner is unreachable" };
    const row = await asset({ scanStatus: "PENDING" });

    const verdict = await scanAsset(row.id, storageWith());

    expect(verdict.status).toBe("FAILED");
    const after = await prisma.asset.findUniqueOrThrow({ where: { id: row.id } });
    expect(after.scanStatus).toBe("FAILED");
    // 🔴 Not CLEAN, and not servable. Failing open here would turn the control
    // off precisely when it is malfunctioning — and would do it silently.
    expect(isPubliclyServable(after)).toBe(false);
    expect(isServableToAuthorised(after)).toBe(false);
  });

  it("V5: an object that cannot be read is FAILED, not SKIPPED", async () => {
    const row = await asset({ scanStatus: "PENDING" });
    const broken = {
      getObject: () => Promise.reject(new Error("no such object")),
    } as unknown as MediaStorage;

    const verdict = await scanAsset(row.id, broken);

    // SKIPPED would mean "no scanner was configured", which is not what
    // happened: one was, and it could not look. The two must not collapse.
    expect(verdict.status).toBe("FAILED");
  });

  it("V6: one failure raises no alert; a sustained run does", async () => {
    scanner.verdict = { status: "FAILED", detail: "unreachable" };
    const first = await asset({ scanStatus: "PENDING" });
    await scanAsset(first.id, storageWith());
    expect(notified.calls.filter(([key]) => key === "ops.media_scan.failing")).toHaveLength(0);

    const { SCAN_FAILURE_ALERT_STREAK } =
      await import("../../src/services/media/scan/scan.service.js");
    for (let i = 1; i < SCAN_FAILURE_ALERT_STREAK; i += 1) {
      const row = await asset({ scanStatus: "PENDING" });
      await scanAsset(row.id, storageWith());
    }

    // The STREAK is what means the scanner is down. One failure is a network
    // blip, and alerting on it teaches people to ignore the alert.
    expect(
      notified.calls.filter(([key]) => key === "ops.media_scan.failing").length,
    ).toBeGreaterThanOrEqual(1);
  });
});
