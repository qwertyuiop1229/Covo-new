CREATE TABLE IF NOT EXISTS next_profile_notes(
 owner TEXT NOT NULL REFERENCES users(uid) ON DELETE CASCADE,
 peer TEXT NOT NULL REFERENCES users(uid) ON DELETE CASCADE,
 body TEXT NOT NULL CHECK(length(body)<=500),
 revision INTEGER NOT NULL CHECK(revision>0),
 PRIMARY KEY(owner,peer)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS next_profile_notes_peer ON next_profile_notes(peer);
CREATE TRIGGER IF NOT EXISTS next_profile_notes_erase AFTER UPDATE OF disabled ON users
 WHEN NEW.disabled=3 AND OLD.disabled IS NOT 3 BEGIN
 DELETE FROM next_profile_notes WHERE owner=NEW.uid;
 DELETE FROM next_profile_notes WHERE peer=NEW.uid;
END;
