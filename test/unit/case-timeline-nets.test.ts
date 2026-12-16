import { describe, expect, it } from "vitest";
import build from "fast-json-stringify";
import { sharedSchemasOf } from "../../src/models/shared.schemas.js";
import { firstPartyComposition } from "../../src/modules/first-party-units.js";
import {
  caseTimelineEventSchema,
  ownCaseTimelineEventSchema,
  publicCaseTimelineEventSchema,
} from "../../src/models/case/case.schemas.js";

/**
 * The sabotage, permanently (#887 AC2).
 *
 * A `CaseEvent` reaches three audiences through three mappers, and until #887
 * all three item maps were `{ type: "object", additionalProperties: true }` —
 * so the mappers were the whole of the protection. The distance between right
 * and wrong was `return { ...e }`: it compiles, it typechecks, it reads as a
 * tidy-up, and on the PUBLIC tracker it publishes an officer's free-text note
 * about an applicant to anybody holding a tracking code.
 *
 * So the check is not "does the mapper still narrow" — it is "does the wire
 * still cut". Each schema below is compiled with the serialiser Fastify
 * actually uses and fed a WHOLE row, which is exactly what the spread would
 * produce, and each drop is asserted by name. A one-off sabotage proves the
 * net on the day it is run; this proves it on every run, and it fails if
 * somebody widens a schema rather than only if somebody widens a mapper.
 *
 * The admin timeline surface (`timeline.service.ts`'s `case_event` adapter) is
 * the fourth reader and is deliberately not here: it publishes `metadata` on
 * purpose, to an operator, behind `admin-timeline.controller.ts`.
 */

/** Every column of `CaseEvent`, as `{ ...row }` would hand it over. */
const WHOLE_ROW = {
  id: "cev_00000000000000000000000",
  caseId: "case_0000000000000000000000",
  type: "status_changed",
  fromStatus: "submitted",
  toStatus: "approved",
  note: "applicant-was-evasive-INTERNAL",
  actorId: "usr_officer000000000000000",
  metadata: { riskScore: 91 },
  createdAt: "2026-01-01T00:00:00.000Z",
  // The mappers rename this; a spread would not.
  at: "2026-01-01T00:00:00.000Z",
} as const;

/**
 * The named components a response may reference (#1133), handed to the
 * serialiser as Fastify hands them: an actor is `{ $ref: "Actor#" }` now. The
 * units contribute them (M76 T76.2), so they are read as `buildApp` reads them.
 */
const COMPONENTS = Object.fromEntries(
  sharedSchemasOf(firstPartyComposition()).map((schema) => [schema.$id, schema]),
) as NonNullable<Parameters<typeof build>[1]>["schema"];

function throughWire(schema: unknown): Record<string, unknown> {
  const serialise = build(schema as Parameters<typeof build>[0], { schema: COMPONENTS });
  return JSON.parse(serialise(WHOLE_ROW)) as Record<string, unknown>;
}

describe("a case timeline event is cut at the wire, per audience (#887)", () => {
  it("the PUBLIC tracker publishes three fields and no more", () => {
    const out = throughWire(publicCaseTimelineEventSchema);

    expect(Object.keys(out).sort()).toEqual(["at", "toStatus", "type"]);
    for (const [what, key] of [
      ["an officer's note about an applicant", "note"],
      ["the officer's own id", "actorId"],
      ["the operator's payload", "metadata"],
      ["the status it moved FROM", "fromStatus"],
      ["the case's internal id", "caseId"],
      ["the event's own id", "id"],
    ] as const) {
      expect(out, `${what} must not reach an anonymous caller`).not.toHaveProperty(key);
    }
  });

  it("the OWNER sees the note that explains their own case, and nothing about the officer", () => {
    const out = throughWire(ownCaseTimelineEventSchema);

    expect(Object.keys(out).sort()).toEqual(["at", "fromStatus", "note", "toStatus", "type"]);
    expect(out.note, "a status change is explained to the person it is about").toBe(WHOLE_ROW.note);
    for (const key of ["actorId", "metadata", "caseId", "id"]) {
      expect(out, `${key} must not reach the applicant`).not.toHaveProperty(key);
    }
  });

  it("the CRM sees who acted, and still not the operator payload", () => {
    const out = throughWire(caseTimelineEventSchema);

    expect(out.actorId, "the CRM timeline is the canonical who-did-this").toBe(WHOLE_ROW.actorId);
    expect(out.note).toBe(WHOLE_ROW.note);
    for (const key of ["metadata", "caseId", "id"]) {
      expect(out, `${key} is not part of this surface's contract`).not.toHaveProperty(key);
    }
  });

  it("the three audiences really are three different cuts", () => {
    // The floor. A change that made all three schemas the same would leave
    // every assertion above passing about a distinction that no longer exists.
    const pub = Object.keys(throughWire(publicCaseTimelineEventSchema));
    const own = Object.keys(throughWire(ownCaseTimelineEventSchema));
    const crm = Object.keys(throughWire(caseTimelineEventSchema));

    expect(pub.length, "the public cut must stay the narrowest").toBeLessThan(own.length);
    expect(own.length, "the CRM sees strictly more than the applicant").toBeLessThan(crm.length);
    for (const key of pub) expect(own, "the owner sees everything the tracker does").toContain(key);
    for (const key of own) expect(crm, "the CRM sees everything the owner does").toContain(key);
  });
});
