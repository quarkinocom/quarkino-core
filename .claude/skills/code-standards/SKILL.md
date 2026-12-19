---
name: code-standards
description: TypeScript/Node coding standards for this backend — runtime version, typing, naming, comments, error handling, lint/format, and security-by-default. Use whenever writing or reviewing any code in the repo.
---

# Code Standards

## Runtime & language
- **Node 26 (per `.nvmrc`)** for all project code. Don't use APIs unavailable in Node 26.
- **TypeScript strict mode. No `any`** — use `unknown` + narrowing, generics, or precise types. Avoid non-null `!` unless provably safe (comment why). No implicit `any` in params/returns.
- Match the project's `tsconfig`/module system; the build is `tsc` → `dist/` (dev runs via `tsx`).

## Lint & format (gates)
- **ESLint** must pass with **zero warnings** (`npm run lint` = `eslint . --max-warnings=0`).
- **Prettier** is the formatter (`npm run format` to fix). `format:check` is in the gate and is deliberately **local only** — CI does not run it, so a formatting problem is entirely yours to catch. Don't hand-fight the formatter.
- `npm run typecheck` (`tsc --noEmit`) must be clean, including test files.

## Naming & files
- `camelCase` for variables/functions, `PascalCase` for types/classes/interfaces, `UPPER_SNAKE` for constants.
- Keep the existing file-naming convention consistent (e.g. `*.service.ts`, `*.controller.ts`, `*.repository.ts`, `*.route.ts`, `*.util.ts` — mirror what the repo already uses).
- One primary export concept per file. Small, focused functions with early returns.

## Comments
- Explain **why**, not **what**. Code says what; comments justify decisions, note invariants, warn about edge cases.
- JSDoc on public service/controller methods (params, returns, throws).
- No commented-out code. No dead code. Comment density matches the surrounding file.
- **Never reference AI/assistant/copilot in any comment.** (Owner rule — no AI trace anywhere.)

## Error handling
- Use a typed error hierarchy (e.g. an `AppError` base with typed subclasses); never throw bare strings; never swallow errors silently.
- No floating promises; every async path handles rejection. No unhandled rejections.
- Redact secrets/tokens/PII from all logs and error messages (structured logging via pino).

## Security by default
- Validate every external input at the boundary (schema/DTO — Fastify schema or a validation lib). Reject unknown fields.
- Parameterized DB access only (Prisma) — never string-concatenated SQL.
- Passwords hashed with a strong KDF (argon2). Secrets never in code, git, images, logs, or URLs/query strings.
- Authorize on every mutating/ownership-bearing endpoint; resolve ownership from the DB, not from client token claims. Apply least privilege for tokens/service accounts.

## Consistency
Read neighboring files before writing; mirror their structure, imports, and style. Uniformity across the codebase is a requirement ("our handwriting").
