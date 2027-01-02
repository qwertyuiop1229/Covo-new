CREATE TABLE users(uid TEXT PRIMARY KEY, disabled INTEGER DEFAULT 0, cutoff INTEGER DEFAULT 0);
CREATE TABLE devices(id TEXT PRIMARY KEY, uid TEXT NOT NULL REFERENCES users, pub TEXT NOT NULL, revoked INTEGER DEFAULT 0);
CREATE TRIGGER device_limit BEFORE INSERT ON devices WHEN NEW.revoked=0 BEGIN
 SELECT RAISE(ABORT,'device limit') WHERE (SELECT count(*) FROM devices WHERE uid=NEW.uid AND revoked=0 AND id<>NEW.id)>=6;
END;
CREATE INDEX device_user ON devices(uid,revoked);
CREATE TABLE servers(id TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES users, closed INTEGER DEFAULT 0);
CREATE TABLE rooms(id TEXT PRIMARY KEY, server TEXT REFERENCES servers, epoch INTEGER NOT NULL, frozen INTEGER DEFAULT 0);
CREATE TABLE members(room TEXT REFERENCES rooms, uid TEXT REFERENCES users, role TEXT NOT NULL CHECK(role IN ('owner','mod','member','reader','out','ban')), since INTEGER NOT NULL, PRIMARY KEY(room,uid));
CREATE INDEX by_user ON members(uid,room);
CREATE TABLE blocks(uid TEXT, peer TEXT, PRIMARY KEY(uid,peer));
CREATE TRIGGER cap BEFORE INSERT ON members BEGIN
 SELECT RAISE(ABORT,'limit') WHERE
 (SELECT count(*) FROM members WHERE room=NEW.room AND role NOT IN ('out','ban')) >=
 (SELECT CASE WHEN server IS NULL THEN 2 ELSE 30 END FROM rooms WHERE id=NEW.room)
 OR (SELECT count(DISTINCT m.uid) FROM members m JOIN rooms r ON r.id=m.room
 WHERE r.server=(SELECT server FROM rooms WHERE id=NEW.room) AND m.role NOT IN ('out','ban') AND m.uid<>NEW.uid)>=30;
END;
CREATE TRIGGER change_access AFTER UPDATE OF role ON members WHEN
 (OLD.role IN ('out','ban'))<>(NEW.role IN ('out','ban')) BEGIN
 UPDATE rooms SET frozen=1 WHERE id=NEW.room;
END;
CREATE TRIGGER lost_device AFTER UPDATE OF revoked ON devices BEGIN
 UPDATE rooms SET frozen=1 WHERE id IN (SELECT room FROM members WHERE uid=NEW.uid);
END;
CREATE TRIGGER suspend AFTER UPDATE OF disabled ON users WHEN NEW.disabled=1 OR OLD.disabled=1 BEGIN
 UPDATE rooms SET frozen=1 WHERE id IN (SELECT room FROM members WHERE uid=NEW.uid);
END;
CREATE VIEW access AS
 SELECT m.room,m.uid,d.id device,d.pub,u.cutoff,m.role,m.since,r.epoch,r.frozen,r.server
 FROM members m JOIN rooms r ON r.id=m.room JOIN users u ON u.uid=m.uid
 JOIN devices d ON d.uid=m.uid LEFT JOIN servers s ON s.id=r.server
 WHERE d.revoked=0 AND u.disabled=0 AND m.role NOT IN ('out','ban')
 AND (s.closed=0 OR (r.server IS NULL AND NOT EXISTS(
 SELECT 1 FROM members p JOIN blocks b ON (b.uid=m.uid AND b.peer=p.uid) OR (b.peer=m.uid AND b.uid=p.uid)
 WHERE p.room=m.room)));
CREATE TABLE read_waves(room TEXT,page INTEGER,tail INTEGER,items TEXT,PRIMARY KEY(room,page)) WITHOUT ROWID;
CREATE VIEW room_head AS SELECT id room,max(coalesce((SELECT max(seq) FROM events WHERE room=r.id),0),
 coalesce((SELECT tail FROM read_waves WHERE room=r.id ORDER BY page DESC LIMIT 1),0)) head FROM rooms r;
CREATE TABLE events(seq INTEGER NOT NULL, room TEXT REFERENCES rooms, raw_id TEXT NOT NULL,
 id TEXT GENERATED ALWAYS AS (CASE WHEN typeof(raw_id)='blob' THEN lower(
 substr(hex(raw_id),1,8)||'-'||substr(hex(raw_id),9,4)||'-'||substr(hex(raw_id),13,4)||'-'||substr(hex(raw_id),17,4)||'-'||substr(hex(raw_id),21)) ELSE raw_id END) VIRTUAL,
 actor TEXT NOT NULL, epoch INTEGER NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN ('post','read','reaction','remove')), target TEXT NOT NULL, wire TEXT NOT NULL,
 grouped INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(room,seq)) WITHOUT ROWID;
CREATE UNIQUE INDEX by_event ON events(room,id) WHERE grouped=0;
CREATE INDEX related ON events(room,target) WHERE kind='reaction';
CREATE TRIGGER erase_indexed AFTER INSERT ON events WHEN NEW.kind='remove' BEGIN
 UPDATE events SET wire='' WHERE room=NEW.room AND id=NEW.target AND grouped=0 AND kind='post';
 UPDATE events SET wire='' WHERE room=NEW.room AND seq IN (
  SELECT seq FROM events INDEXED BY related WHERE room=NEW.room AND target=NEW.target AND kind='reaction'
 );
END;

-- One small lookup page per 64 events. Never include message bodies.
CREATE TABLE receipt_pages(room TEXT NOT NULL,last_seq INTEGER NOT NULL,items TEXT NOT NULL,
 PRIMARY KEY(room,last_seq)) WITHOUT ROWID;
CREATE TRIGGER pack_reads AFTER INSERT ON events WHEN NEW.seq%64=0 BEGIN
 INSERT INTO receipt_pages(room,last_seq,items)
 SELECT NEW.room,NEW.seq,json_group_array(substr(target,1,8)||printf('%02d',(seq-1)%64))
 FROM events WHERE room=NEW.room AND seq>NEW.seq-64 AND seq<=NEW.seq AND grouped=1 HAVING count(*)>0;
END;

CREATE TABLE policy(id INTEGER PRIMARY KEY,rev INTEGER NOT NULL);
INSERT INTO policy VALUES(1,0);
CREATE TABLE handles(uid TEXT PRIMARY KEY REFERENCES users, name TEXT UNIQUE NOT NULL, device TEXT UNIQUE REFERENCES devices);
CREATE TABLE friends(room TEXT PRIMARY KEY, sender TEXT REFERENCES handles, recipient TEXT REFERENCES handles, pair TEXT UNIQUE, offer TEXT, welcome TEXT);
CREATE INDEX incoming ON friends(recipient);
CREATE INDEX outgoing ON friends(sender);
CREATE TABLE links(room TEXT REFERENCES rooms, uid TEXT REFERENCES users, device TEXT REFERENCES devices, pack TEXT, joined INTEGER, PRIMARY KEY(room,uid,device));
CREATE TABLE changes(room TEXT REFERENCES rooms, epoch INTEGER, cut INTEGER, payload TEXT, PRIMARY KEY(room,epoch));

CREATE TABLE IF NOT EXISTS next_reports(uid TEXT,id TEXT,expires INTEGER,report TEXT,status TEXT DEFAULT 'new',PRIMARY KEY(uid,id)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS next_expiry ON next_reports(expires,uid,id);
CREATE TABLE IF NOT EXISTS next_restrictions(uid TEXT PRIMARY KEY,revision INTEGER NOT NULL,reviewer TEXT NOT NULL,changed INTEGER NOT NULL) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS next_profiles(uid TEXT PRIMARY KEY REFERENCES users,version INTEGER NOT NULL,profile TEXT NOT NULL) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS next_mutes(uid TEXT REFERENCES users,room TEXT,PRIMARY KEY(uid,room)) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS next_alias(room TEXT,uid TEXT,nickname TEXT,PRIMARY KEY(room,uid),FOREIGN KEY(room,uid) REFERENCES members(room,uid) ON DELETE CASCADE) WITHOUT ROWID;
CREATE TRIGGER IF NOT EXISTS social_leave AFTER UPDATE OF role ON members WHEN NEW.role IN ('out','ban') BEGIN
 DELETE FROM next_alias WHERE room=NEW.room AND uid=NEW.uid;
 DELETE FROM next_mutes WHERE uid=NEW.uid AND room IN (NEW.room,'server:'||NEW.room);
END;

CREATE TABLE IF NOT EXISTS next_hidden(uid TEXT,room TEXT,id TEXT,PRIMARY KEY(uid,room,id),FOREIGN KEY(room,uid) REFERENCES members(room,uid) ON DELETE CASCADE) WITHOUT ROWID;
CREATE TRIGGER IF NOT EXISTS hidden_leave AFTER UPDATE OF role ON members WHEN NEW.role IN ('out','ban') BEGIN
 DELETE FROM next_hidden WHERE room=NEW.room AND uid=NEW.uid;
END;

CREATE TABLE IF NOT EXISTS next_dm_pins(room TEXT REFERENCES rooms ON DELETE CASCADE,post TEXT,seq INTEGER,PRIMARY KEY(room,post)) WITHOUT ROWID;
CREATE TRIGGER IF NOT EXISTS next_unpin AFTER UPDATE OF wire ON events WHEN NEW.wire='' AND NEW.kind='post' BEGIN
 DELETE FROM next_dm_pins WHERE room=NEW.room AND post=NEW.id;
END;
CREATE TABLE IF NOT EXISTS next_folders(uid TEXT REFERENCES users,id TEXT,collapsed INTEGER,definition TEXT,PRIMARY KEY(uid,id)) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS next_limits(uid TEXT REFERENCES users,feature TEXT,until INTEGER NOT NULL,PRIMARY KEY(uid,feature)) WITHOUT ROWID;
CREATE TRIGGER IF NOT EXISTS next_limit_friend BEFORE INSERT ON friends WHEN EXISTS(SELECT 1 FROM next_limits WHERE uid=NEW.sender AND feature='friend' AND until>unixepoch()) BEGIN
 SELECT raise(ABORT,'feature restricted');
END;
CREATE TRIGGER IF NOT EXISTS next_limit_send BEFORE INSERT ON events WHEN NEW.kind='post' AND EXISTS(SELECT 1 FROM next_limits WHERE uid=NEW.actor AND feature='send' AND until>unixepoch()) BEGIN
 SELECT raise(ABORT,'feature restricted');
END;

CREATE TABLE IF NOT EXISTS next_erase_files(uid TEXT,tag TEXT,expires INTEGER NOT NULL,PRIMARY KEY(uid,tag)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS next_erase_rooms(uid TEXT,room TEXT,PRIMARY KEY(uid,room)) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS next_grants(uid TEXT PRIMARY KEY,revision INTEGER NOT NULL,rights TEXT NOT NULL,request TEXT NOT NULL) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS next_audit(id INTEGER PRIMARY KEY AUTOINCREMENT,action TEXT NOT NULL,actor TEXT NOT NULL,target TEXT NOT NULL,at INTEGER NOT NULL DEFAULT(unixepoch()),detail TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS next_audit_action ON next_audit(action,id);

CREATE TABLE IF NOT EXISTS next_cases(id TEXT PRIMARY KEY,reporter TEXT NOT NULL,room TEXT NOT NULL,post TEXT NOT NULL,kind TEXT NOT NULL,reason TEXT NOT NULL,created INTEGER NOT NULL,status TEXT DEFAULT 'open',revision INTEGER DEFAULT 0,evidence TEXT NOT NULL,history TEXT DEFAULT '[]',UNIQUE(reporter,room,post));
CREATE INDEX IF NOT EXISTS next_cases_status ON next_cases(status,id);
CREATE INDEX IF NOT EXISTS next_cases_day ON next_cases(created,reporter);
CREATE TABLE IF NOT EXISTS next_ops(id INTEGER PRIMARY KEY CHECK(id=1),revision INTEGER NOT NULL,config TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS next_actions(actor TEXT,request TEXT,subject TEXT,PRIMARY KEY(actor,request)) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS next_admission(id INTEGER PRIMARY KEY CHECK(id=1),revision INTEGER NOT NULL,paused INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS next_threads(id TEXT PRIMARY KEY REFERENCES team_channels(id) ON DELETE CASCADE,parent TEXT NOT NULL REFERENCES guilds(id) ON DELETE CASCADE);
CREATE INDEX IF NOT EXISTS thread_parent ON next_threads(parent);

CREATE TABLE IF NOT EXISTS next_session_pending(uid TEXT PRIMARY KEY REFERENCES users(uid) ON DELETE CASCADE,cutoff INTEGER NOT NULL);
CREATE TRIGGER IF NOT EXISTS next_session_retry AFTER UPDATE OF cutoff ON users WHEN NEW.cutoff>OLD.cutoff AND NEW.disabled=0 BEGIN
 INSERT INTO next_session_pending VALUES(NEW.uid,NEW.cutoff) ON CONFLICT(uid) DO UPDATE SET cutoff=excluded.cutoff;
END;

CREATE TABLE IF NOT EXISTS next_channel_order(id TEXT PRIMARY KEY REFERENCES team_channels(id) ON DELETE CASCADE, position INTEGER NOT NULL CHECK(position BETWEEN 0 AND 28)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS next_channel_layout(id TEXT PRIMARY KEY REFERENCES team_channels(id) ON DELETE CASCADE, category TEXT NOT NULL CHECK(length(category)<=32), kind TEXT NOT NULL CHECK(kind IN ('text','announcement'))) WITHOUT ROWID;
