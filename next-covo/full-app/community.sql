CREATE TABLE IF NOT EXISTS guild_events(room TEXT REFERENCES guilds ON DELETE CASCADE,id TEXT,title TEXT,description TEXT,location TEXT,startAt TEXT,createdBy TEXT,PRIMARY KEY(room,id)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS guild_answers(room TEXT,id TEXT,uid TEXT,PRIMARY KEY(room,id,uid),FOREIGN KEY(room,id) REFERENCES guild_events ON DELETE CASCADE,FOREIGN KEY(room,uid) REFERENCES members ON DELETE CASCADE) WITHOUT ROWID;
CREATE TRIGGER IF NOT EXISTS clear_answers AFTER UPDATE OF role ON members WHEN NEW.role IN ('out','ban') BEGIN
 DELETE FROM guild_answers WHERE room=NEW.room AND uid=NEW.uid;
END;
CREATE TABLE IF NOT EXISTS guild_power(server TEXT,id TEXT,events INTEGER,kick INTEGER,PRIMARY KEY(server,id),FOREIGN KEY(server,id) REFERENCES team_roles(server,id) ON DELETE CASCADE) WITHOUT ROWID;
