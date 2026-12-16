import { nameAt, runtimeClosure, type Lockfile } from "../licences/lib.js";

/**
 * The software bill of materials of the shipped dependency tree (#1224): what
 * a release's `sbom.cdx.json` is held to.
 *
 * The generator is CycloneDX's own, `@cyclonedx/cyclonedx-npm`, pinned with its
 * whole tree in `scripts/sbom/tool/package-lock.json`. Two things are done to
 * what it writes, and both are here so they are tested:
 *
 * - **The development half is taken out.** Asked for the tree without `dev`
 *   from the lockfile alone, the tool lists what `npm ls --omit=dev` lists,
 *   which includes a dev package npm installs as a peer (the Prisma CLI, a
 *   peer of `@prisma/client`) and every package under it, and marks each one
 *   `cdx:npm:package:development`. The document a release publishes is the
 *   tree `licences:check` judges: what `dependencies` reach. So a marked
 *   component goes, with what is nested in it and every dependency edge to it.
 * - **The version is the release's.** The package's own version is
 *   `0.0.0-development` (semantic-release writes nothing back), so the root
 *   component's version, reference and package URL are set to the version
 *   being released.
 *
 * Then {@link bomFindings} holds the result to the lockfile: every shipped
 * package listed, nothing listed that is not shipped.
 */

export interface BomComponent {
  type?: string;
  name: string;
  group?: string;
  version?: string;
  "bom-ref"?: string;
  purl?: string;
  licenses?: unknown[];
  properties?: { name: string; value: string }[];
  components?: BomComponent[];
  [key: string]: unknown;
}

export interface BomDependency {
  ref: string;
  dependsOn?: string[];
}

export interface Bom {
  bomFormat: string;
  specVersion: string;
  metadata?: { component?: BomComponent; [key: string]: unknown };
  components?: BomComponent[];
  dependencies?: BomDependency[];
  [key: string]: unknown;
}

/** The CycloneDX version the tool is asked for, and this file checks. */
export const SPEC_VERSION = "1.6";

/** The property the tool marks a development package with. */
export const DEVELOPMENT = "cdx:npm:package:development";

/** Where `npm run sbom` writes, and what the release attaches. */
export const SBOM_FILE = "sbom.cdx.json";

const isDevelopment = (component: BomComponent) =>
  (component.properties ?? []).some(
    (property) => property.name === DEVELOPMENT && property.value === "true",
  );

/** `@scope/name@1.2.3`, the key the lockfile and the document are compared by. */
export function componentKey(component: Pick<BomComponent, "name" | "group" | "version">): string {
  const name = component.group ? `${component.group}/${component.name}` : component.name;
  return `${name}@${component.version ?? ""}`;
}

/** Every component, nested ones included, in document order. */
export function allComponents(bom: Pick<Bom, "components">): BomComponent[] {
  const out: BomComponent[] = [];
  const walk = (components: readonly BomComponent[] | undefined) => {
    for (const component of components ?? []) {
      out.push(component);
      walk(component.components);
    }
  };
  walk(bom.components);
  return out;
}

/** The document without the development half: marked components, what they nest, and edges to them. */
export function withoutDevelopment(bom: Bom): Bom {
  const removed = new Set<string>();
  const keep = (components: readonly BomComponent[] | undefined): BomComponent[] =>
    (components ?? []).flatMap((component) => {
      if (isDevelopment(component)) {
        for (const gone of allComponents({ components: [component] })) {
          if (gone["bom-ref"]) removed.add(gone["bom-ref"]);
        }
        return [];
      }
      const nested =
        component.components === undefined ? {} : { components: keep(component.components) };
      return [{ ...component, ...nested }];
    });
  const components = keep(bom.components);
  const dependencies = (bom.dependencies ?? [])
    .filter((dependency) => !removed.has(dependency.ref))
    .map((dependency) =>
      dependency.dependsOn === undefined
        ? dependency
        : { ...dependency, dependsOn: dependency.dependsOn.filter((ref) => !removed.has(ref)) },
    );
  return { ...bom, components, dependencies };
}

/**
 * The document with the root component at `version`. The root's reference is
 * the prefix of every other reference the tool writes (`root|@scope/name@1.0.0`),
 * so each is renamed with it; a reference is an identifier inside the document
 * and nothing outside reads it.
 */
export function atVersion(bom: Bom, version: string): Bom {
  const root = bom.metadata?.component;
  if (!root?.["bom-ref"] || !root.version) return bom;
  const from = root["bom-ref"];
  const to = from.slice(0, from.length - root.version.length) + version;
  const rename = (ref: string) =>
    ref === from ? to : ref.startsWith(`${from}|`) ? to + ref.slice(from.length) : ref;
  const renameAll = (components: readonly BomComponent[] | undefined): BomComponent[] | undefined =>
    components?.map((component) => ({
      ...component,
      ...(component["bom-ref"] ? { "bom-ref": rename(component["bom-ref"]) } : {}),
      ...(component.components ? { components: renameAll(component.components) } : {}),
    }));
  return {
    ...bom,
    metadata: {
      ...bom.metadata,
      component: {
        ...root,
        version,
        "bom-ref": to,
        ...(root.purl ? { purl: root.purl.replace(`@${root.version}`, `@${version}`) } : {}),
      },
    },
    components: renameAll(bom.components) ?? [],
    dependencies: (bom.dependencies ?? []).map((dependency) => ({
      ref: rename(dependency.ref),
      ...(dependency.dependsOn ? { dependsOn: dependency.dependsOn.map(rename) } : {}),
    })),
  };
}

/** What the lockfile ships, as `name@version` — the tree `licences:check` judges. */
export function shippedPackages(lock: Lockfile): Set<string> {
  return new Set(
    [...runtimeClosure(lock).keys()].map(
      (path) => `${nameAt(path)}@${lock.packages[path]?.version ?? ""}`,
    ),
  );
}

/** Why the document is not the shipped tree's, one line each; empty when it is. */
export function bomFindings(bom: Bom, lock: Lockfile): string[] {
  const findings: string[] = [];
  if (bom.bomFormat !== "CycloneDX")
    findings.push(`bomFormat is "${bom.bomFormat}", not CycloneDX`);
  if (bom.specVersion !== SPEC_VERSION) {
    findings.push(`specVersion is "${bom.specVersion}", not ${SPEC_VERSION}`);
  }
  if (!bom.metadata?.component)
    findings.push("metadata.component (what the document describes) is missing");

  const components = allComponents(bom);
  const listed = new Set(components.map(componentKey));
  const shipped = shippedPackages(lock);
  for (const key of shipped)
    if (!listed.has(key)) findings.push(`${key} is shipped and not listed`);
  for (const key of listed)
    if (!shipped.has(key)) findings.push(`${key} is listed and not shipped`);
  for (const component of components) {
    if (isDevelopment(component)) findings.push(`${componentKey(component)} is marked development`);
    if (!component.purl) findings.push(`${componentKey(component)} has no package URL`);
  }
  return findings;
}
