---
kind: module
action: required
---

An uploaded SVG is now read by a parser and written again from an allowlist of elements and
attributes. An ordinary icon looks the same. A file that is not well formed (a tag left open, a value
without quotes) is refused, `422 media.file_is_not_a_valid_svg`.

After the upgrade, clean the files stored before, which the older code cleaned: run `quarkino media clean-svg --dry-run`, then
`quarkino media clean-svg`: each file that needs it is written again under its own key. Purge a CDN
that stands in front of the storage afterwards.
