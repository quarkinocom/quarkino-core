import { existsSync, readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import ts from "typescript";

/**
 * Where `src/` throws an error a client can be answered with, and which key
 * each one carries (M80 T80.6).
 *
 * The TypeScript checker does the reading, not a pattern. A key reaches a throw
 * as a literal (`{ messageKey: "wallet.insufficient_funds" }`), as a choice
 * between literals, as a value whose TYPE is a union of literals, or as the
 * argument of a small `refuse(path, key)` helper; a pattern sees the first and
 * calls the tree covered. What the checker cannot resolve either (a key read
 * off a record, or assembled from a template) is returned as a site with
 * `keys: null`, and `declared.ts` has to speak for it.
 */

export interface ThrowSite {
  /** Repository-relative, forward slashes. */
  readonly file: string;
  readonly line: number;
  readonly className: string;
  readonly status: number;
  readonly code: string;
  /**
   * The keys this site can answer with. Empty when the site names none (the
   * class's default key applies); `null` when it names one the scan cannot read.
   */
  readonly keys: readonly string[] | null;
  /** The source text of the key expression, when there is one. */
  readonly expression: string | null;
  /** The key may be `undefined` when this runs, so the class's default answers too. */
  readonly mayDefault: boolean;
}

export interface ScanResult {
  readonly sites: readonly ThrowSite[];
  /** Every `{ status, code }` an `AppError` class can be constructed with. */
  readonly classes: ReadonlyArray<{ name: string; status: number; code: string }>;
  readonly filesRead: number;
}

interface ClassInfo {
  status: number;
  code: string;
}

const MAX_DEPTH = 8;

/** Every non-test `.ts` file under `directory`, absolute. */
function sourcesUnder(directory: string): string[] {
  if (!existsSync(directory)) return [];
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const at = join(directory, entry.name);
    if (entry.isDirectory()) return sourcesUnder(at);
    return entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts") ? [at] : [];
  });
}

/**
 * `alsoUnder` names directories outside `src/` (repository-relative) whose
 * throw sites are read in the same program: a module that is not part of the
 * core (#1381). Whose list a site's key belongs in is the caller's to say, by
 * the site's `file`.
 *
 * `exceptUnder` names directories under `src/` that are read for nothing:
 * neither their throws nor their calls. The core's list is read with
 * `src/projects` left out (#1453): a core helper that throws the key it is
 * handed (`tooManyRequests`) would otherwise read a project's literal through
 * the project's call, as the core's key, in every fork. The program still
 * type-checks those files when the core imports them; only the reading skips
 * them.
 */
export function scanErrorKeys(
  repo: string,
  alsoUnder: readonly string[] = [],
  exceptUnder: readonly string[] = [],
): ScanResult {
  const configPath = resolve(repo, "tsconfig.json");
  const config = ts.readConfigFile(configPath, (path) => ts.sys.readFile(path));
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, repo);
  const srcRoot = resolve(repo, "src") + "/";
  const outside = alsoUnder.map((path) => resolve(repo, path) + "/");
  const excluded = exceptUnder.map((path) => resolve(repo, path) + "/");
  const inScope = (file: string): boolean =>
    (file.startsWith(srcRoot) || outside.some((root) => file.startsWith(root))) &&
    !excluded.some((root) => file.startsWith(root));
  const rootNames = [
    ...parsed.fileNames.filter((file) => file.startsWith(srcRoot) && !file.endsWith(".test.ts")),
    ...outside.flatMap((root) => sourcesUnder(root)),
  ];
  const program = ts.createProgram({ rootNames, options: { ...parsed.options, noEmit: true } });
  const checker = program.getTypeChecker();
  const files = program
    .getSourceFiles()
    .filter(
      (file) =>
        inScope(file.fileName) &&
        !file.fileName.endsWith(".test.ts") &&
        !file.fileName.includes("/src/generated/"),
    );

  const resolved = (symbol: ts.Symbol | undefined): ts.Symbol | undefined =>
    symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;

  const classOf = (expression: ts.Expression): ts.ClassDeclaration | undefined => {
    const symbol = resolved(checker.getSymbolAtLocation(expression));
    return symbol?.declarations?.find(ts.isClassDeclaration);
  };

  const baseOf = (declaration: ts.ClassDeclaration): ts.ClassDeclaration | undefined => {
    const clause = declaration.heritageClauses?.find(
      (heritage) => heritage.token === ts.SyntaxKind.ExtendsKeyword,
    );
    const base = clause?.types[0]?.expression;
    return base ? classOf(base) : undefined;
  };

  const isAppError = (declaration: ts.ClassDeclaration): boolean =>
    declaration.name?.text === "AppError" &&
    declaration.getSourceFile().fileName.endsWith("/src/utils/app-error.ts");

  const derives = (declaration: ts.ClassDeclaration | undefined): boolean => {
    for (let at = declaration, hops = 0; at && hops < 8; at = baseOf(at), hops++) {
      if (isAppError(at)) return true;
    }
    return false;
  };

  const superCall = (declaration: ts.ClassDeclaration): ts.CallExpression | undefined => {
    const constructor = declaration.members.find(ts.isConstructorDeclaration);
    let found: ts.CallExpression | undefined;
    const visit = (node: ts.Node): void => {
      if (found) return;
      if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.SuperKeyword) {
        found = node;
        return;
      }
      ts.forEachChild(node, visit);
    };
    if (constructor?.body) visit(constructor.body);
    return found;
  };

  /** `{ status, code }` read off `(404, ERROR_CODES.NOT_FOUND, …)`. */
  const statusAndCode = (args: readonly ts.Expression[]): ClassInfo | undefined => {
    const [status, code] = args;
    if (!status || !code || !ts.isNumericLiteral(status)) return undefined;
    const type = checker.getTypeAtLocation(code);
    return type.isStringLiteral() ? { status: Number(status.text), code: type.value } : undefined;
  };

  const infoCache = new Map<ts.ClassDeclaration, ClassInfo | undefined>();
  const infoOf = (declaration: ts.ClassDeclaration): ClassInfo | undefined => {
    if (infoCache.has(declaration)) return infoCache.get(declaration);
    const call = superCall(declaration);
    const own = call ? statusAndCode(call.arguments) : undefined;
    const base = baseOf(declaration);
    const info = own ?? (base && !isAppError(base) ? infoOf(base) : undefined);
    infoCache.set(declaration, info);
    return info;
  };

  // Every call and construction in the tree, by what it calls: a key passed
  // through a parameter is read at the places that pass it.
  const callsOf = new Map<ts.Symbol, Array<ts.CallExpression | ts.NewExpression>>();
  const constructions: ts.NewExpression[] = [];
  const superCalls: ts.CallExpression[] = [];
  const classes: ts.ClassDeclaration[] = [];
  for (const file of files) {
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
        if (node.expression.kind === ts.SyntaxKind.SuperKeyword) {
          superCalls.push(node as ts.CallExpression);
        } else {
          const symbol = resolved(checker.getSymbolAtLocation(node.expression));
          if (symbol) {
            const list = callsOf.get(symbol) ?? [];
            list.push(node);
            callsOf.set(symbol, list);
          }
          if (ts.isNewExpression(node)) constructions.push(node);
        }
      } else if (ts.isClassDeclaration(node)) {
        classes.push(node);
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
  }

  /** The symbol a call names when it calls the function `parameter` belongs to. */
  const callableOf = (parameter: ts.ParameterDeclaration): ts.Symbol | undefined => {
    const fn = parameter.parent;
    if (ts.isConstructorDeclaration(fn)) {
      return fn.parent.name ? checker.getSymbolAtLocation(fn.parent.name) : undefined;
    }
    if (ts.isFunctionDeclaration(fn) || ts.isMethodDeclaration(fn)) {
      return fn.name ? checker.getSymbolAtLocation(fn.name) : undefined;
    }
    if (
      (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) &&
      ts.isVariableDeclaration(fn.parent) &&
      ts.isIdentifier(fn.parent.name)
    ) {
      return checker.getSymbolAtLocation(fn.parent.name);
    }
    return undefined;
  };

  const literalsOfType = (node: ts.Expression): string[] | null => {
    const type = checker.getTypeAtLocation(node);
    const members = type.isUnion() ? type.types : [type];
    const present = members.filter(
      (member) => !(member.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null)),
    );
    if (present.length === 0 || !present.every((member) => member.isStringLiteral())) return null;
    return present.map((member) => (member as ts.StringLiteralType).value);
  };

  function keysOf(node: ts.Expression, depth: number): string[] | null {
    let expression = node;
    while (
      ts.isParenthesizedExpression(expression) ||
      ts.isAsExpression(expression) ||
      ts.isNonNullExpression(expression) ||
      ts.isSatisfiesExpression(expression)
    ) {
      expression = expression.expression;
    }
    if (ts.isStringLiteral(expression) || ts.isNoSubstitutionTemplateLiteral(expression)) {
      return [expression.text];
    }
    // "No key here" is an answer, and the other branches supply the keys.
    if (
      expression.kind === ts.SyntaxKind.NullKeyword ||
      (ts.isIdentifier(expression) && expression.text === "undefined")
    ) {
      return [];
    }
    if (ts.isConditionalExpression(expression)) {
      const yes = keysOf(expression.whenTrue, depth);
      const no = keysOf(expression.whenFalse, depth);
      return yes && no ? [...yes, ...no] : null;
    }
    if (
      ts.isBinaryExpression(expression) &&
      (expression.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken ||
        expression.operatorToken.kind === ts.SyntaxKind.BarBarToken)
    ) {
      const left = keysOf(expression.left, depth);
      const right = keysOf(expression.right, depth);
      return left && right ? [...left, ...right] : null;
    }
    const typed = literalsOfType(expression);
    if (typed) return typed;
    if (depth >= MAX_DEPTH) return null;
    if (ts.isPropertyAccessExpression(expression)) {
      return memberKeys(expression.expression, expression.name.text, depth + 1);
    }
    if (ts.isElementAccessExpression(expression)) {
      // `TABLE[reason]`: whichever row it picks, the key is one of the table's.
      const table = tableOf(expression.expression);
      if (!table) return null;
      const keys: string[] = [];
      for (const property of table.properties) {
        if (!ts.isPropertyAssignment(property)) return null;
        const from = keysOf(property.initializer, depth + 1);
        if (!from) return null;
        keys.push(...from);
      }
      return keys;
    }
    if (ts.isCallExpression(expression)) {
      // A function that picks the key: every `return` of it is a candidate.
      return through(expression, (returned) => {
        const keys: string[] = [];
        for (const value of returned) {
          const from = keysOf(value, depth + 1);
          if (!from) return null;
          keys.push(...from);
        }
        return keys;
      });
    }
    if (!ts.isIdentifier(expression)) return null;

    // In `{ messageKey }` the name is the property AND the variable; the
    // variable is the one that was written somewhere.
    const symbol = resolved(
      ts.isShorthandPropertyAssignment(expression.parent)
        ? checker.getShorthandAssignmentValueSymbol(expression.parent)
        : checker.getSymbolAtLocation(expression),
    );
    const declaration = symbol?.declarations?.[0];
    if (!declaration) return null;
    if (ts.isVariableDeclaration(declaration) && declaration.initializer) {
      const list = declaration.parent;
      const constant = ts.isVariableDeclarationList(list) && list.flags & ts.NodeFlags.Const;
      return constant ? keysOf(declaration.initializer, depth + 1) : null;
    }
    if (!ts.isParameter(declaration) || !ts.isIdentifier(declaration.name)) return null;
    const here = bound.get(declaration);
    if (here) return keysOf(here, depth + 1);
    const callable = callableOf(declaration);
    const index = declaration.parent.parameters.indexOf(declaration);
    const calls = callable ? (callsOf.get(callable) ?? []) : [];
    if (calls.length === 0) return null;
    const keys: string[] = [];
    for (const call of calls) {
      const argument = call.arguments?.[index];
      // A call that leaves the argument out takes the parameter's default, or
      // passes no key at all; either way it adds none here.
      if (!argument) {
        if (declaration.initializer) {
          const fallback = keysOf(declaration.initializer, depth + 1);
          if (!fallback) return null;
          keys.push(...fallback);
        } else if (!declaration.questionToken) return null;
        continue;
      }
      const passed = keysOf(argument, depth + 1);
      if (!passed) return null;
      keys.push(...passed);
    }
    return keys;
  }

  /**
   * The arguments of the call being read through, by the parameter each binds.
   * Without it, `byteLimitRefusal(UPLOAD_TOO_LARGE, n)` would answer with the
   * keys of every caller's table rather than of this caller's.
   */
  const bound = new Map<ts.ParameterDeclaration, ts.Expression>();

  /** Read `fn`'s returns as this `call` sees them. */
  function through<T>(call: ts.CallExpression, read: (returned: ts.Expression[]) => T): T | null {
    const fn = bodyOf(call);
    const returned = fn ? returnsOf(fn) : null;
    if (!fn || !returned) return null;
    const added: ts.ParameterDeclaration[] = [];
    fn.parameters.forEach((parameter, index) => {
      const argument = call.arguments[index];
      if (argument && !bound.has(parameter)) {
        bound.set(parameter, argument);
        added.push(parameter);
      }
    });
    try {
      return read(returned);
    } finally {
      for (const parameter of added) bound.delete(parameter);
    }
  }

  type FunctionWithBody = ts.FunctionDeclaration | ts.ArrowFunction | ts.FunctionExpression;

  function bodyOf(call: ts.CallExpression): FunctionWithBody | null {
    const symbol = resolved(checker.getSymbolAtLocation(call.expression));
    const declaration = symbol?.declarations?.[0];
    const fn =
      declaration && ts.isVariableDeclaration(declaration) ? declaration.initializer : declaration;
    if (
      !fn ||
      !(ts.isFunctionDeclaration(fn) || ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) ||
      !fn.body
    ) {
      return null;
    }
    return fn;
  }

  /** The object literal a constant names. */
  function tableOf(expression: ts.Expression): ts.ObjectLiteralExpression | null {
    if (!ts.isIdentifier(expression)) return null;
    const declaration = resolved(checker.getSymbolAtLocation(expression))?.declarations?.[0];
    if (!declaration || !ts.isVariableDeclaration(declaration)) return null;
    let value = declaration.initializer;
    while (value && (ts.isAsExpression(value) || ts.isSatisfiesExpression(value))) {
      value = value.expression;
    }
    return value && ts.isObjectLiteralExpression(value) ? value : null;
  }

  /** What a function can return. */
  function returnsOf(fn: FunctionWithBody): ts.Expression[] | null {
    if (!fn.body) return null;
    if (!ts.isBlock(fn.body)) return [fn.body];
    const returned: ts.Expression[] = [];
    const visit = (node: ts.Node): void => {
      if (ts.isFunctionLike(node)) return;
      if (ts.isReturnStatement(node) && node.expression) returned.push(node.expression);
      ts.forEachChild(node, visit);
    };
    ts.forEachChild(fn.body, visit);
    return returned.length > 0 ? returned : null;
  }

  /** The keys `object.name` can hold: read off the object where it is written. */
  function memberKeys(object: ts.Expression, name: string, depth: number): string[] | null {
    let expression = object;
    while (
      ts.isParenthesizedExpression(expression) ||
      ts.isAsExpression(expression) ||
      ts.isNonNullExpression(expression) ||
      ts.isSatisfiesExpression(expression)
    ) {
      expression = expression.expression;
    }
    if (depth > MAX_DEPTH) return null;
    if (ts.isObjectLiteralExpression(expression)) {
      for (const property of expression.properties) {
        if (!property.name || !ts.isIdentifier(property.name) || property.name.text !== name) {
          continue;
        }
        if (ts.isPropertyAssignment(property)) return keysOf(property.initializer, depth);
        if (ts.isShorthandPropertyAssignment(property)) return keysOf(property.name, depth);
      }
      return null;
    }
    if (ts.isConditionalExpression(expression)) {
      const yes = memberKeys(expression.whenTrue, name, depth);
      const no = memberKeys(expression.whenFalse, name, depth);
      return yes && no ? [...yes, ...no] : null;
    }
    const member = checker.getTypeAtLocation(expression).getProperty(name);
    if (member) {
      const type = checker.getTypeOfSymbolAtLocation(member, expression);
      const parts = (type.isUnion() ? type.types : [type]).filter(
        (part) => !(part.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null)),
      );
      if (parts.length > 0 && parts.every((part) => part.isStringLiteral())) {
        return parts.map((part) => (part as ts.StringLiteralType).value);
      }
    }
    if (ts.isCallExpression(expression)) {
      return through(expression, (returned) => {
        const keys: string[] = [];
        for (const value of returned) {
          const from = memberKeys(value, name, depth + 1);
          if (!from) return null;
          keys.push(...from);
        }
        return keys;
      });
    }
    if (!ts.isIdentifier(expression)) return null;
    const declaration = resolved(checker.getSymbolAtLocation(expression))?.declarations?.[0];
    if (!declaration) return null;
    if (ts.isVariableDeclaration(declaration) && declaration.initializer) {
      return memberKeys(declaration.initializer, name, depth + 1);
    }
    if (!ts.isParameter(declaration) || !ts.isIdentifier(declaration.name)) return null;
    const here = bound.get(declaration);
    if (here) return memberKeys(here, name, depth + 1);
    const callable = callableOf(declaration);
    const index = declaration.parent.parameters.indexOf(declaration);
    const calls = callable ? (callsOf.get(callable) ?? []) : [];
    if (calls.length === 0) return null;
    const keys: string[] = [];
    for (const call of calls) {
      const argument = call.arguments?.[index] ?? declaration.initializer;
      if (!argument) return null;
      const passed = memberKeys(argument, name, depth + 1);
      if (!passed) return null;
      keys.push(...passed);
    }
    return keys;
  }

  /** The expression that names the key among a constructor's arguments. */
  const keyExpression = (
    args: readonly ts.Expression[],
  ): { found: ts.Expression | null; opaque: ts.Expression | null } => {
    for (const argument of args) {
      if (ts.isObjectLiteralExpression(argument)) {
        for (const property of argument.properties) {
          if (!property.name || !ts.isIdentifier(property.name)) continue;
          if (property.name.text !== "messageKey") continue;
          if (ts.isPropertyAssignment(property))
            return { found: property.initializer, opaque: null };
          if (ts.isShorthandPropertyAssignment(property)) {
            return { found: property.name, opaque: null };
          }
        }
      }
    }
    // No argument writes the key out. One built somewhere else may carry it.
    for (const argument of args) {
      if (checker.getTypeAtLocation(argument).getProperty("messageKey")) {
        return { found: null, opaque: argument };
      }
    }
    return { found: null, opaque: null };
  };

  const sites: ThrowSite[] = [];
  const record = (
    node: ts.Node,
    className: string,
    info: ClassInfo,
    args: readonly ts.Expression[],
    positional: ts.Expression | undefined,
  ): void => {
    const source = node.getSourceFile();
    const { found, opaque } = positional
      ? { found: positional, opaque: null }
      : keyExpression(args);
    const expression = found ?? opaque;
    // `undefined` written out is the same as writing nothing.
    const absent =
      expression !== null &&
      ts.isIdentifier(expression) &&
      expression.text === "undefined" &&
      found !== null;
    sites.push({
      file: relative(repo, source.fileName).split("\\").join("/"),
      line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1,
      className,
      status: info.status,
      code: info.code,
      keys:
        expression === null || absent
          ? []
          : found
            ? keysOf(found, 0)
            : opaque
              ? memberKeys(opaque, "messageKey", 0)
              : null,
      expression: expression === null || absent ? null : expression.getText(),
      mayDefault:
        (found !== null &&
          !absent &&
          Boolean(checker.getTypeAtLocation(found).flags & ts.TypeFlags.Undefined)) ||
        (found !== null &&
          checker.getTypeAtLocation(found).isUnion() &&
          (checker.getTypeAtLocation(found) as ts.UnionType).types.some(
            (member) => member.flags & ts.TypeFlags.Undefined,
          )),
    });
  };

  for (const node of constructions) {
    const declaration = classOf(node.expression);
    if (!declaration || !derives(declaration)) continue;
    const args = node.arguments ?? [];
    if (isAppError(declaration)) {
      // The base class is built positionally: (status, code, message, details, key).
      const info = statusAndCode(args);
      if (info) record(node, "AppError", info, [], args[4] ?? undefined);
      continue;
    }
    const info = infoOf(declaration);
    if (info) record(node, declaration.name?.text ?? "(anonymous)", info, args, undefined);
  }

  // A subclass that fixes its key in its own constructor names it in `super(…)`.
  for (const call of superCalls) {
    const owner = call.getSourceFile().fileName.endsWith("/src/utils/app-error.ts")
      ? undefined
      : classes.find(
          (declaration) =>
            declaration.getSourceFile() === call.getSourceFile() &&
            declaration.pos <= call.pos &&
            call.end <= declaration.end,
        );
    if (!owner || !derives(owner)) continue;
    const info = infoOf(owner);
    const { found, opaque } = keyExpression(call.arguments);
    if (info && (found || opaque)) {
      record(call, owner.name?.text ?? "(anonymous)", info, call.arguments, undefined);
    }
  }

  const seen = new Map<string, { name: string; status: number; code: string }>();
  for (const declaration of classes) {
    if (!derives(declaration) || isAppError(declaration)) continue;
    const info = infoOf(declaration);
    const name = declaration.name?.text;
    if (info && name) seen.set(name, { name, ...info });
  }
  // The base class itself, wherever it is built directly.
  for (const site of sites) {
    if (site.className === "AppError") {
      seen.set(`AppError:${site.status}:${site.code}`, {
        name: "AppError",
        status: site.status,
        code: site.code,
      });
    }
  }

  sites.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
  return {
    sites,
    classes: [...seen.values()].sort((a, b) => a.name.localeCompare(b.name)),
    filesRead: files.length,
  };
}
