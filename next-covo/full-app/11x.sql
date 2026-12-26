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
