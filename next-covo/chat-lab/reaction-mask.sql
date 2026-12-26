ALTER TABLE channel_likes ADD COLUMN mask INTEGER NOT NULL DEFAULT 2;
ALTER TABLE dm_hearts ADD COLUMN mask INTEGER NOT NULL DEFAULT 2;
CREATE TRIGGER channel_reacted AFTER UPDATE OF mask ON channel_likes WHEN NEW.mask<>0 BEGIN
 UPDATE channel_posts SET likes_version=likes_version+1 WHERE room=NEW.room AND seq=NEW.seq;
END;
CREATE TRIGGER channel_empty AFTER UPDATE OF mask ON channel_likes WHEN NEW.mask=0 BEGIN
 DELETE FROM channel_likes WHERE room=NEW.room AND seq=NEW.seq AND uid=NEW.uid;
END;
CREATE TRIGGER dm_empty AFTER UPDATE OF mask ON dm_hearts WHEN NEW.mask=0 BEGIN
 DELETE FROM dm_hearts WHERE room=NEW.room AND post=NEW.post AND uid=NEW.uid;
END;
CREATE TABLE server_art(room TEXT,slot TEXT,id TEXT,author TEXT,name TEXT,emoji TEXT,description TEXT,mime TEXT,art TEXT,PRIMARY KEY(room,slot)) WITHOUT ROWID;
