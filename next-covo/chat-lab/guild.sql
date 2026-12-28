CREATE TABLE IF NOT EXISTS guilds(
 id TEXT PRIMARY KEY REFERENCES servers, title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 40),
 accent TEXT NOT NULL DEFAULT '#5865f2', description TEXT NOT NULL DEFAULT '' CHECK(length(description)<=240), rev INTEGER NOT NULL DEFAULT 1, icon TEXT NOT NULL DEFAULT ''
);
CREATE TRIGGER IF NOT EXISTS guild_owner_limit BEFORE INSERT ON guilds
 WHEN NEW.id LIKE 'srv/%' AND (SELECT count(*) FROM servers s JOIN guilds g ON s.id=g.id
 WHERE s.id LIKE 'srv/%' AND s.closed=0 AND s.owner=(SELECT owner FROM servers WHERE id=NEW.id))>=3
 BEGIN SELECT RAISE(ABORT,'limit'); END;
CREATE TABLE IF NOT EXISTS guild_invites(
 room TEXT REFERENCES guilds, recipient TEXT REFERENCES users, sender TEXT REFERENCES users,
 ticket TEXT NOT NULL, expires INTEGER NOT NULL, PRIMARY KEY(room,recipient)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS guild_inbox ON guild_invites(recipient,expires);
CREATE TABLE IF NOT EXISTS next_joined(
 uid TEXT PRIMARY KEY REFERENCES users ON DELETE CASCADE, joinedAt INTEGER NOT NULL CHECK(joinedAt>0)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS guild_administrator(
 server TEXT,id TEXT,PRIMARY KEY(server,id),
 FOREIGN KEY(server,id) REFERENCES team_roles(server,id) ON DELETE CASCADE
) WITHOUT ROWID;
CREATE VIEW IF NOT EXISTS guild_active AS
 SELECT m.room,m.uid,
 CASE WHEN m.role IN ('mod','member') AND EXISTS(
  SELECT 1 FROM team_grants a JOIN guild_administrator x ON x.server=a.server AND x.id=a.role
  WHERE a.server=m.room AND a.uid=m.uid
 ) THEN 'owner' ELSE m.role END role,h.name,g.title,g.rev,g.accent,g.description
 FROM members m JOIN guilds g ON m.room=g.id JOIN servers s ON s.id=g.id AND s.closed=0
 JOIN handles h ON h.uid=m.uid JOIN users u ON u.uid=m.uid AND u.disabled=0
 JOIN devices d ON d.id=h.device AND d.uid=u.uid AND d.revoked=0
 WHERE m.role IN ('owner','mod','member','reader');
CREATE VIEW IF NOT EXISTS guild_pending AS
 SELECT i.*,a.name,a.title FROM guild_invites i
 JOIN guild_active a ON a.uid=i.sender AND a.room=i.room AND a.role<>'reader'
 WHERE i.expires>unixepoch()
 AND EXISTS(SELECT 1 FROM friends WHERE welcome IS NOT NULL AND
 ((sender=i.sender AND recipient=i.recipient) OR (sender=i.recipient AND recipient=i.sender)))
 AND NOT EXISTS(SELECT 1 FROM blocks WHERE (uid=i.sender AND peer=i.recipient) OR (peer=i.sender AND uid=i.recipient))
 AND NOT EXISTS(SELECT 1 FROM members WHERE room=i.room AND uid=i.recipient AND role<>'out');
CREATE TRIGGER IF NOT EXISTS guild_limit BEFORE UPDATE OF role ON members
 WHEN OLD.role='out' AND NEW.role IN ('owner','mod','member','reader')
 AND EXISTS(SELECT 1 FROM guilds WHERE id=NEW.room)
 AND (SELECT count(*) FROM members WHERE room=NEW.room AND role NOT IN ('out','ban'))>=30
 BEGIN SELECT RAISE(ABORT,'limit'); END;
CREATE TRIGGER IF NOT EXISTS guild_block AFTER INSERT ON blocks BEGIN
 DELETE FROM guild_invites WHERE (recipient=NEW.uid AND sender=NEW.peer) OR (recipient=NEW.peer AND sender=NEW.uid);
END;
CREATE TABLE IF NOT EXISTS team_roles(
 server TEXT REFERENCES guilds, id TEXT, name TEXT NOT NULL, color TEXT NOT NULL, writable INTEGER NOT NULL CHECK(writable IN (0,1)),
 PRIMARY KEY(server,id), UNIQUE(server,name)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS team_grants(
 server TEXT, uid TEXT, role TEXT, PRIMARY KEY(server,uid,role),
 FOREIGN KEY(server,role) REFERENCES team_roles(server,id) ON DELETE CASCADE,
 FOREIGN KEY(server,uid) REFERENCES members(room,uid) ON DELETE CASCADE
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS member_role_order(
 server TEXT, uid TEXT, ordering TEXT NOT NULL, PRIMARY KEY(server,uid),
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
      WHEN m.role='owner' OR (m.role IN ('mod','member') AND EXISTS(
       SELECT 1 FROM team_grants a JOIN guild_administrator x ON x.server=a.server AND x.id=a.role
       WHERE a.server=m.room AND a.uid=m.uid
      )) THEN 'owner'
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
 DELETE FROM member_role_order WHERE server=NEW.room AND uid=NEW.uid;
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

CREATE TABLE IF NOT EXISTS team_timeout(server TEXT,uid TEXT,until INTEGER NOT NULL,PRIMARY KEY(server,uid),
 FOREIGN KEY(server,uid) REFERENCES members(room,uid) ON DELETE CASCADE) WITHOUT ROWID;
CREATE TRIGGER IF NOT EXISTS timeout_leave AFTER UPDATE OF role ON members WHEN NEW.role IN ('out','ban') AND NEW.room LIKE 'srv/%' BEGIN
 DELETE FROM team_timeout WHERE server=NEW.room AND uid=NEW.uid;
END;

CREATE TABLE IF NOT EXISTS team_art(server TEXT,id TEXT,createArt INTEGER,manageArt INTEGER,PRIMARY KEY(server,id),
 FOREIGN KEY(server,id) REFERENCES team_roles(server,id) ON DELETE CASCADE) WITHOUT ROWID;
CREATE VIEW IF NOT EXISTS art_rights AS
 SELECT m.room,m.uid,CASE WHEN m.role='reader' OR t.until>unixepoch() THEN 0 WHEN m.role IN ('owner','mod') OR EXISTS(SELECT 1 FROM guild_active a WHERE a.room=m.room AND a.uid=m.uid AND a.role='owner') THEN 3 ELSE
 coalesce((SELECT max(x.createArt)+2*max(x.manageArt) FROM team_grants g JOIN team_art x ON x.server=g.server AND x.id=g.role WHERE g.server=m.room AND g.uid=m.uid),0) END rights
 FROM members m LEFT JOIN team_timeout t ON t.server=m.room AND t.uid=m.uid WHERE m.role NOT IN ('ban','out');

CREATE TABLE IF NOT EXISTS guild_events(room TEXT REFERENCES guilds ON DELETE CASCADE,id TEXT,title TEXT,description TEXT,location TEXT,startAt TEXT,createdBy TEXT,PRIMARY KEY(room,id)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS guild_answers(room TEXT,id TEXT,uid TEXT,PRIMARY KEY(room,id,uid),FOREIGN KEY(room,id) REFERENCES guild_events ON DELETE CASCADE,FOREIGN KEY(room,uid) REFERENCES members ON DELETE CASCADE) WITHOUT ROWID;
CREATE TRIGGER IF NOT EXISTS clear_answers AFTER UPDATE OF role ON members WHEN NEW.role IN ('out','ban') BEGIN
 DELETE FROM guild_answers WHERE room=NEW.room AND uid=NEW.uid;
END;
CREATE TABLE IF NOT EXISTS guild_power(server TEXT,id TEXT,events INTEGER,kick INTEGER,PRIMARY KEY(server,id),FOREIGN KEY(server,id) REFERENCES team_roles(server,id) ON DELETE CASCADE) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS guild_overview(server TEXT,id TEXT,manageServer INTEGER,PRIMARY KEY(server,id),FOREIGN KEY(server,id) REFERENCES team_roles(server,id) ON DELETE CASCADE) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS next_account_expiry(uid TEXT PRIMARY KEY REFERENCES users,revision INTEGER NOT NULL,until INTEGER NOT NULL) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS next_role_names(server TEXT,uid TEXT,role TEXT,room TEXT REFERENCES guilds ON DELETE CASCADE,start INTEGER,name TEXT,
 PRIMARY KEY(server,uid,role,room,start), FOREIGN KEY(server,uid,role) REFERENCES team_grants(server,uid,role) ON DELETE CASCADE) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS guild_delegation(server TEXT,id TEXT,PRIMARY KEY(server,id),FOREIGN KEY(server,id) REFERENCES team_roles(server,id) ON DELETE CASCADE) WITHOUT ROWID;

CREATE TRIGGER IF NOT EXISTS next_limit_invite BEFORE INSERT ON guild_invites WHEN EXISTS(SELECT 1 FROM next_limits WHERE uid=NEW.sender AND feature='invite' AND until>unixepoch()) BEGIN
 SELECT raise(ABORT,'feature restricted');
END;
CREATE TABLE IF NOT EXISTS next_invite_flags(server TEXT,id TEXT,PRIMARY KEY(server,id),FOREIGN KEY(server,id) REFERENCES team_roles(server,id) ON DELETE CASCADE) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS guild_share_links(
 code TEXT PRIMARY KEY, room TEXT NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
 sender TEXT NOT NULL REFERENCES users(uid), expires INTEGER NOT NULL, remaining INTEGER NOT NULL CHECK(remaining BETWEEN 0 AND 29)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS guild_share_sender ON guild_share_links(room,sender,expires);
CREATE TABLE IF NOT EXISTS guild_audit(
 id INTEGER PRIMARY KEY, room TEXT NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
 actorId TEXT NOT NULL, action TEXT NOT NULL, targetId TEXT NOT NULL DEFAULT '',
 label TEXT NOT NULL DEFAULT '', minutes INTEGER, at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE INDEX IF NOT EXISTS guild_audit_room ON guild_audit(room,id DESC);
CREATE TABLE IF NOT EXISTS guild_channel_types(
 id TEXT PRIMARY KEY REFERENCES team_channels(id) ON DELETE CASCADE,
 kind TEXT NOT NULL CHECK(kind IN ('voice','forum'))
) WITHOUT ROWID;
