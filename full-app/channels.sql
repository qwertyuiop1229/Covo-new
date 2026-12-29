DROP TRIGGER IF EXISTS guild_owner_limit;
CREATE TRIGGER IF NOT EXISTS guild_owner_limit BEFORE INSERT ON guilds
 WHEN NEW.id LIKE 'srv/%' AND (SELECT count(*) FROM servers s JOIN guilds g ON s.id=g.id
 WHERE s.id LIKE 'srv/%' AND s.closed=0 AND s.owner=(SELECT owner FROM servers WHERE id=NEW.id))>=3
 BEGIN SELECT RAISE(ABORT,'limit'); END;
CREATE TABLE IF NOT EXISTS team_roles(
 server TEXT REFERENCES guilds, id TEXT, name TEXT NOT NULL, color TEXT NOT NULL, writable INTEGER NOT NULL CHECK(writable IN (0,1)),
 PRIMARY KEY(server,id), UNIQUE(server,name)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS team_grants(
 server TEXT, uid TEXT, role TEXT, PRIMARY KEY(server,uid,role),
 FOREIGN KEY(server,role) REFERENCES team_roles(server,id) ON DELETE CASCADE,
 FOREIGN KEY(server,uid) REFERENCES members(room,uid) ON DELETE CASCADE
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS team_channels(
 id TEXT PRIMARY KEY REFERENCES guilds, server TEXT NOT NULL REFERENCES guilds, gate TEXT,
 FOREIGN KEY(server,gate) REFERENCES team_roles(server,id)
);
CREATE INDEX IF NOT EXISTS team_parent ON team_channels(server);
CREATE VIEW IF NOT EXISTS team_access AS
 SELECT c.server,c.id AS room,m.uid,r.epoch,
 CASE WHEN m.role IN ('out','ban') OR s.closed=1 OR child.closed=1 THEN 'out'
      WHEN m.role='owner' THEN 'owner'
      WHEN c.gate IS NULL THEN m.role
      WHEN a.uid IS NULL THEN 'out'
      WHEN t.writable=0 OR m.role='reader' THEN 'reader'
      WHEN EXISTS(SELECT 1 FROM team_detail d WHERE d.server=c.server AND d.id=c.gate AND d.moderate=1) THEN 'mod'
      ELSE m.role END AS role
 FROM team_channels c JOIN servers s ON s.id=c.server JOIN servers child ON child.id=c.id
 JOIN rooms r ON r.id=c.id JOIN members m ON m.room=c.server
 LEFT JOIN team_roles t ON t.server=c.server AND t.id=c.gate
 LEFT JOIN team_grants a ON a.server=c.server AND a.role=c.gate AND a.uid=m.uid;
CREATE TRIGGER IF NOT EXISTS team_sync AFTER UPDATE OF rev ON guilds
 WHEN NEW.id LIKE 'srv/%' AND EXISTS(SELECT 1 FROM team_channels WHERE server=NEW.id) BEGIN
 INSERT INTO members(room,uid,role,since)
 SELECT x.room,x.uid,x.role,x.epoch+1 FROM team_access x LEFT JOIN members b ON b.room=x.room AND b.uid=x.uid
 WHERE x.server=NEW.id AND ((b.uid IS NULL AND x.role<>'out') OR b.role<>x.role)
 ON CONFLICT(room,uid) DO UPDATE SET role=excluded.role,since=CASE WHEN members.role='out' THEN excluded.since ELSE members.since END;
END;
CREATE TRIGGER IF NOT EXISTS team_epoch AFTER UPDATE OF role ON members
 WHEN NEW.room LIKE 'chn/%' AND NEW.role<>OLD.role BEGIN
 UPDATE rooms SET epoch=epoch+1 WHERE id=NEW.room;
END;
CREATE TRIGGER IF NOT EXISTS team_join AFTER INSERT ON members WHEN NEW.room LIKE 'chn/%' BEGIN
 UPDATE rooms SET epoch=epoch+1 WHERE id=NEW.room;
END;
CREATE TRIGGER IF NOT EXISTS team_remove AFTER UPDATE OF role ON members
 WHEN NEW.room LIKE 'srv/%' AND NEW.role IN ('out','ban') BEGIN
 DELETE FROM team_grants WHERE server=NEW.room AND uid=NEW.uid;
END;
CREATE TRIGGER IF NOT EXISTS team_close AFTER UPDATE OF closed ON servers
 WHEN NEW.closed=1 AND NEW.id LIKE 'srv/%' BEGIN
 UPDATE servers SET closed=1 WHERE id IN (SELECT id FROM team_channels WHERE server=NEW.id);
 UPDATE members SET role='out' WHERE room IN (SELECT id FROM team_channels WHERE server=NEW.id) AND role<>'out';
END;

CREATE TABLE IF NOT EXISTS team_cleanup(tag TEXT PRIMARY KEY, expires INTEGER NOT NULL) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS team_detail(
 server TEXT,id TEXT,position INTEGER NOT NULL,hoist INTEGER NOT NULL,moderate INTEGER NOT NULL,
 PRIMARY KEY(server,id),FOREIGN KEY(server,id) REFERENCES team_roles(server,id) ON DELETE CASCADE
) WITHOUT ROWID;
