---
kind: env
action: none
---

`EXPOSE_VERSION` is new and optional, `false` by default. With it unset, `/health` answers as it did
and names no version, so an anonymous caller learns nothing that fingerprints the build. Set it to
`true` to have `/health` name the running version. The commit is never public either way; a
developer reads the version and the commit at `/admin/system/info`.
