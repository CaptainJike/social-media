CREATE TABLE production_events(
  asset TEXT NOT NULL REFERENCES assets(id), position INTEGER NOT NULL, recorded TEXT NOT NULL,
  production TEXT NOT NULL, stage TEXT NOT NULL, event TEXT NOT NULL, PRIMARY KEY(asset,position)
) STRICT;
CREATE TABLE work_sessions(
  id TEXT PRIMARY KEY, episode TEXT NOT NULL REFERENCES episodes(id),
  stage TEXT NOT NULL, started INTEGER NOT NULL, ended INTEGER CHECK(ended>=started)
) STRICT;
CREATE UNIQUE INDEX one_running_stage ON work_sessions(episode) WHERE ended IS NULL;
CREATE TABLE production_markers(
  asset TEXT NOT NULL REFERENCES assets(id), kind TEXT NOT NULL, position INTEGER NOT NULL,
  start REAL NOT NULL CHECK(start>=0), end REAL NOT NULL CHECK(end>start), label TEXT NOT NULL,
  PRIMARY KEY(asset,kind,position)
) STRICT;
CREATE TABLE export_samples(
  asset TEXT NOT NULL REFERENCES assets(id), run INTEGER NOT NULL, seconds REAL NOT NULL CHECK(seconds>=0),
  frames INTEGER NOT NULL, result TEXT NOT NULL, bytes INTEGER NOT NULL, PRIMARY KEY(asset,run)
) STRICT;
CREATE TABLE screening_examples(
  asset TEXT NOT NULL REFERENCES assets(id), position INTEGER NOT NULL, title TEXT NOT NULL,
  source_url TEXT, grade TEXT, format TEXT, needs_quota INTEGER, banned INTEGER, preset REAL,
  PRIMARY KEY(asset,position)
) STRICT;
