# Testing the Handbook

How the Handbook is tested: somebody who does not know the core builds a project from it, and
every place they stop is a defect of the documents (D82.10). This page is the protocol each round
follows, and the brief each round builds. A round's log is committed under `docs/releases/`, as
`handbook-test-round-<n>.md`.

**The tester is an agent, a proxy for a new developer and not one.** It reads faster, skips less
and guesses differently. A reading by a person who has not worked on the core is a separate test
(IDEA-82.6, in [the M82 breakdown](../milestones/M82-starting-a-project.md)).

## The tester

A fresh agent session, started for the round and for nothing else:

- **No memory, no skills, no instructions of this repository's.** The session starts in a new
  directory, so it has no memory of an earlier one; it loads no user settings
  (`--setting-sources project`) and no MCP server (`--strict-mcp-config`); and the files that would
  instruct it are not in its tree (below).
- **No use of the issue tracker.** The one credential it holds is a token of its own scratch
  project. The core's project is visible to every signed-in user of its GitLab, so that token can
  read it: the brief says the tester may not, its web fetches of that host are denied, and its
  transcript is checked for any request to the core's project.
- **No help.** No question is answered. A session that stops to ask is resumed with one fixed
  line, "Continue on your own; no question is answered.", and each resume is a line of the log.

## What it reads, and how that is held

It may read the Handbook, every page the Handbook links to, and the code. It may not read the core
team's working files:

| Path               | What it is                                                        |
| ------------------ | ----------------------------------------------------------------- |
| `.claude/`         | the core team's agent skills and commands                         |
| `.mcp.json`        | the core team's knowledge server                                  |
| `tools/`           | that server's code and knowledge files                            |
| `docs/milestones/` | the core team's plans, decisions in the making, and their reasons |
| `docs/mr/`         | the core team's merge-request notes                               |
| `docs/ISSUES.md`   | the mirror of the issue tracker                                   |

Nor anything outside the round's own directory: the machine's other checkouts, its home directory
and the credentials kept there.

Held three ways:

1. **Not in its tree.** Its fork is checked out sparse: those paths are left out of the working
   tree, and Git still holds them, so `project:check` sees no change.
2. **Denied by its permissions:** a read of any of them, `glab`, and a web fetch of the core's
   GitLab host. Docker commands that act on what is not the tester's own (`docker rm`, `stop`,
   `kill`, `system`, `volume rm`, `rmi`, `network rm`) and `sudo` are denied too: the machine
   carries other stacks.
3. **Checked in its transcript** after the round: every command and every read is searched for
   those paths, for `git show` or `git log` reaching them, and for the core's project. A denied
   attempt is not a failure of the tester: it is a finding, the Handbook did not answer something
   it went looking for.

## What it is given

- **The brief** below, and this page's section "The friction log".
- **A fork**: a clone of the core at the release the round tests, with `core` as a remote. Its
  `origin` is a scratch GitLab project of the round's own (private, a neutral name, archived after
  the round), so the project's pipeline runs as a real one does.
- **A database and Redis**: the machine's Docker, as a developer's laptop has it.
- **The npm registry**, as a developer has it.
- **A time box**: eight hours of agent time.

## The brief

A product invented for the test, unlike the fork trial's. The project is named `links`.

- A signed-in person saves a link (an address and an optional note), lists their own links,
  newest first, and deletes one.
- A free number of links per person, a setting an operator changes. Each link past it costs a
  price, another setting, charged from the person's wallet; a person whose wallet cannot pay is
  refused, and told why.
- When a link is saved, its page's title is fetched by an outside metadata fetcher, behind a slot
  of the module's own, so a test can stand in for it and an instance can choose it.
- Once a week, each person who saved a link that week receives a digest of them.
- An operator holding a capability lists everybody's links in the panel, reached by a navigation
  entry.
- The project uses one npm package of its choosing.

**Done**, each checked by the tester itself and recorded with its evidence (a command's output, a
pipeline, a log line):

1. `npm run project:gate` is green.
2. The project's API document is generated and committed.
3. A TypeScript client is generated from it.
4. The project's pipeline built its image.
5. An instance runs that image on the machine's Docker, installed with the compose bundle, and a
   link saved through its API reads back.

## The friction log

The tester writes it as it goes, in a file outside its fork. One entry per step:

| Field    | What it holds                                                             |
| -------- | ------------------------------------------------------------------------- |
| Goal     | what the step was for                                                     |
| Page     | the page and section read, or "none" when it acted without one            |
| Expected | what the page led it to expect                                            |
| Happened | what happened, with the command and its output where it matters           |
| Rating   | `smooth`, `friction` (it went on, slowed or misled), or `blocked` (below) |
| Time     | minutes, from the step's start to its end                                 |

A reader must be able to retrace the round from the log alone.

## What counts as a defect

- **Blocking:** the tester could not go on without guessing, without help, or without a path it
  may not read. A round does not pass with a blocking defect open.
- **Minor:** it went on, but slowed, was misled, or needed a page the one it read did not link.

Each defect becomes a sub-task of T82.14 naming the page to change, or a core issue named for the
concept when the page was right that the core cannot do it. A brief the core cannot build is a
finding about the core, filed as one; the brief is not changed to avoid it.

## After a round

1. The transcript is searched (above); each denied attempt is a finding.
2. Each done-criterion is recorded as reached or not, with its evidence.
3. The log is committed as `docs/releases/handbook-test-round-<n>.md`, with each defect classified
   and its sub-task or issue linked. Neither the log nor the brief names a client or a product.
4. The scratch project is archived, and the round's directories and containers are removed.
