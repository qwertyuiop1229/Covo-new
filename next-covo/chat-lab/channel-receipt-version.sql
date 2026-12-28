CREATE TABLE IF NOT EXISTS channel_receipt_version(
 room TEXT PRIMARY KEY REFERENCES rooms(id) ON DELETE CASCADE,
 version INTEGER NOT NULL
) WITHOUT ROWID;
CREATE TRIGGER IF NOT EXISTS channel_receipt_version_insert AFTER INSERT ON channel_seen BEGIN
 INSERT INTO channel_receipt_version VALUES(NEW.room,1) ON CONFLICT(room) DO UPDATE SET version=version+1;
END;
CREATE TRIGGER IF NOT EXISTS channel_receipt_version_update AFTER UPDATE OF seq,since,observed ON channel_seen
 WHEN NEW.seq<>OLD.seq OR NEW.since<>OLD.since OR NEW.observed<>OLD.observed BEGIN
 INSERT INTO channel_receipt_version VALUES(NEW.room,1) ON CONFLICT(room) DO UPDATE SET version=version+1;
END;
CREATE TRIGGER IF NOT EXISTS channel_receipt_version_delete AFTER DELETE ON channel_seen
 WHEN EXISTS(SELECT 1 FROM rooms WHERE id=OLD.room) BEGIN
 INSERT INTO channel_receipt_version VALUES(OLD.room,1) ON CONFLICT(room) DO UPDATE SET version=version+1;
END;
CREATE TRIGGER IF NOT EXISTS channel_receipt_version_rename AFTER UPDATE OF name ON handles WHEN NEW.name<>OLD.name BEGIN
 INSERT INTO channel_receipt_version
 SELECT DISTINCT room,1 FROM channel_seen WHERE uid=NEW.uid AND EXISTS(SELECT 1 FROM rooms WHERE id=channel_seen.room)
 ON CONFLICT(room) DO UPDATE SET version=version+1;
END;
