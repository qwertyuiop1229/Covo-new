CREATE TABLE IF NOT EXISTS channel_keys(
 device TEXT PRIMARY KEY,uid TEXT NOT NULL REFERENCES users,slot INTEGER NOT NULL,
 pub TEXT NOT NULL,agreement TEXT NOT NULL,retired INTEGER DEFAULT 0 NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS channel_slot ON channel_keys(uid,slot) WHERE retired=0;
CREATE TABLE IF NOT EXISTS channel_posts(
 room TEXT REFERENCES guilds,seq INTEGER NOT NULL,id TEXT NOT NULL,epoch INTEGER NOT NULL,
 device TEXT NOT NULL REFERENCES channel_keys,body TEXT NOT NULL,boxes TEXT NOT NULL,sig TEXT NOT NULL,
 PRIMARY KEY(room,seq),UNIQUE(room,id)
) WITHOUT ROWID;
CREATE VIEW IF NOT EXISTS channel_roster AS
 SELECT a.room,a.uid,CASE WHEN t.until>unixepoch() THEN 'reader' ELSE a.role END role,
 max(0,coalesce(t.until,0)-unixepoch()) remaining,k.device,k.pub,k.agreement,r.epoch,m.since
 FROM guild_active a JOIN members m ON m.room=a.room AND m.uid=a.uid
 JOIN channel_keys k ON k.uid=a.uid AND k.retired=0
 JOIN rooms r ON r.id=a.room AND r.server=a.room
 LEFT JOIN team_timeout t ON t.server=coalesce((SELECT server FROM team_channels WHERE id=a.room),a.room) AND t.uid=a.uid
 WHERE NOT EXISTS(SELECT 1 FROM devices d WHERE d.id=k.device AND d.revoked<>0);
CREATE TRIGGER IF NOT EXISTS channel_members AFTER UPDATE OF rev ON guilds BEGIN
 UPDATE rooms SET epoch=epoch+1 WHERE id=NEW.id;
END;
CREATE TRIGGER IF NOT EXISTS channel_new AFTER INSERT ON channel_keys BEGIN
 UPDATE rooms SET epoch=epoch+1 WHERE server IS NOT NULL AND id IN (SELECT room FROM members WHERE uid=NEW.uid AND role NOT IN ('out','ban'));
END;
CREATE TRIGGER IF NOT EXISTS channel_retire AFTER UPDATE OF retired ON channel_keys WHEN OLD.retired<>NEW.retired BEGIN
 UPDATE rooms SET epoch=epoch+1 WHERE server IS NOT NULL AND id IN (SELECT room FROM members WHERE uid=NEW.uid AND role NOT IN ('out','ban'));
END;
CREATE TRIGGER IF NOT EXISTS channel_revoke AFTER UPDATE OF revoked ON devices WHEN NEW.revoked=1 BEGIN
 UPDATE channel_keys SET retired=1 WHERE device=NEW.id OR uid IN (SELECT uid FROM handles WHERE device=NEW.id);
END;
CREATE TRIGGER IF NOT EXISTS channel_suspend AFTER UPDATE OF disabled ON users WHEN NEW.disabled<>OLD.disabled BEGIN
 UPDATE rooms SET epoch=epoch+1 WHERE server IS NOT NULL AND id IN (SELECT room FROM members WHERE uid=NEW.uid);
END;
