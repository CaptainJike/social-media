-- The project owns the screenplay. Runs only record instructions, checkpoints and their outputs.
CREATE TABLE IF NOT EXISTS topic_scripts (
  topic TEXT PRIMARY KEY REFERENCES topics(id), original TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS agent_runs (
  id TEXT PRIMARY KEY,
  episode TEXT NOT NULL REFERENCES episodes(id),
  created INTEGER NOT NULL,
  prompt TEXT NOT NULL, request TEXT NOT NULL,
  phase TEXT NOT NULL CHECK (phase IN ('writing','cutting','exporting','ready','script','failed','stopped')),
  reply TEXT NOT NULL DEFAULT '',
  revision INTEGER NOT NULL, draft TEXT, version TEXT,
  title TEXT NOT NULL DEFAULT '', description TEXT NOT NULL DEFAULT ''
) STRICT;
CREATE INDEX IF NOT EXISTS agent_history ON agent_runs(episode,created DESC);
CREATE UNIQUE INDEX IF NOT EXISTS agent_active ON agent_runs(episode) WHERE phase IN ('writing','cutting','exporting');
