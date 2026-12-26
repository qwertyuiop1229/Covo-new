CREATE TABLE IF NOT EXISTS dm_archive(
 room TEXT NOT NULL,uid TEXT NOT NULL,seq INTEGER NOT NULL,position INTEGER NOT NULL,total INTEGER NOT NULL,data TEXT NOT NULL,
 PRIMARY KEY(room,uid,seq)
) WITHOUT ROWID;
CREATE TRIGGER IF NOT EXISTS dm_forget AFTER INSERT ON events WHEN NEW.kind='remove' BEGIN
 DELETE FROM dm_archive WHERE room=NEW.room AND uid IN (SELECT uid FROM members WHERE room=NEW.room)
 AND seq=(SELECT seq FROM events WHERE room=NEW.room AND id=NEW.target AND grouped=0);
END;
CREATE TRIGGER IF NOT EXISTS dm_archive_cleanup AFTER DELETE ON events WHEN OLD.kind='post' BEGIN
 DELETE FROM dm_archive WHERE room=OLD.room AND uid IN (SELECT uid FROM members WHERE room=OLD.room) AND seq=OLD.seq;
END;
