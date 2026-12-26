-- Apply as a single D1 batch only to the isolated 9H database after team-detail.sql.
-- Only disconnected, closed child rooms qualify. Keep the KV cleanup queue until acknowledged.
INSERT OR IGNORE INTO team_cleanup SELECT tag,expires FROM channel_parts WHERE room IN (SELECT id FROM servers s WHERE s.closed=1 AND s.id LIKE 'chn/%' AND NOT EXISTS(SELECT 1 FROM team_channels c WHERE c.id=s.id));
DELETE FROM channel_parts WHERE room IN (SELECT id FROM servers s WHERE s.closed=1 AND s.id LIKE 'chn/%' AND NOT EXISTS(SELECT 1 FROM team_channels c WHERE c.id=s.id));
DELETE FROM channel_seen WHERE room IN (SELECT id FROM servers s WHERE s.closed=1 AND s.id LIKE 'chn/%' AND NOT EXISTS(SELECT 1 FROM team_channels c WHERE c.id=s.id));
DELETE FROM channel_likes WHERE room IN (SELECT id FROM servers s WHERE s.closed=1 AND s.id LIKE 'chn/%' AND NOT EXISTS(SELECT 1 FROM team_channels c WHERE c.id=s.id));
DELETE FROM channel_relay WHERE room IN (SELECT id FROM servers s WHERE s.closed=1 AND s.id LIKE 'chn/%' AND NOT EXISTS(SELECT 1 FROM team_channels c WHERE c.id=s.id));
DELETE FROM channel_packages WHERE room IN (SELECT id FROM servers s WHERE s.closed=1 AND s.id LIKE 'chn/%' AND NOT EXISTS(SELECT 1 FROM team_channels c WHERE c.id=s.id));
DELETE FROM channel_leaders WHERE room IN (SELECT id FROM servers s WHERE s.closed=1 AND s.id LIKE 'chn/%' AND NOT EXISTS(SELECT 1 FROM team_channels c WHERE c.id=s.id));
DELETE FROM server_art WHERE room IN (SELECT id FROM servers s WHERE s.closed=1 AND s.id LIKE 'chn/%' AND NOT EXISTS(SELECT 1 FROM team_channels c WHERE c.id=s.id));
DELETE FROM channel_posts WHERE room IN (SELECT id FROM servers s WHERE s.closed=1 AND s.id LIKE 'chn/%' AND NOT EXISTS(SELECT 1 FROM team_channels c WHERE c.id=s.id));
DELETE FROM channel_versions WHERE room IN (SELECT id FROM servers s WHERE s.closed=1 AND s.id LIKE 'chn/%' AND NOT EXISTS(SELECT 1 FROM team_channels c WHERE c.id=s.id));
DELETE FROM members WHERE room IN (SELECT id FROM servers s WHERE s.closed=1 AND s.id LIKE 'chn/%' AND NOT EXISTS(SELECT 1 FROM team_channels c WHERE c.id=s.id));
DELETE FROM rooms WHERE id IN (SELECT id FROM servers s WHERE s.closed=1 AND s.id LIKE 'chn/%' AND NOT EXISTS(SELECT 1 FROM team_channels c WHERE c.id=s.id));
DELETE FROM guilds WHERE id IN (SELECT id FROM servers s WHERE s.closed=1 AND s.id LIKE 'chn/%' AND NOT EXISTS(SELECT 1 FROM team_channels c WHERE c.id=s.id));
DELETE FROM servers WHERE id IN (SELECT id FROM servers s WHERE s.closed=1 AND s.id LIKE 'chn/%' AND NOT EXISTS(SELECT 1 FROM team_channels c WHERE c.id=s.id));
