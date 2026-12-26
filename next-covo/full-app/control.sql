CREATE TABLE IF NOT EXISTS next_reports(uid TEXT,id TEXT,expires INTEGER,report TEXT,status TEXT DEFAULT 'new',PRIMARY KEY(uid,id)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS next_expiry ON next_reports(expires,uid,id);
CREATE TABLE IF NOT EXISTS next_restrictions(uid TEXT PRIMARY KEY,revision INTEGER NOT NULL,reviewer TEXT NOT NULL,changed INTEGER NOT NULL) WITHOUT ROWID;
DROP TRIGGER suspend;
CREATE TRIGGER suspend AFTER UPDATE OF disabled ON users WHEN NEW.disabled=1 OR OLD.disabled=1 BEGIN
 UPDATE rooms SET frozen=1 WHERE id IN (SELECT room FROM members WHERE uid=NEW.uid);
END;
