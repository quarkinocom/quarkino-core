/**
 * GitLab CI `rules:` evaluated for a set of predefined variables (M74 T74.2
 * AC10): the subset a project's pipeline (`ci/project.gitlab-ci.yml`) uses — `$VAR`, `"string"`, `/regex/`,
 * `==`, `!=`, `=~`, `!~`, `&&`, `||` and parentheses, with `&&` binding
 * tighter than `||`, as GitLab documents. An undefined variable compares as
 * null and is falsy on its own.
 */

type Vars = Readonly<Record<string, string | undefined>>;
type Token = { kind: "var" | "str" | "re" | "op" | "paren"; value: string; flags?: string };

function tokenize(expr: string): Token[] {
  const tokens: Token[] = [];
  let at = 0;
  while (at < expr.length) {
    const rest = expr.slice(at);
    const space = /^\s+/.exec(rest);
    if (space) {
      at += space[0].length;
      continue;
    }
    const match =
      /^\$([A-Za-z_][A-Za-z0-9_]*)/.exec(rest) ??
      /^"((?:[^"\\]|\\.)*)"/.exec(rest) ??
      /^\/((?:[^/\\]|\\.)*)\/([a-z]*)/.exec(rest) ??
      /^(==|!=|=~|!~|&&|\|\|)/.exec(rest) ??
      /^([()])/.exec(rest);
    if (!match) throw new Error(`gitlab-rules: cannot read "${rest}"`);
    const [text, value, flags] = match;
    const kind = text.startsWith("$")
      ? "var"
      : text.startsWith('"')
        ? "str"
        : text.startsWith("/")
          ? "re"
          : text === "(" || text === ")"
            ? "paren"
            : "op";
    tokens.push({ kind, value: value!, ...(kind === "re" ? { flags: flags ?? "" } : {}) });
    at += text.length;
  }
  return tokens;
}

type Value = string | null | RegExp;

export function evaluate(expr: string, vars: Vars): boolean {
  const tokens = tokenize(expr);
  let at = 0;
  const peek = () => tokens[at];
  const operand = (): Value => {
    const token = tokens[at++];
    if (!token) throw new Error(`gitlab-rules: "${expr}" ends early`);
    if (token.kind === "var") return vars[token.value] ?? null;
    if (token.kind === "str") return token.value;
    if (token.kind === "re") return new RegExp(token.value, token.flags);
    throw new Error(`gitlab-rules: unexpected "${token.value}" in "${expr}"`);
  };
  const comparison = (): boolean => {
    if (peek()?.kind === "paren" && peek()?.value === "(") {
      at += 1;
      const inner = or();
      at += 1; // ")"
      return inner;
    }
    const left = operand();
    const op = peek();
    if (op?.kind !== "op" || op.value === "&&" || op.value === "||") {
      return typeof left === "string" && left !== "";
    }
    at += 1;
    const right = operand();
    switch (op.value) {
      case "==":
        return left === right;
      case "!=":
        return left !== right;
      case "=~":
        return typeof left === "string" && right instanceof RegExp && right.test(left);
      case "!~":
        return !(typeof left === "string" && right instanceof RegExp && right.test(left));
      default:
        throw new Error(`gitlab-rules: unknown operator ${op.value}`);
    }
  };
  const and = (): boolean => {
    let value = comparison();
    while (peek()?.value === "&&") {
      at += 1;
      value = comparison() && value;
    }
    return value;
  };
  const or = (): boolean => {
    let value = and();
    while (peek()?.value === "||") {
      at += 1;
      value = and() || value;
    }
    return value;
  };
  const result = or();
  if (at !== tokens.length) throw new Error(`gitlab-rules: "${expr}" has trailing tokens`);
  return result;
}

export interface Rule {
  if?: string;
  when?: string;
  allow_failure?: boolean;
  changes?: string[] | { paths: string[] };
}

/**
 * A `changes` glob, as GitLab matches one (Ruby's `File.fnmatch` with
 * `FNM_PATHNAME | FNM_DOTMATCH | FNM_EXTGLOB`): a double star and a slash
 * are any number of directories, none included, and a single star stays
 * inside one.
 */
export function globMatches(glob: string, path: string): boolean {
  let pattern = "";
  for (let i = 0; i < glob.length; i += 1) {
    if (glob.startsWith("**/", i)) {
      pattern += "(?:.*/)?";
      i += 2;
    } else if (glob.startsWith("**", i)) {
      pattern += ".*";
      i += 1;
    } else if (glob[i] === "*") {
      pattern += "[^/]*";
    } else if (glob[i] === "?") {
      pattern += "[^/]";
    } else {
      pattern += glob[i]!.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
  }
  return new RegExp(`^${pattern}$`).test(path);
}

/**
 * The first rule that matches decides; none matching means the job or
 * pipeline is not created. A rule with `changes` matches only when one of
 * `changed` matches one of its globs, so a caller evaluating such a rule
 * says what changed.
 */
export function decide(
  rules: readonly Rule[],
  vars: Vars,
  changed?: readonly string[],
): Rule | null {
  for (const rule of rules) {
    if (rule.if !== undefined && !evaluate(rule.if, vars)) continue;
    if (rule.changes !== undefined) {
      if (changed === undefined)
        throw new Error("gitlab-rules: a rule has `changes`: pass the changed paths");
      const globs = Array.isArray(rule.changes) ? rule.changes : rule.changes.paths;
      if (!changed.some((path) => globs.some((glob) => globMatches(glob, path)))) continue;
    }
    return rule.when === "never" ? null : rule;
  }
  return null;
}
