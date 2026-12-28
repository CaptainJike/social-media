-- Drafts, local selection receipts and editorial approval have separate lifetimes.
CREATE TABLE douyin_drafts (
  version TEXT PRIMARY KEY, episode TEXT NOT NULL REFERENCES episodes(id),
  revision INTEGER NOT NULL, title TEXT NOT NULL, description TEXT NOT NULL,
  tags TEXT NOT NULL, cover TEXT NOT NULL, ai INTEGER NOT NULL CHECK(ai IN (0,1)),
  digest TEXT NOT NULL, updated INTEGER NOT NULL
) STRICT;
CREATE TABLE douyin_selections (
  digest TEXT PRIMARY KEY, id TEXT NOT NULL UNIQUE, version TEXT NOT NULL,
  selected INTEGER NOT NULL, ready INTEGER
) STRICT;
