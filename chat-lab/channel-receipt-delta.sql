-- Keep a rolling set of 16 receipt changes in the existing version row.
-- A deleted, renamed or moved position cannot be represented by an advance.
ALTER TABLE channel_receipt_version ADD COLUMN recent TEXT NOT NULL DEFAULT '{}';

DROP TRIGGER IF EXISTS channel_receipt_version_insert;
DROP TRIGGER IF EXISTS channel_receipt_version_update;
DROP TRIGGER IF EXISTS channel_receipt_version_delete;
DROP TRIGGER IF EXISTS channel_receipt_version_rename;

CREATE TRIGGER channel_receipt_version_insert AFTER INSERT ON channel_seen
 WHEN NEW.observed<>(SELECT epoch FROM rooms WHERE id=NEW.room)
 OR NOT EXISTS(SELECT 1 FROM channel_seen s WHERE s.room=NEW.room AND s.uid=NEW.uid
  AND s.device<>NEW.device AND s.since=NEW.since AND s.observed=NEW.observed AND s.seq>=NEW.seq) BEGIN
 INSERT INTO channel_receipt_version(room,version,recent)
 VALUES(NEW.room,1,json_object('1',json_array(1,NEW.uid,NEW.observed)))
 ON CONFLICT(room) DO UPDATE SET version=version+1,
  recent=json_set(recent,'$."'||((version+1)%16)||'"',json_array(version+1,NEW.uid,NEW.observed));
END;

CREATE TRIGGER channel_receipt_version_update AFTER UPDATE OF seq,since,observed ON channel_seen
 WHEN (NEW.seq<>OLD.seq OR NEW.since<>OLD.since OR NEW.observed<>OLD.observed) AND (
  NEW.seq<OLD.seq OR NEW.since<>OLD.since OR NEW.observed<>OLD.observed OR NEW.observed<>(SELECT epoch FROM rooms WHERE id=NEW.room)
  OR NOT EXISTS(SELECT 1 FROM channel_seen s WHERE s.room=NEW.room AND s.uid=NEW.uid
   AND s.device<>NEW.device AND s.since=NEW.since AND s.observed=NEW.observed AND s.seq>=NEW.seq)
 ) BEGIN
 INSERT INTO channel_receipt_version(room,version,recent)
 VALUES(NEW.room,1,CASE WHEN NEW.seq>OLD.seq AND NEW.since=OLD.since AND NEW.observed=OLD.observed
  THEN json_object('1',json_array(1,NEW.uid,NEW.observed)) ELSE '{}' END)
 ON CONFLICT(room) DO UPDATE SET version=version+1,
  recent=CASE WHEN NEW.seq>OLD.seq AND NEW.since=OLD.since AND NEW.observed=OLD.observed
   THEN json_set(recent,'$."'||((version+1)%16)||'"',json_array(version+1,NEW.uid,NEW.observed)) ELSE '{}' END;
END;

CREATE TRIGGER channel_receipt_version_delete AFTER DELETE ON channel_seen
 WHEN EXISTS(SELECT 1 FROM rooms WHERE id=OLD.room) BEGIN
 INSERT INTO channel_receipt_version(room,version) VALUES(OLD.room,1)
 ON CONFLICT(room) DO UPDATE SET version=version+1,recent='{}';
END;

CREATE TRIGGER channel_receipt_version_rename AFTER UPDATE OF name ON handles WHEN NEW.name<>OLD.name BEGIN
 INSERT INTO channel_receipt_version(room,version)
 SELECT DISTINCT room,1 FROM channel_seen WHERE uid=NEW.uid AND EXISTS(SELECT 1 FROM rooms WHERE id=channel_seen.room)
 ON CONFLICT(room) DO UPDATE SET version=version+1,recent='{}';
END;
