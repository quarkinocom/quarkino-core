import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { BUNDLES } from "../../../scripts/endpoint-inventory/bundle-map.js";
import { resolveBundles, sizeWarnings } from "../../../scripts/endpoint-inventory/bundles.js";
import { extractEndpoints, type OpenApiSpec } from "../../../scripts/endpoint-inventory/lib.js";

/**
 * Bundle coverage against the live surface (M30 T30.7, AC1).
 *
 * `npm run gen:bundles -- --check` runs the same rules in CI, but a check that
 * only lives in a script is one someone skips locally and discovers in a
 * pipeline. Here it is part of the gate: add an endpoint without giving it a
 * bundle and this fails, naming it, on the commit that added it.
 */
const mockQueues = vi.hoisted(() => ({
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../../src/app.js");

describe("M30 bundle map covers the whole surface", () => {
  let app: FastifyInstance;
  let result: ReturnType<typeof resolveBundles>;
  let endpointCount: number;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
    const rows = extractEndpoints(app.swagger() as unknown as OpenApiSpec);
    endpointCount = rows.length;
    result = resolveBundles(rows, BUNDLES);
  });

  afterAll(async () => {
    await app?.close();
  });

  it("assigns every endpoint to a bundle", () => {
    expect(result.orphans, `unassigned endpoints:\n  ${result.orphans.join("\n  ")}`).toEqual([]);
  });

  it("assigns no endpoint to two bundles", () => {
    const described = result.duplicates.map((d) => `${d.id} → ${d.bundles.join(", ")}`);
    expect(result.duplicates, `double-claimed:\n  ${described.join("\n  ")}`).toEqual([]);
  });

  it("accounts for every endpoint exactly once across the bundles", () => {
    const assigned = result.assignments.reduce((sum, a) => sum + a.endpoints.length, 0);
    expect(assigned).toBe(endpointCount);
  });

  it("keeps every bundle inside the ten-endpoint cap", () => {
    const over = sizeWarnings(result.assignments).filter((w) => w.includes("over the cap"));
    expect(over).toEqual([]);
  });

  it("keeps the under-floor bundles to the ones that earn it", () => {
    // Under-sized is a warning, not an error, and the list is PINNED so a
    // third one is a decision rather than a drift.
    //
    // T30.22 — the three signed machine webhooks share no scenario class with
    // anything else, and padding them would make a worse unit of work.
    //
    // T30.69 — support sessions (M34 T34.1). Two endpoints that straddle two
    // areas on purpose: starting one is an admin act and ending one cannot be,
    // because an impersonated session cannot reach /admin. It is the
    // highest-risk surface in M34, and padding it with unrelated auth endpoints
    // would bury that rather than test it. T34.1c and T34.1d add to it.
    //
    // T30.70 — the right of access (#547). Asking for a copy of everything held
    // about you, and finding out whether it is ready. Nothing else in this
    // codebase belongs beside those two, and it is appended as phase 3 rather
    // than cut into phase 2 because bundle ids are contiguous and
    // phase-ordered: inserting one would renumber every bundle after it and
    // desync the issues cut from them.
    const under = sizeWarnings(result.assignments).filter((w) => w.includes("under the floor"));
    expect(under.map((w) => w.split(":")[0]).sort()).toEqual([
      // Lexicographic, so the three-digit ids lead. Sorting numerically would
      // read better and would also mean this list stops matching the one the
      // reporter produces, which is the only property that matters here.
      // M44 T44.2b / T44.6d: the public engagement write and the public filter
      // discovery. Two endpoints, and not folded into T30.10 because that
      // bundle is the read contract — what the storefront RENDERS — while
      // these ask what a signed-in visitor may DO and what the list will TELL
      // an anonymous one about itself. Padding them with the read endpoints
      // would bury the per-type configuration, the account requirement, the
      // abuse budget and the audience boundary alike.
      "T30.115",
      // M50 T50.5a (#278): closing an order and reopening one. Three endpoints,
      // separate from T30.50 for the reason the four other carve-outs of that
      // bundle are separate — T30.50 is an order MOVING through its workflow,
      // and this is an order being declared finished with the period it belongs
      // to. Padding it with transition scenarios would bury the one property
      // that makes the boundary interesting: it is shut to editing and open to
      // money, and only testing the shut half reads as proof.
      "T30.130",
      // M50 T50.7 (#280): recording who received the goods. ONE endpoint, and
      // it is under the floor for a reason nobody chose — T30.50 is at the
      // ten-endpoint cap, so the alternatives were this bundle or a bundle that
      // cannot be finished. It earns its place on subject as well: every other
      // case in T30.50 is about the order, and these are about a third party's
      // name arriving on a record the customer can read.
      "T30.131",
      // M50 T50.8 (#229): the customer's order tracker. One endpoint, split out
      // of T30.21 on the T30.92 precedent that bundle already sets — T30.21
      // asks what a customer may DO with an order, and this asks what the shop
      // TELLS them about it. Its scenario class is almost entirely absence, and
      // padding it with cancellation and invoice cases would bury that.
      "T30.132",
      // M51 T51.2b (#341): a person's own notification preferences. Two
      // endpoints, and nothing in this codebase belongs beside them. The
      // obvious candidate is T30.86's `/me/preferences`, and folding them
      // together would be wrong twice over: that bundle is M34's flat bag of
      // global booleans and this is a group x channel matrix over a closed
      // vocabulary, and the two route files would then be claimed by one lane
      // while being edited by two. Appended as phase 3 rather than cut into
      // phase 2, because bundle ids are contiguous and phase-ordered.
      "T30.135",
      // M51 T51.4c (#342, D51.3): the open pixel and the click redirector. Two
      // endpoints, and neither returns JSON — one is an image and the other a
      // 302 — so they share no scenario with any bundle of JSON surfaces. They
      // are here rather than folded into T30.135 because that one is a person's
      // own authenticated settings and these are public and unauthenticated:
      // the questions to ask them have nothing in common beyond the word
      // "notification".
      "T30.136",
      // M68 T68.2 (#678): the refund-attempt desk. Two endpoints, and the pair
      // is the unit — the queue exists so the resolution can be REACHED, and
      // testing either without the other tests nothing an operator does. There
      // is no candidate to fold it into: T30.50 is an order moving through its
      // workflow and is at the ten-endpoint cap besides, and this is neither an
      // order nor a movement but a decision about money that already left,
      // taken by a person on evidence the system does not have. Its scenario
      // class is the DIFFERENCE between what a gateway said and what somebody
      // established, which every order-transition case beside it would bury.
      "T30.150",
      // M61 T61.1 (#451): the translation memory's two reads. Under the floor
      // because the resource's WRITE paths are deliberately not endpoints —
      // units enter by approval, never by paste — so two GETs are the whole
      // surface. The neighbouring candidate is T30.63's i18n workbench, and
      // folding in would put a second lane inside a file that bundle already
      // claims, and would bury the two scenario classes that matter here:
      // the tenancy of a tenant's own vocabulary, and savings figures that
      // stay frozen at their serve-day price.
      "T30.165",
      // M61 T61.6 (#454): estimate, start, read — three endpoints whose ORDER
      // is the design, and whose scenario class (spend visibility in a system
      // with no hard ceiling) nothing else shares. The candidate is T30.84's
      // single translate, and folding in would mix a per-entry EGRESS surface
      // with a selection-level money decision — and put this lane inside a
      // bundle another task already owns.
      "T30.167",
      // M61 T61.7 (#453): the review queue, the sheet, and the two verbs. Its
      // scenario class is AUTHORITY — a grant no content.* wildcard reaches,
      // asserted in both directions — and no bundle of ordinary content
      // editing shares it. Folding into T30.63's workbench would put this
      // lane inside a file that bundle claims, and bury the one question
      // these four endpoints exist to answer: who may make machine text canon.
      "T30.168",
      // M62b T62.7 (#8): the first-run tour and the step it records. Two
      // endpoints, and no bundle to fold them into \u2014 the `/me` surface is
      // already carved by SUBJECT (preferences, memberships, orders), and a
      // tour belongs to none of them. Its scenario class is a contract across
      // TIME: the tour is edited after people have walked it, and progress has
      // to survive that. Padding it with account endpoints would bury the one
      // property worth proving.
      "T30.170",
      // M62b T62.8 (#1): the buyer's library. Two endpoints, and they belong
      // together for the reason they belong nowhere else — a list and the
      // capability mint behind it, whose whole interest is that one is a plain
      // read and the other is not. Folding them into an order bundle would
      // separate them from each other and put a mint among transitions.
      "T30.171",
      // M60 T60.3/T60.4 (#202, #203): the grant and the confirm. Two endpoints,
      // and the pair is the unit — a grant nobody redeems is an object nobody
      // asked for, and testing either alone tests half a handshake. The
      // candidate is T30.37, the media library, and folding in would be wrong
      // on both counts this list cares about: that bundle is about bytes
      // travelling THROUGH this server and being processed, and these are about
      // a capability that is minted here and spent somewhere else — and it
      // would put this lane inside a route file that bundle already claims.
      "T30.175",
      // M60 T60.7 (#50): the in-process upload endpoint. ONE endpoint, and it
      // cannot be folded anywhere. Its neighbours by tag are T30.13's cacheable
      // public READS; its neighbour by subject is T30.175, whose question is
      // who may MINT a capability, where this one's is what a holder of one may
      // do with it — and those are opposite questions with opposite actors
      // (T30.175's caller is an authenticated operator, this one's is an
      // anonymous browser holding a signed policy). Folding either way would
      // also put this lane inside a route file another bundle claims, which
      // `endpoint-bundles.test.ts` refuses outright.
      "T30.176",
      // M52 T52.6 (#717): the public read of a curated rail. ONE endpoint, and
      // the alternative was folding it into T30.180 — the admin surface for the
      // same resource — which would have put two lanes in one bundle and, worse,
      // buried the only scenario class this endpoint has. T30.180 fails by
      // letting the wrong operator write; this fails by DESCRIBING what it
      // refused to show, in a total, in a gap or in a status code. Those are not
      // variations on one question, and a bundle that asked both would ask the
      // second one last.
      "T30.181",
      // M59 T59.2 / T59.4 (#399, #402): the report drill-through and the period
      // annotations. FOUR endpoints, and they are their own bundle because
      // T30.45 — which claims `/admin/reports` by prefix — is at the
      // ten-endpoint cap without them. They earn the split on subject too:
      // T30.45 is about figures computed from order SNAPSHOTS, and these four
      // are about the figures being TRUSTED — a drill-through that refuses
      // rather than contradict the cell it was opened from, and a note saying
      // what a number meant, behind the same permission as the number.
      "T30.190",
      // M64 T64.2 (#171): the support-visit review. TWO endpoints, and they
      // could not join the bundle whose AREA they carry — T30.64 is at the cap
      // without them. They earn the split on subject as well, which is the test
      // that matters: T30.64 is "the back office's read-only observability
      // surfaces" in general, and these two make one specific claim about one
      // specific thing — that a visit is the unit, and that an empty list means
      // no action was RECORDED rather than that nothing happened. Padding that
      // with newsletter subscribers and global search would bury it.
      "T30.200",
      // M65 T65.5 (#503): the outbound link check. THREE endpoints, and the cap
      // is what forced the split rather than the floor — folding them into
      // T30.100 would have taken it to twelve. It earns the split on subject
      // too: T30.100 is "404s coming in and the redirects they become", and
      // this is the only surface in the system that makes this server connect
      // to an address somebody outside chose. Server-side request forgery is a
      // different scenario class, and padding it into a redirect bundle would
      // bury the one thing about it worth reviewing.
      "T30.201",
      // M66 T66.4 (#433): a visitor's saved searches. FOUR endpoints, and its
      // own bundle rather than part of an account one because the scenario
      // class is different in kind: every other /me surface is about what this
      // person HAS, and this is the only one that stores a question and
      // answers it later. The review is about the gap between those two
      // moments, which nothing else in /me has.
      "T30.202",
      // \u{1F534} T30.203 (#1086): the four endpoints that complete or abandon a
      // change to a sign-in identifier. SPLIT OUT of T30.17 rather than added
      // anywhere, because giving the phone the email's two-phase shape put that
      // bundle at twelve \u2014 two over the cap \u2014 and the honest cut was the one
      // along the rule: these four are a single sentence seen twice (nothing
      // moves until the secret sent to the new identifier comes back, and a
      // taken one answers exactly as a free one), while the rest of T30.17 is a
      // person filling in a form. Four rather than five is the price of cutting
      // where the meaning is instead of where the count is; the alternative was
      // padding it back with `/me/preferences`, which shares no scenario class
      // with either half. Numbered at the END rather than as a "T30.17b": the
      // ids are contiguous integers the issues are cut from, and the generator
      // refuses anything else — so a bundle that belongs beside T30.17 by
      // subject still has to be appended by number.
      "T30.203",
      // #1279: the operator membership grant, THREE endpoints. Its own bundle
      // because its scenario class is separation of powers — whoever edits the
      // price list must not give a membership away — which T30.120 (the plans:
      // declaration integrity) is at odds with, and appended by number like
      // T30.203.
      "T30.204",
      // #1330: the one-click way out of marketing, ONE endpoint. It is the whole
      // of its surface: a token-only public link whose scenarios are about what
      // the token may do, and the tracking bundle beside it is about answering
      // nothing, which is the opposite promise.
      "T30.207",
      // T30.211 (the real-time transports) left this list with M81 T81.4: the
      // probe and the operator's view made it six endpoints.
      // T30.213 (the purchase history) left this list with #222: the count of
      // the deposits its filters match made it five endpoints.
      // M81 T81.11: the hand-off door and a person's own identities. THREE
      // endpoints, because the bundles they could join are other lanes' and
      // ask other questions: the auth bundle is the doors a person knocks on
      // with something they know or hold, and the profile bundle is at its
      // cap. These three are one subject, a person as another system knows
      // them.
      "T30.214",
      // M81 T81.12: an operator's merge of two accounts. ONE endpoint, because
      // the bundle it would join by its area, T30.56, is at the ten-endpoint
      // cap, and because it is the one act on an account that is never undone:
      // its scenarios are about what a refusal left unwritten, which no other
      // endpoint of the customer record asks.
      "T30.215",
      // M81 T81.14: a customer's own password. THREE endpoints, because the
      // bundle they would join by their area, T30.16, is at the ten-endpoint
      // cap and asks what a person can see and revoke. These three ask what
      // proves a person before a way into the account is added or taken away.
      "T30.218",
      // M59 T59.2 / T59.4 (#399, #402): the report drill-through and the period
      // annotations. FOUR endpoints, and they are their own bundle because
      // T30.45 — which claims `/admin/reports` by prefix — is at the
      // ten-endpoint cap without them. They earn the split on subject too:
      // T30.45 is about figures computed from order SNAPSHOTS, and these four
      // are about the figures being TRUSTED — a drill-through that refuses
      // rather than contradict the cell it was opened from, and a note saying
      // what a number meant, behind the same permission as the number.
      "T30.22",
      // #1470 D3: the library's alt text, title, caption and folder, and the
      // list of folders. Two endpoints that are the media bundle's own subject
      // (T30.37) in a different shape: T30.37 is bytes in and a resource out,
      // and these never touch a byte. Appended as phase 3 for the reason
      // T30.70 gives.
      "T30.222",
      // #1470 D1: invoices and credit notes at the desk. Four endpoints whose
      // subject is a record with no organisation of its own, and the work a
      // request may start for it; T30.50's orders are at the cap and the
      // customer's documents (T30.21) are a different actor's view.
      "T30.223",
      // #1470 D2: the delivery log. Two endpoints, read only, whose subject is
      // what an outbox must not give back; T30.8x's channel and event routes are
      // configuration, and this is a record of what was sent.
      "T30.224",
      // #1470 D15: one audit entry by id. One endpoint, beside the list it is the
      // other half of; T30.64's file is the list and its append-only proof.
      "T30.225",
      // #1470 D8: every customer's memberships in one list. One endpoint, the
      // other half of what T30.1xx's per-customer list and grant already cover.
      "T30.226",
      // #1470 D10: the privacy requests list. One read-only endpoint, no sibling.
      "T30.227",
      // #129: three reads by id, one per resource of three bundles that are full or beside it.
      "T30.229",
      // #20 (1470 D7): one subscriber by id. One endpoint, beside the list that T30.64 owns at the
      // ten-endpoint cap, and its route file is claimed there.
      "T30.230",
      "T30.233",
      "T30.234",
      // #20 D14 (D-012 D): the instance's languages. Three endpoints on the i18n route file, whose
      // bundle T30.63 is the workbench's; these ask whether a pair of settings is ever half written.
      "T30.235",
      // Division packs: the public place tree's three reads (children, search, one place). Not
      // in T30.8, which is at the cap of ten, and its scenario class (a picker that offers only
      // what the address check accepts) is shared with nothing else there.
      "T30.236",
      // Division packs: listing them, one by key, install and uninstall. Four endpoints with a
      // scenario class of their own (an operator's edit outlives the data's next version), and
      // nothing beside them in the place tree's bundle shares it.
      "T30.237",
      // #20 D14 (D-012 C): the system's messages, overridden. Four endpoints on the same
      // i18n route file; they ask whether a sentence can lose the data it carries.
      "T30.239",
      // #222: the terms of every vocabulary. One endpoint: T30.34, the
      // vocabularies' own bundle, is at the ten-endpoint cap.
      "T30.244",
      // #222: the actions the audit log can hold. One endpoint: T30.64, the log's own
      // bundle, is at the ten-endpoint cap.
      "T30.245",
      // An account made by a phone number: the step-up's phone code (T30.16 is at the cap)
      // and its own back-in-stock requests. Three endpoints that ask one thing, whether the
      // session alone decides whose they are.
      "T30.246",
      // #222, D-013: the people of an organisation. Two endpoints, a door of their own.
      "T30.248",
      // What goes with a basket. One endpoint: T30.12, the cart's own bundle, is at
      // the ten-endpoint cap, and this one is a read about the shop's other
      // products rather than about the basket's lines.
      "T30.251",
      // #348: the deliveries of a range of days. ONE endpoint, out of T30.50
      // because that one is at the cap, and on its subject: a day and whoever
      // waits on it, not an order moving through its workflow.
      "T30.261",
      "T30.262",
      "T30.263",
      "T30.69",
      "T30.70",
      // M37 T37.1c: one polymorphic history route. Its scenario class is six
      // target types against one handler, not six handlers.
      "T30.74",
      // M37 T37.2: the timeline read and the confirmation. Nothing else in the
      // codebase belongs beside them.
      "T30.75",
      // M37 T37.5b: the retention report — one endpoint, and a report rather
      // than a list view.
      "T30.78",
      // M46 T46.3c: minting a preview link and revoking one. Two endpoints, and
      // padding them with unrelated entry endpoints would bury the thing they
      // exist to test — a credential that travels by itself, and whether taking
      // it back actually works.
      "T30.81",
      // M45 T45.1/T45.2: duplication and machine translation. Three endpoints,
      // and their scenario class is DERIVATION — what a copy silently drops,
      // and what leaves the system to a vendor. Padding them with the entries
      // bundle's publication-state scenarios would bury exactly that.
      "T30.83",
      // M39 T39.1j: the edit surface on an order that already exists. Four
      // endpoints, and padding them with the workflow ones next door would bury
      // what they exist to test — an edit to a SETTLED financial record, and
      // what it must never do on its own.
      "T30.89",
      // M40 T40.2e/T40.3a: the customer's own fiscal documents. ONE endpoint,
      // and it is here rather than folded into T30.21 because its scenario
      // class is different in kind — T30.21 asks what a customer may DO with an
      // order, this asks whether a document still says what it said, which is
      // exercised by mutating the settings, the rates and the catalogue and
      // re-reading. Padding it with the order endpoints would bury exactly that.
      "T30.92",
      // M41 T41.2a: appending a fallback to a route, removing one, reordering
      // the list. Three endpoints, and they are their own bundle because the
      // one next door (T30.60) was written for the nine it names and is at the
      // cap — adding these would take it to twelve. Their scenario class is
      // ORDER, which the template and toggle endpoints do not share: what the
      // list means, and whether two operators reordering at once can leave it
      // inconsistent.
      "T30.95",
    ]);
  });
});
