# Knowledge base index

Durable engineering knowledge for the Quarkino Core backend, served over MCP so a fresh or
compacted session can reload the picture. Source of truth = these markdown files (edit them to
keep current; or use the `append_note` tool).

- `02-architecture.md` — layered structure, conventions, auth, data model, testing.
- `09-content-engine-design.md` — fields + features (composable), i18n, query layer.
- `20-chat-bot-dialects.md` — Bale's bot API against Telegram's, for the `chat-bots` module: no
  webhook secret (path segment), four update kinds, always-Markdown text, wallet-only payment in
  rials with `inquireTransaction`, the paid business API for bulk sends, mini-app `initData`
  validation, and the list of what is not documented.
- `99-notes.md` — running timestamped notes (via the `append_note` tool); created on first use.

Tools: `list_docs`, `read_doc`, `search`, `append_note`.
