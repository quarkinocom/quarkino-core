import { prisma } from "./db.js";
import { applyReferenceData } from "../../src/data/reference/apply.js";
import { packDefinition, type PackApplyOptions } from "../../src/services/geo/packs/apply.js";
import { checkPacks, type DivisionPack } from "../../src/services/geo/packs/format.js";
export { fixturePack } from "./division-pack-fixture.js";
import { findDivisionPack } from "../../src/services/geo/packs/registry.js";

/**
 * The part of the kernel's tree a pack hangs from: Asia, Iran, and Iran's
 * provinces with their ISO codes and English names, as `reference.divisions`
 * writes them on an install. By default every province the shipped `ir` pack
 * binds; `isoCodes` narrows it.
 */
export async function plantIran(isoCodes?: readonly string[]) {
  await prisma.country.upsert({
    where: { code: "IR" },
    create: { code: "IR", name: "Iran", region: "Asia" },
    update: {},
  });
  const asia = await prisma.division.create({
    data: { level: "CONTINENT", name: "Asia", path: "/", depth: 0 },
  });
  const iran = await prisma.division.create({
    data: {
      level: "COUNTRY",
      name: "Iran",
      countryCode: "IR",
      parentId: asia.id,
      path: `/${asia.id}/`,
      depth: 1,
    },
  });
  const wanted =
    isoCodes ??
    findDivisionPack("ir")!
      .rows.filter((row) => row.iso)
      .map((row) => row.iso!);
  const names = new Map(
    findDivisionPack("ir")!
      .rows.filter((row) => row.iso)
      .map((row) => [row.iso!, row.names.en!]),
  );
  const provinces = new Map<string, { id: string }>();
  for (const iso of wanted) {
    const province = await prisma.division.create({
      data: {
        level: "PROVINCE",
        name: names.get(iso) ?? iso,
        isoCode: iso,
        parentId: iran.id,
        path: `/${asia.id}/${iran.id}/`,
        depth: 2,
      },
    });
    provinces.set(iso, province);
  }
  return { asia, iran, provinces };
}

/** Apply packs through the engine, as the job does, the required ones first. */
export async function applyPacks(...packs: DivisionPack[]) {
  return applyPacksWith({}, ...packs);
}

/** As {@link applyPacks}, with the install's options (`adopt`). */
export async function applyPacksWith(options: PackApplyOptions, ...packs: DivisionPack[]) {
  const checked = checkPacks(packs);
  const all = new Map(checked.map((pack) => [pack.key, pack]));
  return applyReferenceData(
    prisma,
    checked.map((pack) => packDefinition(pack, all, options)),
  );
}

/** A place's names in every locale, base name first. */
export async function namesOf(id: string): Promise<Record<string, string>> {
  const division = await prisma.division.findUniqueOrThrow({ where: { id } });
  const translations = await prisma.translation.findMany({
    where: { entityType: "division", entityId: id, field: "name" },
    orderBy: { locale: "asc" },
  });
  return {
    name: division.name,
    ...Object.fromEntries(translations.map((row) => [row.locale, row.value])),
  };
}

export const bySource = (sourceKey: string) =>
  prisma.division.findUniqueOrThrow({ where: { sourceKey } });
