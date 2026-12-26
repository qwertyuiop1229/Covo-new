-- Local migration for an existing next-covo schema WITHOUT the accent column.
-- Run once as one batch, never against the original Covo.
ALTER TABLE guilds ADD COLUMN accent TEXT NOT NULL DEFAULT '#5865f2';
CREATE TRIGGER IF NOT EXISTS guild_owner_limit BEFORE INSERT ON guilds
 WHEN NEW.id LIKE 'srv/%' AND (SELECT count(*) FROM servers s JOIN guilds g ON s.id=g.id
 WHERE s.id LIKE 'srv/%' AND s.closed=0 AND s.owner=(SELECT owner FROM servers WHERE id=NEW.id))>=3
 BEGIN SELECT RAISE(ABORT,'limit'); END;
DROP VIEW guild_active;
CREATE VIEW IF NOT EXISTS guild_active AS
 SELECT m.room,m.uid,m.role,h.name,g.title,g.rev,g.accent
 FROM members m JOIN guilds g ON m.room=g.id JOIN servers s ON s.id=g.id AND s.closed=0
 JOIN handles h ON h.uid=m.uid JOIN users u ON u.uid=m.uid AND u.disabled=0
 JOIN devices d ON d.id=h.device AND d.uid=u.uid AND d.revoked=0
 WHERE m.role IN ('owner','mod','member','reader');
