CREATE TABLE IF NOT EXISTS next_profiles(uid TEXT PRIMARY KEY REFERENCES users,version INTEGER NOT NULL,profile TEXT NOT NULL) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS next_mutes(uid TEXT REFERENCES users,room TEXT,PRIMARY KEY(uid,room)) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS team_art(server TEXT,id TEXT,createArt INTEGER,manageArt INTEGER,PRIMARY KEY(server,id),
 FOREIGN KEY(server,id) REFERENCES team_roles(server,id) ON DELETE CASCADE) WITHOUT ROWID;
CREATE VIEW IF NOT EXISTS art_rights AS
 SELECT m.room,m.uid,CASE WHEN m.role='reader' OR t.until>unixepoch() THEN 0 WHEN m.role IN ('owner','mod') THEN 3 ELSE
 coalesce((SELECT max(x.createArt)+2*max(x.manageArt) FROM team_grants g JOIN team_art x ON x.server=g.server AND x.id=g.role WHERE g.server=m.room AND g.uid=m.uid),0) END rights
 FROM members m LEFT JOIN team_timeout t ON t.server=m.room AND t.uid=m.uid WHERE m.role NOT IN ('ban','out');

CREATE TABLE IF NOT EXISTS next_alias(room TEXT,uid TEXT,nickname TEXT,PRIMARY KEY(room,uid),FOREIGN KEY(room,uid) REFERENCES members(room,uid) ON DELETE CASCADE) WITHOUT ROWID;
CREATE TRIGGER IF NOT EXISTS social_leave AFTER UPDATE OF role ON members WHEN NEW.role IN ('out','ban') BEGIN
 DELETE FROM next_alias WHERE room=NEW.room AND uid=NEW.uid;
 DELETE FROM next_mutes WHERE uid=NEW.uid AND room IN (NEW.room,'server:'||NEW.room);
END;
