---
kind: module
action: required
---

The notice sent when a scan finds an infected file (`media.scan.infected`) no longer carries the file's
name: the file may be a person's private one, and the message outlives its erasure. Its built-in text shows
the asset's id, which finds the file in the media library.

Only an instance that wrote its own text for this notice must act: `{{originalName}}` in it is no longer
filled in, and is sent as written, because a marker with no value is left visible rather than blanked. After
the upgrade, open the notice's templates in the panel and replace it with `{{assetId}}`. Saving a template
that still names it is refused (`notification.template_undeclared_vars`).
