-- Only for the isolated D1 after accent was added. Run once as a batch.
ALTER TABLE guilds ADD COLUMN description TEXT NOT NULL DEFAULT '' CHECK(length(description)<=240);
DROP VIEW guild_active;
CREATE VIEW IF NOT EXISTS guild_active AS
 SELECT m.room,m.uid,m.role,h.name,g.title,g.rev,g.accent,g.description
 FROM members m JOIN guilds g ON m.room=g.id JOIN servers s ON s.id=g.id AND s.closed=0
 JOIN handles h ON h.uid=m.uid JOIN users u ON u.uid=m.uid AND u.disabled=0
 JOIN devices d ON d.id=h.device AND d.uid=u.uid AND d.revoked=0
 WHERE m.role IN ('owner','mod','member','reader');
