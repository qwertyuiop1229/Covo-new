CREATE TABLE IF NOT EXISTS next_hidden(uid TEXT,room TEXT,id TEXT,PRIMARY KEY(uid,room,id),FOREIGN KEY(room,uid) REFERENCES members(room,uid) ON DELETE CASCADE) WITHOUT ROWID;
CREATE TRIGGER IF NOT EXISTS hidden_leave AFTER UPDATE OF role ON members WHEN NEW.role IN ('out','ban') BEGIN
 DELETE FROM next_hidden WHERE room=NEW.room AND uid=NEW.uid;
END;
CREATE TRIGGER IF NOT EXISTS hidden_erase AFTER UPDATE OF body ON channel_posts WHEN NEW.body='' BEGIN
 DELETE FROM next_hidden WHERE room=NEW.room AND id=NEW.id;
END;
CREATE TABLE IF NOT EXISTS guild_overview(server TEXT,id TEXT,manageServer INTEGER,PRIMARY KEY(server,id),FOREIGN KEY(server,id) REFERENCES team_roles(server,id) ON DELETE CASCADE) WITHOUT ROWID;
