---
kind: migration
action: none
---

One migration, `20261217100000_ugc_posts_author_private`, adds `author_private` to `ugc_posts`
(F-074): whether the author, rather than a moderator, made a post private. It is set on every
private post no moderator ever toggled (no `ugc.privacy_changed` audit row names it), and ends with
`ANALYZE`. A moderator can no longer make such a post public (`409 ugc.author_kept_private`).
Nothing is asked of an instance that upgrades.
