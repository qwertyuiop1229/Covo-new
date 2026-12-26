CREATE TABLE channel_seen(room TEXT,uid TEXT,device TEXT,since INTEGER,seq INTEGER,name TEXT,observed INTEGER,PRIMARY KEY(room,uid,device)) WITHOUT ROWID;
CREATE TABLE channel_likes(room TEXT,seq INTEGER,uid TEXT,since INTEGER,PRIMARY KEY(room,seq,uid)) WITHOUT ROWID;
CREATE TRIGGER channel_activity_remove AFTER UPDATE OF body ON channel_posts WHEN NEW.body='' BEGIN
 DELETE FROM channel_likes WHERE room=NEW.room AND seq=NEW.seq;
END;
CREATE TRIGGER channel_activity_leave AFTER UPDATE OF role ON members WHEN NEW.role IN ('out','ban') BEGIN
 DELETE FROM channel_seen WHERE room=NEW.room AND uid=NEW.uid;
 DELETE FROM channel_likes WHERE room=NEW.room AND uid=NEW.uid;
END;
CREATE TRIGGER channel_activity_retire AFTER UPDATE OF retired ON channel_keys WHEN NEW.retired=1 BEGIN
 DELETE FROM channel_seen WHERE device=NEW.device;
END;
ALTER TABLE channel_posts ADD COLUMN likes_version INTEGER NOT NULL DEFAULT 0;
CREATE TRIGGER channel_liked AFTER INSERT ON channel_likes BEGIN
 UPDATE channel_posts SET likes_version=likes_version+1 WHERE room=NEW.room AND seq=NEW.seq;
END;
CREATE TRIGGER channel_unliked AFTER DELETE ON channel_likes BEGIN
 UPDATE channel_posts SET likes_version=likes_version+1 WHERE room=OLD.room AND seq=OLD.seq AND body<>'';
END;
CREATE TABLE dm_seen(room TEXT,uid TEXT,seq INTEGER,PRIMARY KEY(room,uid)) WITHOUT ROWID;
CREATE TABLE dm_hearts(room TEXT,post TEXT,uid TEXT,PRIMARY KEY(room,post,uid)) WITHOUT ROWID;
CREATE TRIGGER dm_unheart AFTER UPDATE OF wire ON events WHEN NEW.wire='' AND NEW.kind='post' BEGIN
 DELETE FROM dm_hearts WHERE room=NEW.room AND post=NEW.id;
END;

CREATE TRIGGER IF NOT EXISTS hidden_erase AFTER UPDATE OF body ON channel_posts WHEN NEW.body='' BEGIN
 DELETE FROM next_hidden WHERE room=NEW.room AND id=NEW.id;
END;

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

CREATE TRIGGER IF NOT EXISTS next_limit_publish BEFORE INSERT ON channel_posts WHEN EXISTS(SELECT 1 FROM next_limits WHERE uid=(SELECT uid FROM channel_keys WHERE device=NEW.device) AND feature='send' AND until>unixepoch()) BEGIN
 SELECT raise(ABORT,'feature restricted');
END;
