import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";

/**
 * Where the source reads a feature's switch by name (M72 T72.9).
 *
 * A gate is a call to one of the functions that read a switch with an effect,
 * whose first argument names the feature: a string literal, or a constant
 * declared as one. `isFeatureEnabled(feature)` on a variable is a gate of
 * whatever the data says, and the data is read where it is declared (a route
 * group's `feature`, a schedule's, an event's), not here.
 *
 * Parsed with the TypeScript compiler, like `registry-pins.ts`: a comment that
 * mentions `isFeatureEnabled("x")` is not a gate, and neither is a string.
 */

const ROOT = process.cwd();

/** The calls that read a switch and act on it. */
export const GATE_CALLS: ReadonlySet<string> = new Set([
  "isFeatureEnabled",
  "assertFeatureEnabled",
  "requireFeature",
  "featureGated",
]);

export interface FeatureGate {
  readonly feature: string;
  /** `file:line`. */
  readonly where: string;
  readonly call: string;
}

/** Every non-test source file in `src`. */
export function sourceFiles(): string[] {
  return execSync("git ls-files src", { cwd: ROOT, encoding: "utf8" })
    .split("\n")
    .filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"));
}

const parse = (file: string, text: string) =>
  ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);

/**
 * Every `const NAME = "literal"` in the files, by name. A name declared twice
 * with different values is ambiguous, and is not resolved.
 */
export function stringConstants(texts: ReadonlyMap<string, string>): Map<string, string | null> {
  const out = new Map<string, string | null>();
  for (const [file, text] of texts) {
    const visit = (node: ts.Node) => {
      if (
        ts.isVariableDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        node.initializer &&
        ts.isStringLiteral(node.initializer) &&
        (node.parent.flags & ts.NodeFlags.Const) !== 0
      ) {
        const name = node.name.text;
        const value = node.initializer.text;
        out.set(name, out.has(name) && out.get(name) !== value ? null : value);
      }
      ts.forEachChild(node, visit);
    };
    visit(parse(file, text));
  }
  return out;
}

/** The gates in one file. */
export function gatesIn(
  file: string,
  text: string,
  constants: ReadonlyMap<string, string | null>,
): FeatureGate[] {
  const source = parse(file, text);
  const gates: FeatureGate[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const call = ts.isIdentifier(callee)
        ? callee.text
        : ts.isPropertyAccessExpression(callee)
          ? callee.name.text
          : undefined;
      const [first] = node.arguments;
      if (call && GATE_CALLS.has(call) && first) {
        const feature = ts.isStringLiteralLike(first)
          ? first.text
          : ts.isIdentifier(first)
            ? (constants.get(first.text) ?? undefined)
            : undefined;
        if (feature) {
          const line = source.getLineAndCharacterOfPosition(node.getStart()).line + 1;
          gates.push({ feature, where: `${file}:${line}`, call });
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return gates;
}

/** Every gate in `src`. */
export function sourceGates(): FeatureGate[] {
  const texts = new Map(
    sourceFiles().map((file) => [file, readFileSync(join(ROOT, file), "utf8")]),
  );
  const constants = stringConstants(texts);
  return [...texts].flatMap(([file, text]) => gatesIn(file, text, constants));
}
