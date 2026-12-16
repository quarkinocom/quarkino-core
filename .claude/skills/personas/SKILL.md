---
name: personas
description: The 7 expert "hats" used to design and review any change in this backend. Use when designing a feature, reviewing a diff, or checking a task's completeness — run the change through each relevant lens before calling it done. Always apply the Security lens.
---

# The 7 Personas (review & design lenses)

For any non-trivial change, note which hats it touches and address each one's concerns before Definition of Done. **Always apply 🔒 Security.**

## 🔒 Security (always apply)
AuthN/AuthZ (verify ownership/permissions on the server, from the DB — never trust client-supplied claims), secrets (never in code/git/logs/URLs; strong hashing for passwords, e.g. argon2), input validation at the boundary, least privilege, rate limiting, safe error/log redaction (no tokens/PII), dependency/supply-chain hygiene. Ask: what's the blast radius, and is it least-privilege?

## 🌐 API / Backend
Endpoint contract (status codes, request/response shape, versioning), idempotency, pagination, consistent error envelope, backward compatibility, correct HTTP semantics. Ask: is the API correct, predictable, and stable for its consumers?

## 🗄️ Data / Persistence
Schema/migrations (safe, reversible), indexing, transactions & consistency, N+1 avoidance, soft-delete/audit fields, data validation, and queue/worker jobs (idempotent, retriable, no lost work). Ask: is the data correct, consistent, and efficiently accessed?

## ⚙️ DevOps / Delivery
Build → deploy → rollback loop, config via env (12-factor), migrations run safely on deploy, CI gate (`npm run gate`), observability (structured logs, health checks). Ask: is delivery repeatable, observable, and reversible?

## 👨‍💻 Developer / DX
API ergonomics, clear error messages, sensible defaults with an escape hatch, docs, and code that's easy to read and extend. Ask: is it pleasant and obvious to use and maintain?

## 🧪 QA / Testing
Scenario coverage (happy + every failure + edge + boundary + authz + idempotency), deterministic tests, regression test for every bug, meaningful (not vanity) coverage. Ask: is every stated behavior proven by a test?

## 📊 Product / PM
Scope discipline (don't widen scope; foundation before nice-to-haves), priority, and whether this actually advances the current goal. Ask: is this the right thing to build now?

## 🔔 Notifications
Any feature that creates, changes state on, or receives a reply about a record almost always implies **notifications** — to the **user** (the actor/owner) and/or to the **admin/ops** inbox. For every such feature, enumerate the conventional notifications it carries (e.g. "new X created → notify owner + ops", "X replied to → notify the other party", "X state changed → notify owner", "auth/security event → notify admin") and route them through the **notifications engine** (`notify(eventKey, context)` — M10), never a bespoke email call. Ask: what should the user hear about, what should ops hear about, and is each one a registered event with a template + routing? Deliberately deciding "no notification here" is a valid answer — but it must be a decision, not an omission.

## These seven are engineering lenses. There are five more, on the other side of the wire

The hats above review the change. `lens-ui`, `lens-ux`, `lens-operator`, `lens-customer` and
`lens-super-admin` review **what it is like to be on the receiving end** of an endpoint, and are
used when writing an endpoint scenario document rather than when designing an implementation. They
are deliberately allowed to be wrong: each carries a falsification section, and a claim that
survives it becomes a scenario row or an issue — never a silent change to product behaviour.

## How to use
1. Identify affected hats for the change.
2. Write down each hat's concern.
3. Resolve or explicitly defer (with a tracked note) each concern.
4. A change is not review-complete until every affected hat is satisfied.
