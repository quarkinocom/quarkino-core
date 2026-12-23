---
kind: env
action: required
---

`S3_PUBLIC` (new, default unset, meaning private) declares whether anybody holding an object's URL
in the environment's bucket can read it. **After upgrading, if that bucket is public-read or sits
behind a CDN, set `S3_PUBLIC=true`**; until then the instance treats it as private, as before. A private upload is then refused there (409 `media.private_on_public_location`) and
an upload policy that would send private files there is refused when saved
(`upload_policy.private_on_public_target`); point the private location, or the policy's
`storageTarget`, at a private store.

`MEDIA_LOCAL_PUBLIC_BASE_URL` no longer defaults to `/media/objects`, a path nothing served: unset,
it is `file://` and the disk root. Public files on the disk are served by `GET /media/{id}`, as
they were.
