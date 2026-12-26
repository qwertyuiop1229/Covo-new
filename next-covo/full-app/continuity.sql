CREATE TABLE IF NOT EXISTS next_account_expiry(uid TEXT PRIMARY KEY REFERENCES users,revision INTEGER NOT NULL,until INTEGER NOT NULL) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS next_role_names(server TEXT,uid TEXT,role TEXT,room TEXT REFERENCES guilds ON DELETE CASCADE,start INTEGER,name TEXT,
 PRIMARY KEY(server,uid,role,room,start), FOREIGN KEY(server,uid,role) REFERENCES team_grants(server,uid,role) ON DELETE CASCADE) WITHOUT ROWID;

CREATE TRIGGER IF NOT EXISTS next_grant_start AFTER INSERT ON team_grants BEGIN
 INSERT OR IGNORE INTO next_role_names
 SELECT NEW.server,NEW.uid,NEW.role,g.id,coalesce((SELECT max(seq) FROM channel_posts WHERE room=g.id),0)+1,r.name
 FROM guilds g JOIN team_roles r ON r.server=NEW.server AND r.id=NEW.role
 WHERE g.id=NEW.server OR g.id IN (SELECT id FROM team_channels WHERE server=NEW.server);
END;
CREATE TRIGGER IF NOT EXISTS next_role_rename AFTER UPDATE OF name ON team_roles WHEN NEW.name<>OLD.name BEGIN
 INSERT OR IGNORE INTO next_role_names
 SELECT NEW.server,a.uid,NEW.id,g.id,1,OLD.name FROM team_grants a JOIN guilds g
 WHERE a.server=NEW.server AND a.role=NEW.id AND (g.id=NEW.server OR g.id IN (SELECT id FROM team_channels WHERE server=NEW.server))
 AND NOT EXISTS(SELECT 1 FROM next_role_names n WHERE n.server=a.server AND n.uid=a.uid AND n.role=a.role AND n.room=g.id);
 INSERT OR REPLACE INTO next_role_names
 SELECT NEW.server,a.uid,NEW.id,g.id,coalesce((SELECT max(seq) FROM channel_posts WHERE room=g.id),0)+1,NEW.name
 FROM team_grants a JOIN guilds g WHERE a.server=NEW.server AND a.role=NEW.id
 AND (g.id=NEW.server OR g.id IN (SELECT id FROM team_channels WHERE server=NEW.server));
END;

CREATE TABLE IF NOT EXISTS guild_delegation(server TEXT,id TEXT,PRIMARY KEY(server,id),FOREIGN KEY(server,id) REFERENCES team_roles(server,id) ON DELETE CASCADE) WITHOUT ROWID;
