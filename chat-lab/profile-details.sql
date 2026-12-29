CREATE TABLE IF NOT EXISTS next_friend_since(
 room TEXT PRIMARY KEY REFERENCES friends(room) ON DELETE CASCADE,
 accepted INTEGER NOT NULL
) WITHOUT ROWID;
CREATE TRIGGER IF NOT EXISTS next_friend_accepted AFTER UPDATE OF welcome ON friends
 WHEN OLD.welcome IS NULL AND NEW.welcome IS NOT NULL BEGIN
 INSERT OR IGNORE INTO next_friend_since(room,accepted) VALUES(NEW.room,unixepoch());
END;
