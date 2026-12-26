-- Imported snapshots are evidence only. They never enter the active topic queue automatically.
CREATE TABLE research_items (
  asset TEXT NOT NULL REFERENCES assets(id), position INTEGER NOT NULL,
  collected TEXT NOT NULL, batch TEXT NOT NULL, title TEXT, source_url TEXT,
  platform_id TEXT, author TEXT, likes INTEGER, comments INTEGER, saves INTEGER, shares INTEGER,
  grade TEXT, format TEXT, needs_quota INTEGER CHECK(needs_quota IN (0,1)),
  demand REAL, emotion REAL, headline REAL, value REAL, timeliness REAL, coverage REAL,
  interaction REAL, differentiation REAL,
  PRIMARY KEY(asset,position)
) STRICT;
CREATE TABLE document_text (
  asset TEXT PRIMARY KEY REFERENCES assets(id), body TEXT NOT NULL
) STRICT;
