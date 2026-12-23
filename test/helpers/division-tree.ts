import { prisma } from "./db.js";

/**
 * A small place tree for the address and public-tree tests: Iran with Tehran
 * (a province with a city and a neighbourhood) and Fars (a province with
 * nothing below it), and Italy with Lombardy. Written through Prisma, so no
 * service decides anything about it.
 */
export async function plantDivisionTree() {
  await prisma.country.createMany({
    data: [
      { code: "IR", name: "Iran", isEu: false },
      { code: "IT", name: "Italy", isEu: true },
    ],
    skipDuplicates: true,
  });
  const under = (parent: { id: string; path: string; depth: number }) => ({
    parentId: parent.id,
    path: `${parent.path}${parent.id}/`,
    depth: parent.depth + 1,
  });
  const asia = await prisma.division.create({
    data: { name: "Asia", level: "CONTINENT", path: "/", depth: 0 },
  });
  const iran = await prisma.division.create({
    data: { name: "Iran", level: "COUNTRY", countryCode: "IR", ...under(asia) },
  });
  const tehranProvince = await prisma.division.create({
    data: { name: "Tehran", level: "PROVINCE", isoCode: "IR-23", ...under(iran) },
  });
  const fars = await prisma.division.create({
    data: { name: "Fars", level: "PROVINCE", isoCode: "IR-07", ...under(iran) },
  });
  const tehran = await prisma.division.create({
    data: { name: "Tehran", level: "CITY", sortOrder: 1, ...under(tehranProvince) },
  });
  const shemiran = await prisma.division.create({
    data: { name: "Shemiran", level: "CITY", sortOrder: 2, ...under(tehranProvince) },
  });
  const tajrish = await prisma.division.create({
    data: { name: "Tajrish", level: "NEIGHBOURHOOD", ...under(tehran) },
  });
  const europe = await prisma.division.create({
    data: { name: "Europe", level: "CONTINENT", path: "/", depth: 0 },
  });
  const italy = await prisma.division.create({
    data: { name: "Italy", level: "COUNTRY", countryCode: "IT", ...under(europe) },
  });
  const lombardy = await prisma.division.create({
    data: { name: "Lombardy", level: "PROVINCE", isoCode: "IT-25", ...under(italy) },
  });
  return { asia, iran, tehranProvince, fars, tehran, shemiran, tajrish, italy, lombardy };
}

/** Name a place in Persian, as the translation route would. */
export function nameInPersian(divisionId: string, value: string) {
  return prisma.translation.create({
    data: { entityType: "division", entityId: divisionId, field: "name", locale: "fa", value },
  });
}

/** Set how precise a place an address asks for. */
export function setAddressDepth(value: "PROVINCE" | "CITY" | "NEIGHBOURHOOD") {
  return prisma.setting.upsert({
    where: { key: "address_division_depth" },
    create: {
      key: "address_division_depth",
      group: "general",
      label: "How precise a place an address asks for",
      type: "SELECT",
      value,
    },
    update: { value },
  });
}

/** Behaviour B on (`true`) or A (`false`, the default): whether an address must name its place. */
export function setAddressRequired(value: boolean) {
  return prisma.setting.upsert({
    where: { key: "address_division_required" },
    create: {
      key: "address_division_required",
      group: "general",
      label: "An address must name its place",
      type: "BOOLEAN",
      value,
    },
    update: { value },
  });
}
