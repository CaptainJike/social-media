-- Immutable analysis, with independently editable notes in knowledge_cards.
CREATE TABLE knowledge_analysis (
  card TEXT PRIMARY KEY REFERENCES knowledge_cards(id),
  fingerprint TEXT NOT NULL UNIQUE,
  result TEXT NOT NULL CHECK(json_valid(result))
) STRICT;
CREATE TABLE analysis_preferences (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  provider TEXT NOT NULL, model TEXT NOT NULL, effort TEXT NOT NULL,
  revision INTEGER NOT NULL
) STRICT;
