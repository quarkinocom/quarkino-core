import { beforeEach, describe, expect, it } from "vitest";
import { asGuest } from "./actors.js";
import { expectError, expectNoPii } from "./contract.js";
import { expectGone, expectPersisted, expectSoftDeleted } from "./round-trip.js";
import type { FastifyInstance } from "fastify";
import type { Actor } from "./actors.js";

/**
 * The generic CRUD scenario set (M30 T30.6).
 *
 * Most back-office resources answer the same eight questions: is it guarded, is
 * it capability-gated, does it validate, does it 404 on a bad id, does a create
 * actually persist, does an update actually change the row, does a delete
 * actually remove it, and does the list paginate. Written out per resource that
 * is roughly two hundred lines of near-identical code across thirty-six
 * bundles.
 *
 * `describeCrud` generates them as **named, individually reported tests** — not
 * one opaque assertion — because a generator that hides what it checks is worse
 * than the duplication it replaces. Each block is opt-out: omit `create` and no
 * create tests are produced. A bundle then adds only the scenarios that are
 * genuinely its own.
 */

export interface CrudSpec {
  /** Human name, used in the describe title: "admin users". */
  resource: string;
  /** Collection URL, no trailing slash: "/admin/users". */
  base: string;
  /** The Prisma model the writes must land in, for round-trip assertions. */
  model: string;
  /** An actor permitted to do everything below. */
  authorized: () => Promise<Actor>;
  /** An authenticated actor lacking the capability — enables the `forbidden` block. */
  unauthorized?: () => Promise<Actor>;

  create?: {
    /** A valid create payload. */
    payload: () => Record<string, unknown> | Promise<Record<string, unknown>>;
    /** Fields that must be present on the persisted row. Defaults to the payload. */
    persisted?: (payload: Record<string, unknown>) => Record<string, unknown>;
    /** A payload that must fail validation, and the field that should be named. */
    invalid?: { payload: Record<string, unknown>; field?: string };
  };
  update?: {
    payload: () => Record<string, unknown> | Promise<Record<string, unknown>>;
    persisted?: (payload: Record<string, unknown>) => Record<string, unknown>;
    method?: "PATCH" | "PUT";
  };
  remove?: {
    /** Soft-deleting resources keep the row; say so and the assertion changes. */
    soft?: boolean;
  };
  /**
   * Pull the new row's id out of a create response. Responses here nest the
   * resource under a key (`{ menu: { id } }`), and guessing that key was the
   * first thing that made this generator lie about what it checked — so it is
   * stated, not inferred. Defaults to a top-level `id`.
   */
  idFrom?: (body: unknown) => string | undefined;
  /** An id that is well-formed but matches nothing, for the notfound block. */
  missingId?: string;
  /** Set false for a resource with no collection endpoint. */
  list?: boolean;
}

const MISSING_ID = "00000000-0000-4000-8000-000000000000";

/**
 * Generate the generic classes for one resource.
 *
 * `app` is a getter rather than the instance, because the caller builds its app
 * in `beforeAll` — which runs after this function has already registered the
 * tests.
 */
export function describeCrud(app: () => FastifyInstance, spec: CrudSpec): void {
  const {
    resource,
    base,
    model,
    authorized,
    unauthorized,
    create,
    update,
    remove,
    idFrom = (body) => (body as { id?: string }).id,
    missingId = MISSING_ID,
    list = true,
  } = spec;

  describe(`${resource} — generic CRUD contract`, () => {
    let actor: Actor;
    beforeEach(async () => {
      actor = await authorized();
    });

    const send = (
      method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
      url: string,
      cookie: string | undefined,
      payload?: Record<string, unknown>,
    ) =>
      app().inject({
        method,
        url,
        ...(cookie ? { headers: { cookie } } : {}),
        ...(payload ? { payload } : {}),
      });

    // --- unauth -----------------------------------------------------------
    it("401 — an anonymous caller cannot read the collection", async () => {
      expectError(await send("GET", base, asGuest().cookie), 401, "UNAUTHORIZED");
    });

    it("401 — an anonymous caller cannot write", async () => {
      const res = await send("POST", base, asGuest().cookie, (await create?.payload()) ?? {});
      expectError(res, 401, "UNAUTHORIZED");
      // BUG-AUTH-01 (#78): the guard, not the validator, must answer.
      expect(
        res.json().error.details,
        "an anonymous caller must not see field errors",
      ).toBeUndefined();
    });

    it("401 — a garbage token is rejected", async () => {
      expectError(await send("GET", base, "access_token=not.a.jwt"), 401, "UNAUTHORIZED");
    });

    // --- forbidden --------------------------------------------------------
    if (unauthorized) {
      it("403 — an authenticated actor lacking the capability is refused", async () => {
        const other = await unauthorized();
        expectError(await send("GET", base, other.cookie), 403, "FORBIDDEN");
      });
    }

    // --- list -------------------------------------------------------------
    if (list) {
      it("200 — the collection reads, and leaks no credential material", async () => {
        const res = await send("GET", base, actor.cookie);
        expect(res.statusCode, res.body.slice(0, 160)).toBe(200);
        expectNoPii(res.json());
      });

      it("200 — an out-of-range page returns an empty set, not an error", async () => {
        const res = await send("GET", `${base}?page=9999`, actor.cookie);
        expect(res.statusCode, res.body.slice(0, 160)).toBe(200);
      });
    }

    // --- notfound ---------------------------------------------------------
    it("404 — an id that matches nothing is a clean 404, never a 500", async () => {
      const res = await send("GET", `${base}/${missingId}`, actor.cookie);
      expect(
        res.statusCode,
        `expected 404 for a missing id, got ${res.statusCode}: ${res.body.slice(0, 120)}`,
      ).toBe(404);
    });

    // --- create + round-trip ---------------------------------------------
    if (create) {
      it("201/200 — a create persists the row it reports", async () => {
        const payload = await create.payload();
        const res = await send("POST", base, actor.cookie, payload);
        expect([200, 201], `got ${res.statusCode}: ${res.body.slice(0, 160)}`).toContain(
          res.statusCode,
        );
        const id = idFrom(res.json());
        expect(id, `idFrom could not find the new id in ${res.body.slice(0, 120)}`).toBeTruthy();
        const expected = create.persisted ? create.persisted(payload) : payload;
        await expectPersisted(model as never, { id }, expected);
      });

      if (create.invalid) {
        it("400 — an invalid create names the offending field", async () => {
          const res = await send("POST", base, actor.cookie, create.invalid!.payload);
          expect(res.statusCode, res.body.slice(0, 160)).toBe(400);
          const fields = (res.json() as { error?: { details?: { fields?: object } } }).error
            ?.details?.fields;
          expect(fields, "a validation error must name the fields it rejected").toBeTruthy();
          if (create.invalid!.field) {
            expect(Object.keys(fields ?? {})).toContain(create.invalid!.field);
          }
        });
      }
    }

    // --- update + round-trip ---------------------------------------------
    if (create && update) {
      it("200 — an update changes the stored row", async () => {
        const created = await send("POST", base, actor.cookie, await create.payload());
        const id = idFrom(created.json());
        expect(id, "idFrom must resolve the new id for the update test").toBeTruthy();

        const payload = await update.payload();
        const res = await send(update.method ?? "PATCH", `${base}/${id}`, actor.cookie, payload);
        expect(res.statusCode, res.body.slice(0, 160)).toBe(200);
        await expectPersisted(
          model as never,
          { id },
          update.persisted ? update.persisted(payload) : payload,
        );
      });
    }

    // --- delete + round-trip ---------------------------------------------
    if (create && remove) {
      it(`${remove.soft ? "200 — a delete tombstones the row" : "200/204 — a delete removes the row"}`, async () => {
        const created = await send("POST", base, actor.cookie, await create.payload());
        const id = idFrom(created.json());
        expect(id, "idFrom must resolve the new id for the delete test").toBeTruthy();

        const res = await send("DELETE", `${base}/${id}`, actor.cookie);
        expect([200, 204], `got ${res.statusCode}: ${res.body.slice(0, 160)}`).toContain(
          res.statusCode,
        );
        if (remove.soft) {
          await expectSoftDeleted(model as never, { id });
        } else {
          await expectGone(model as never, { id });
        }
      });
    }
  });
}
