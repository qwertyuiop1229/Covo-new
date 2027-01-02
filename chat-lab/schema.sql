-- Ephemeral Miniflare D1. Only the test harness provisions identities and accepts rotations.
CREATE TABLE users(uid TEXT PRIMARY KEY, disabled INTEGER DEFAULT 0, cutoff INTEGER DEFAULT 0);
CREATE TABLE devices(id TEXT PRIMARY KEY, uid TEXT NOT NULL REFERENCES users, pub TEXT NOT NULL, revoked INTEGER DEFAULT 0);
CREATE TRIGGER device_limit BEFORE INSERT ON devices WHEN NEW.revoked=0 BEGIN
 SELECT RAISE(ABORT,'device limit') WHERE (SELECT count(*) FROM devices WHERE uid=NEW.uid AND revoked=0 AND id<>NEW.id)>=2;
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
CREATE TRIGGER suspend AFTER UPDATE OF disabled ON users BEGIN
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

-- Only the authenticated laboratory swap routine writes here. Deleting the
-- transient command in the trigger leaves no extra registration records.
CREATE TABLE rotations(id TEXT PRIMARY KEY,plan TEXT NOT NULL,revision INTEGER NOT NULL,done INTEGER DEFAULT 0,guard TEXT);
-- Ignore role-only changes. Read visibility, epoch, device binding and
-- session cutoffs must still match the snapshot taken during the swap.
CREATE VIEW rotation_access AS
 SELECT z.id,(SELECT json_group_array(json_array(room,uid,device,pub,cutoff,since,epoch,frozen))
 FROM (SELECT a.room,a.uid,a.device,a.pub,a.cutoff,a.since,a.epoch,a.frozen
 FROM json_each(z.plan,'$.rooms') j JOIN access a ON a.room=json_extract(j.value,'$.room')
 ORDER BY a.room,a.uid,a.device)) AS current_guard FROM rotations z;
CREATE TRIGGER save_guard AFTER INSERT ON rotations BEGIN
 UPDATE rotations SET guard=(SELECT current_guard FROM rotation_access WHERE id=NEW.id) WHERE id=NEW.id;
END;
CREATE TABLE swap_command(old TEXT PRIMARY KEY,uid TEXT,kept TEXT,pub TEXT,at INTEGER,
 replacement TEXT,newpub TEXT,revision INTEGER,plan TEXT);
CREATE TRIGGER swap_apply AFTER INSERT ON swap_command BEGIN
 SELECT RAISE(ABORT,'stale swap') WHERE NEW.kept=NEW.old OR
 NOT EXISTS(SELECT 1 FROM policy WHERE id=1 AND rev=NEW.revision) OR
 NOT EXISTS(SELECT 1 FROM devices d JOIN users u ON d.uid=u.uid
 WHERE u.uid=NEW.uid AND u.disabled=0 AND u.cutoff<NEW.at AND d.id=NEW.kept
 AND d.pub=NEW.pub AND d.revoked=0) OR
 NOT EXISTS(SELECT 1 FROM devices WHERE uid=NEW.uid AND id=NEW.old AND revoked=0);
 SELECT RAISE(ABORT,'new messages') WHERE EXISTS(
  SELECT 1 FROM json_each(NEW.plan,'$.rooms') j
  WHERE json_extract(j.value,'$.after') IS NOT NULL AND
   json_extract(j.value,'$.after')<>(SELECT head FROM room_head WHERE room=json_extract(j.value,'$.room')));
 UPDATE devices SET revoked=1 WHERE id=NEW.old;
 INSERT INTO devices(id,uid,pub) VALUES(NEW.replacement,NEW.uid,NEW.newpub);
 INSERT INTO rotations(id,plan,revision)
 SELECT json_extract(NEW.plan,'$.id'),NEW.plan,rev FROM policy WHERE id=1 AND NEW.plan IS NOT NULL;
 DELETE FROM swap_command WHERE old=NEW.old;
END;

-- Narrow the search for a late receipt without indexing every individual read.
CREATE TABLE receipt_blocks(room TEXT NOT NULL,bucket TEXT NOT NULL,last_seq INTEGER NOT NULL,items TEXT NOT NULL,
 PRIMARY KEY(room,bucket,last_seq)) WITHOUT ROWID;
CREATE TRIGGER pack_blocks AFTER INSERT ON events WHEN NEW.seq%4096=0 BEGIN
 INSERT INTO receipt_blocks(room,bucket,last_seq,items)
 SELECT NEW.room,substr(prefix,1,1),NEW.seq,json_group_object(prefix,json(pages))
 FROM (SELECT substr(target,1,8) prefix,json_group_array(DISTINCT seq+63-(seq-1)%64) pages
 FROM events WHERE room=NEW.room AND seq>NEW.seq-4096 AND seq<=NEW.seq AND grouped=1 GROUP BY substr(target,1,8))
 GROUP BY substr(prefix,1,1);
END;

-- An interrupted handover leaves all affected rooms frozen. Publish the new
-- epochs in one statement only after all endpoint snapshots were verified.
CREATE TRIGGER publish_rotation BEFORE UPDATE OF done ON rotations WHEN NEW.done=1 BEGIN
 SELECT RAISE(ABORT,'stale rotation') WHERE OLD.done<>0 OR
 ((SELECT rev FROM policy WHERE id=1)<>OLD.revision AND
   (OLD.guard IS NULL OR OLD.guard IS NOT (SELECT current_guard FROM rotation_access WHERE id=OLD.id))) OR
 EXISTS(SELECT 1 FROM json_each(OLD.plan,'$.rooms') j LEFT JOIN rooms r ON r.id=json_extract(j.value,'$.room')
   WHERE r.id IS NULL OR r.frozen<>1 OR r.epoch<>json_extract(j.value,'$.before'));
 UPDATE rooms SET frozen=0,epoch=epoch+2
 WHERE id IN (SELECT json_extract(value,'$.room') FROM json_each(OLD.plan,'$.rooms'));
END;
