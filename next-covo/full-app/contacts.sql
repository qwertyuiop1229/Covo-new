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
CREATE TRIGGER IF NOT EXISTS next_limit_invite BEFORE INSERT ON guild_invites WHEN EXISTS(SELECT 1 FROM next_limits WHERE uid=NEW.sender AND feature='invite' AND until>unixepoch()) BEGIN
 SELECT raise(ABORT,'feature restricted');
END;
CREATE TRIGGER IF NOT EXISTS next_limit_publish BEFORE INSERT ON channel_posts WHEN EXISTS(SELECT 1 FROM next_limits WHERE uid=(SELECT uid FROM channel_keys WHERE device=NEW.device) AND feature='send' AND until>unixepoch()) BEGIN
 SELECT raise(ABORT,'feature restricted');
END;
CREATE TABLE IF NOT EXISTS next_invite_flags(server TEXT,id TEXT,PRIMARY KEY(server,id),FOREIGN KEY(server,id) REFERENCES team_roles(server,id) ON DELETE CASCADE) WITHOUT ROWID;
