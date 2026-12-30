-- Named channels extend the v17 presets. Do not migrate or persist credentials.
CREATE TABLE IF NOT EXISTS model_channels (
  purpose TEXT NOT NULL CHECK(purpose IN ('agent','planner','knowledge')),
  slot TEXT NOT NULL, name TEXT NOT NULL DEFAULT '',
  provider TEXT NOT NULL, model TEXT NOT NULL, effort TEXT NOT NULL,
  protocol TEXT NOT NULL, base_url TEXT NOT NULL, revision INTEGER NOT NULL,
  PRIMARY KEY(purpose,slot), UNIQUE(purpose,revision)
) STRICT;
INSERT OR IGNORE INTO model_channels(purpose,slot,provider,model,effort,protocol,base_url,revision)
  SELECT purpose,provider,provider,model,effort,protocol,base_url,revision FROM model_profiles;

-- A local handoff only. Neither approval nor making this record grants permission to upload.
CREATE TABLE IF NOT EXISTS agent_packets (
  version TEXT PRIMARY KEY, episode TEXT NOT NULL REFERENCES episodes(id),
  revision INTEGER NOT NULL, title TEXT NOT NULL, description TEXT NOT NULL, created INTEGER NOT NULL
) STRICT;
