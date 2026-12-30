-- The last rows of `google_identities` go (M81 T81.22, item 1421). Each is a
-- stale copy: `external_identities` holds the link since 1.0.0-rc.1, nothing
-- has written this table since 1.0.0-rc.2, and nothing reads it. The code no
-- longer moves or erases these rows from this release on, so what is left of a
-- person here would outlive their erasure. They are not copied again first: a
-- link removed since 1.0.0-rc.2 still has its row here, and would come back.
--
-- The table stays, empty, for one release: 1.0.0-rc.5 still asks it for rows in
-- a merge and an erasure, and finds none. The release after this one drops it.
DELETE FROM "google_identities";
