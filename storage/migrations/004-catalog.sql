-- Many source names can refer to one account-owned object.
CREATE INDEX asset_content ON assets(digest);
CREATE TABLE asset_sources (
  source TEXT PRIMARY KEY, asset TEXT NOT NULL REFERENCES assets(id),
  category TEXT NOT NULL, usage TEXT NOT NULL, purpose TEXT NOT NULL
) STRICT;
CREATE INDEX source_by_asset ON asset_sources(asset);
CREATE TABLE face_parts (
  kind TEXT NOT NULL, number INTEGER NOT NULL, label TEXT NOT NULL, code TEXT NOT NULL,
  left_eye TEXT, right_eye TEXT, glance REAL, mouth TEXT, mouth_label TEXT, use_case TEXT,
  full TEXT NOT NULL REFERENCES assets(id), layer TEXT NOT NULL REFERENCES assets(id),
  PRIMARY KEY(kind,number)
) STRICT;
-- Legacy observations can predate projects. Keep the original observation window.
CREATE TABLE work_observations (
  title TEXT NOT NULL, published_day TEXT NOT NULL, published_time TEXT NOT NULL,
  observation TEXT NOT NULL, seconds REAL, plays INTEGER, skip_2s REAL, complete_5s REAL,
  mean_watch REAL, finish REAL, likes INTEGER, comments INTEGER, saves INTEGER,
  followers INTEGER, account_followers INTEGER, like_rate REAL,
  asset TEXT REFERENCES assets(id),
  PRIMARY KEY(title,published_day,published_time,observation)
) STRICT;
CREATE TABLE generation_runs (
  task TEXT PRIMARY KEY, production TEXT NOT NULL, service TEXT, model TEXT, mode TEXT,
  aspect TEXT, resolution TEXT, requested_seconds REAL, reference TEXT, quantity INTEGER, credits INTEGER,
  timezone TEXT, submitted TEXT, precision TEXT, first_seen TEXT, started TEXT,
  last_progress TEXT, percent REAL, finished TEXT, reported TEXT, downloaded TEXT, accepted TEXT,
  queue_seconds REAL, generation_seconds REAL, completion_seconds REAL, waiting_min_seconds REAL,
  result TEXT, notes TEXT, visible_seconds REAL, platform_id TEXT, file_seconds REAL,
  asset TEXT REFERENCES assets(id)
) STRICT;
