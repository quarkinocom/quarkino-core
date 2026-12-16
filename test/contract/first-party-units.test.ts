import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { composeUnits, SLOT_SPECS } from "../../src/modules/composition.js";
import type { SlotName } from "../../src/modules/contributions.js";
import { FIRST_PARTY_UNITS, firstPartyComposition } from "../../src/modules/first-party-units.js";
import { MODULES } from "../../src/modules/index.js";

/**
 * The first-party composition without the app (M76 T76.2, D76.4): each unit's
 * light half, `unit.ts`, is what its manifest spreads, so the two compose the
 * same registries. A test or a script installs the light one; the app and the
 * worker compose the manifests. If they ever differed, a service would answer
 * one way under test and another in production.
 */

const SLOTS = Object.keys(SLOT_SPECS) as SlotName[];

describe("the light halves compose what the manifests compose (D76.4)", () => {
  it("names the kernel and every first-party module, in the manifests' order", () => {
    expect(FIRST_PARTY_UNITS.map((unit) => unit.id)).toEqual(MODULES.units.map((unit) => unit.id));
  });

  it("holds each unit's identity, features and contributions as its manifest does", () => {
    for (const [index, light] of FIRST_PARTY_UNITS.entries()) {
      const manifest = MODULES.units[index]!;
      const {
        routes: _r,
        workers: _w,
        schedules: _s,
        jobs: _j,
        // A module's commands load its services, so they are the manifest's
        // and not the light half's (M81 T81.16).
        commands: _c,
        lifecycle: _l,
        ...identity
      } = manifest;
      expect({ ...light, routes: [], workers: [], schedules: [], jobs: [] }, light.id).toEqual({
        ...identity,
        routes: [],
        workers: [],
        schedules: [],
        jobs: [],
      });
      for (const [slot, entries] of Object.entries(manifest.contributes)) {
        const lightEntries = (light.contributes as Record<string, readonly unknown[]>)[slot]!;
        // The same objects, not equal copies: a registry ranks entries by identity.
        expect(
          lightEntries.length === entries!.length &&
            lightEntries.every((entry, at) => entry === entries![at]),
          `${light.id} ${slot}`,
        ).toBe(true);
      }
    }
  });

  it("carries no route, worker, schedule, job handler or lifecycle", () => {
    // A job handler imports services, as a worker does (M76 T76.2): the heavy half's.
    for (const unit of FIRST_PARTY_UNITS) {
      expect(
        [unit.routes, unit.workers, unit.schedules, unit.jobs, unit.lifecycle],
        unit.id,
      ).toEqual([[], [], [], [], undefined]);
    }
  });

  it("composes every open slot to the same entries, in the same order", () => {
    const light = firstPartyComposition();
    const manifests = composeUnits(MODULES.units);
    for (const slot of SLOTS) {
      const lightEntries = light.slot(slot).entries;
      const manifestEntries = manifests.slot(slot).entries;
      expect(
        lightEntries.length === manifestEntries.length &&
          lightEntries.every((entry, at) => entry === manifestEntries[at]),
        slot,
      ).toBe(true);
    }
    expect(firstPartyComposition()).toBe(light);
  });

  it("imports none of a unit's routes or jobs: its light halves name none", () => {
    for (const id of ["kernel", "content", "commerce", "engagement"]) {
      const source = readFileSync(join(process.cwd(), `src/modules/${id}/unit.ts`), "utf8");
      const imports = [...source.matchAll(/^import [^;]*? from "([^"]+)"/gm)].map((m) => m[1]!);
      expect(
        imports.filter((path) => /\/routes\/|\/lib\/queue\/|\/worker/.test(path)),
        id,
      ).toEqual([]);
    }
  });
});
