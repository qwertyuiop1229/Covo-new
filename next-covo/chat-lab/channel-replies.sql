ALTER TABLE channel_posts ADD COLUMN reply TEXT NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS channel_children ON channel_posts(room,reply) WHERE reply<>'' AND body<>'';
CREATE INDEX IF NOT EXISTS channel_pins ON channel_posts(room,seq) WHERE pinned=1 AND body<>'';
