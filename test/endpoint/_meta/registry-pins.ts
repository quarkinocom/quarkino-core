import { execSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, normalize, relative } from "node:path";
import ts from "typescript";

/**
 * Where a test pins a composed registry's size (M72 T72.8).
 *
 * A composed registry is a file in `src` that reads a slot through the
 * composition (`composedMap`, `composedDerived`, `composedEntries`), or builds
 * a union over the modules' declarations (`governed`), plus the lists it is
 * built from and the manifests that fill it. Derived from the code, not listed:
 * the next registry is found the day it is written.
 *
 * A pin is `toHaveLength(N)`, or `toBe(N)` / `toEqual(N)` on a `.length`, a
 * `.size` or an `Object.keys(…)`, with a literal N of 2 or more, on an
 * expression that names something imported from one of those files, directly
 * or through a local variable. 0 and 1 are left alone: "nothing is missing"
 * and "exactly one has this key" are statements about members, not counts.
 * Floors (`toBeGreaterThan…`) are how a guard proves its population is not
 * empty, and they are left alone too.
 *
 * Parsed with the TypeScript compiler, like `loop-assertions.test.ts`: a pin
 * split over three lines is one call, and a comment is not code.
 */

const ROOT = process.cwd();
const READS_A_SLOT = /\bcomposed(?:Map|Derived|Entries)\s*\(|\bgoverned\s*(?:<[^>]*>)?\s*\(/;
/** The second argument of a composed read: the list a registry is built from. */
const SOURCE_LIST =
  /\bcomposed(?:Map|Derived|Entries)\s*(?:<[^>]*>)?\s*\(\s*"\w+"\s*,\s*([A-Za-z_]\w*)/g;

const tracked = (paths: string): string[] =>
  execSync(`git ls-files ${paths}`, { cwd: ROOT, encoding: "utf8" }).split("\n").filter(Boolean);

/** A relative import specifier from `from`, as a repo path, or undefined when it leaves the tree. */
function resolveImport(from: string, specifier: string): string | undefined {
  if (!specifier.startsWith(".")) return undefined;
  const base = normalize(join(dirname(from), specifier)).replace(/\.js$/, "");
  for (const candidate of [`${base}.ts`, join(base, "index.ts")]) {
    if (existsSync(join(ROOT, candidate))) return relative(ROOT, join(ROOT, candidate));
  }
  return undefined;
}

/** The first-party models, as the tests read them (M76 D76.4). */
const FIRST_PARTY_MODELS_HELPER = "test/helpers/first-party-models.ts";

/** Every file a registry pin may name something from. */
export function registryModules(): Set<string> {
  const modules = new Set<string>();
  const sources = tracked("src").filter(
    (file) => file.endsWith(".ts") && !file.endsWith(".test.ts"),
  );
  for (const file of sources) {
    if (file.startsWith("src/modules/") || file.startsWith("src/data/models/")) {
      modules.add(file);
      continue;
    }
    const text = readFileSync(join(ROOT, file), "utf8");
    if (file === "src/modules/composed.ts" || !READS_A_SLOT.test(text)) continue;
    modules.add(file);
    // The list it is built from, where that list is imported.
    for (const [, name] of text.matchAll(SOURCE_LIST)) {
      const imported = new RegExp(
        `import\\s*\\{[^}]*\\b${name}\\b[^}]*\\}\\s*from\\s*"([^"]+)"`,
      ).exec(text);
      const resolved = imported && resolveImport(file, imported[1]!);
      if (resolved) modules.add(resolved);
    }
  }
  // The first-party models moved out of `src` when the data registries stopped
  // reading a list (M76 D76.4); a test that pinned its size would be the same
  // pin on a list a module grows.
  modules.add(FIRST_PARTY_MODELS_HELPER);
  return modules;
}

export interface RegistryPin {
  /** `file:line`. */
  readonly where: string;
  /** The asserted expression, whitespace folded. */
  readonly subject: string;
  readonly count: number;
  /** The registry name it reaches. */
  readonly names: string;
}

const COUNT_MATCHERS = new Set(["toHaveLength", "toBe", "toEqual", "toStrictEqual"]);

/** The registry pins in one test file. */
export function registryPins(
  file: string,
  text: string,
  modules: ReadonlySet<string>,
): RegistryPin[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const registryNames = new Set<string>();
  const initializers = new Map<string, ts.Expression>();

  const bindNames = (binding: ts.BindingName, specifier: string | undefined) => {
    const resolved = specifier && resolveImport(file, specifier);
    if (!resolved || !modules.has(resolved)) return;
    if (ts.isIdentifier(binding)) registryNames.add(binding.text);
    else if (ts.isObjectBindingPattern(binding)) {
      for (const element of binding.elements) {
        if (ts.isIdentifier(element.name)) registryNames.add(element.name.text);
      }
    }
  };
  const dynamicSpecifier = (node: ts.Expression): string | undefined => {
    const call = ts.isAwaitExpression(node) ? node.expression : node;
    if (ts.isCallExpression(call) && call.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const [arg] = call.arguments;
      if (arg && ts.isStringLiteral(arg)) return arg.text;
    }
    return undefined;
  };

  const collect = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.importClause;
      const specifier = node.moduleSpecifier.text;
      if (clause?.name) bindNames(clause.name, specifier);
      const bindings = clause?.namedBindings;
      if (bindings && ts.isNamedImports(bindings)) {
        for (const element of bindings.elements) bindNames(element.name, specifier);
      } else if (bindings && ts.isNamespaceImport(bindings)) bindNames(bindings.name, specifier);
    }
    if (ts.isVariableDeclaration(node) && node.initializer) {
      const specifier = dynamicSpecifier(node.initializer);
      if (specifier) bindNames(node.name, specifier);
      else if (ts.isIdentifier(node.name)) {
        initializers.set(node.name.text, node.initializer);
      }
    }
    ts.forEachChild(node, collect);
  };
  collect(source);
  if (registryNames.size === 0) return [];

  /** The identifiers in an expression, from the tree: a string that spells one is not one. */
  const identifiersIn = (node: ts.Node): string[] => {
    const out: string[] = [];
    const walk = (child: ts.Node) => {
      if (ts.isIdentifier(child)) out.push(child.text);
      ts.forEachChild(child, walk);
    };
    walk(node);
    return out;
  };
  // A registry the test builds from its own list (`buildModuleRegistry(units)`)
  // holds what the test put in it: its size is the test's input, not the core's.
  const counts = (name: string) => registryNames.has(name) && !/^build[A-Z]/.test(name);
  const reaches = (expression: ts.Expression): string | undefined => {
    const identifiers = identifiersIn(expression);
    const direct = identifiers.find(counts);
    if (direct) return direct;
    // One level through a local: `const events = everyNotificationEvent();`.
    for (const id of identifiers) {
      const init = initializers.get(id);
      const hit = init && identifiersIn(init).find(counts);
      if (hit) return `${id} ⇐ ${hit}`;
    }
    return undefined;
  };

  const pins: RegistryPin[] = [];
  const visit = (node: ts.Node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      COUNT_MATCHERS.has(node.expression.name.text)
    ) {
      const [arg] = node.arguments;
      let target: ts.Expression = node.expression.expression;
      while (ts.isPropertyAccessExpression(target)) target = target.expression; // `.not`
      const isExpect =
        ts.isCallExpression(target) && /^expect(\.soft)?$/.test(target.expression.getText(source));
      if (arg && ts.isNumericLiteral(arg) && Number(arg.text) >= 2 && isExpect) {
        const subject = (target as ts.CallExpression).arguments[0];
        const text = subject?.getText(source) ?? "";
        const counted =
          node.expression.name.text === "toHaveLength" ||
          /\.(length|size)\s*$/.test(text) ||
          /^Object\.(keys|values|entries)\(/.test(text);
        const names = counted && subject ? reaches(subject) : undefined;
        if (names) {
          const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
          pins.push({
            where: `${file}:${line}`,
            subject: text.replace(/\s+/g, " "),
            count: Number(arg.text),
            names,
          });
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return pins;
}

/** Every test file the rule reads: `test/**` and the colocated `src/**\/*.test.ts`. */
export function testFiles(): string[] {
  return tracked("test src").filter(
    (file) =>
      file.endsWith(".ts") &&
      (file.startsWith("test/") || file.endsWith(".test.ts")) &&
      !file.startsWith("test/fixtures/"),
  );
}
