#!/usr/bin/env node
/**
 * Build the Iran division packs from Wikidata, with GeoNames for the names
 * Wikidata lacks.
 *
 * Writes two packs:
 *
 *  - `ir`: Iran's 31 provinces and its cities (Wikidata class "city of Iran",
 *    Q56557504), each under its province.
 *  - `ir-tehran-neighbourhoods`: the items of Wikidata class "neighbourhood of
 *    Tehran" (Q5556082), under the city of Tehran. Requires `ir`.
 *
 * ## Sources and licences
 *
 *  - **Wikidata**, CC0 1.0 (https://www.wikidata.org/wiki/Wikidata:Licensing).
 *    Every row, its key (`wd:Q…`), its parent and, where Wikidata has them,
 *    its Persian and English names and coordinates.
 *  - **GeoNames**, CC BY 4.0 (https://download.geonames.org/export/dump/readme.txt),
 *    `IR.zip`. Used only for a Persian or English name Wikidata does not have,
 *    found by the item's GeoNames id or, failing that, by a feature within
 *    2 km whose names include the name Wikidata does have. A row that takes a
 *    name from GeoNames says so in `nameSources`, and the pack carries the
 *    attribution CC BY requires.
 *
 * Both licences are on the pack format's allow-list.
 *
 * ## What is held out, and why it is recorded
 *
 * A row is left out of the pack, and listed in its `heldOut` block with the
 * reason, when:
 *
 *  - no province can be found for it;
 *  - its counties name more than one province (a Wikidata error to fix
 *    upstream);
 *  - it still has no Persian or no English name after GeoNames.
 *
 * Two items with one Persian name in one province, within 5 km of each other
 * (or one of them without coordinates), are one place entered twice. The one
 * with more data is kept, and the merge is recorded under `merged`.
 *
 * ## Refreshing
 *
 * `node scripts/geo/packs/build-ir-packs.mjs` re-runs every query and rewrites
 * both files. Review the diff: a place renamed upstream shows as a changed name,
 * and the pack applier keeps an operator's own edits (docs/journeys/04-instance/division-packs.md).
 * It needs the network and the `unzip` command, and nothing at runtime: the
 * instance reads only the JSON this writes.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { format } from "prettier";

const OUT_DIR = "src/services/geo/packs/data";
const ENDPOINT = "https://query.wikidata.org/sparql";
const GEONAMES_ZIP = "https://download.geonames.org/export/dump/IR.zip";
const USER_AGENT =
  "quarkino-core-division-packs/1.0 (https://github.com/quarkinocom/quarkino-core)";
const RETRIEVED = new Date().toISOString().slice(0, 10);
const VERSION = RETRIEVED.split("-")
  .map((part) => String(Number(part)))
  .join(".");

const PROVINCE_CLASS = "Q1344695";
const COUNTY_CLASS = "Q137535";
const CITY_CLASS = "Q56557504";
const NEIGHBOURHOOD_CLASS = "Q5556082";
const TEHRAN_CITY = "Q3616";
const LATIN_FALLBACK_LANGS = ["en-gb", "mul", "de", "fr", "nl", "it", "sv", "es"];

/** The queries, kept verbatim in each pack so a refresh can be checked against them. */
const QUERIES = {
  provinces: `SELECT ?item ?iso ?fa ?en ?coord WHERE {
  ?item wdt:P31 wd:${PROVINCE_CLASS}; wdt:P300 ?iso.
  OPTIONAL { ?item rdfs:label ?fa FILTER(LANG(?fa) = "fa") }
  OPTIONAL { ?item rdfs:label ?en FILTER(LANG(?en) = "en") }
  OPTIONAL { ?item wdt:P625 ?coord }
}`,
  places: (cls) => `SELECT ?item ?fa ?en ?coord ?geonames ?enwiki WHERE {
  ?item wdt:P31 wd:${cls}.
  FILTER NOT EXISTS { ?item wdt:P576 ?dissolved }
  OPTIONAL { ?item rdfs:label ?fa FILTER(LANG(?fa) = "fa") }
  OPTIONAL { ?item rdfs:label ?en FILTER(LANG(?en) = "en") }
  OPTIONAL { ?item wdt:P625 ?coord }
  OPTIONAL { ?item wdt:P1566 ?geonames }
  OPTIONAL { ?enwiki schema:about ?item; schema:isPartOf <https://en.wikipedia.org/> }
}`,
  latinLabels: (cls) => `SELECT ?item ?label ?lang WHERE {
  ?item wdt:P31 wd:${cls}; rdfs:label ?label.
  BIND(LANG(?label) AS ?lang)
  FILTER(?lang IN (${LATIN_FALLBACK_LANGS.map((l) => `"${l}"`).join(", ")}))
}`,
  provinceByCounty: `SELECT ?item ?province WHERE {
  ?item wdt:P31 wd:${CITY_CLASS}; wdt:P131+ ?county.
  ?county wdt:P31/wdt:P279* wd:${COUNTY_CLASS}; wdt:P131 ?province.
  ?province wdt:P31 wd:${PROVINCE_CLASS}.
}`,
  cityCounty: `SELECT ?item ?county ?fa ?en WHERE {
  ?item wdt:P31 wd:${CITY_CLASS}; wdt:P131+ ?county.
  ?county wdt:P31/wdt:P279* wd:${COUNTY_CLASS}.
  OPTIONAL { ?county rdfs:label ?fa FILTER(LANG(?fa) = "fa") }
  OPTIONAL { ?county rdfs:label ?en FILTER(LANG(?en) = "en") }
}`,
  provinceDirect: `SELECT ?item ?province WHERE {
  ?item wdt:P31 wd:${CITY_CLASS}; wdt:P131+ ?province.
  ?province wdt:P31 wd:${PROVINCE_CLASS}.
}`,
};

/**
 * `PACK_QUERY_CACHE=<dir>` keeps each answer on disk, for iterating on this
 * script without asking Wikidata again. A real refresh runs without it.
 */
async function sparql(query) {
  const cacheDir = process.env.PACK_QUERY_CACHE;
  const cacheFile = cacheDir
    ? join(cacheDir, `${createHash("sha256").update(query).digest("hex")}.json`)
    : null;
  if (cacheFile && existsSync(cacheFile)) return JSON.parse(readFileSync(cacheFile, "utf8"));
  const rows = await sparqlLive(query);
  if (cacheFile) writeFileSync(cacheFile, JSON.stringify(rows));
  return rows;
}

async function sparqlLive(query) {
  const url = `${ENDPOINT}?query=${encodeURIComponent(query)}`;
  for (let attempt = 1; ; attempt++) {
    const response = await fetch(url, {
      headers: { Accept: "application/sparql-results+json", "User-Agent": USER_AGENT },
      signal: AbortSignal.timeout(180_000),
    }).catch((error) => {
      if (attempt >= 4) throw error;
      return null;
    });
    if (response?.ok) {
      const body = await response.json();
      return body.results.bindings.map((binding) =>
        Object.fromEntries(Object.entries(binding).map(([key, cell]) => [key, cell.value])),
      );
    }
    if (attempt >= 4) throw new Error(`Wikidata answered ${response?.status} for a query`);
    await new Promise((resolve) => setTimeout(resolve, attempt * 5000));
  }
}

const qid = (uri) => uri.replace("http://www.wikidata.org/entity/", "");

/** `Point(51.389 35.6892)` → `{ lat, lng }`, six decimals, as `Division` stores them. */
function point(wkt) {
  const match = /^Point\(([-\d.]+) ([-\d.]+)\)$/.exec(wkt ?? "");
  if (!match) return null;
  const round = (n) => Math.round(Number(n) * 1e6) / 1e6;
  return { lat: round(match[2]), lng: round(match[1]) };
}

/**
 * The letters that join to the letter after them. "آباد" written straight after
 * one of them joins on ("خرمآباد"); Persian writes it with a zero-width
 * non-joiner ("خرم‌آباد"), and Wikidata's labels mostly leave it out.
 */
const JOINS_FORWARD = "بپتثجچحخسشصضطظعغفقکگلمنهیئ";

/**
 * Arabic-script variants folded to Persian, the non-joiner restored before
 * "آباد", a trailing "(…)" disambiguator dropped. Nothing else in a name is
 * changed: "شاهینشهر" stays as Wikidata has it, because "بوشهر" shows that a
 * rule for "شهر" would split names it must not.
 */
function cleanFa(name) {
  return name
    .replace(/ي/g, "ی")
    .replace(/ك/g, "ک")
    .replace(new RegExp(`([${JOINS_FORWARD}])آباد`, "g"), "$1\u200cآباد")
    .replace(/\s*\([^)]*\)\s*$/, "")
    .replace(/\s+/g, " ")
    .trim();
}

function cleanEn(name) {
  return name
    .replace(/\s*\([^)]*\)\s*$/, "")
    .replace(/,\s*Iran$/, "")
    .replace(/\s+/g, " ")
    .trim();
}

function distanceKm(a, b) {
  const rad = (d) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(h));
}

/** GeoNames' Iran extract: id → { ascii, fa[], all[], coord }. */
function loadGeonames() {
  const dir = mkdtempSync(join(tmpdir(), "geonames-"));
  try {
    const zip = join(dir, "IR.zip");
    execFileSync("curl", ["-sfL", "-A", USER_AGENT, "-o", zip, GEONAMES_ZIP]);
    const text = execFileSync("unzip", ["-p", zip, "IR.txt"], { maxBuffer: 512 * 1024 * 1024 });
    const byId = new Map();
    for (const line of text.toString("utf8").split("\n")) {
      const cols = line.split("\t");
      if (cols.length < 19 || cols[6] !== "P") continue;
      const names = [cols[1], cols[2], ...cols[3].split(",")].filter(Boolean);
      byId.set(cols[0], {
        ascii: cols[2],
        fa: names.filter((n) => /[\u0600-\u06FF]/.test(n)).map(cleanFa),
        latinLower: names.filter((n) => /^[\x20-\x7E]+$/.test(n)).map((n) => n.toLowerCase()),
        coord: { lat: Number(cols[4]), lng: Number(cols[5]) },
      });
    }
    return byId;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The GeoNames feature standing for a Wikidata item: by its id, else by name within 2 km. */
function geonamesMatch(geonames, item) {
  if (item.geonames && geonames.has(item.geonames)) return geonames.get(item.geonames);
  if (!item.coord) return null;
  let best = null;
  for (const feature of geonames.values()) {
    const close = distanceKm(item.coord, feature.coord);
    if (close > 2) continue;
    const named =
      (item.fa && feature.fa.includes(item.fa)) ||
      (item.en && feature.latinLower.includes(item.en.toLowerCase()));
    if (named && (!best || close < best.close)) best = { feature, close };
  }
  return best?.feature ?? null;
}

async function loadPlaces(cls) {
  const [rows, latin] = [await sparql(QUERIES.places(cls)), await sparql(QUERIES.latinLabels(cls))];
  const items = new Map();
  for (const row of rows) {
    const id = qid(row.item);
    const item = items.get(id) ?? { id, fa: null, en: null, coord: null, geonames: null };
    item.fa ??= row.fa ? cleanFa(row.fa) : null;
    item.en ??= row.en ? cleanEn(row.en) : null;
    item.coord ??= point(row.coord);
    item.geonames ??= row.geonames ?? null;
    item.enwiki ??= row.enwiki
      ? cleanEn(decodeURIComponent(row.enwiki.split("/wiki/")[1]).replace(/_/g, " "))
      : null;
    items.set(id, item);
  }
  const latinByItem = new Map();
  for (const row of latin) {
    const id = qid(row.item);
    const list = latinByItem.get(id) ?? [];
    list.push({ lang: row.lang, label: cleanEn(row.label) });
    latinByItem.set(id, list);
  }
  for (const item of items.values()) {
    item.nameSources = {};
    if (item.fa) item.nameSources.fa = "wikidata";
    if (item.en) item.nameSources.en = "wikidata";
    if (!item.en && item.enwiki) {
      item.en = item.enwiki;
      item.nameSources.en = "wikidata:enwiki";
    }
    if (!item.en) {
      const labels = latinByItem.get(item.id) ?? [];
      const pick = LATIN_FALLBACK_LANGS.map((lang) => labels.find((l) => l.lang === lang)).find(
        Boolean,
      );
      if (pick) {
        item.en = pick.label;
        item.nameSources.en = `wikidata:${pick.lang}`;
      }
    }
  }
  return items;
}

function fillFromGeonames(items, geonames) {
  for (const item of items.values()) {
    if (item.fa && item.en) continue;
    const feature = geonamesMatch(geonames, item);
    if (!feature) continue;
    if (!item.en && feature.ascii) {
      item.en = cleanEn(feature.ascii);
      item.nameSources.en = "geonames";
    }
    // Only a feature with ONE Persian name: GeoNames lists a place's old and
    // neighbouring names beside its own, and the first is not always its own.
    const persian = [...new Set(feature.fa)];
    if (!item.fa && persian.length === 1) {
      item.fa = persian[0];
      item.nameSources.fa = "geonames";
    }
  }
}

/** One place entered twice: same Persian name, same parent, within 5 km or no coordinates. */
function mergeDuplicates(rows, merged) {
  const score = (row) => (row.en ? 2 : 0) + (row.coord ? 1 : 0);
  const kept = [];
  for (const row of [...rows].sort(
    (a, b) => score(b) - score(a) || numeric(a.id) - numeric(b.id),
  )) {
    const twin = kept.find(
      (other) =>
        other.parent === row.parent &&
        other.fa === row.fa &&
        (!other.coord || !row.coord || distanceKm(other.coord, row.coord) <= 5),
    );
    if (twin) merged.push({ kept: `wd:${twin.id}`, dropped: `wd:${row.id}`, fa: row.fa });
    else kept.push(row);
  }
  return kept;
}

const numeric = (id) => Number(id.slice(1));

function packRow(row, level, parentKey, extra = {}) {
  const out = { key: `wd:${row.id}`, level, parent: parentKey, ...extra };
  out.names = { fa: row.fa, en: row.en };
  if (row.coord) Object.assign(out, row.coord);
  const borrowed = Object.fromEntries(
    Object.entries(row.nameSources).filter(([, source]) => source !== "wikidata"),
  );
  if (Object.keys(borrowed).length > 0) out.nameSources = borrowed;
  return out;
}

/** How many names in these rows came from GeoNames: what decides the pack's licence. */
function borrowedFromGeonames(rows) {
  return rows.reduce(
    (n, row) =>
      n + Object.values(row.nameSources ?? {}).filter((source) => source === "geonames").length,
    0,
  );
}

function sources(geonamesUsed, queries) {
  const list = [
    {
      name: "Wikidata",
      license: "CC0-1.0",
      url: "https://www.wikidata.org/",
      retrieved: RETRIEVED,
      queries,
    },
  ];
  if (geonamesUsed > 0) {
    list.push({
      name: "GeoNames",
      license: "CC-BY-4.0",
      url: GEONAMES_ZIP,
      retrieved: RETRIEVED,
      usedFor: `${geonamesUsed} names Wikidata does not have`,
    });
  }
  return list;
}

/**
 * Two different places with one name under one province (Mazandaran has two
 * Galugahs) are told apart by their county, in both languages: "گلوگاه (بابل)",
 * "Galugah (Babol)". Only the colliding rows change.
 */
function disambiguate(rows, countyOf) {
  for (const locale of ["fa", "en"]) {
    const groups = new Map();
    for (const row of rows) {
      const key = `${row.parent}|${row[locale].toLowerCase()}`;
      groups.set(key, [...(groups.get(key) ?? []), row]);
    }
    for (const group of groups.values()) {
      if (group.length < 2) continue;
      for (const row of group) {
        const county = countyOf.get(row.id);
        if (!county?.fa || !county?.en) continue;
        row.fa = `${row.fa} (${county.fa.replace(/^شهرستان\s+/, "")})`;
        row.en = `${row.en.replace(/,.*$/, "")} (${county.en.replace(/\s+County$/, "")})`;
        row.disambiguated = true;
      }
    }
  }
  return rows;
}

/**
 * What the county did not tell apart (two items in one county with one name,
 * which is a Wikidata conflict): the lowest Q id stays, the rest are held out.
 */
function holdOutCollisions(rows, heldOut) {
  const kept = [];
  const seen = new Map();
  for (const row of [...rows].sort((a, b) => numeric(a.id) - numeric(b.id))) {
    const keys = ["fa", "en"].map((l) => `${row.parent}|${l}|${row[l].toLowerCase()}`);
    const twin = keys.map((k) => seen.get(k)).find(Boolean);
    if (twin) {
      heldOut.push({
        key: `wd:${row.id}`,
        fa: row.fa,
        en: row.en,
        reason: `same name as ${twin} in the same county`,
      });
      continue;
    }
    keys.forEach((k) => seen.set(k, `wd:${row.id}`));
    kept.push(row);
  }
  return kept;
}

/**
 * Reject a pack in which a name repeats under one parent: `Division` keeps one
 * place per (parent, level, name), in whichever language an instance names its
 * places in.
 */
function assertUniqueNames(rows) {
  for (const locale of ["fa", "en"]) {
    const seen = new Map();
    for (const row of rows) {
      const key = `${row.parent}|${row.level}|${row.names[locale].toLowerCase()}`;
      if (seen.has(key)) {
        throw new Error(
          `Two places named "${row.names[locale]}" (${locale}) under ${row.parent}: ${seen.get(key)} and ${row.key}`,
        );
      }
      seen.set(key, row.key);
    }
  }
}

// Formatted as the repository's prettier does, so a re-run and `format:check` agree.
async function write(file, pack) {
  writeFileSync(join(OUT_DIR, file), await format(JSON.stringify(pack), { parser: "json" }));
  console.log(`${file}: ${pack.rows.length} rows, ${pack.heldOut.length} held out`);
}

async function main() {
  console.log("Wikidata: provinces, cities, neighbourhoods…");
  const provinceRows = await sparql(QUERIES.provinces);
  const provinces = new Map();
  for (const row of provinceRows) {
    const id = qid(row.item);
    const entry = provinces.get(id) ?? { id, iso: row.iso, fa: null, en: null, coord: null };
    entry.fa ??= row.fa
      ? cleanFa(row.fa)
          .replace(/^استان\s+/, "")
          .trim()
      : null;
    entry.en ??= row.en ? cleanEn(row.en).replace(/\s+Province$/, "") : null;
    entry.coord ??= point(row.coord);
    entry.nameSources = { fa: "wikidata", en: "wikidata" };
    provinces.set(id, entry);
  }
  if (provinces.size !== 31)
    throw new Error(`Expected 31 provinces, Wikidata gave ${provinces.size}`);

  const cities = await loadPlaces(CITY_CLASS);
  const neighbourhoods = await loadPlaces(NEIGHBOURHOOD_CLASS);
  const byCounty = await sparql(QUERIES.provinceByCounty);
  const direct = await sparql(QUERIES.provinceDirect);

  console.log("GeoNames: Iran extract…");
  const geonames = loadGeonames();
  fillFromGeonames(cities, geonames);
  fillFromGeonames(neighbourhoods, geonames);

  const provinceOf = (pairs) => {
    const map = new Map();
    for (const pair of pairs) {
      const set = map.get(qid(pair.item)) ?? new Set();
      if (provinces.has(qid(pair.province))) set.add(qid(pair.province));
      map.set(qid(pair.item), set);
    }
    return map;
  };
  const countyProvince = provinceOf(byCounty);
  const directProvince = provinceOf(direct);
  const countyOf = new Map();
  for (const row of await sparql(QUERIES.cityCounty)) {
    if (!countyOf.has(qid(row.item)) && row.fa && row.en) {
      countyOf.set(qid(row.item), { fa: cleanFa(row.fa), en: cleanEn(row.en) });
    }
  }

  // --- the national pack
  const heldOut = [];
  const placed = [];
  for (const city of cities.values()) {
    const viaCounty = countyProvince.get(city.id) ?? new Set();
    const candidates = viaCounty.size > 0 ? viaCounty : (directProvince.get(city.id) ?? new Set());
    const record = (reason) =>
      heldOut.push({ key: `wd:${city.id}`, fa: city.fa, en: city.en, reason });
    if (candidates.size === 0) record("no province found");
    else if (candidates.size > 1) record(`its counties name ${candidates.size} provinces`);
    else if (!city.fa) record("no Persian name");
    else if (!city.en) record("no English name");
    else placed.push({ ...city, parent: `wd:${[...candidates][0]}` });
  }
  const merged = [];
  const cityRows = holdOutCollisions(
    disambiguate(mergeDuplicates(placed, merged), countyOf),
    heldOut,
  ).sort((a, b) => a.parent.localeCompare(b.parent) || a.fa.localeCompare(b.fa, "fa"));
  const provinceList = [...provinces.values()].sort((a, b) => a.iso.localeCompare(b.iso));
  const irRows = [
    ...provinceList.map((p) => packRow(p, "PROVINCE", "country:IR", { iso: p.iso })),
    ...cityRows.map((c) => packRow(c, "CITY", c.parent)),
  ];
  assertUniqueNames(irRows);
  if (!cityRows.some((c) => c.id === TEHRAN_CITY))
    throw new Error("Tehran is not in the city list");

  await write("ir.json", {
    formatVersion: 1,
    key: "ir",
    version: VERSION,
    title: { en: "Iran: provinces and cities", fa: "ایران: استان‌ها و شهرها" },
    description: {
      en: "Iran's 31 provinces, with today's ISO 3166-2 codes, and its cities under them, named in Persian and English.",
      fa: "۳۱ استان ایران با کدهای امروز ISO 3166-2 و شهرهای هر استان، به فارسی و انگلیسی.",
    },
    country: "IR",
    levels: ["PROVINCE", "CITY"],
    requires: [],
    license: borrowedFromGeonames(irRows) > 0 ? "CC-BY-4.0" : "CC0-1.0",
    attribution:
      borrowedFromGeonames(irRows) > 0
        ? "Place data from Wikidata (CC0) and GeoNames (geonames.org, CC BY 4.0)."
        : null,
    generatedBy: "scripts/geo/packs/build-ir-packs.mjs",
    sources: sources(borrowedFromGeonames(irRows), [
      QUERIES.provinces,
      QUERIES.places(CITY_CLASS),
      QUERIES.latinLabels(CITY_CLASS),
      QUERIES.provinceByCounty,
      QUERIES.cityCounty,
      QUERIES.provinceDirect,
    ]),
    merged,
    heldOut,
    rows: irRows,
  });

  // --- Tehran's neighbourhoods
  const nbHeld = [];
  const nbPlaced = [];
  for (const nb of neighbourhoods.values()) {
    const record = (reason) => nbHeld.push({ key: `wd:${nb.id}`, fa: nb.fa, en: nb.en, reason });
    if (!nb.fa) record("no Persian name");
    else if (!nb.en) record("no English name");
    else nbPlaced.push({ ...nb, parent: `wd:${TEHRAN_CITY}` });
  }
  const nbMerged = [];
  const nbRows = holdOutCollisions(mergeDuplicates(nbPlaced, nbMerged), nbHeld)
    .sort((a, b) => a.fa.localeCompare(b.fa, "fa"))
    .map((nb) => packRow(nb, "NEIGHBOURHOOD", nb.parent));
  assertUniqueNames(nbRows);
  await write("ir-tehran-neighbourhoods.json", {
    formatVersion: 1,
    key: "ir-tehran-neighbourhoods",
    version: VERSION,
    title: { en: "Iran: Tehran neighbourhoods", fa: "ایران: محله‌های تهران" },
    description: {
      en: "Neighbourhoods of the city of Tehran, named in Persian and English. Installs under the city from the Iran pack.",
      fa: "محله‌های شهر تهران به فارسی و انگلیسی. زیر شهر تهران از بستهٔ ایران نصب می‌شود.",
    },
    country: "IR",
    levels: ["NEIGHBOURHOOD"],
    requires: ["ir"],
    license: borrowedFromGeonames(nbRows) > 0 ? "CC-BY-4.0" : "CC0-1.0",
    attribution:
      borrowedFromGeonames(nbRows) > 0
        ? "Place data from Wikidata (CC0) and GeoNames (geonames.org, CC BY 4.0)."
        : null,
    generatedBy: "scripts/geo/packs/build-ir-packs.mjs",
    sources: sources(borrowedFromGeonames(nbRows), [
      QUERIES.places(NEIGHBOURHOOD_CLASS),
      QUERIES.latinLabels(NEIGHBOURHOOD_CLASS),
    ]),
    merged: nbMerged,
    heldOut: nbHeld,
    rows: nbRows,
  });
  console.log(
    `GeoNames names kept: ${borrowedFromGeonames(irRows)} in ir, ${borrowedFromGeonames(nbRows)} in the neighbourhoods.`,
  );
}

await main();
