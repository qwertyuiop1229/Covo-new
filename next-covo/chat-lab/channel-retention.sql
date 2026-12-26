ALTER TABLE channel_posts ADD COLUMN posted INTEGER NOT NULL DEFAULT 0;
ALTER TABLE channel_posts ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;
CREATE INDEX channel_due ON channel_posts(room,posted,seq) WHERE pinned=0 AND body<>'';
CREATE INDEX channel_live ON channel_posts(room,seq) WHERE body<>'';
CREATE TABLE channel_versions(room TEXT PRIMARY KEY,revision INTEGER NOT NULL) WITHOUT ROWID;
CREATE TRIGGER channel_edit AFTER UPDATE OF body,pinned ON channel_posts
 WHEN OLD.body<>NEW.body OR OLD.pinned<>NEW.pinned BEGIN
 INSERT INTO channel_versions VALUES(NEW.room,1) ON CONFLICT(room) DO UPDATE SET revision=revision+1;
END;
