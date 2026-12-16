# R6-E — M57, Import / Export Follow-ups

**Read `docs/milestones/lane-contract.md` and `docs/milestones/R6-round.md` first.**

## What this milestone is

The engine M42 built works. This is its own backlog: the conveniences that are small **because** the
engine exists, and the one acceptance criterion M42 delivered unmet and split out rather than
quietly dropping.

| issue    |        |                                                                                  |
| -------- | ------ | -------------------------------------------------------------------------------- |
| **#373** | medium | Import templates — a downloadable file with the right columns and an example row |
| **#377** | medium | JSON and JSONL formats                                                           |
| **#372** | medium | More importers — customers, and content entries                                  |
| **#376** | medium | Column-set presets per exporter                                                  |
| **#496** | medium | Redirect import and export                                                       |
| **#375** | medium | Export as a saved-view action                                                    |
| **#370** | medium | Scheduled recurring exports to an external destination                           |
| **#673** | medium | Import preview: show the RESOLVED price effect, not only the stored figure       |
| **#374** | low    | Scaffolding commands (`MakeExporter` / `MakeImporter`)                           |

**Nothing here is critical and that is the point.** It is nine small, low-risk pieces on machinery
that is already proven, in a subsystem no other lane in this round touches. It is the lane that makes
the round's wall-clock rather than the lane that makes its risk.

## Where the real value is, and it is not evenly spread

**#372 is the one with a customer behind it.** _More importers — customers, and content entries_ is
what a white-label instance needs to bring its data in at all. Everything else improves an operator's
afternoon; this decides whether a second instance can be sold. Treat it as the milestone's spine, and
if the milestone runs short of time, it is the last thing to cut rather than the first.

**#373 is its cheapest multiplier.** A downloadable template generated from the importer definition
turns "here is a spreadsheet, good luck" into a filled-in first row. Generated from the definition, so
a new importer gets one for free.

**#673 is M42's own honest debt.** Its AC asked the preview to show the **resolved** effect — what a
buyer would actually be charged after price lists, customer groups and sale rules — and what shipped
shows what the **stored** `EntryPrice` row will become. The lane split it out rather than claiming it.

Read its framing before you build: **an import preview is about what will be _written_, not what a
buyer will be _charged_.** That was the coordinator's reading and it may be wrong. If you conclude the
resolved figure genuinely belongs in the preview, say so — an operator importing a price list wants to
know what the shop will charge, and "the stored figure will become X" is not that. **Decide it
deliberately and record it either way.**

## Things that will bite

**#370 sends files to an external destination — SFTP or a bucket.** That is the largest disclosure
surface in the system, on a schedule, unattended. 🔒 It needs: credentials through the secret-box and
never an env var (the owner's standing rule), a destination that cannot be changed without the
capability that created it, and the same personal-column gating a manual export gets. **A scheduled
export that bypasses D42.4's permission split would be the whole disclosure policy undone by a
convenience.**

**#377's JSONL is not a formatting choice, it is a correctness one.** The reason a developer wants it
is precisely that a spreadsheet's coercion is what destroys a migration — a leading zero, a long
number becoming scientific notation, a date guessed into another century. Say in the MR what JSONL
preserves that CSV does not, because that is the argument for the task existing.

**#496 hands M42's engine a file of thousands of redirects.** Two things it must not do: create a
redirect **loop**, and silently overwrite an existing redirect whose target somebody chose. Both are
per-row validation the engine already supports; use it rather than validating the file up front.

**#372's content-entry importer meets every registry in the project.** Entries carry blocks, terms,
specs, prices, translations and references. **Decide what an entry import may and may not create**,
declare it, and refuse the rest — an importer that creates content types because a column named one
is how a migration invents a schema nobody designed.

**#375 depends on `SavedView`**, and #674 records that `OrganizationSetting`'s overlay has almost no
reader. Check before you assume saved views behave per-organisation.

## Registries and the standing checklist

Every new importer or exporter is a **definition**, not a new engine — that is D42.1's whole shape.
If you find yourself adding a second code path, stop.

New models take the full checklist. Note the export-bundle registry's **two directions**:
`holds: "personal"` + `full`/`summary` **must** appear in `SECTION_OF` or `DEFERRED_SECTIONS`;
`holds: "personal"` + `none` **must not**. The absence obligation is the one that catches a lane
being tidy.

**Rate-limit tiers are in force.** An export that reads a whole table is a **`metered`** candidate;
so is a scheduled one. If you add one, declare it with a one-line reason.

## Start

`/do-milestone M57` — breakdown into `docs/milestones/M57-import-export-followups.md`, task ids
`T57.n`. Present it and wait for approval. **Sequence #372 and #373 first** and say so; the rest can
follow in any order that suits the code.
