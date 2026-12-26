CREATE TABLE workspace (singleton INTEGER PRIMARY KEY CHECK(singleton=1), revision INTEGER NOT NULL);
INSERT INTO workspace VALUES (1,0);
CREATE TABLE breakdowns (
  id TEXT PRIMARY KEY, platform TEXT NOT NULL, source TEXT NOT NULL, author TEXT NOT NULL,
  title TEXT NOT NULL, body_text TEXT NOT NULL, bytes INTEGER, created INTEGER NOT NULL,
  prepareMs INTEGER, transcribeMs INTEGER, engine TEXT, language TEXT,
  duration REAL NOT NULL, sourceDuration REAL, version INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE TABLE segments (
  breakdown TEXT NOT NULL REFERENCES breakdowns(id) ON DELETE CASCADE,
  position INTEGER NOT NULL, start REAL NOT NULL, end REAL NOT NULL CHECK(end>start),
  text TEXT NOT NULL, original TEXT, PRIMARY KEY(breakdown,position)
) STRICT;
CREATE TABLE topics (
  id TEXT PRIMARY KEY, position INTEGER NOT NULL, title TEXT NOT NULL, kind TEXT NOT NULL,
  hook TEXT, audience TEXT, source TEXT, evidence TEXT, asset TEXT, timing TEXT, budget INTEGER,
  status TEXT NOT NULL, origin TEXT, created TEXT NOT NULL, reference TEXT REFERENCES breakdowns(id)
) STRICT;
CREATE TABLE episodes (
  id TEXT PRIMARY KEY, position INTEGER NOT NULL, title TEXT NOT NULL, project TEXT UNIQUE,
  stage TEXT NOT NULL, created TEXT NOT NULL, budget INTEGER, topic TEXT UNIQUE REFERENCES topics(id), progress TEXT
) STRICT;
CREATE TABLE fees (
  id TEXT PRIMARY KEY, position INTEGER NOT NULL, episode TEXT NOT NULL REFERENCES episodes(id),
  title TEXT NOT NULL, estimate INTEGER NOT NULL, actual INTEGER, task TEXT, status TEXT NOT NULL,
  created TEXT NOT NULL, settled TEXT
) STRICT;
CREATE UNIQUE INDEX paid_task ON fees(task) WHERE task <> '';
CREATE TABLE notes (
  id TEXT PRIMARY KEY, position INTEGER NOT NULL, episode TEXT NOT NULL REFERENCES episodes(id),
  created TEXT, version TEXT NOT NULL, file TEXT, time REAL, text TEXT, resolved INTEGER CHECK(resolved IN (0,1))
) STRICT;
CREATE TABLE reviews (
  id TEXT PRIMARY KEY, position INTEGER NOT NULL, episode TEXT NOT NULL REFERENCES episodes(id),
  created TEXT, version TEXT NOT NULL, file TEXT, result TEXT NOT NULL
) STRICT;
CREATE TABLE metrics (
  id TEXT PRIMARY KEY, position INTEGER NOT NULL, episode TEXT NOT NULL REFERENCES episodes(id),
  window TEXT NOT NULL, url TEXT NOT NULL, updated TEXT, plays INTEGER, followers INTEGER,
  retention REAL, finish REAL, hours REAL, UNIQUE(episode,url,window)
) STRICT;
CREATE TABLE drafts (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, rev INTEGER NOT NULL, updated REAL NOT NULL,
  duration REAL NOT NULL, style TEXT NOT NULL CHECK(json_valid(style))
) STRICT;
CREATE TABLE cues (
  draft TEXT NOT NULL REFERENCES drafts(id) ON DELETE CASCADE, position INTEGER NOT NULL,
  original INTEGER NOT NULL CHECK(original IN (0,1)), start REAL NOT NULL, end REAL NOT NULL,
  text TEXT NOT NULL, keywords TEXT NOT NULL CHECK(json_valid(keywords)),
  PRIMARY KEY(draft,original,position)
) STRICT;
CREATE TABLE imports (
  kind TEXT PRIMARY KEY, digest TEXT NOT NULL, created INTEGER NOT NULL
) STRICT;
