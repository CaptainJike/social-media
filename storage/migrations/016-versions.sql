CREATE TABLE configs(kind TEXT,id TEXT,rev INTEGER,name TEXT NOT NULL,state TEXT NOT NULL CHECK(state IN ('draft','published','archived')),body TEXT NOT NULL CHECK(json_valid(body)),actor TEXT,at INTEGER,PRIMARY KEY(kind,id,rev)) STRICT;
CREATE TABLE permissions_history(asset TEXT REFERENCES files,rev INTEGER,allowed INTEGER NOT NULL,reason TEXT NOT NULL,actor TEXT,at INTEGER,PRIMARY KEY(asset,rev)) STRICT;
CREATE TABLE project_defaults(project TEXT PRIMARY KEY REFERENCES episodes,body TEXT NOT NULL CHECK(json_valid(body))) STRICT;
CREATE TABLE snapshots(project TEXT REFERENCES episodes,rev INTEGER,id TEXT NOT NULL UNIQUE,body TEXT NOT NULL CHECK(json_valid(body)),fingerprint TEXT NOT NULL,actor TEXT,at INTEGER,PRIMARY KEY(project,rev)) STRICT;
CREATE TABLE shot_bindings(snapshot TEXT REFERENCES snapshots(id),shot TEXT,position INTEGER,body TEXT NOT NULL CHECK(json_valid(body)),PRIMARY KEY(snapshot,shot),UNIQUE(snapshot,position)) STRICT;
CREATE TABLE artifacts(id TEXT PRIMARY KEY,snapshot TEXT NOT NULL REFERENCES snapshots(id),manifest TEXT NOT NULL CHECK(json_valid(manifest)),actor TEXT,at INTEGER,video TEXT NOT NULL UNIQUE,subtitles TEXT) STRICT;
CREATE INDEX snapshots_by_project ON snapshots(project,rev DESC);
