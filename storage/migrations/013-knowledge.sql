-- Source keys are validated against the owning workspace, including external exports.
CREATE TABLE knowledge_cards (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL,
  tags TEXT NOT NULL, updated INTEGER NOT NULL, revision INTEGER NOT NULL DEFAULT 1
) STRICT;
CREATE TABLE knowledge_sources (
  card TEXT NOT NULL REFERENCES knowledge_cards(id), source TEXT NOT NULL,
  PRIMARY KEY(card,source)
) STRICT;
CREATE TABLE knowledge_pins (source TEXT PRIMARY KEY) STRICT;
CREATE TABLE topic_origins (
  topic TEXT PRIMARY KEY REFERENCES topics(id), source TEXT NOT NULL
) STRICT;
