-- contract-of: 1.0.0-rc.6
-- `google_identities` goes: the last step of M81 T81.22 (item 1421). A Google link is a row of
-- `external_identities` since 1.0.0-rc.1, and 20270224090000 emptied this table. 1.0.0-rc.6 has no
-- model for it and asks it for nothing, so it still runs on this database after a rollback.
--
-- The table is empty and nothing points at it. Dropping it takes a short ACCESS EXCLUSIVE lock on
-- `users` as well, for its foreign key: the lock timeout makes the migration give up rather than
-- queue behind a long query and hold up every read of an account in the meantime. If it does,
-- resolve it as rolled back and deploy again; the statement can be run twice.
SET lock_timeout = '5s';

DROP TABLE IF EXISTS "google_identities";

RESET lock_timeout;
