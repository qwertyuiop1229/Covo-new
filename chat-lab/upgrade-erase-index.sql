-- Install the replacement first so even an interrupted upgrade keeps erasure active.
CREATE TRIGGER IF NOT EXISTS erase_indexed AFTER INSERT ON events WHEN NEW.kind='remove' BEGIN
 UPDATE events SET wire='' WHERE room=NEW.room AND id=NEW.target AND grouped=0 AND kind='post';
 UPDATE events SET wire='' WHERE room=NEW.room AND seq IN (
  SELECT seq FROM events INDEXED BY related WHERE room=NEW.room AND target=NEW.target AND kind='reaction'
 );
END;
DROP TRIGGER IF EXISTS erase;
