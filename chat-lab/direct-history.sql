CREATE TABLE IF NOT EXISTS dm_transfer(
 room TEXT NOT NULL,device TEXT NOT NULL,id TEXT NOT NULL,data TEXT NOT NULL,
 PRIMARY KEY(room,device,id)
) WITHOUT ROWID;
CREATE TRIGGER IF NOT EXISTS dm_cancel AFTER INSERT ON events WHEN NEW.kind='remove' BEGIN
 DELETE FROM dm_transfer WHERE room=NEW.room AND id=NEW.target;
END;
CREATE TRIGGER IF NOT EXISTS dm_unlink AFTER UPDATE OF revoked ON devices WHEN NEW.revoked=1 BEGIN
 DELETE FROM dm_transfer WHERE device=NEW.id;
END;
