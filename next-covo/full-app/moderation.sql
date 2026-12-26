CREATE TABLE IF NOT EXISTS team_timeout(server TEXT,uid TEXT,until INTEGER NOT NULL,PRIMARY KEY(server,uid),
 FOREIGN KEY(server,uid) REFERENCES members(room,uid) ON DELETE CASCADE) WITHOUT ROWID;
CREATE TRIGGER IF NOT EXISTS timeout_leave AFTER UPDATE OF role ON members WHEN NEW.role IN ('out','ban') AND NEW.room LIKE 'srv/%' BEGIN
 DELETE FROM team_timeout WHERE server=NEW.room AND uid=NEW.uid;
END;
DROP VIEW IF EXISTS channel_roster;
CREATE VIEW IF NOT EXISTS channel_roster AS
 SELECT a.room,a.uid,CASE WHEN t.until>unixepoch() THEN 'reader' ELSE a.role END role,
 max(0,coalesce(t.until,0)-unixepoch()) remaining,k.device,k.pub,k.agreement,r.epoch,m.since
 FROM guild_active a JOIN members m ON m.room=a.room AND m.uid=a.uid
 JOIN channel_keys k ON k.uid=a.uid AND k.retired=0
 JOIN rooms r ON r.id=a.room AND r.server=a.room
 LEFT JOIN team_timeout t ON t.server=coalesce((SELECT server FROM team_channels WHERE id=a.room),a.room) AND t.uid=a.uid
 WHERE NOT EXISTS(SELECT 1 FROM devices d WHERE d.id=k.device AND d.revoked<>0);
