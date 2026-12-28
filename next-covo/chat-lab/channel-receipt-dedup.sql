DROP TRIGGER IF EXISTS channel_receipt_version_insert;
DROP TRIGGER IF EXISTS channel_receipt_version_update;
CREATE TRIGGER channel_receipt_version_insert AFTER INSERT ON channel_seen
 WHEN NEW.observed<>(SELECT epoch FROM rooms WHERE id=NEW.room)
 OR NOT EXISTS(SELECT 1 FROM channel_seen s WHERE s.room=NEW.room AND s.uid=NEW.uid
  AND s.device<>NEW.device AND s.since=NEW.since AND s.observed=NEW.observed AND s.seq>=NEW.seq) BEGIN
 INSERT INTO channel_receipt_version VALUES(NEW.room,1) ON CONFLICT(room) DO UPDATE SET version=version+1;
END;
CREATE TRIGGER channel_receipt_version_update AFTER UPDATE OF seq,since,observed ON channel_seen
 WHEN (NEW.seq<>OLD.seq OR NEW.since<>OLD.since OR NEW.observed<>OLD.observed) AND (
  NEW.since<>OLD.since OR NEW.observed<>OLD.observed OR NEW.observed<>(SELECT epoch FROM rooms WHERE id=NEW.room)
  OR NOT EXISTS(SELECT 1 FROM channel_seen s WHERE s.room=NEW.room AND s.uid=NEW.uid
   AND s.device<>NEW.device AND s.since=NEW.since AND s.observed=NEW.observed AND s.seq>=NEW.seq)
 ) BEGIN
 INSERT INTO channel_receipt_version VALUES(NEW.room,1) ON CONFLICT(room) DO UPDATE SET version=version+1;
END;
