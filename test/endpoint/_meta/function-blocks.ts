/**
 * Splitting a module into the blocks a read can live in — textual, like the
 * meta-rules that use it.
 *
 * Lives here rather than in one of the rule files because two of them need it
 * (`organization-scope-reads` and `grant-expiry-reads`), and importing a
 * `.test.ts` for a helper runs its whole suite a second time. Same reasoning as
 * `schema-index.ts` next door.
 */

export interface Fn {
  name: string;
  source: string;
}

/**
 * Split a module into the blocks a read can live in — textual, like its
 * siblings here.
 *
 * Top-level functions are the obvious ones. The **callback properties** are
 * not, and leaving them out is what let T33.5b's version of this rule report
 * zero while the two surfaces that aggregate hardest — every dashboard widget's
 * `resolve:` and every admin-search provider's `run:` — were never looked at.
 * They are object-literal arrows handed to a `define*` factory, so no
 * `function` or `const x = (` ever starts them and the splitter returned an
 * empty list for the whole file.
 *
 * 🔴 **Nested function declarations** were the third shape, and they were
 * invisible until #980 (`notification.reports.ts` declares `async function
 * convert` INSIDE the row builder, and the rate read inside it belonged to no
 * block at all). The top-level alternatives are anchored at column zero, so an
 * indented `function` matched nothing and the enclosing block's extent had
 * already been ended by something else. A helper three registries share, so a
 * shape it cannot see is a hole in all three at once.
 */
/**
 * For each offset asked about, the bracket it sits directly inside: `(`, `{`,
 * `[`, or `""` at the top level. One pass, textual: strings, template
 * literals and comments are stepped over, so a bracket inside one opens
 * nothing. A regex literal is not recognised; one holding an unbalanced
 * bracket would mislead it, and none in `src/` does where it matters here.
 */
function enclosingBrackets(source: string, offsets: readonly number[]): string[] {
  const out: string[] = [];
  const stack: string[] = [];
  let next = 0;
  let i = 0;
  const skipTo = (end: string) => {
    const at = source.indexOf(end, i);
    i = at === -1 ? source.length : at + end.length;
  };
  while (i < source.length && next < offsets.length) {
    while (next < offsets.length && offsets[next]! <= i) out[next++] = stack.at(-1) ?? "";
    const ch = source[i]!;
    const two = source.slice(i, i + 2);
    if (stack.at(-1) === "`") {
      // Inside a template's text, which is stepped over: `${` is entered as a
      // bracket, and its `}` returns to the text.
      //
      // 🔴 Asked FIRST (#1422). Asked after "is this a backtick", the backtick
      // that CLOSES a template opened another one and nothing was ever popped;
      // asked after "is this a quote or a comment", an apostrophe in the text
      // (`the gateway's charge`) opened a string that ran to the end of the
      // line and took the closing backtick with it, and a URL's `//` did the
      // same as a comment. Either way every offset after a file's first
      // template answered "inside a template", never "inside `(`", so a
      // function-typed parameter below one was read as a callback property
      // again (#1312) and its function's body went under the parameter's
      // name: forty-one such blocks in `src/` and `scripts/`.
      if (ch === "\\") i += 2;
      else if (ch === "`") {
        stack.pop();
        i += 1;
      } else if (two === "${") {
        stack.push("${");
        i += 2;
      } else i += 1;
    } else if (two === "//") skipTo("\n");
    else if (two === "/*") skipTo("*/");
    else if (ch === '"' || ch === "'") {
      i += 1;
      while (i < source.length && source[i] !== ch && source[i] !== "\n") {
        i += source[i] === "\\" ? 2 : 1;
      }
      i += 1;
    } else if (ch === "`") {
      i += 1;
      stack.push("`");
    } else if (ch === "(" || ch === "{" || ch === "[") {
      stack.push(ch);
      i += 1;
    } else if (ch === ")" || ch === "}" || ch === "]") {
      stack.pop();
      i += 1;
    } else i += 1;
  }
  while (next < offsets.length) out[next++] = stack.at(-1) ?? "";
  return out;
}

/** The statements written `word (…) {`, which a method shorthand member is not. */
const STATEMENTS = new Set(["if", "for", "while", "switch", "catch", "with"]);

export function functionBlocks(source: string): Fn[] {
  const pattern =
    /^(?:export\s+)?(?:async\s+)?function\s+(\w+)|^(?:export\s+)?const\s+(\w+)\s*=\s*(?:async\s*)?\(|^(?:export\s+)?const\s+(\w+)\s*=\s*\w+(?:<[^()\n]*>)?\(|^\s+(\w+):\s*(?:async\s*)?\([^)]*\)\s*(?::[^=\n]*)?=>|^\s+(?:async\s+)?function\s+(\w+)|^[ \t]+(?:(?:async|static|get|set)\s+)*(\w+)\s*\([^)]*\)\s*(?::[^{\n]*)?\{[ \t]*$|^(?:export\s+)?const\s+(\w+)(?:\s*:\s*[^=\n]+)?\s*=\s*\{[ \t]*$/gm;
  const starts: { name: string; index: number }[] = [];
  let owner = "";
  const matches = [...source.matchAll(pattern)];
  // 🔴 A function-typed PARAMETER on its own line has the shape of a callback
  // property, `translate: (key: string) => string,` (#1312). Read as one, it
  // ended its function's block at its own signature and took the whole body,
  // the writes included, under the parameter's name: about fifty functions in
  // `src/`. What tells them apart is where the line sits: a parameter directly
  // inside a parameter list's `(`, a property directly inside an object's `{`.
  const inside = enclosingBrackets(
    source,
    matches.map((m) => m.index + m[0].length - m[0].trimStart().length),
  );
  for (const [at, m] of matches.entries()) {
    const fn = m[1] ?? m[2];
    if (fn) {
      owner = "";
      starts.push({ name: fn, index: m.index });
      continue;
    }
    if (m[3]) {
      // `export const x = someFactory({ … })` — the object's callbacks below
      // are attributed to it, so an offender reads `widget.resolve`. A
      // factory given its type (`defineStepKind<ProductData>({`) is one too:
      // unseen, the object's `find:` was a block of its own, named like
      // `Array.prototype.find`, holding every call up to the next block.
      owner = m[3];
      starts.push({ name: m[3], index: m.index });
      continue;
    }
    if (m[4]) {
      if (inside[at] === "(") continue;
      starts.push({ name: owner ? `${owner}.${m[4]}` : m[4], index: m.index });
      continue;
    }
    // A nested `function` declaration. Named on its own rather than as
    // `outer.inner`: it is a function, and the registries key on the name a
    // reader would grep for.
    if (m[5]) starts.push({ name: m[5], index: m.index });
    // 🔴 A **method shorthand** member, `async stillDue(id) { … }`, which is
    // how most `define*` literals write a callback (#1320). Unseen, its body
    // belonged to whatever started before it: the factory's `const`, or the
    // nearest arrow property above, whatever that one's name, so a read was
    // reported, and excused, under a neighbour. A statement has the same
    // outline (`if (…) {`), and is told apart by its keyword.
    if (m[6] && !STATEMENTS.has(m[6])) {
      starts.push({ name: owner ? `${owner}.${m[6]}` : m[6], index: m.index });
    }
    // `const store: ReferenceStore = {`: an object literal with no factory
    // around it owns its members as one handed to a factory does. Unseen, its
    // methods were named for whichever `const x = call(` came last above it.
    if (m[7]) {
      owner = m[7];
      starts.push({ name: m[7], index: m.index });
    }
  }
  return starts.map((s, i) => ({
    name: s.name,
    source: source.slice(s.index, starts[i + 1]?.index ?? source.length),
  }));
}
