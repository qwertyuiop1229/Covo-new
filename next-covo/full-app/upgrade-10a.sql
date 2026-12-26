-- Applied once to isolated covo-next-chat. Do not replay.
DROP trigger suspend;
ALTER TABLE guilds ADD COLUMN accent TEXT NOT NULL DEFAULT '#5865f2';
ALTER TABLE guilds ADD COLUMN description TEXT NOT NULL DEFAULT '' CHECK(length(description)<=240);
DROP view guild_active;
ALTER TABLE channel_posts ADD COLUMN likes_version INTEGER NOT NULL DEFAULT 0;
DROP view channel_roster;
CREATE TABLE next_reports(uid TEXT,id TEXT,expires INTEGER,report TEXT,status TEXT DEFAULT 'new',PRIMARY KEY(uid,id)) WITHOUT ROWID;
CREATE TABLE next_restrictions(uid TEXT PRIMARY KEY,revision INTEGER NOT NULL,reviewer TEXT NOT NULL,changed INTEGER NOT NULL) WITHOUT ROWID;
CREATE TABLE next_profiles(uid TEXT PRIMARY KEY REFERENCES users,version INTEGER NOT NULL,profile TEXT NOT NULL) WITHOUT ROWID;
CREATE TABLE next_mutes(uid TEXT REFERENCES users,room TEXT,PRIMARY KEY(uid,room)) WITHOUT ROWID;
CREATE TABLE next_alias(room TEXT,uid TEXT,nickname TEXT,PRIMARY KEY(room,uid),FOREIGN KEY(room,uid) REFERENCES members(room,uid) ON DELETE CASCADE) WITHOUT ROWID;
CREATE TABLE next_hidden(uid TEXT,room TEXT,id TEXT,PRIMARY KEY(uid,room,id),FOREIGN KEY(room,uid) REFERENCES members(room,uid) ON DELETE CASCADE) WITHOUT ROWID;
CREATE TABLE next_dm_pins(room TEXT REFERENCES rooms ON DELETE CASCADE,post TEXT,seq INTEGER,PRIMARY KEY(room,post)) WITHOUT ROWID;
CREATE TABLE next_folders(uid TEXT REFERENCES users,id TEXT,collapsed INTEGER,definition TEXT,PRIMARY KEY(uid,id)) WITHOUT ROWID;
CREATE TABLE next_limits(uid TEXT REFERENCES users,feature TEXT,until INTEGER NOT NULL,PRIMARY KEY(uid,feature)) WITHOUT ROWID;
CREATE TABLE next_erase_files(uid TEXT,tag TEXT,expires INTEGER NOT NULL,PRIMARY KEY(uid,tag)) WITHOUT ROWID;
CREATE TABLE next_erase_rooms(uid TEXT,room TEXT,PRIMARY KEY(uid,room)) WITHOUT ROWID;
CREATE TABLE next_grants(uid TEXT PRIMARY KEY,revision INTEGER NOT NULL,rights TEXT NOT NULL,request TEXT NOT NULL) WITHOUT ROWID;
CREATE TABLE next_audit(id INTEGER PRIMARY KEY AUTOINCREMENT,action TEXT NOT NULL,actor TEXT NOT NULL,target TEXT NOT NULL,at INTEGER NOT NULL DEFAULT(unixepoch()),detail TEXT NOT NULL);
CREATE TABLE next_cases(id TEXT PRIMARY KEY,reporter TEXT NOT NULL,room TEXT NOT NULL,post TEXT NOT NULL,kind TEXT NOT NULL,reason TEXT NOT NULL,created INTEGER NOT NULL,status TEXT DEFAULT 'open',revision INTEGER DEFAULT 0,evidence TEXT NOT NULL,history TEXT DEFAULT '[]',UNIQUE(reporter,room,post));
CREATE TABLE next_ops(id INTEGER PRIMARY KEY CHECK(id=1),revision INTEGER NOT NULL,config TEXT NOT NULL);
CREATE TABLE next_actions(actor TEXT,request TEXT,subject TEXT,PRIMARY KEY(actor,request)) WITHOUT ROWID;
CREATE TABLE next_admission(id INTEGER PRIMARY KEY CHECK(id=1),revision INTEGER NOT NULL,paused INTEGER NOT NULL);
CREATE TABLE next_threads(id TEXT PRIMARY KEY REFERENCES team_channels(id) ON DELETE CASCADE,parent TEXT NOT NULL REFERENCES guilds(id) ON DELETE CASCADE);
CREATE TABLE next_session_pending(uid TEXT PRIMARY KEY REFERENCES users(uid) ON DELETE CASCADE,cutoff INTEGER NOT NULL);
CREATE TABLE team_roles(
 server TEXT REFERENCES guilds, id TEXT, name TEXT NOT NULL, color TEXT NOT NULL, writable INTEGER NOT NULL CHECK(writable IN (0,1)),
 PRIMARY KEY(server,id), UNIQUE(server,name)
) WITHOUT ROWID;
CREATE TABLE team_grants(
 server TEXT, uid TEXT, role TEXT, PRIMARY KEY(server,uid,role),
 FOREIGN KEY(server,role) REFERENCES team_roles(server,id) ON DELETE CASCADE,
 FOREIGN KEY(server,uid) REFERENCES members(room,uid) ON DELETE CASCADE
) WITHOUT ROWID;
CREATE TABLE team_channels(
 id TEXT PRIMARY KEY REFERENCES guilds, server TEXT NOT NULL REFERENCES guilds, gate TEXT,
 FOREIGN KEY(server,gate) REFERENCES team_roles(server,id)
);
CREATE TABLE team_cleanup(tag TEXT PRIMARY KEY, expires INTEGER NOT NULL) WITHOUT ROWID;
CREATE TABLE team_detail(
 server TEXT,id TEXT,position INTEGER NOT NULL,hoist INTEGER NOT NULL,moderate INTEGER NOT NULL,
 PRIMARY KEY(server,id),FOREIGN KEY(server,id) REFERENCES team_roles(server,id) ON DELETE CASCADE
) WITHOUT ROWID;
CREATE TABLE team_timeout(server TEXT,uid TEXT,until INTEGER NOT NULL,PRIMARY KEY(server,uid),
 FOREIGN KEY(server,uid) REFERENCES members(room,uid) ON DELETE CASCADE) WITHOUT ROWID;
CREATE TABLE team_art(server TEXT,id TEXT,createArt INTEGER,manageArt INTEGER,PRIMARY KEY(server,id),
 FOREIGN KEY(server,id) REFERENCES team_roles(server,id) ON DELETE CASCADE) WITHOUT ROWID;
CREATE TABLE guild_events(room TEXT REFERENCES guilds ON DELETE CASCADE,id TEXT,title TEXT,description TEXT,location TEXT,startAt TEXT,createdBy TEXT,PRIMARY KEY(room,id)) WITHOUT ROWID;
CREATE TABLE guild_answers(room TEXT,id TEXT,uid TEXT,PRIMARY KEY(room,id,uid),FOREIGN KEY(room,id) REFERENCES guild_events ON DELETE CASCADE,FOREIGN KEY(room,uid) REFERENCES members ON DELETE CASCADE) WITHOUT ROWID;
CREATE TABLE guild_power(server TEXT,id TEXT,events INTEGER,kick INTEGER,PRIMARY KEY(server,id),FOREIGN KEY(server,id) REFERENCES team_roles(server,id) ON DELETE CASCADE) WITHOUT ROWID;
CREATE TABLE guild_overview(server TEXT,id TEXT,manageServer INTEGER,PRIMARY KEY(server,id),FOREIGN KEY(server,id) REFERENCES team_roles(server,id) ON DELETE CASCADE) WITHOUT ROWID;
CREATE TABLE next_account_expiry(uid TEXT PRIMARY KEY REFERENCES users,revision INTEGER NOT NULL,until INTEGER NOT NULL) WITHOUT ROWID;
CREATE TABLE next_role_names(server TEXT,uid TEXT,role TEXT,room TEXT REFERENCES guilds ON DELETE CASCADE,start INTEGER,name TEXT,
 PRIMARY KEY(server,uid,role,room,start), FOREIGN KEY(server,uid,role) REFERENCES team_grants(server,uid,role) ON DELETE CASCADE) WITHOUT ROWID;
CREATE TABLE guild_delegation(server TEXT,id TEXT,PRIMARY KEY(server,id),FOREIGN KEY(server,id) REFERENCES team_roles(server,id) ON DELETE CASCADE) WITHOUT ROWID;
CREATE TABLE next_invite_flags(server TEXT,id TEXT,PRIMARY KEY(server,id),FOREIGN KEY(server,id) REFERENCES team_roles(server,id) ON DELETE CASCADE) WITHOUT ROWID;
CREATE TABLE channel_seen(room TEXT,uid TEXT,device TEXT,since INTEGER,seq INTEGER,name TEXT,observed INTEGER,PRIMARY KEY(room,uid,device)) WITHOUT ROWID;
CREATE TABLE channel_likes(room TEXT,seq INTEGER,uid TEXT,since INTEGER, mask INTEGER NOT NULL DEFAULT 2,PRIMARY KEY(room,seq,uid)) WITHOUT ROWID;
CREATE TABLE dm_seen(room TEXT,uid TEXT,seq INTEGER,PRIMARY KEY(room,uid)) WITHOUT ROWID;
CREATE TABLE dm_hearts(room TEXT,post TEXT,uid TEXT, mask INTEGER NOT NULL DEFAULT 2,PRIMARY KEY(room,post,uid)) WITHOUT ROWID;
CREATE TABLE server_art(room TEXT,slot TEXT,id TEXT,author TEXT,name TEXT,emoji TEXT,description TEXT,mime TEXT,art TEXT,PRIMARY KEY(room,slot)) WITHOUT ROWID;
CREATE TABLE channel_parts(room TEXT,post TEXT,slot INTEGER,part INTEGER,tag TEXT,expires INTEGER,ready INTEGER, bytes INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(room,post,slot,part)) WITHOUT ROWID;
CREATE TABLE media_usage(op TEXT PRIMARY KEY,day INTEGER NOT NULL,used INTEGER NOT NULL) WITHOUT ROWID;
CREATE TABLE channel_relay(room TEXT,epoch INTEGER,kind TEXT,device TEXT,payload TEXT,created INTEGER,PRIMARY KEY(room,epoch,kind,device)) WITHOUT ROWID;
CREATE TABLE channel_packages(room TEXT,device TEXT,id TEXT,payload TEXT,expires INTEGER,epoch INTEGER,PRIMARY KEY(room,device,id),UNIQUE(room,device,epoch)) WITHOUT ROWID;
CREATE TABLE channel_leaders(room TEXT,epoch INTEGER,device TEXT,started INTEGER,PRIMARY KEY(room,epoch)) WITHOUT ROWID;
CREATE INDEX next_expiry ON next_reports(expires,uid,id);
CREATE INDEX next_audit_action ON next_audit(action,id);
CREATE INDEX next_cases_status ON next_cases(status,id);
CREATE INDEX next_cases_day ON next_cases(created,reporter);
CREATE INDEX thread_parent ON next_threads(parent);
CREATE INDEX team_parent ON team_channels(server);
CREATE INDEX channel_expiry ON channel_parts(expires);
CREATE VIEW team_access AS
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
CREATE VIEW art_rights AS
 SELECT m.room,m.uid,CASE WHEN m.role='reader' OR t.until>unixepoch() THEN 0 WHEN m.role IN ('owner','mod') THEN 3 ELSE
 coalesce((SELECT max(x.createArt)+2*max(x.manageArt) FROM team_grants g JOIN team_art x ON x.server=g.server AND x.id=g.role WHERE g.server=m.room AND g.uid=m.uid),0) END rights
 FROM members m LEFT JOIN team_timeout t ON t.server=m.room AND t.uid=m.uid WHERE m.role NOT IN ('ban','out');
CREATE VIEW guild_active AS
 SELECT m.room,m.uid,m.role,h.name,g.title,g.rev,g.accent,g.description
 FROM members m JOIN guilds g ON m.room=g.id JOIN servers s ON s.id=g.id AND s.closed=0
 JOIN handles h ON h.uid=m.uid JOIN users u ON u.uid=m.uid AND u.disabled=0
 JOIN devices d ON d.id=h.device AND d.uid=u.uid AND d.revoked=0
 WHERE m.role IN ('owner','mod','member','reader');
CREATE VIEW channel_roster AS
 SELECT a.room,a.uid,CASE WHEN t.until>unixepoch() THEN 'reader' ELSE a.role END role,
 max(0,coalesce(t.until,0)-unixepoch()) remaining,k.device,k.pub,k.agreement,r.epoch,m.since
 FROM guild_active a JOIN members m ON m.room=a.room AND m.uid=a.uid
 JOIN channel_keys k ON k.uid=a.uid AND k.retired=0
 JOIN rooms r ON r.id=a.room AND r.server=a.room
 LEFT JOIN team_timeout t ON t.server=coalesce((SELECT server FROM team_channels WHERE id=a.room),a.room) AND t.uid=a.uid
 WHERE NOT EXISTS(SELECT 1 FROM devices d WHERE d.id=k.device AND d.revoked<>0);
CREATE TRIGGER social_leave AFTER UPDATE OF role ON members WHEN NEW.role IN ('out','ban') BEGIN
 DELETE FROM next_alias WHERE room=NEW.room AND uid=NEW.uid;
 DELETE FROM next_mutes WHERE uid=NEW.uid AND room IN (NEW.room,'server:'||NEW.room);
END;
CREATE TRIGGER hidden_leave AFTER UPDATE OF role ON members WHEN NEW.role IN ('out','ban') BEGIN
 DELETE FROM next_hidden WHERE room=NEW.room AND uid=NEW.uid;
END;
CREATE TRIGGER next_unpin AFTER UPDATE OF wire ON events WHEN NEW.wire='' AND NEW.kind='post' BEGIN
 DELETE FROM next_dm_pins WHERE room=NEW.room AND post=NEW.id;
END;
CREATE TRIGGER next_limit_friend BEFORE INSERT ON friends WHEN EXISTS(SELECT 1 FROM next_limits WHERE uid=NEW.sender AND feature='friend' AND until>unixepoch()) BEGIN
 SELECT raise(ABORT,'feature restricted');
END;
CREATE TRIGGER next_limit_send BEFORE INSERT ON events WHEN NEW.kind='post' AND EXISTS(SELECT 1 FROM next_limits WHERE uid=NEW.actor AND feature='send' AND until>unixepoch()) BEGIN
 SELECT raise(ABORT,'feature restricted');
END;
CREATE TRIGGER next_session_retry AFTER UPDATE OF cutoff ON users WHEN NEW.cutoff>OLD.cutoff AND NEW.disabled=0 BEGIN
 INSERT INTO next_session_pending VALUES(NEW.uid,NEW.cutoff) ON CONFLICT(uid) DO UPDATE SET cutoff=excluded.cutoff;
END;
CREATE TRIGGER guild_owner_limit BEFORE INSERT ON guilds
 WHEN NEW.id LIKE 'srv/%' AND (SELECT count(*) FROM servers s JOIN guilds g ON s.id=g.id
 WHERE s.id LIKE 'srv/%' AND s.closed=0 AND s.owner=(SELECT owner FROM servers WHERE id=NEW.id))>=3
 BEGIN SELECT RAISE(ABORT,'limit'); END;
CREATE TRIGGER team_sync AFTER UPDATE OF rev ON guilds
 WHEN NEW.id LIKE 'srv/%' AND EXISTS(SELECT 1 FROM team_channels WHERE server=NEW.id) BEGIN
 INSERT INTO members(room,uid,role,since)
 SELECT x.room,x.uid,x.role,x.epoch+1 FROM team_access x LEFT JOIN members b ON b.room=x.room AND b.uid=x.uid
 WHERE x.server=NEW.id AND ((b.uid IS NULL AND x.role<>'out') OR b.role<>x.role)
 ON CONFLICT(room,uid) DO UPDATE SET role=excluded.role,since=CASE WHEN members.role='out' THEN excluded.since ELSE members.since END;
END;
CREATE TRIGGER team_epoch AFTER UPDATE OF role ON members
 WHEN NEW.room LIKE 'chn/%' AND NEW.role<>OLD.role BEGIN
 UPDATE rooms SET epoch=epoch+1 WHERE id=NEW.room;
END;
CREATE TRIGGER team_join AFTER INSERT ON members WHEN NEW.room LIKE 'chn/%' BEGIN
 UPDATE rooms SET epoch=epoch+1 WHERE id=NEW.room;
END;
CREATE TRIGGER team_remove AFTER UPDATE OF role ON members
 WHEN NEW.room LIKE 'srv/%' AND NEW.role IN ('out','ban') BEGIN
 DELETE FROM team_grants WHERE server=NEW.room AND uid=NEW.uid;
END;
CREATE TRIGGER team_close AFTER UPDATE OF closed ON servers
 WHEN NEW.closed=1 AND NEW.id LIKE 'srv/%' BEGIN
 UPDATE servers SET closed=1 WHERE id IN (SELECT id FROM team_channels WHERE server=NEW.id);
 UPDATE members SET role='out' WHERE room IN (SELECT id FROM team_channels WHERE server=NEW.id) AND role<>'out';
END;
CREATE TRIGGER timeout_leave AFTER UPDATE OF role ON members WHEN NEW.role IN ('out','ban') AND NEW.room LIKE 'srv/%' BEGIN
 DELETE FROM team_timeout WHERE server=NEW.room AND uid=NEW.uid;
END;
CREATE TRIGGER clear_answers AFTER UPDATE OF role ON members WHEN NEW.role IN ('out','ban') BEGIN
 DELETE FROM guild_answers WHERE room=NEW.room AND uid=NEW.uid;
END;
CREATE TRIGGER next_limit_invite BEFORE INSERT ON guild_invites WHEN EXISTS(SELECT 1 FROM next_limits WHERE uid=NEW.sender AND feature='invite' AND until>unixepoch()) BEGIN
 SELECT raise(ABORT,'feature restricted');
END;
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
CREATE TRIGGER channel_liked AFTER INSERT ON channel_likes BEGIN
 UPDATE channel_posts SET likes_version=likes_version+1 WHERE room=NEW.room AND seq=NEW.seq;
END;
CREATE TRIGGER channel_unliked AFTER DELETE ON channel_likes BEGIN
 UPDATE channel_posts SET likes_version=likes_version+1 WHERE room=OLD.room AND seq=OLD.seq AND body<>'';
END;
CREATE TRIGGER dm_unheart AFTER UPDATE OF wire ON events WHEN NEW.wire='' AND NEW.kind='post' BEGIN
 DELETE FROM dm_hearts WHERE room=NEW.room AND post=NEW.id;
END;
CREATE TRIGGER hidden_erase AFTER UPDATE OF body ON channel_posts WHEN NEW.body='' BEGIN
 DELETE FROM next_hidden WHERE room=NEW.room AND id=NEW.id;
END;
CREATE TRIGGER next_grant_start AFTER INSERT ON team_grants BEGIN
 INSERT OR IGNORE INTO next_role_names
 SELECT NEW.server,NEW.uid,NEW.role,g.id,coalesce((SELECT max(seq) FROM channel_posts WHERE room=g.id),0)+1,r.name
 FROM guilds g JOIN team_roles r ON r.server=NEW.server AND r.id=NEW.role
 WHERE g.id=NEW.server OR g.id IN (SELECT id FROM team_channels WHERE server=NEW.server);
END;
CREATE TRIGGER next_role_rename AFTER UPDATE OF name ON team_roles WHEN NEW.name<>OLD.name BEGIN
 INSERT OR IGNORE INTO next_role_names
 SELECT NEW.server,a.uid,NEW.id,g.id,1,OLD.name FROM team_grants a JOIN guilds g
 WHERE a.server=NEW.server AND a.role=NEW.id AND (g.id=NEW.server OR g.id IN (SELECT id FROM team_channels WHERE server=NEW.server))
 AND NOT EXISTS(SELECT 1 FROM next_role_names n WHERE n.server=a.server AND n.uid=a.uid AND n.role=a.role AND n.room=g.id);
 INSERT OR REPLACE INTO next_role_names
 SELECT NEW.server,a.uid,NEW.id,g.id,coalesce((SELECT max(seq) FROM channel_posts WHERE room=g.id),0)+1,NEW.name
 FROM team_grants a JOIN guilds g WHERE a.server=NEW.server AND a.role=NEW.id
 AND (g.id=NEW.server OR g.id IN (SELECT id FROM team_channels WHERE server=NEW.server));
END;
CREATE TRIGGER next_limit_publish BEFORE INSERT ON channel_posts WHEN EXISTS(SELECT 1 FROM next_limits WHERE uid=(SELECT uid FROM channel_keys WHERE device=NEW.device) AND feature='send' AND until>unixepoch()) BEGIN
 SELECT raise(ABORT,'feature restricted');
END;
CREATE TRIGGER channel_reacted AFTER UPDATE OF mask ON channel_likes WHEN NEW.mask<>0 BEGIN
 UPDATE channel_posts SET likes_version=likes_version+1 WHERE room=NEW.room AND seq=NEW.seq;
END;
CREATE TRIGGER channel_empty AFTER UPDATE OF mask ON channel_likes WHEN NEW.mask=0 BEGIN
 DELETE FROM channel_likes WHERE room=NEW.room AND seq=NEW.seq AND uid=NEW.uid;
END;
CREATE TRIGGER dm_empty AFTER UPDATE OF mask ON dm_hearts WHEN NEW.mask=0 BEGIN
 DELETE FROM dm_hearts WHERE room=NEW.room AND post=NEW.post AND uid=NEW.uid;
END;
CREATE TRIGGER suspend AFTER UPDATE OF disabled ON users WHEN NEW.disabled=1 OR OLD.disabled=1 BEGIN
 UPDATE rooms SET frozen=1 WHERE id IN (SELECT room FROM members WHERE uid=NEW.uid);
END;
