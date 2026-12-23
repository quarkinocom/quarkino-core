import { describe, expect, it } from "vitest";
import { BUNDLES } from "../../scripts/endpoint-inventory/bundle-map.js";
import {
  BUNDLE_SECTION_END,
  BUNDLE_SECTION_START,
  crossLaneRouteCollisions,
  renderBundleSections,
  resolveBundles,
  sizeWarnings,
  spliceBundleSections,
  validateBundleDefs,
  type BundleDef,
} from "../../scripts/endpoint-inventory/bundles.js";
import type { EndpointRow } from "../../scripts/endpoint-inventory/lib.js";

/**
 * The bundle map's rules (M30 T30.7).
 *
 * Two halves: the resolver's behaviour against stub rows, and the real map
 * checked against those rules. The coverage half — "every endpoint of the live
 * surface is in exactly one bundle" — needs the OpenAPI document and lives in
 * `test/endpoint/_meta/bundle-map.test.ts`.
 */
const row = (over: Partial<EndpointRow> & { id: string }): EndpointRow => ({
  method: "GET",
  path: over.id.split(" ")[1] ?? "/",
  area: "cart",
  auth: "public",
  featureFlag: "?",
  rateLimitTier: "authenticated-read",
  tier: 1,
  ...over,
});

const bundle = (over: Partial<BundleDef> & { id: string }): BundleDef => ({
  title: "A bundle",
  lane: "L1",
  phase: 1,
  effort: "M",
  areas: ["cart"],
  routes: ["src/routes/cart/cart.routes.ts"],
  focus: "Because.",
  extraAcs: ["Something specific."],
  ...over,
});

describe("bundle resolution", () => {
  it("assigns an endpoint to the bundle whose area claims it", () => {
    const rows = [
      row({ id: "GET /cart/", area: "cart" }),
      row({ id: "GET /search/", area: "search" }),
    ];
    const bundles = [
      bundle({ id: "T30.1", areas: ["cart"] }),
      bundle({ id: "T30.2", areas: ["search"] }),
    ];

    const { assignments, orphans, duplicates } = resolveBundles(rows, bundles);

    expect(orphans).toEqual([]);
    expect(duplicates).toEqual([]);
    expect(assignments[0]?.endpoints.map((e) => e.id)).toEqual(["GET /cart/"]);
    expect(assignments[1]?.endpoints.map((e) => e.id)).toEqual(["GET /search/"]);
  });

  it("reports an endpoint no bundle claims rather than dropping it", () => {
    const rows = [row({ id: "GET /brand-new/", area: "brand-new" })];
    const { orphans } = resolveBundles(rows, [bundle({ id: "T30.1" })]);
    expect(orphans).toEqual(["GET /brand-new/"]);
  });

  it("reports an endpoint two area rules both claim", () => {
    const rows = [row({ id: "GET /cart/", area: "cart" })];
    const { duplicates } = resolveBundles(rows, [
      bundle({ id: "T30.1", areas: ["cart"] }),
      bundle({ id: "T30.2", areas: ["cart"] }),
    ]);
    expect(duplicates).toEqual([{ id: "GET /cart/", bundles: ["T30.1", "T30.2"] }]);
  });

  it("splits one area by path prefix", () => {
    const rows = [
      row({ id: "GET /me/security/2fa", area: "sec", path: "/me/security/2fa" }),
      row({ id: "GET /me/security/sessions", area: "sec", path: "/me/security/sessions" }),
    ];
    const bundles = [
      bundle({ id: "T30.1", areas: ["sec"], include: ["/me/security/2fa"] }),
      bundle({ id: "T30.2", areas: ["sec"], exclude: ["/me/security/2fa"] }),
    ];

    const { assignments, orphans, duplicates } = resolveBundles(rows, bundles);

    expect([orphans, duplicates]).toEqual([[], []]);
    expect(assignments[0]?.endpoints.map((e) => e.id)).toEqual(["GET /me/security/2fa"]);
    expect(assignments[1]?.endpoints.map((e) => e.id)).toEqual(["GET /me/security/sessions"]);
  });

  it("matches prefixes on segment boundaries, so /me does not claim /media", () => {
    const rows = [row({ id: "GET /media/x", area: "a", path: "/media/x" })];
    const { orphans } = resolveBundles(rows, [
      bundle({ id: "T30.1", areas: ["a"], include: ["/me"] }),
    ]);
    expect(orphans).toEqual(["GET /media/x"]);
  });

  it("lets an explicit id claim override an area rule", () => {
    const rows = [row({ id: "GET /settings/", area: "settings", path: "/settings/" })];
    const bundles = [
      bundle({ id: "T30.1", areas: ["settings"] }),
      bundle({ id: "T30.2", areas: ["health"], ids: ["GET /settings/"] }),
    ];

    const { assignments, duplicates } = resolveBundles(rows, bundles);

    expect(duplicates).toEqual([]);
    expect(assignments[0]?.endpoints).toEqual([]);
    expect(assignments[1]?.endpoints.map((e) => e.id)).toEqual(["GET /settings/"]);
  });

  it("still reports a conflict when two bundles claim the same id explicitly", () => {
    const rows = [row({ id: "GET /cart/", area: "cart" })];
    const { duplicates } = resolveBundles(rows, [
      bundle({ id: "T30.1", areas: [], ids: ["GET /cart/"] }),
      bundle({ id: "T30.2", areas: [], ids: ["GET /cart/"] }),
    ]);
    expect(duplicates).toEqual([{ id: "GET /cart/", bundles: ["T30.1", "T30.2"] }]);
  });
});

describe("lane collisions", () => {
  it("ignores a route file shared by bundles in the same lane", () => {
    const collisions = crossLaneRouteCollisions([
      bundle({ id: "T30.1", lane: "L5", routes: ["src/routes/admin/content-entries.routes.ts"] }),
      bundle({ id: "T30.2", lane: "L5", routes: ["src/routes/admin/content-entries.routes.ts"] }),
    ]);
    expect(collisions).toEqual([]);
  });

  it("reports a route file claimed by two different lanes", () => {
    const collisions = crossLaneRouteCollisions([
      bundle({ id: "T30.1", lane: "L5", routes: ["src/routes/admin/shared.routes.ts"] }),
      bundle({ id: "T30.2", lane: "L6", routes: ["src/routes/admin/shared.routes.ts"] }),
    ]);
    expect(collisions).toEqual([
      {
        route: "src/routes/admin/shared.routes.ts",
        bundles: ["T30.1", "T30.2"],
        lanes: ["L5", "L6"],
      },
    ]);
  });
});

describe("bundle definition validation", () => {
  it("rejects a bundle with no route file, no focus or no specific criterion", () => {
    const problems = validateBundleDefs([
      bundle({ id: "T30.1", routes: [], focus: "  ", extraAcs: [] }),
    ]);
    expect(problems).toEqual([
      "T30.1: declares no route file",
      "T30.1: needs at least one bundle-specific acceptance criterion",
      "T30.1: needs a focus sentence",
    ]);
  });

  it("rejects a duplicate bundle id", () => {
    const problems = validateBundleDefs([bundle({ id: "T30.1" }), bundle({ id: "T30.1" })]);
    expect(problems).toContain("T30.1: duplicate bundle id");
  });

  it("flags an over-sized bundle as an error and an under-sized one as a note", () => {
    const big = Array.from({ length: 11 }, (_, i) => row({ id: `GET /a/${i}` }));
    const small = [row({ id: "GET /b/1" })];
    const notes = sizeWarnings([
      { bundle: bundle({ id: "T30.1" }), endpoints: big },
      { bundle: bundle({ id: "T30.2" }), endpoints: small },
    ]);
    expect(notes[0]).toContain("over the cap");
    expect(notes[1]).toContain("under the floor");
  });
});

describe("rendering", () => {
  it("replaces only the generated block, leaving the rest of the document alone", () => {
    const doc = `before\n${BUNDLE_SECTION_START}\nold\n${BUNDLE_SECTION_END}\nafter\n`;
    const next = spliceBundleSections(doc, `${BUNDLE_SECTION_START}\nnew\n${BUNDLE_SECTION_END}`);
    expect(next).toBe(`before\n${BUNDLE_SECTION_START}\nnew\n${BUNDLE_SECTION_END}\nafter\n`);
  });

  it("refuses a document with no markers rather than appending blindly", () => {
    expect(() => spliceBundleSections("no markers here", "block")).toThrow(/no generated-bundle/);
  });

  const noWork = { documented: new Set<string>(), byPath: new Map() };

  it("renders the endpoint checklist and the bundle-specific criteria", () => {
    const block = renderBundleSections(
      [
        {
          bundle: bundle({ id: "T30.1", title: "Cart", extraAcs: ["Totals are recomputed."] }),
          endpoints: [row({ id: "GET /cart/" })],
        },
      ],
      noWork,
    );
    expect(block).toContain("### T30.1 — Cart");
    expect(block).toContain("- [ ] `GET /cart/`");
    expect(block).toContain("1. Totals are recomputed.");
    expect(block).toContain("L1 public-read");
  });

  /**
   * 🔴 The `Current state` line is derived (2026-09-09).
   *
   * It used to be a constant sentence claiming nothing was tested — true the
   * day the map was cut, still printed nine milestones later, and acted on by
   * T30.8, which nearly re-tested three already-covered endpoints. These two
   * cases pin that the same bundle now reads differently depending on what the
   * suite actually holds.
   */
  const cartBundle = {
    bundle: bundle({ id: "T30.1", title: "Cart" }),
    endpoints: [
      row({ id: "GET /cart/", path: "/cart/" }),
      row({ id: "POST /cart/lines", path: "/cart/lines" }),
    ],
  };

  it("says so plainly when nothing in the suite reaches the bundle", () => {
    const block = renderBundleSections([cartBundle], noWork);
    expect(block).toContain("No test file in the suite reaches any of them");
    expect(block).not.toContain("read those before writing new files");
  });

  it("counts what exists, and tells the reader to go and read it", () => {
    const block = renderBundleSections([cartBundle], {
      documented: new Set(["GET /cart/"]),
      byPath: new Map([
        ["/cart/", { endpointTests: ["test/endpoint/cart/cart.test.ts"], otherTests: [] }],
      ]),
    });
    expect(block).toContain("1 of them already have a scenario document");
    expect(block).toContain("1 already reached by a test under `test/endpoint/`");
    expect(block).toContain("1 reached by nothing");
    expect(block).toContain("read those before writing new files");
    expect(block).not.toContain("none of which has a scenario document");
  });
});

describe("the real bundle map", () => {
  it("is structurally valid", () => {
    expect(validateBundleDefs(BUNDLES)).toEqual([]);
  });

  it("has no route file claimed by two lanes", () => {
    expect(crossLaneRouteCollisions(BUNDLES)).toEqual([]);
  });

  /**
   * Ids another lane has claimed but whose bundles are not on this branch yet.
   *
   * Bundle ids are counted forward from the highest on `main`, so two lanes
   * finishing in the same round land on the same numbers — it has happened
   * three times on this programme and is invisible from inside a lane. When the
   * coordinator arbitrates, the later lane renumbers, and its branch is then
   * left with a HOLE where the winner's ids will be.
   *
   * Reserving them keeps contiguity meaningful in the meantime instead of
   * switching the check off. The reservation is self-cleaning: the moment the
   * other lane merges and the id exists, the assertion below fails and the
   * entry has to be removed. A reservation that outlives its merge is a
   * reservation nobody notices, which is the failure this list would otherwise
   * become.
   */
  // Empty, and kept rather than deleted: this is the mechanism, not the data.
  //
  // While parallel lanes are in flight, a lane that claims ids the others cannot
  // yet see records them here so the contiguity check does not read the gap as a
  // numbering error. The entries are DELIBERATELY self-cleaning — the assertion
  // below fails the moment a reserved id actually exists, which is what forces
  // whoever merges to clear it instead of leaving a stale excuse behind.
  //
  // It did exactly that: 83 and 84 were reserved for M45 and removed here when
  // M45 landed. The next parallel round refills it.
  const RESERVED_BY_ANOTHER_LANE: Readonly<Record<number, string>> = {
    // The 2026-12-23 round (#20 D14 and its neighbours) reserved blocks by
    // session: helpdesk 241 upward, divisions 237–240, locales 250 upward.
    // Each entry goes when its bundle lands. (236, first given to helpdesk,
    // was the division packs' public place tree.)
    237: "divisions'.",
    238: "divisions'.",
    239: "divisions'.",
    240: "divisions'.",
    241: "helpdesk's.",
    242: "helpdesk's.",
    243: "helpdesk's.",
    244: "helpdesk's.",
    245: "helpdesk's.",
    246: "helpdesk's.",
    247: "helpdesk's.",
    248: "helpdesk's.",
    249: "helpdesk's.",
  };

  /**
   * Ids that will never exist, and why — the standing cost of block allocation.
   *
   * The 2026-08-31 round gave each lane a block of five up front (M40 from 90,
   * M41 from 95, M47 from 100) because the previous round collided three times:
   * every lane counted forward from the same baseline and could not see the
   * others. Blocks removed the collisions completely.
   *
   * The price is here. A lane that uses fewer ids than its block leaves the tail
   * empty for good, because renumbering a merged bundle would desync the issues
   * cut from it. M40 took three of five, M41 took two.
   *
   * This is deliberately NOT folded into RESERVED_BY_ANOTHER_LANE. That map means
   * "another lane holds this and will land it", and its entries are meant to be
   * deleted when they do. These are permanent, and calling them reserved would be
   * a lie that outlives the round which made it.
   */
  const SKIPPED_BY_BLOCK_ALLOCATION: Readonly<Record<number, string>> = {
    93: "M40's block, unused — the milestone needed three ids, not five.",
    94: "M40's block, unused.",
    97: "M41's block, unused — the milestone needed two ids, not five.",
    98: "M41's block, unused.",
    99: "M41's block, unused.",
    103: "M47's block, unused — the milestone needed three ids of 100–104.",
    104: "M47's block, unused.",
    // 105–109 were allocated to nobody: the 2026-09-01 round started its blocks
    // at 110 rather than at the contiguous 105. Recorded rather than tidied
    // away, because a gap with no explanation is the thing this list exists to
    // prevent, and renumbering the round to close it would desync the issues
    // already cut from its bundles.
    105: "Never allocated — the 2026-09-01 round began its blocks at 110.",
    106: "Never allocated — the 2026-09-01 round began its blocks at 110.",
    107: "Never allocated — the 2026-09-01 round began its blocks at 110.",
    108: "Never allocated — the 2026-09-01 round began its blocks at 110.",
    109: "Never allocated — the 2026-09-01 round began its blocks at 110.",
    // M48's block, unused — the milestone needed two ids, not five. T30.120 is
    // the admin plan surface and T30.121 the customer's own; there was no third
    // resource. Written LAST, once the real count was known, because a SKIPPED
    // entry is permanent and reusing one would give two bundles the same number
    // across the issues already cut from them.
    122: "M48's block, unused — the milestone needed two ids, not five.",
    123: "M48's block, unused.",
    124: "M48's block, unused.",
    // M50's block, unused — the milestone needed three ids of 130–134: 130 for
    // the accounting boundary, 131 for the handover and 132 for the customer's
    // tracker. Written LAST, once the count was real, on the M48 precedent
    // three entries below.
    133: "M50's block, unused — the milestone needed three ids of 130–134.",
    134: "M50's block, unused.",
    // M51's block, unused — the milestone needed TWO ids of 135–139. T30.135 is
    // the recipient's own preference surface and T30.136 the two public
    // tracking endpoints; everything else M51 added went onto bundles that
    // already existed, the receipt webhook onto T30.22. Written LAST, once the
    // count was real, on the M48 and M50 precedent above — and the first draft
    // of this entry said ONE and listed 136, which the assertion below caught
    // immediately. That is what it is for.
    137: "M51's block, unused — the milestone needed two ids of 135–139.",
    138: "M51's block, unused.",
    139: "M51's block, unused.",
    117: "M44's block, unused — the milestone needed two ids of 115–119.",
    118: "M44's block, unused.",
    119: "M44's block, unused.",
    // M43's tail block, unused — the milestone needed one id of 125–129. Moved
    // here from RESERVED_BY_ANOTHER_LANE once that lane landed: a reservation
    // whose lane has merged is no longer holding a gap open, it is a stale
    // excuse, and leaving it there is exactly what the self-cleaning assertion
    // exists to prevent.
    126: "M43's tail block, unused — the milestone needed one id of 125–129.",
    127: "M43's tail block, unused.",
    128: "M43's tail block, unused.",
    129: "M43's tail block, unused.",
    // M42's block, unused — the import half needed one id of 110–114. T30.110
    // is the export surface (!108) and T30.111 the import surface; the two
    // halves together are the whole milestone, so there is no third.
    112: "M42's block, unused — the import half needed one id of 110–114.",
    113: "M42's block, unused.",
    114: "M42's block, unused.",
    // M56's block, wholly unused — the milestone shipped its endpoints inside an
    // existing bundle rather than cutting a new one, so none of these five will
    // ever exist. Moved here from RESERVED_BY_ANOTHER_LANE when M56 merged.
    145: "M56's block, unused — the milestone cut no new bundle at all.",
    146: "M56's block, unused.",
    147: "M56's block, unused.",
    148: "M56's block, unused.",
    149: "M56's block, unused.",
    // M68's block, unused — the milestone needed one id of 150–154. Moved here
    // from RESERVED_BY_ANOTHER_LANE at the merge that landed it: the refund
    // desk is one resource, and its queue is not a separate unit of work from
    // its resolution, so there was never a second bundle to cut.
    151: "M68's block, unused — the milestone needed one id of 150–154.",
    152: "M68's block, unused.",
    153: "M68's block, unused.",
    154: "M68's block, unused.",
    // M55's block, unused — the milestone needed ONE id of 140–144. `T30.140`
    // is the coupon-rulebook admin surface (T55.4c), and it is the only new
    // surface the milestone has: trending went onto the EXISTING public content
    // list by D-5's decision, the price-history report is a declared report
    // rather than a route, and the sale window rides the cart and catalogue
    // reads that were already there. Written LAST, once the count was real, on
    // the M48/M50/M51 precedent above — the ONLY safe order, because a SKIPPED
    // entry is permanent and one written early against a predicted count would
    // give two bundles the same number across issues already cut from them.
    141: "M55's block, unused — the milestone needed one id of 140–144.",
    142: "M55's block, unused.",
    143: "M55's block, unused.",
    144: "M55's block, unused.",
    // M57's tail, recorded by M62a on the coordinator's instruction: M62a
    // lands first and has to explain the gap beneath its own block.
    158: "M57's block, unused — the milestone needed three ids of 155–159.",
    159: "M57's block, unused.",
    // M62a's block, wholly unused — the round beginning 2026-09-04 put M62a on
    // 160–164, and its one endpoint (the customer's document PDF) joined
    // T30.92, the bundle its sibling documents endpoint already lives in, on
    // the M56 precedent above. Written LAST, once the count was real: zero.
    160: "M62a's block, unused — the endpoint joined the existing T30.92.",
    161: "M62a's block, unused.",
    162: "M62a's block, unused.",
    163: "M62a's block, unused.",
    164: "M62a's block, unused.",
    // M61's tail, recorded by M62b: M61 has LANDED on main (its T30.165–168
    // are a few hundred lines up), and it used FOUR of 165–169. So 169 will
    // never exist. Retired from the reservation map at the merge that made the
    // reservation false rather than in a sweep afterwards — and nothing
    // forced it: the self-cleaning assertion fires when a reserved id EXISTS,
    // and this one never will, so the entry was simply false. This branch is
    // the first to need the gap explained, because its own block sits directly
    // above it.
    169: "M61's block, unused — the milestone needed four ids of 165–169.",
    // M62b's own tail. Written LAST, once the count was real rather than
    // predicted: the milestone held 170–174 and spent TWO — T30.170 (the
    // first-run tour) and T30.171 (the buyer's library). Its other three tasks
    // added no endpoint at all: T62.1 moved settings readers onto the overlay,
    // T62.4's redirect return joined the existing `checkout` area, and T62.6 is
    // a script.
    172: "M62b's block, unused — the milestone needed two ids of 170–174.",
    173: "M62b's block, unused.",
    174: "M62b's block, unused.",
    // M60's own tail. The block was 175–179 and the milestone cut TWO bundles —
    // T30.175 for the grant and the confirm, T30.176 for the in-process upload
    // endpoint — so 177–179 will never exist.
    //
    // Written by M60 itself rather than by the lane below it, which is the
    // exception to the M61 note above and the reason for it: M60 merges EARLY
    // in this round. The lanes still in flight carry
    // `177: "M60's block, in flight."` in RESERVED_BY_ANOTHER_LANE, whose own
    // contract is that its entries are DELETED when the lane lands — so they
    // will prune those lines on their rebase, correctly, and if this entry were
    // not already here the three ids would become gaps below the maximum with
    // no explanation on any branch that still knew the answer.
    177: "M60's block, unused — the milestone needed two ids of 175–179.",
    178: "M60's block, unused.",
    179: "M60's block, unused.",
    // M52's OWN tail. The block was 180–184 and this milestone claims T30.180
    // and T30.181, so 182–184 will never exist. Written here rather than left
    // to a later lane because of who can still answer: M54 and M59 currently
    // carry `182: "M52's block, in flight"` in RESERVED_BY_ANOTHER_LANE, and
    // that map's entries are DELETED when the lane lands — correctly. So the
    // moment this branch merges and they prune, 182–184 become gaps below the
    // maximum id with no branch left that knows why, and the contiguity check
    // fails on a later merge for a reason nobody can reconstruct.
    //
    // It is invisible today only because nothing on this branch numbers above
    // 181: a run that simply stops at 181 is contiguous. The invariant the two
    // maps need between them is that a lane's block is fully accounted for AT
    // THE MOMENT IT LANDS — spent ids exist, unspent ids are permanently
    // skipped here, and "reserved by another lane" is a claim only about blocks
    // that have not landed. Deleting the reservation is one half of that; this
    // is the half whose owner disappears with the branch.
    182: "M52's block, unused — the milestone needed two ids of 180–184.",
    183: "M52's block, unused.",
    184: "M52's block, unused.",
    // M54's block, three ids unused — the milestone needed TWO of 185–189.
    // T30.185 is the customer's own phone numbers and T30.186 the operator's
    // division tree; everything else M54 added went onto bundles that already
    // existed (the reference reads onto their own, the shipping-zone and coupon
    // changes onto theirs). Written LAST, once the count was real, on the
    // M48 / M50 / M51 precedent above.
    //
    // SKIPPED and not RESERVED, deliberately: these ids are spent for good the
    // moment this branch lands. A reservation means "another lane holds this and
    // will land it" and its entries are DELETED when they do — so recording them
    // there would leave three unexplained gaps below the maximum id the moment
    // the last lane of the round pruned its map, with no branch left that knew
    // the answer. The disjointness assertion below is built to catch exactly
    // that contradiction.
    187: "M54's block, unused — the milestone needed two ids of 185–189.",
    188: "M54's block, unused.",
    189: "M54's block, unused.",
    // M59's own block tail, written LAST and once the count was real: the
    // milestone is code-complete and spent ONE id of 190–194, the four new
    // report endpoints having gone into T30.190 together.
    //
    // It goes in the permanent map rather than being left as a gap because M59
    // merges LAST of round 8. Every lane beneath it leaves its own tail behind
    // as it lands and its reservation above is pruned — so by the final merge
    // this tail is the only unexplained gap left in the file, with no lane
    // behind it to notice. A gap above the highest claimed id breaks no
    // contiguity run, which is exactly why nothing would fail and exactly why
    // it has to be written down.
    191: "M59's block, unused — the milestone needed one id of 190–194.",
    192: "M59's block, unused.",
    193: "M59's block, unused.",
    194: "M59's block, unused.",
    // M58's block, four ids unused — the milestone needed ONE of 195–199, for
    // the five `/admin/field-sets` routes T58.4 added. Everything else M58
    // changed went onto endpoints that already had a bundle: conditional
    // visibility, field permission and computed fields all widened content
    // types, forms and spec keys rather than adding a surface.
    //
    // 191–194 above are why this block starts at 195 and not at 191. M59 spent
    // one id of its own block and wrote the other four here permanently, so
    // the ids are gone — reusing one would give two bundles the same number
    // across the issues already cut from them, which is the exact failure the
    // assertion below is for. It caught this: T30.191 was the obvious next id
    // by eye, and by eye is how it would have shipped.
    196: "M58's block, unused — the milestone needed one id of 195–199.",
    197: "M58's block, unused.",
    198: "M58's block, unused.",
    199: "M58's block, unused.",
  };

  it("numbers the bundles contiguously from T30.8", () => {
    const numbers = BUNDLES.map((b) => Number(b.id.slice("T30.".length)));
    expect(numbers[0]).toBe(8);

    const reserved = Object.keys(RESERVED_BY_ANOTHER_LANE).map(Number);
    // A reserved id that now EXISTS means the other lane landed and the entry
    // is stale. Fail loudly rather than quietly excusing a real gap later.
    expect(numbers.filter((n) => reserved.includes(n))).toEqual([]);

    // A skipped id must NEVER exist. Reusing one would give two bundles the same
    // number across the issues already cut from them.
    const skipped = Object.keys(SKIPPED_BY_BLOCK_ALLOCATION).map(Number);
    expect(numbers.filter((n) => skipped.includes(n))).toEqual([]);

    // An id in BOTH maps is a self-contradiction: "another lane's, in flight"
    // and "permanently unused" cannot both be true. The progression check
    // below already fails on the duplicate (probe-verified 2026-09-04), but
    // as an array diff that names nothing — this names the ids. The case is
    // real: a lane that skips its whole block leaves another lane's stale
    // reservation of those ids with no existing bundle to trip the check
    // above, and a textual merge produces exactly this overlap.
    expect(
      reserved.filter((n) => skipped.includes(n)),
      "ids claimed as reserved AND skipped",
    ).toEqual([]);

    const withReserved = [...numbers, ...reserved, ...skipped].sort((a, b) => a - b);
    expect(withReserved).toEqual(withReserved.map((_, i) => 8 + i));
  });

  it("orders the bundles by phase, so the document reads in execution order", () => {
    const phases = BUNDLES.map((b) => b.phase);
    expect([...phases].sort((a, b) => a - b)).toEqual(phases);
  });
});
