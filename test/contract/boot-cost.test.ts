import { createRequire } from "node:module";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import {
  declaredResponseSchemas,
  declaredRoutes,
  duplicatedPlugins,
  heaviestRouteShare,
  pairCeilingFailure,
  pairsByExternal,
  routeCountDifferences,
  routesByOwner,
  routesByPrefix,
  totalPairs,
  type PairPin,
  type RecordedRoute,
  type SerializerBuild,
} from "../helpers/boot-cost.js";

/**
 * Building the app is COUNTED, so a change that makes it slower fails here
 * (#1148, M70 T70.0).
 *
 * ## Why this exists
 *
 * #1133 named the repeated response shapes as shared schemas, which took the
 * bucket from 6 to 24. Fastify hands the whole bucket to every route's
 * serializer, and `fast-json-stringify`'s `build()` validates and indexes each
 * one per build, with no cache between builds — so every route paid for 24
 * schemas it never named. `buildApp()` went from 1.7 s to 3.5 s, every test
 * file that builds an app paid it, and CI's test time grew 37 %. **The gate was
 * green the whole time.** A 15 s timeout in an unrelated test caught it, which
 * is luck standing in for a guard. `buildNarrowedSerializer` fixed it
 * (`src/lib/schema/serializer-externals.ts`); this is the guard.
 *
 * ## What is counted, and where
 *
 * A **pair** is one shared schema handed to one serializer build. Fastify runs
 * a build per route, per response status, per content type. The instrument sits
 * UNDER Fastify's serializer factory, on the class `fast-json-stringify` indexes
 * every schema with, so it counts what the compiler was actually given, whoever
 * handed it over. A counter inside `buildNarrowedSerializer` would count nothing
 * at all once that factory was removed from `src/app.ts`, and pass.
 *
 * #1148 estimated the count at "about 49". That was the number of `$ref`s in
 * the source, not the pairs: every error status of every route references
 * `ErrorResponse`, so the measured count is in the thousands, and most of it is
 * that one small schema. Without the narrowing it is every build times the
 * whole bucket, about 130 000.
 *
 * ## Not a duration
 *
 * Nothing here is timed. A count is identical on every machine and under any
 * load, and the question it answers — did building the app start doing more
 * work — is the one that matters.
 *
 * ## Routes per prefix
 *
 * M70 moves route registration out of the two route indexes and into module
 * manifests. A route plugin registered a second time under a DIFFERENT prefix
 * is a whole second copy of its routes, and Fastify says nothing, because no
 * path collides. So what each prefix registers is pinned by member, and a
 * prefix serving the same routes as another is named.
 */

// ── The pins ────────────────────────────────────────────────────────────────

/**
 * The pair count, re-pinned 2026-12-24 after what the panel still lacked (#222): its new
 * operations, the refusals several older ones now document, and who a row is about named as
 * an `Actor` on more lists. 239 pairs, 203 of them `ErrorResponse` and 34 `Actor`; the pin
 * of 2026-12-23 had 11 pairs of headroom left, under the heaviest route's 18.
 * Before that, re-pinned 2026-12-23 after the Iranian gateways, media storage and
 * #167's eight named components reached main, with #172's stock locations: 6 158 pairs,
 * 5 468 of them `ErrorResponse`, the new members #167's components. The pin of
 * 2026-12-22 had 28 pairs of headroom left, under the heaviest route's 30.
 * Before that, re-pinned 2026-10-15 after #1246's ten routes of the
 * outbound webhooks desk met #1347's option media and the registration
 * documents on main (221 pairs, 187 of them `ErrorResponse`, 23 `Asset`, 11
 * `Actor`), which left 29 pairs of headroom, under the heaviest route's 30;
 * before that 2026-10-13 after M81's routes (realtime, payments
 * for any record, the purchase history, outside identities, the merge of two
 * accounts and, with M81 T81.13, the six of the service clients' desk: 34
 * routes, 244 pairs, 238 of them `ErrorResponse`, which left 6 pairs of
 * headroom); before that 2026-10-11 after M80's routes (34 routes, 267 pairs,
 * 261 of them `ErrorResponse`); first pinned 2026-09-28 at `50612f93`.
 * Its members are the pairs each shared schema accounts for. The members make a rise in one schema and a
 * fall in another visible, instead of cancelling inside a total.
 *
 * `ceiling` is `pairs` plus 250. A new route adds a pair for each error status
 * it declares — about five on average, 5 081 of the pairs over 900 routes — so
 * the headroom is some forty routes. The heaviest route today, counting its
 * `HEAD` twin, accounts for 30, so one route gaining a `$ref` is far inside it
 * (#1148 AC4, asserted below). What it exists to catch is not close: without
 * the narrowing the count is about 130 000.
 *
 * Raising it is a reviewable act. Re-pin `pairs`, `members` and the date from
 * the failure message, and say in the merge request which routes grew.
 */
const SERIALIZER_PAIRS: PairPin = {
  pinnedOn: "2026-12-24",
  pairs: 6_397,
  ceiling: 6_647,
  members: {
    Actor: 196,
    AdminOrder: 3,
    Asset: 37,
    Cart: 12,
    Currency: 9,
    CustomerOrder: 9,
    CustomerOrderLine: 9,
    Entry: 21,
    EntryBlock: 21,
    EntryReference: 21,
    EntrySeo: 23,
    ErrorResponse: 5671,
    MachineWrittenField: 21,
    MenuItemNode: 5,
    MoneyCurrency: 36,
    Order: 33,
    OrderAddress: 47,
    OrderEvent: 36,
    OrderLine: 36,
    Organisation: 6,
    Price: 24,
    PriceCampaign: 24,
    ProductUnit: 7,
    PublicEntry: 20,
    PublicMenuItem: 6,
    PublicTermNode: 4,
    Role: 7,
    Setting: 10,
    TermNode: 6,
    Transaction: 2,
    User: 9,
    Wallet: 18,
    fieldComputation: 8,
  },
};

/**
 * The routes each prefix registers (declared routes; Fastify's `HEAD` twins are
 * not counted), pinned 2026-09-28 at `50612f93`. {@link ROUTES_BY_MODULE} counts
 * the same routes by the unit whose manifest declared them (T70.4).
 *
 * A new route changes one line here, and the failure names it.
 */
const ROUTES_BY_PREFIX: Record<string, number> = {
  // M81 T81.17: a broadcast's eight: its list, draft, read and change, and
  // preview, send, cancel and the read of what did not go.
  // #222: + deleting a draft, and the message read without sending it.
  "/admin/broadcasts": 10,
  // B7 of #1467: + `/metrics`.
  "": 5,
  // M81 T81.12: + one account absorbing another (`/admin/users/:id/absorb`).
  // F-277: + removing a lost second step (`/admin/users/:id/second-factor`).
  "/admin": 37,
  "/admin/assist": 4,
  "/admin/audit-logs": 3,
  "/admin/auth": 6,
  // #14: the model vendors (4) and what their answers cost (1).
  "/admin/automation": 6,
  "/admin/bulk": 2,
  // #129: + one campaign by id.
  "/admin/campaigns": 5,
  // F-246: + the documents waiting for review.
  "/admin/cases": 9,
  // D6 of #1470: + a claim opened at the desk, and the four of its reasons.
  "/admin/claims": 10,
  "/admin/collections": 9,
  // #129: + one customer group and one price list by id.
  "/admin/commerce": 16,
  "/admin/content-fields": 6,
  "/admin/content-types": 11,
  "/admin/coupon-rulebooks": 7,
  // #144: + `/rule-types`, what a rule is made of.
  "/admin/coupons": 6,
  "/admin/currencies": 6,
  "/admin/dashboard": 4,
  // Division packs: the list, one by key, install and uninstall.
  "/admin/division-packs": 4,
  // #181: an organisation's teams, five, and who is on one, four.
  "/admin/departments": 9,
  "/admin/divisions": 9,
  "/admin/documents": 7,
  // #368: + an entry's terms, read back.
  "/admin/entries": 47,
  "/admin/export-destinations": 5,
  "/admin/export-presets": 5,
  "/admin/export-schedules": 6,
  "/admin/exports": 8,
  "/admin/features": 3,
  // #146: + `/option-sources`, the registered option sources.
  "/admin/field-metadata": 6,
  "/admin/field-sets": 5,
  "/admin/fiscal-documents": 4,
  "/admin/form-fields": 6,
  "/admin/forms": 6,
  // The shop's gift wrappings: list, create, read, change, delete.
  "/admin/gift-packaging": 5,
  "/admin/history": 3,
  // #222: + the kinds of record a caller may translate.
  "/admin/i18n": 11,
  "/admin/i18n/bulk-translate": 3,
  "/admin/i18n/glossary": 5,
  "/admin/i18n/review": 4,
  "/admin/i18n/translation-memory": 2,
  "/admin/imports": 8,
  // D5 of #1470: + stock across products, and the seven of a stocktake.
  // #133: + the labels on one record, and a rename.
  "/admin/inventory": 29,
  "/admin/labels": 9,
  "/admin/layout-templates": 6,
  "/admin/links": 20,
  "/admin/media": 15,
  "/admin/membership-plans": 9,
  "/admin/memberships": 1,
  "/admin/menus": 9,
  "/admin/privacy": 1,
  "/admin/navigation": 2,
  "/admin/newsletter": 4,
  "/admin/notifications/channels": 10,
  "/admin/notifications/providers": 1,
  "/admin/notifications/deliveries": 2,
  "/admin/notifications/events": 13,
  "/admin/notifications/reminders": 4,
  "/admin/order-workflow": 5,
  // #348: + the deliveries booked in a range of days.
  // #79: + what a card was charged above the total, given back.
  "/admin/orders": 42,
  // M81 T81.8: + the read of a receipt, for the operator who may review the payment.
  "/admin/payments": 10,
  // #222: the people of the acting organisation, and one of them.
  "/admin/people": 2,
  "/admin/profile-fields": 6,
  // M81 T81.4: the operator's view of the live connections.
  "/admin/realtime": 1,
  "/admin/refund-attempts": 2,
  "/admin/remarks": 5,
  "/admin/report-schedules": 7,
  "/admin/reports": 8,
  "/admin/reservations": 4,
  "/admin/retention": 3,
  "/admin/saved-views": 5,
  "/admin/search": 1,
  "/admin/security": 6,
  // M81 T81.13: the service clients' desk: a client's four, and a key's two.
  "/admin/service-clients": 6,
  "/admin/settings": 6,
  "/admin/shipping": 29,
  "/admin/spec-forms": 16,
  "/admin/storage": 14,
  "/admin/submissions": 6,
  "/admin/support-visits": 2,
  // D9 of #1470: + the queues, a queue's failed jobs, and the retry of one.
  "/admin/system": 5,
  "/admin/tax": 20,
  "/admin/taxonomies": 10,
  // #222: the terms of every vocabulary.
  "/admin/terms": 1,
  // F-231: + recording a step by hand.
  "/admin/timeline": 3,
  "/admin/ugc": 7,
  "/admin/upload-policies": 7,
  "/admin/users": 13,
  // M80 T80.4: + the statement's three reads (entries, one entry, summary).
  // M80 T80.5: what a top-up is sold as (list, create, read, change).
  // M81 T81.10: every wallet's deposits, for staff (the list and one deposit).
  "/admin/wallet/deposits": 3,
  "/admin/wallet/top-up-products": 4,
  "/admin/wallets": 9,
  // #1246: the outbound webhooks desk: a subscription's list, create, read, change, delete.
  // #1246 T6: + its deliveries, a re-send, a rotation and a test event.
  // #1246 T7: + the catalogue of the events a receiver can be sent.
  "/admin/webhooks": 10,
  "/auth": 14,
  // + `GET /cart/suggestions`.
  "/cart": 11,
  "/cases": 1,
  "/catalog": 9,
  // + `POST /checkout/preview`, the order's money before it is placed.
  "/checkout": 9,
  "/collections": 1,
  "/config": 1,
  "/content": 23,
  "/docs": 6,
  "/documents": 1,
  "/forms": 3,
  "/inventory": 5,
  // The last: a code to the number an account already has.
  "/me": 53,
  "/me/addresses": 5,
  "/me/cases": 10,
  // + `GET /me/orders/counts` and `POST /me/orders/{id}/reorder`, and (#68) `POST /me/orders/attach`.
  "/me/orders": 14,
  "/me/phones": 5,
  "/me/profile": 2,
  "/me/returns": 3,
  "/me/saved-searches": 4,
  // M81 T81.14: + the group's own read (`hasPassword`) and a customer's
  // password, set and removed.
  "/me/security": 23,
  "/me/tax-profile": 2,
  "/me/ugc": 3,
  // M80 T80.4: + the statement's three reads, as at the staff door.
  // M80 T80.5: + the confirm of a product top-up. The start of a top-up was
  // counted here already: it moved module, not prefix.
  // M81 T81.8: a payment for any module's record. The start, the list, the
  // read, the receipt's upload and its claim, and the cancel.
  "/me/payments": 6,
  // M81 T81.10: + a person's deposits into one wallet, and one of them.
  "/me/wallets": 10,
  "/media": 5,
  "/membership": 1,
  "/menus": 2,
  "/newsletter": 3,
  "/notifications": 3,
  "/orders": 2,
  // M81 T81.8: the methods a payer may choose among, and the gateway's return.
  "/payments": 4,
  "/profiles": 1,
  // Division packs: + the place tree's children, its search and one place by id.
  "/reference": 5,
  // M81 T81.5: + `/realtime/ws` and `/realtime/tickets`, beside the event
  // stream and the read of its log.
  // M81 T81.4: + `/realtime/probe`, the stream `quarkino doctor` reads.
  "/realtime": 5,
  "/s": 1,
  "/search": 1,
  "/seo": 7,
  "/settings": 1,
  "/shipping": 1,
  "/taxonomies": 2,
  "/ugc": 2,
  // M80 T80.5: the public list of top-up products.
  "/wallet": 1,
  "/webhooks": 4,
};

/**
 * The routes each unit's manifest declares, pinned 2026-09-28 at T70.4, when
 * the routes began to be registered from the manifests (M70 T70.4 AC5).
 * `(plugin)` is what a plugin serves for itself: the API documentation and the
 * CORS preflight. The sum is {@link ROUTES_BY_PREFIX}'s: the same routes.
 *
 * Re-pinned by M76 T76.2 (#1288) as content's surfaces left the kernel, the
 * total unchanged: machine translation of entries (7), the translation memory
 * and the glossary (7), field sets (5), the field metadata of content's two
 * surfaces (2) and engagement's one (1). `/admin/currencies` (6) then moved
 * from commerce to the kernel (IDEA-76.4, #1315).
 */
const ROUTES_BY_MODULE: Record<string, number> = {
  "(plugin)": 7,
  // M80 T80.2: the wallet's nine routes left with the wallet.
  // M80 T80.5: and the start of a top-up followed them. Commerce answers the
  // payment of a free amount where the wallet asks, and serves no route for it.
  // M81 T81.7: the payment methods' six admin routes and the gateway webhook
  // left with payments. `/checkout/*` stays.
  // M81 T81.8: the transactions desk's three routes and the Stripe webhook
  // followed them, once a payment could be for something that is not an order.
  // #1347: + the two routes of a product's option images.
  // D5 of #1470: + stock across products, and the seven of a stocktake.
  // D6 of #1470: + a claim opened at the desk, and the four of its reasons.
  // F-154: + `POST /me/memberships/{id}/card`; F-151: + an operator recording use.
  // #93: + one zone, method or rate by its id, and a unit's movements.
  // #94: + what a shipping form is built from.
  // #129: + one campaign, one customer group, one price list by id.
  // #246: + `PATCH /cart/lines/{lineKey}`, a line's quantity.
  // #222: + one of the stock desk and one of the order desk.
  // + an account's own back-in-stock requests, listed and left.
  // + the order counts, a reorder, the checkout preview and the five gift packaging routes.
  // + `GET /catalog/suggest`, the shop's search box.
  // + `GET /cart/suggestions`, what goes with the basket.
  // + `POST /orders/lookup/phone`, a guest's order by its number and delivery phone.
  // #348: + the deliveries booked in a range of days.
  // #79: + what a card was charged above the total, given back.
  commerce: 272,
  // M76 T76.2: `/me/onboarding`'s two routes, the kernel's until the tour moved
  // into content; and content's and engagement's surfaces, which left the kernel (#1288).
  // #222: + the terms of every vocabulary.
  // #367: + trying a model vendor. #368: + an entry's terms, read back.
  content: 198,
  // F-246: + the case documents waiting for review.
  engagement: 77,
  // M81 T81.12: + the operator's merge of two accounts.
  // M81 T81.13: + the six of the service clients' desk.
  // M81 T81.17: + the eight of a broadcast.
  // M81 T81.5: + the WebSocket transport and the ticket that opens one.
  // M81 T81.14: + the three of a customer's own password.
  // M81 T81.4: + the operator's view of the live connections, and the probe.
  // #1246: + the five of the outbound webhooks desk.
  // #1246 T6: + the four more of it (deliveries, re-send, rotate, test).
  // #1246 T7: + its event catalogue.
  // D9 of #1470: + the three of the background queues.
  // B7 of #1467: + `/metrics`.
  // F-231: + recording a step on a timeline.
  // #133: + the labels on one record, and a label's rename.
  // F-277: + removing a person's second step.
  // #134, #135: + the purge run now, and the notification providers.
  // Division packs: + the public place tree's three reads, and the four of the packs.
  // #181: + the nine of an organisation's departments.
  // #20 D14: + the system's messages (four).
  // #222: + the two of a broadcast, and the kinds a caller may translate.
  // + the step-up's phone code.
  kernel: 418,
  // M81 T81.8: + the four from commerce, the receipt's read at the desk, and
  // the eight a payer calls (`/payments`, `/me/payments`).
  payments: 22,
  // M80 T80.5: + the start of a top-up (from commerce), its confirm, the
  // public product list and the four of the panel.
  // M81 T81.10: + the four reads of a wallet's deposits.
  wallet: 27,
};

// ── The instrument ──────────────────────────────────────────────────────────

/**
 * Every route the app registers, recorded by an `onRoute` hook added to the
 * instance the moment `Fastify()` returns it — before any plugin, so nothing
 * registers unseen. `src/app.ts` is not touched.
 */
const recorded = vi.hoisted(() => ({ routes: [] as RecordedRoute[] }));

vi.mock("fastify", async (importOriginal) => {
  const original = await importOriginal<typeof import("fastify")>();
  const create = original.default;
  const recording = ((options: Parameters<typeof create>[0]) => {
    const app = create(options);
    app.addHook("onRoute", (route) => {
      recorded.routes.push(route as unknown as RecordedRoute);
    });
    return app;
  }) as typeof create;
  return { ...original, default: recording, fastify: recording };
});

interface ResolverClass {
  prototype: { addSchema(schema: unknown, id: string, isRoot?: boolean): unknown };
}

/**
 * `fast-json-stringify` makes one `RefResolver` per build, adds the schema
 * being compiled to it first, and then each external it was handed. So, per
 * resolver: the first root-level add is the build, and the later ones are what
 * it was given. Which of those are shared schemas is decided afterwards, by id,
 * against the app's bucket — the resolver also takes schemas the compiler
 * merges for itself.
 */
function recordSerializerBuilds(): { stop(): Array<{ root: object; added: string[] }> } {
  const require = createRequire(import.meta.url);
  const fjs = require.resolve("fast-json-stringify");
  const { RefResolver } = createRequire(fjs)("json-schema-ref-resolver") as {
    RefResolver: ResolverClass;
  };
  const addSchema = RefResolver.prototype.addSchema;
  const builds: Array<{ root: object; added: string[] }> = [];
  const byResolver = new WeakMap<object, { root: object; added: string[] }>();
  RefResolver.prototype.addSchema = function (this: object, schema, id, isRoot = true) {
    if (isRoot) {
      const build = byResolver.get(this);
      if (build) {
        build.added.push(id);
      } else {
        const started = { root: schema as object, added: [] as string[] };
        byResolver.set(this, started);
        builds.push(started);
      }
    }
    return addSchema.call(this, schema, id, isRoot);
  };
  return {
    stop() {
      RefResolver.prototype.addSchema = addSchema;
      return builds;
    },
  };
}

function toBuilds(
  raw: Array<{ root: object; added: string[] }>,
  bucket: Record<string, unknown>,
): SerializerBuild[] {
  return raw.map(({ root, added }) => ({
    root,
    externals: added.filter((id) => Object.hasOwn(bucket, id)),
  }));
}

// ── The app, built once ─────────────────────────────────────────────────────

let app: FastifyInstance;
let bucket: Record<string, unknown>;
let builds: SerializerBuild[];

beforeAll(async () => {
  const { buildApp } = await import("../../src/app.js");
  const instrument = recordSerializerBuilds();
  try {
    app = await buildApp();
    await app.ready();
  } finally {
    const raw = instrument.stop();
    bucket = (app?.getSchemas() ?? {}) as Record<string, unknown>;
    builds = toBuilds(raw, bucket);
  }
});

afterAll(async () => {
  await app?.close();
});

describe("serializer pairs (#1148)", () => {
  it("sees every response schema the routes declared being compiled — the instrument is not blind", () => {
    // A count of zero passes any ceiling. If `fast-json-stringify` stopped
    // indexing through `RefResolver`, this is what would say so.
    const roots = new Set(builds.map((build) => build.root));
    const declared = declaredResponseSchemas(recorded.routes);
    expect(declared.length).toBeGreaterThan(1000);
    const unseen = declared.filter((schema) => !roots.has(schema));
    expect(unseen, `${unseen.length} declared response schemas were never compiled`).toEqual([]);
  });

  it("hands each build exactly the shared schemas its own schema reaches, and no other", async () => {
    // Member by member, not in total: this is the narrowing itself, and it
    // holds whatever the routes reference, so it never needs re-pinning.
    const { reachableExternals } = await import("../../src/lib/schema/serializer-externals.js");
    const overhanded: string[] = [];
    let handed = 0;
    let reached = 0;
    for (const build of builds) {
      const reach = Object.keys(reachableExternals(build.root, bucket));
      handed += build.externals.length;
      reached += reach.length;
      const extra = build.externals.filter((id) => !reach.includes(id));
      if (extra.length > 0 && overhanded.length < 5) {
        overhanded.push(
          `  a build that reaches [${reach.join(", ")}] was handed ${extra.length} more`,
        );
      }
    }
    expect(
      handed,
      [
        `Serializer builds were handed ${handed} shared schemas, and their own schemas reach ${reached}.`,
        ...overhanded,
        "Every route is being charged for schemas it never names — #1133. Is",
        "`schemaController.compilersFactory.buildSerializer` still set in `src/app.ts`?",
      ].join("\n"),
    ).toBe(reached);
  });

  it("stays at or under the pinned count (#1148 AC1, AC2)", () => {
    const observed = {
      pairs: totalPairs(builds),
      builds: builds.length,
      members: pairsByExternal(builds),
    };
    expect(pairCeilingFailure(observed, SERIALIZER_PAIRS)).toBeNull();
  });

  it("keeps a pin whose members add up and whose headroom outlasts one route (#1148 AC4)", () => {
    const members = Object.values(SERIALIZER_PAIRS.members).reduce((a, b) => a + b, 0);
    expect(members, "the pinned members do not add up to the pinned count").toBe(
      SERIALIZER_PAIRS.pairs,
    );
    const heaviest = heaviestRouteShare(recorded.routes, builds);
    const room = SERIALIZER_PAIRS.ceiling - totalPairs(builds);
    expect(
      room,
      `${room} pairs of headroom, and ${heaviest.route} alone accounts for ${heaviest.pairs}: ` +
        "one more route like it would fail the guard. Re-pin with today's members.",
    ).toBeGreaterThan(heaviest.pairs);
  });

  it("charges nothing for a shared schema no route references (#1148 AC3)", async () => {
    // Replayed through the app's own factory and compiler, on the app's own
    // response schemas: every build that has a shared schema, and forty that
    // do not. The stock selector is the control — the same extra schema lands
    // in every one of its builds, which is what proves the instrument can see it.
    const { buildNarrowedSerializer } =
      await import("../../src/lib/schema/serializer-externals.js");
    const { default: SerializerSelector } = await import("@fastify/fast-json-stringify-compiler");
    const withRefs = builds.filter((build) => build.externals.length > 0);
    const withoutRefs = builds.filter((build) => build.externals.length === 0).slice(0, 40);
    const sample = [...new Set([...withRefs, ...withoutRefs].map((build) => build.root))];
    const extended = {
      ...bucket,
      BootCostUnreferenced: {
        $id: "BootCostUnreferenced",
        type: "object",
        properties: { note: { type: "string" } },
      },
    };

    const replay = (
      factory: typeof buildNarrowedSerializer,
      externals: Record<string, unknown>,
    ) => {
      const instrument = recordSerializerBuilds();
      try {
        const compile = factory(externals, {});
        for (const schema of sample) {
          compile({ schema, method: "GET", url: "/replay", httpStatus: "200" });
        }
      } catch (error) {
        instrument.stop();
        throw error;
      }
      return totalPairs(toBuilds(instrument.stop(), externals));
    };

    expect(replay(buildNarrowedSerializer, extended)).toBe(replay(buildNarrowedSerializer, bucket));
    const stock = SerializerSelector() as typeof buildNarrowedSerializer;
    expect(replay(stock, extended) - replay(stock, bucket)).toBe(sample.length);
  });
});

describe("routes per prefix (M70 T70.0)", () => {
  it("registers what the pin says under each prefix", () => {
    const differences = routeCountDifferences(ROUTES_BY_PREFIX, routesByPrefix(recorded.routes));
    expect(
      differences,
      [
        "The routes registered per prefix are not the pinned ones:",
        ...differences.map((line) => `  ${line}`),
        "A route added or removed on purpose changes one line of `ROUTES_BY_PREFIX`.",
        "A prefix the pin does not know, holding a copy of another's routes, is a plugin registered twice.",
      ].join("\n"),
    ).toEqual([]);
  });

  it("registers no route plugin under two prefixes (T70.0 AC6)", () => {
    const duplicates = duplicatedPlugins(recorded.routes).map(
      ({ prefixes: [a, b], shared }) =>
        `${JSON.stringify(a)} and ${JSON.stringify(b)} serve ${shared.length} of the same ` +
        "routes: one route plugin registered under two prefixes. The copy is whichever " +
        "`ROUTES_BY_PREFIX` does not know.",
    );
    expect(duplicates).toEqual([]);
  });

  it("counts every declared route once", () => {
    // The pin's sum is the app's declared-route count, so a route cannot fall
    // between two prefixes unseen.
    const pinned = Object.values(ROUTES_BY_PREFIX).reduce((a, b) => a + b, 0);
    expect(declaredRoutes(recorded.routes)).toHaveLength(pinned);
  });
});

describe("routes per module (M70 T70.4 AC5)", () => {
  it("registers what the pin says for each unit", async () => {
    const { groupOfRoute } = await import("../../src/modules/compose.js");
    const observed = routesByOwner(recorded.routes, (route) => groupOfRoute(route)?.unit.id);
    const differences = routeCountDifferences(ROUTES_BY_MODULE, observed, "module");
    expect(
      differences,
      [
        "The routes each unit declares are not the pinned ones:",
        ...differences.map((line) => `  ${line}`),
        "A route added or removed on purpose changes one line of `ROUTES_BY_MODULE`, and the",
        "same route's line of `ROUTES_BY_PREFIX`. A route that moved module changes two here.",
      ].join("\n"),
    ).toEqual([]);
  });

  it("counts the same routes as the prefix pin", () => {
    const byModule = Object.values(ROUTES_BY_MODULE).reduce((a, b) => a + b, 0);
    const byPrefix = Object.values(ROUTES_BY_PREFIX).reduce((a, b) => a + b, 0);
    expect(byModule).toBe(byPrefix);
  });
});

// ── The messages, driven by hand ────────────────────────────────────────────

describe("what a failure says", () => {
  const pin: PairPin = {
    pinnedOn: "2026-01-01",
    pairs: 10,
    ceiling: 12,
    members: { ErrorResponse: 8, Order: 2 },
  };

  it("names the observed count against the pin, and what moved per schema (AC2)", () => {
    const message = pairCeilingFailure(
      { pairs: 480, builds: 20, members: { ErrorResponse: 20, Order: 20, Cart: 440 } },
      pin,
    );
    expect(message).toContain("handed 480 (route, shared schema) pairs");
    expect(message).toContain("against a pin of 12 (10 on 2026-01-01, plus headroom)");
    expect(message).toContain("Cart: 0 → 440 (+440)");
    expect(message).toContain("ErrorResponse: 8 → 20 (+12)");
    expect(message).toContain("buildSerializer");
  });

  it("stays quiet at or under the ceiling, and shows a swap between members when it is not", () => {
    expect(pairCeilingFailure({ pairs: 12, builds: 4, members: {} }, pin)).toBeNull();
    // Same total as a legitimate change, different members: the swap shows.
    const swapped = pairCeilingFailure(
      { pairs: 13, builds: 4, members: { ErrorResponse: 1, Order: 12 } },
      pin,
    );
    expect(swapped).toContain("ErrorResponse: 8 → 1 (-7)");
    expect(swapped).toContain("Order: 2 → 12 (+10)");
  });

  const route = (method: string, url: string, prefix: string, summary: string): RecordedRoute => ({
    method,
    url,
    prefix,
    schema: { summary },
  });
  const orders = [
    route("GET", "/admin/orders/", "/admin/orders", "List orders"),
    route("HEAD", "/admin/orders/", "/admin/orders", "List orders"),
    route("GET", "/admin/orders/:id", "/admin/orders", "Get an order"),
    route("POST", "/admin/orders/:id/cancel", "/admin/orders", "Cancel an order"),
  ];

  it("names the prefix of a plugin registered a second time under another prefix (AC6)", () => {
    const twice = [
      ...orders,
      ...orders.map((r) => ({
        ...r,
        url: r.url.replace("/admin/orders", "/admin/admin/orders"),
        prefix: "/admin/admin/orders",
      })),
    ];
    expect(duplicatedPlugins(twice)).toEqual([
      {
        prefixes: ["/admin/admin/orders", "/admin/orders"],
        shared: [
          "GET / — List orders",
          "GET /:id — Get an order",
          "POST /:id/cancel — Cancel an order",
        ],
      },
    ]);
    expect(routeCountDifferences(routesByPrefix(orders), routesByPrefix(twice))).toEqual([
      '"/admin/admin/orders": 3 routes under a prefix the pin does not know',
    ]);
  });

  it("does not mistake one route mounted in two plugins for a plugin registered twice", () => {
    // The live shape: `/me/cases` and `/admin/cases` each serve the same
    // document download, written once and mounted in both.
    const download = "Download a case document";
    const routes = [
      route("GET", "/me/cases/", "/me/cases", "List my cases"),
      route("GET", "/me/cases/:id/documents/:docId/download", "/me/cases", download),
      route("GET", "/admin/cases/", "/admin/cases", "List cases"),
      route("GET", "/admin/cases/:id/documents/:docId/download", "/admin/cases", download),
    ];
    expect(duplicatedPlugins(routes)).toEqual([]);
  });

  it("names a changed count and a vanished prefix", () => {
    expect(routeCountDifferences({ "/cart": 10, "/s": 2 }, { "/cart": 11 })).toEqual([
      '"/cart": pinned at 10, now 11 (+1)',
      '"/s": pinned at 2, and nothing is registered under it now',
    ]);
  });

  it("counts routes by the unit that declared them, a HEAD twin never, and names a new module", () => {
    const routes = [
      { method: "GET", url: "/cart", owner: "commerce" },
      { method: "HEAD", url: "/cart", owner: "commerce" },
      { method: "POST", url: "/cart/lines", owner: "commerce" },
      { method: "GET", url: "/docs", owner: undefined },
      { method: "GET", url: "/probe", owner: "fixture" },
    ];
    const observed = routesByOwner(routes, (route) => (route as (typeof routes)[number]).owner);
    expect(observed).toEqual({ "(plugin)": 1, commerce: 2, fixture: 1 });
    expect(routeCountDifferences({ "(plugin)": 1, commerce: 2 }, observed, "module")).toEqual([
      '"fixture": 1 routes under a module the pin does not know',
    ]);
  });
});
