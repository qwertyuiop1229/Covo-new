CREATE TABLE IF NOT EXISTS next_session_pending(uid TEXT PRIMARY KEY REFERENCES users(uid) ON DELETE CASCADE,cutoff INTEGER NOT NULL);
CREATE TRIGGER IF NOT EXISTS next_session_retry AFTER UPDATE OF cutoff ON users WHEN NEW.cutoff>OLD.cutoff AND NEW.disabled=0 BEGIN
 INSERT INTO next_session_pending VALUES(NEW.uid,NEW.cutoff) ON CONFLICT(uid) DO UPDATE SET cutoff=excluded.cutoff;
END;
