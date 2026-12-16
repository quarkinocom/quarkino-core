# T7A.8 · #698 — the gate, defined once. Sabotage evidence

Two sabotages, because the drift has two directions and only one of them is the one that was
noticed. Both were run against the **committed** fix (`44cb0130`), so `git checkout --` restores the
fix rather than the defect — the trap T7A.6 fell into, recorded in `T7A.6-sabotage.md`.

---

## Sabotage X — a command reaches CI and reaches no document

This is the shape #698 was filed for. `gen:collection:check`, `gen:index:check` and `spec:diff`
arrived in `.gitlab-ci.yml` one at a time and in nobody's list, and the discovery was a pipeline
going red on a lane that had done nothing wrong.

**The break** — one line into `test_job`'s script, exactly as the three strays arrived:

```yaml
- npm run audit:bounds
- npx tsx scripts/gate/run.ts --ci --group suite
```

**The failure, named:**

```
× 🔒 fails when a command is added to .gitlab-ci.yml and not to the definition
AssertionError: these commands run in CI and are in no document: add them to
`scripts/gate/definition.ts` with where and why they run, or take them out of
`.gitlab-ci.yml`. A gate written in two places is two gates, and only one of them is
read — which is how `gen:index:check` and `spec:diff` came to run in CI and appear in
nobody's list (#698): expected [ 'audit:bounds' ] to deeply equal []
```

`audit:bounds` was chosen because it is a real npm script that is deliberately **not** a gate step —
a tool somebody runs, not a command a change must pass. A sabotage using a fictional script would
have proved the scanner reads YAML; this one proves it distinguishes the two populations.

`Tests 1 failed | 4 passed` — the other four did not move, so the failure locates the defect rather
than colouring the file red.

---

## Sabotage Y — a command leaves the definition and its npm script stays behind

The direction that would make the fix cosmetic. If only Sabotage X were caught, the definition would
read as authoritative while a step quietly left the gate, and the document would be **more**
convincing than the prose it replaced.

**The break** — the `gen:index:check` entry deleted from `GATE`, leaving `package.json` unchanged:

```
$ command grep -c "gen:index:check" scripts/gate/definition.ts
1        # the doc-comment mention only; the step is gone
```

**The failure, named:**

```
× 🔒 fails when a command leaves the definition while its npm script is still there
AssertionError: package.json defines these and the gate definition does not mention
them. Either they are gate steps — declare them — or they are not, and the rule that
made them look like one (`*:check`, or the named five) needs narrowing here, in the
open: expected [ 'gen:index:check' ] to deeply equal []
```

`gen:index:check` is the right victim: it is one of the two commands that reached CI and no document
in the first place, so this is the original defect run backwards.

---

## A correction found by running Sabotage Y, not by reading the file

The first run of Sabotage Y failed **two** tests, not one. The scanner test — the one that proves
the corpus is not empty before any verdict is drawn from it — carried
`expect(gateRelevantScripts().length).toBe(GATE.length)`, which is a second, cruder statement of the
same verdict.

That is a defect in the guard even though it fails in the right direction: a red in the corpus check
would then be ambiguous between _the scanner has broken_ and _somebody dropped a step_, and the
first of those is the reading that makes every other assertion in the file worthless. The count
assertion was replaced with non-emptiness, and the verdict left to the two tests whose messages
explain it. Re-run: `Tests 1 failed | 4 passed`.

Worth stating plainly because the guard was green before the sabotage and would have stayed green:
**the ambiguity was only visible while the file was failing.**

---

## Restore

```
$ git checkout -- .gitlab-ci.yml scripts/gate/definition.ts
$ git status --porcelain
(clean)
$ npx vitest run test/unit/gate-definition.test.ts
Tests  5 passed (5)
```

---

## Sabotage Z — a twelfth copy, planted after the eleven were fixed

The issue said the gate lived in two places. Scanning for them found **eleven**, so a third
direction was added: a document that starts listing the commands again. Then that guard was
sabotaged, and the sabotage is the reason this section exists.

**The break** — a runnable gate list put back into the merge-request template:

````markdown
- [ ] Green gate:

```bash
npm run typecheck && npm run lint && npm run build
```
````

`````

**First run: `SABOTAGE_Z=0`. The guard passed, and the copy was there.**

The scan parsed ` ``` ` fences, and the merge-request checklist lives **inside** a
```` ```markdown ```` fence. The nested opener closed the outer block before the commands, so
the scanner read an empty region and reported nothing. It was green because it had stopped
reading — the defect this lane exists to remove, in the guard written to remove it, found only
because the sabotage was run and its result read rather than assumed.

**The fix:** a sliding eight-line window over the raw lines, which has no opinion about fences.
Re-verified against the whole instruction set first (no false positives on twelve documents),
then the sabotage re-run against the committed guard:

`````

× 🔒 fails when a document starts spelling the commands out again
AssertionError: a document is listing the gate's commands again. There is one list, in
`scripts/gate/definition.ts`; point the reader at `npm run gate` instead. […]

- ".claude/skills/merge-request/SKILL.md:90: a runnable list of typecheck, lint, build"

```

File, line and the commands it found. The planted copy is now also part of the test itself, in
its nested-fence position, so the regression that made this guard silent cannot come back
unnoticed.

**Restore:** `git checkout -- .claude/skills/merge-request/SKILL.md`; `Tests 6 passed (6)`.
```
